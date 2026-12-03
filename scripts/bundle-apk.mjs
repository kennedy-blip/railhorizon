#!/usr/bin/env node
/**
 * bundle-apk.mjs — build the Android APK of RAIL-HORIZON: TRANSCONTINENTAL without Android Studio.
 *
 * The APK is a small WebView shell (android/src/com/railhorizon/app/MainActivity.java) around the
 * production web build. The pipeline is the one Android Studio runs, minus Gradle:
 *
 *   vite build → aapt2 compile + link → javac / ecj → d8 → zipalign (built in) → apksigner
 *
 * Tools are taken from (in order) the environment, an Android SDK, and a cache directory that is
 * filled from npm and PyPI on first use:
 *   aapt2          npm  aaptjs3                      (prebuilt Linux / macOS / Windows binaries)
 *   android.jar    npm  @drxiaozhi/minapk            (platform 34 stubs)
 *   d8, apksigner  npm  @drxiaozhi/minapk
 *   Java runtime   PyPI jdk4py                       (only when no JDK / JRE is installed)
 *
 *   node scripts/bundle-apk.mjs [--version 1.0.0] [--version-code 1] [--skip-web]
 *                               [--tools <dir>] [--keystore <file>] [--out <apk>] [--debug] [--no-site-copy]
 *
 * Signing key: android/keystore/railhorizon-release.jks (created on first use, never committed).
 * Its password comes from RAILHORIZON_KS_PASS or android/keystore/keystore.properties.
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (name, dflt = null) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const flag = (name) => argv.includes(`--${name}`);
const MIN_SDK = 26;
const TARGET_SDK = 34;
const ALIAS = 'railhorizon';
const version = opt('version', readFileSync(join(root, 'src/version.js'), 'utf8').match(/VERSION = '([^']+)'/)[1]);
const versionCode = Number(opt('version-code', readFileSync(join(root, 'src/version.js'), 'utf8').match(/VERSION_CODE = (\d+)/)[1]));
const toolsDir = resolve(opt('tools', process.env.RAILHORIZON_ANDROID_TOOLS ?? join(root, '.android-tools')));
const work = join(root, 'build/android');
const outFile = resolve(opt('out', join(root, 'dist/android', `rail-horizon-${version}.apk`)));

const log = (...a) => console.log(...a);
const die = (msg) => {
  console.error(`\n✗ ${msg}`);
  process.exit(1);
};
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: opts.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit', cwd: opts.cwd ?? root, env: { ...process.env, ...(opts.env ?? {}) } });
  if (r.error) die(`${cmd} could not be started: ${r.error.message}`);
  if (r.status !== 0) {
    const out = r.stdout?.toString() + r.stderr?.toString();
    if (opts.capture) console.error(out);
    die(`${opts.label ?? cmd} failed (exit ${r.status})`);
  }
  return (r.stdout?.toString() ?? '') + (r.stderr?.toString() ?? '');
}
const which = (cmd) => {
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim().split('\n')[0] : null;
};
const isFile = (p) => !!p && existsSync(p) && statSync(p).isFile();

// ── zip reader / aligned zip writer ──────────────────────────────────────────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad central directory');
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const local = buf.readUInt32LE(p + 42);
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error(`bad local header for ${name}`);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const csize = buf.readUInt32LE(p + 20);
    entries.push({ name, method: buf.readUInt16LE(p + 10), time: buf.readUInt16LE(p + 12), date: buf.readUInt16LE(p + 14), crc: buf.readUInt32LE(p + 16), csize, usize: buf.readUInt32LE(p + 24), offset: local, raw: buf.subarray(start, start + csize) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}
/** Write a zip whose file data starts on a 4-byte boundary (what zipalign does). */
function writeZip(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const body = e.raw;
    const pad = (4 - ((offset + 30 + name.length) % 4)) % 4;
    // padding goes into the extra field: the Android alignment chunk when it fits, zero bytes otherwise
    const extra = pad === 0 ? Buffer.alloc(0) : pad < 4 ? Buffer.alloc(pad) : Buffer.concat([Buffer.from([0x35, 0xd9, (pad - 4) & 0xff, (pad - 4) >> 8]), Buffer.alloc(pad - 4)]);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(e.method, 8);
    lh.writeUInt16LE(e.time, 10);
    lh.writeUInt16LE(e.date, 12);
    lh.writeUInt32LE(e.crc, 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(e.usize, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(extra.length, 28);
    parts.push(lh, name, extra, body);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(e.method, 10);
    cd.writeUInt16LE(e.time, 12);
    cd.writeUInt16LE(e.date, 14);
    cd.writeUInt32LE(e.crc, 16);
    cd.writeUInt32LE(body.length, 20);
    cd.writeUInt32LE(e.usize, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt16LE(extra.length, 30);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name, extra);
    offset += 30 + name.length + extra.length + body.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, eocd]);
}
const dataOffset = (buf, e) => e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);

// ── tool chain ───────────────────────────────────────────────────────────────
async function download(url, file) {
  const res = await fetch(url);
  if (!res.ok) die(`download failed: ${url} → ${res.status}`);
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
}
function extractTarGz(tgz, dir, filter) {
  mkdirSync(dir, { recursive: true });
  const list = run('tar', ['tzf', tgz], { capture: true }).split('\n').filter(Boolean);
  const wanted = list.filter(filter);
  if (!wanted.length) die(`nothing to extract from ${tgz}`);
  run('tar', ['xzf', tgz, '-C', dir, ...wanted], { capture: true });
}
async function ensureTools() {
  const t = {
    aapt2: join(toolsDir, process.platform === 'win32' ? 'aapt2.exe' : 'aapt2'),
    androidJar: join(toolsDir, 'android.jar'),
    d8: join(toolsDir, 'd8.jar'),
    apksigner: join(toolsDir, 'apksigner.jar'),
    ecj: join(toolsDir, 'ecj.jar'),
    jre: join(toolsDir, 'jre'),
  };
  const need = [];
  if (!isFile(t.aapt2)) need.push('aapt2');
  if (!isFile(t.androidJar)) need.push('android.jar');
  if (!isFile(t.d8)) need.push('d8.jar');
  if (!isFile(t.apksigner)) need.push('apksigner.jar');
  const javaHome = process.env.JAVA_HOME;
  const sysJava = javaHome && isFile(join(javaHome, 'bin', 'java')) ? join(javaHome, 'bin', 'java') : which('java');
  const sysJavac = javaHome && isFile(join(javaHome, 'bin', 'javac')) ? join(javaHome, 'bin', 'javac') : which('javac');
  const sysKeytool = javaHome && isFile(join(javaHome, 'bin', 'keytool')) ? join(javaHome, 'bin', 'keytool') : which('keytool');
  if ((!sysJava || !sysKeytool || !sysJavac) && !isFile(join(t.jre, 'bin', process.platform === 'win32' ? 'java.exe' : 'java'))) need.push('jre');
  if (!need.length) return t;
  mkdirSync(toolsDir, { recursive: true });
  log(`fetching Android build tools into ${relative(root, toolsDir) || toolsDir} (${need.join(', ')})`);
  if (need.includes('aapt2')) {
    const tgz = join(toolsDir, 'aaptjs3.tgz');
    await download('https://registry.npmjs.org/aaptjs3/-/aaptjs3-2.0.2.tgz', tgz);
    const dir = join(toolsDir, 'aaptjs3');
    const plat = process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'win32' : 'linux';
    extractTarGz(tgz, dir, (n) => n.startsWith(`package/bin/x64/${plat}/`));
    copyFileSync(join(dir, 'package/bin/x64', plat, process.platform === 'win32' ? 'aapt2.exe' : 'aapt2'), t.aapt2);
    chmodSync(t.aapt2, 0o755);
  }
  if (need.some((n) => n !== 'aapt2' && n !== 'jre')) {
    const tgz = join(toolsDir, 'minapk.tgz');
    await download('https://registry.npmjs.org/@drxiaozhi/minapk/-/minapk-0.5.1.tgz', tgz);
    const dir = join(toolsDir, 'minapk');
    extractTarGz(tgz, dir, (n) => /^package\/tools\/(android\.jar|d8\.jar|apksigner\.jar|ecj-[0-9.]+\.jar)$/.test(n));
    copyFileSync(join(dir, 'package/tools/android.jar'), t.androidJar);
    copyFileSync(join(dir, 'package/tools/d8.jar'), t.d8);
    copyFileSync(join(dir, 'package/tools/apksigner.jar'), t.apksigner);
    const ecj = readdirSync(join(dir, 'package/tools')).find((n) => n.startsWith('ecj-'));
    copyFileSync(join(dir, 'package/tools', ecj), t.ecj);
  }
  if (need.includes('jre')) {
    const meta = await (await fetch('https://pypi.org/pypi/jdk4py/json')).json();
    const tag = process.platform === 'darwin' ? (process.arch === 'arm64' ? 'macosx_11_0_arm64' : 'macosx_11_0_x86_64') : process.platform === 'win32' ? 'win_amd64' : process.arch === 'arm64' ? 'manylinux_2_17_aarch64' : 'manylinux_2_17_x86_64';
    const wheel = meta.urls.find((u) => u.filename.includes(tag));
    if (!wheel) die(`jdk4py has no wheel for ${process.platform}/${process.arch}; install a JDK and set JAVA_HOME`);
    const whl = join(toolsDir, 'jdk4py.whl');
    await download(wheel.url, whl);
    for (const e of readZip(readFileSync(whl))) {
      if (!e.name.startsWith('jdk4py/java-runtime/') || e.name.endsWith('/')) continue;
      const dst = join(t.jre, e.name.slice('jdk4py/'.length));
      mkdirSync(dirname(dst), { recursive: true });
      const data = e.method === 8 ? inflateRawSync(e.raw) : e.raw;
      writeFileSync(dst, data);
      if (/\/(bin|lib)\/[^/]+$/.test(e.name) && !/\.(so|dll|dylib|jar)$/.test(e.name)) chmodSync(dst, 0o755);
    }
  }
  return t;
}

function resolveTools(t) {
  const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
  let buildTools = null;
  if (sdk && existsSync(join(sdk, 'build-tools'))) {
    const vers = readdirSync(join(sdk, 'build-tools')).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    buildTools = vers.length ? join(sdk, 'build-tools', vers[vers.length - 1]) : null;
  }
  const ext = process.platform === 'win32' ? '.exe' : '';
  const jreJava = join(t.jre, 'bin', `java${ext}`);
  const jreKeytool = join(t.jre, 'bin', `keytool${ext}`);
  const javaHome = process.env.JAVA_HOME;
  const pick = (env, ...cands) => [process.env[env], ...cands].find((p) => isFile(p)) ?? null;
  const tools = {
    java: pick('JAVA', javaHome && join(javaHome, 'bin', `java${ext}`), which('java'), jreJava),
    javac: pick('JAVAC', javaHome && join(javaHome, 'bin', `javac${ext}`), which('javac')),
    keytool: pick('KEYTOOL', javaHome && join(javaHome, 'bin', `keytool${ext}`), which('keytool'), jreKeytool),
    aapt2: pick('AAPT2', buildTools && join(buildTools, `aapt2${ext}`), t.aapt2),
    androidJar: pick('ANDROID_JAR', sdk && join(sdk, 'platforms', 'android-34', 'android.jar'), t.androidJar),
    d8: pick('D8', t.d8),
    apksigner: pick('APKSIGNER', t.apksigner),
    ecj: isFile(t.ecj) ? t.ecj : null,
  };
  for (const [k, v] of Object.entries(tools)) if (!v && k !== 'javac' && k !== 'ecj') die(`missing tool: ${k}`);
  if (!tools.javac && !tools.ecj) die('no Java compiler: install a JDK (JAVA_HOME) or let the script fetch its tool cache');
  if (tools.aapt2 !== t.aapt2 && process.platform !== 'win32') chmodSync(tools.aapt2, 0o755);
  return tools;
}

// ── signing key ──────────────────────────────────────────────────────────────
function ensureKeystore(tools) {
  if (flag('debug')) {
    const ks = join(work, 'debug.jks');
    if (!existsSync(ks)) run(tools.keytool, ['-genkeypair', '-keystore', ks, '-alias', ALIAS, '-keyalg', 'RSA', '-keysize', '2048', '-validity', '365', '-storepass', 'android', '-keypass', 'android', '-dname', 'CN=Android Debug, O=Android, C=US'], { capture: true, label: 'keytool' });
    return { file: ks, pass: 'android' };
  }
  const file = resolve(opt('keystore', join(root, 'android/keystore/railhorizon-release.jks')));
  const props = join(dirname(file), 'keystore.properties');
  let pass = process.env.RAILHORIZON_KS_PASS ?? null;
  if (existsSync(file)) {
    if (!pass && existsSync(props)) pass = readFileSync(props, 'utf8').match(/storePassword=(.+)/)?.[1].trim() ?? null;
    if (!pass) die(`keystore ${relative(root, file)} exists but no password: set RAILHORIZON_KS_PASS or add storePassword=… to ${relative(root, props)}`);
    return { file, pass };
  }
  pass = pass ?? randomBytes(18).toString('base64url');
  mkdirSync(dirname(file), { recursive: true });
  run(tools.keytool, ['-genkeypair', '-keystore', file, '-alias', ALIAS, '-keyalg', 'RSA', '-keysize', '4096', '-sigalg', 'SHA256withRSA', '-validity', '10000', '-storepass', pass, '-keypass', pass, '-dname', 'CN=Rail Horizon, OU=Mobile, O=Rail Horizon, L=Nairobi, C=KE'], { capture: true, label: 'keytool' });
  writeFileSync(props, `# keep this file and the keystore together — they sign every Rail Horizon update\nstorePassword=${pass}\nkeyAlias=${ALIAS}\nkeyPassword=${pass}\n`);
  log(`  created signing key ${relative(root, file)} (back it up together with ${relative(root, props)}; both are git-ignored)`);
  return { file, pass };
}

// ── build ────────────────────────────────────────────────────────────────────
function copyTree(src, dst) {
  mkdirSync(dst, { recursive: true });
  for (const n of readdirSync(src, { withFileTypes: true })) {
    if (n.isDirectory()) copyTree(join(src, n.name), join(dst, n.name));
    else if (!/\.apk$/i.test(n.name)) copyFileSync(join(src, n.name), join(dst, n.name)); // never nest an APK in the APK
  }
}
function walk(dir, out = []) {
  for (const n of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, n.name);
    if (n.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const t0 = Date.now();
log(`RAIL-HORIZON Android build · ${version} (${versionCode}) · minSdk ${MIN_SDK} · targetSdk ${TARGET_SDK}`);
const tools = resolveTools(await ensureTools());

if (!flag('skip-web')) {
  log('▸ vite build');
  run(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['vite', 'build', '--logLevel', 'warn'], { label: 'vite build' });
}
rmSync(work, { recursive: true, force: true });
mkdirSync(join(work, 'assets'), { recursive: true });
copyTree(join(root, 'dist'), join(work, 'assets/www'));

log('▸ aapt2 compile + link');
const resZip = join(work, 'res.zip');
const baseApk = join(work, 'base.apk');
run(tools.aapt2, ['compile', '--dir', join(root, 'android/res'), '-o', resZip], { capture: true, label: 'aapt2 compile' });
run(tools.aapt2, ['link', '-o', baseApk, '-I', tools.androidJar, '--manifest', join(root, 'android/AndroidManifest.xml'), '-A', join(work, 'assets'), '--min-sdk-version', String(MIN_SDK), '--target-sdk-version', String(TARGET_SDK), '--version-code', String(versionCode), '--version-name', version, resZip], { capture: true, label: 'aapt2 link' });

log(`▸ ${tools.javac ? 'javac' : 'ecj'}`);
const classes = join(work, 'classes');
mkdirSync(classes, { recursive: true });
const sources = walk(join(root, 'android/src'));
// build stamp shared with the web app through the user agent
const genDir = join(work, 'gen/com/railhorizon/app');
mkdirSync(genDir, { recursive: true });
writeFileSync(join(genDir, 'BuildInfo.java'), `package com.railhorizon.app;\n\n/** Generated by scripts/bundle-apk.mjs. */\npublic final class BuildInfo {\n    public static final String VERSION = "${version}";\n    public static final int VERSION_CODE = ${versionCode};\n\n    private BuildInfo() {}\n}\n`);
sources.push(join(genDir, 'BuildInfo.java'));
if (tools.javac) run(tools.javac, ['-source', '8', '-target', '8', '-nowarn', '-bootclasspath', tools.androidJar, '-d', classes, ...sources], { capture: true, label: 'javac' });
else run(tools.java, ['-jar', tools.ecj, '-source', '8', '-target', '8', '-nowarn', '-proc:none', '-bootclasspath', tools.androidJar, '-d', classes, ...sources], { capture: true, label: 'ecj' });

log('▸ d8');
const dexDir = join(work, 'dex');
mkdirSync(dexDir, { recursive: true });
const classFiles = walk(classes).filter((f) => f.endsWith('.class'));
if (!classFiles.length) die('the Java compiler produced no class files');
run(tools.java, ['-cp', tools.d8, 'com.android.tools.r8.D8', '--min-api', String(MIN_SDK), '--lib', tools.androidJar, '--output', dexDir, ...classFiles], { capture: true, label: 'd8' });

log('▸ zipalign');
const entries = readZip(readFileSync(baseApk));
const dex = readFileSync(join(dexDir, 'classes.dex'));
const dexEntry = { name: 'classes.dex', method: 8, time: 0, date: 0x21, crc: crc32(dex), usize: dex.length, raw: deflateRawSync(dex, { level: 9 }) };
const out = [];
for (const e of entries) {
  if (e.name === 'resources.arsc' && e.method !== 0) {
    const raw = inflateRawSync(e.raw); // Android 11+ wants the resource table stored, not deflated
    out.push({ ...e, method: 0, raw, crc: crc32(raw), usize: raw.length });
  } else out.push(e);
  if (e.name === 'AndroidManifest.xml') out.push(dexEntry);
}
if (!out.includes(dexEntry)) out.splice(1, 0, dexEntry);
const rank = (n) => (n === 'AndroidManifest.xml' ? 0 : n === 'classes.dex' ? 1 : n === 'resources.arsc' ? 2 : 3);
out.sort((a, b) => rank(a.name) - rank(b.name));
const aligned = join(work, 'aligned.apk');
writeFileSync(aligned, writeZip(out));

log('▸ apksigner');
const key = ensureKeystore(tools);
mkdirSync(dirname(outFile), { recursive: true });
const signArgs = (extra) => ['-jar', tools.apksigner, ...extra];
run(tools.java, signArgs(['sign', '--ks', key.file, '--ks-key-alias', ALIAS, '--ks-pass', `pass:${key.pass}`, '--key-pass', `pass:${key.pass}`, '--min-sdk-version', String(MIN_SDK), '--v1-signing-enabled', 'true', '--v2-signing-enabled', 'true', '--v3-signing-enabled', 'true', '--out', outFile, aligned]), { capture: true, label: 'apksigner sign' });
const verify = run(tools.java, signArgs(['verify', '--verbose', '--print-certs', outFile]), { capture: true, label: 'apksigner verify' });

// ── checks ───────────────────────────────────────────────────────────────────
const final = readFileSync(outFile);
const fin = readZip(final);
const bad = fin.filter((e) => !e.name.startsWith('META-INF/') && dataOffset(final, e) % 4 !== 0);
if (bad.length) die(`zip alignment check failed for ${bad.map((e) => e.name).join(', ')}`);
const manifest = fin.find((e) => e.name === 'AndroidManifest.xml');
const badging = run(tools.aapt2, ['dump', 'badging', outFile], { capture: true, label: 'aapt2 dump badging' });
const line = (re) => badging.split('\n').find((l) => re.test(l))?.trim() ?? '';
const schemes = verify.split('\n').filter((l) => /Verified using v\d/.test(l)).map((l) => l.trim().replace('Verified using ', ''));
const assets = fin.filter((e) => e.name.startsWith('assets/www/')).length;
const sha = createHash('sha256').update(final).digest('hex');
log('');
log(`✓ ${relative(root, outFile)}  ${(final.length / 1024).toFixed(0)} kB  in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
log(`  ${line(/^package:/)}`);
log(`  ${line(/^minSdkVersion:/)}, ${line(/^targetSdkVersion:/)}`);
log(`  ${line(/^launchable-activity:/)}`);
log(`  ${line(/^application-label:/)} · ${line(/^application:/)}`);
log(`  ${assets} web assets, ${fin.length} zip entries, all aligned to 4 bytes`);
log(`  signature: ${schemes.join(', ')}`);
log(`  signer: ${verify.split('\n').find((l) => /certificate DN/.test(l))?.trim() ?? ''}`);
log(`  sha256: ${sha}`);
void manifest;
if (!flag('no-site-copy')) {
  // the deployed site serves the signed APK from public/, so the one-tap button always matches this build
  mkdirSync(join(root, 'public'), { recursive: true });
  copyFileSync(outFile, join(root, 'public/rail-horizon.apk'));
  log(`  published to public/rail-horizon.apk (commit it to ship this build on the web)`);
}
