#!/usr/bin/env node
/**
 * verify-renderer.mjs — headless WebGL2 smoke test for the renderer layer.
 *
 * Starts a Vite dev server, opens scripts/renderer-smoke.html in headless Chromium and
 * checks that every shader compiles, the world and rolling-stock meshes build, and a set
 * of train / weather / camera combinations render without GL errors.
 *
 *   node scripts/verify-renderer.mjs [--chrome <path>] [--shots <dir>] [--swiftshader]
 *
 * CHROME_PATH is used when --chrome is not given. Exits non-zero on failure.
 */
import { createServer } from 'vite';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
};
const shotsDir = opt('--shots');
let chrome = opt('--chrome') ?? process.env.CHROME_PATH;
if (!chrome) {
  for (const p of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']) {
    if (existsSync(p)) {
      chrome = p;
      break;
    }
  }
}
if (!chrome) {
  console.error('No Chrome / Chromium found — set CHROME_PATH or pass --chrome <path>');
  process.exit(2);
}

const server = await createServer({ root, logLevel: 'error', server: { host: '127.0.0.1', port: 5199, strictPort: false } });
await server.listen();
const base = server.resolvedUrls.local[0];
const puppeteer = require('puppeteer-core');
const glArgs = argv.includes('--swiftshader') ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] : [];
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: process.env.HEADLESS_MODE ?? 'shell',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required', ...glArgs],
  env: { ...process.env },
});
let code = 1;
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 820, height: 470 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.goto(`${base}scripts/renderer-smoke.html`, { waitUntil: 'load' });
  await page.waitForFunction('window.__result !== undefined', { timeout: 600000, polling: 500 });
  const r = await page.evaluate('window.__result');
  for (const [name, ms] of r.steps) console.log(`  ${name.padEnd(34)} ${String(ms).padStart(6)} ms`);
  if (r.world) console.log(`  world: ${JSON.stringify(r.world)}`);
  if (r.vehicleTris) console.log(`  vehicle triangles: ${JSON.stringify(r.vehicleTris)}`);
  let dark = 0;
  for (const s of r.shots ?? []) {
    const st = s.stats;
    console.log(`  ${`${s.trainId}/${s.weather}/${s.mode}`.padEnd(34)} ${String(s.ms).padStart(6)} ms/frame  ${String(s.speed).padStart(3)} km/h  calls ${st.calls}  tris ${Math.round(st.tris)}  tiles ${st.drawn}/${st.tiles}  particles ${st.particles}`);
    const lum = s.samples.map((p) => p[0] + p[1] + p[2]);
    if (Math.max(...lum) < 24) dark++;
    if (shotsDir) {
      mkdirSync(shotsDir, { recursive: true });
      writeFileSync(path.join(shotsDir, `${s.trainId}-${s.weather}-${s.mode}.png`), Buffer.from(s.png.split(',')[1], 'base64'));
    }
  }
  if (r.error) console.error(`\nRenderer error:\n${r.error}`);
  if (errors.length) console.error(`\nPage errors:\n${errors.join('\n')}`);
  const failed = !r.ok || r.glError !== 0 || errors.length > 0 || dark > 0;
  if (dark > 0) console.error(`\n${dark} frame(s) rendered almost black`);
  console.log(failed ? '\nRENDERER CHECK FAILED' : `\nRENDERER CHECK PASSED — ${r.shots.length} frames, ${r.gl}`);
  code = failed ? 1 : 0;
} finally {
  await browser.close();
  await server.close();
}
process.exit(code);
