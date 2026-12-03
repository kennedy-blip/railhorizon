#!/usr/bin/env node
/**
 * make-icons.mjs — rasterise android/icon/*.svg into the Android mipmap densities.
 * Needs `@resvg/resvg-js` (not a project dependency; `npm i --no-save @resvg/resvg-js` first).
 *
 *   node scripts/make-icons.mjs
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let Resvg;
try {
  ({ Resvg } = await import('@resvg/resvg-js'));
} catch {
  try {
    // not installed next to the project: honour NODE_PATH (ESM imports ignore it on their own)
    const require = createRequire(import.meta.url);
    const paths = [process.cwd(), ...(process.env.NODE_PATH ?? '').split(':').filter(Boolean)];
    ({ Resvg } = await import(pathToFileURL(require.resolve('@resvg/resvg-js', { paths })).href));
  } catch {
    console.error('Missing dependency: npm i --no-save @resvg/resvg-js');
    process.exit(1);
  }
}
const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
const render = (svg, size) => new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
const out = (density, name) => {
  const dir = join(root, 'android/res', `mipmap-${density}`);
  mkdirSync(dir, { recursive: true });
  return join(dir, name);
};
const legacy = readFileSync(join(root, 'android/icon/ic_launcher.svg'), 'utf8');
const foreground = readFileSync(join(root, 'android/icon/ic_launcher_foreground.svg'), 'utf8');
const background = readFileSync(join(root, 'android/icon/ic_launcher_background.svg'), 'utf8');
for (const [density, k] of Object.entries(DENSITIES)) {
  writeFileSync(out(density, 'ic_launcher.png'), render(legacy, Math.round(48 * k)));
  writeFileSync(out(density, 'ic_launcher_foreground.png'), render(foreground, Math.round(108 * k)));
  writeFileSync(out(density, 'ic_launcher_background.png'), render(background, Math.round(108 * k)));
}
writeFileSync(join(root, 'android/icon/playstore.png'), render(legacy, 512));
console.log('icons written to android/res/mipmap-*');
