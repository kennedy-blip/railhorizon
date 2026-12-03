/**
 * Browser side of scripts/verify-renderer.mjs — compiles every shader, builds the world
 * and rolling stock, renders a set of train / weather / camera combinations and reports
 * timings, draw statistics and a PNG of each frame on window.__result.
 */
import { buildRailNetwork } from '../src/engines/railNetworkModel.js';
import { createTerrain } from '../src/engines/railWorldTerrain.js';
import { createSimulation } from '../src/engines/railSimulation.js';
import { RailRenderer } from '../src/engines/railRenderer.js';
import { CameraRig } from '../src/engines/railCamera.js';
import { VEHICLES } from '../src/engines/railRollingStock.js';

const W = 800;
const H = 450;
const SHOTS = [
  ['shinkansen', 'sunset', 'chase'],
  ['shinkansen', 'sunset', 'cab'],
  ['shinkansen', 'sunset', 'aerial'],
  ['titan', 'noon', 'chase'],
  ['alpen', 'fog', 'lineside'],
  ['vista', 'midnightRain', 'chase'],
  ['vista', 'midnightRain', 'cab'],
  ['shinkansen', 'blizzard', 'chase'],
  ['alpen', 'sunset', 'cinema'],
];

const out = { ok: false, steps: [], shots: [], vehicleTris: {} };
window.__progress = out;
const step = (name, t0) => out.steps.push([name, Math.round(performance.now() - t0)]);

try {
  const canvas = document.getElementById('c');
  let t = performance.now();
  const network = buildRailNetwork();
  step('network', t);
  t = performance.now();
  const terrain = createTerrain(network);
  step('terrain', t);
  t = performance.now();
  const sim = createSimulation(network);
  step('sim', t);
  t = performance.now();
  const renderer = new RailRenderer(canvas, { network, terrain, quality: 'medium', preserveDrawingBuffer: true });
  step('renderer+world', t);
  out.world = renderer.world.stats;
  out.gl = renderer.info;
  t = performance.now();
  for (const spec of Object.values(VEHICLES)) out.vehicleTris[spec.id] = renderer._vehicleMesh(spec).triangles;
  step('vehicle meshes', t);

  renderer.resize(W, H, 1);
  const rig = new CameraRig(terrain);
  const gl = renderer.gl;
  window.__renderer = renderer;
  window.__sim = sim;
  /** Render one frame for an arbitrary set-up (used by the interactive debugger). */
  window.__shot = ({ trainId = 'shinkansen', weather = 'sunset', mode = 'chase', warm = 7, skip = [], frames = 3, eye = null, target = null, fov = 58 } = {}) => {
    sim.resetWorld({ trainId, weather, ai: true });
    const tr = sim.player;
    tr.controls.throttle = 0.7;
    for (let i = 0; i < Math.round(warm * 60); i++) sim.step(1 / 60);
    rig.setMode(mode);
    rig.snap();
    renderer.prepare(tr.pose[0], tr.pose[2]);
    for (const k of skip) renderer.debug[k] = true;
    const view = rig;
    if (eye) {
      view.eye = eye;
      view.target = target;
      view.fov = fov;
      view.near = 1;
      view.clip = Infinity;
      view.indoor = 0;
    }
    for (let i = 0; i < frames; i++) {
      if (!eye) rig.update(1 / 60, tr, network);
      renderer.frame(view, sim, 20 + i / 60, 1 / 60);
    }
    gl.finish();
    for (const k of skip) delete renderer.debug[k];
    return { png: canvas.toDataURL('image/png'), stats: { ...renderer.stats }, eye: Array.from(rig.eye), target: Array.from(rig.target), head: [tr.pose[0], tr.pose[1], tr.pose[2]], speed: tr.speedKmh };
  };
  /** Sanity statistics for the instanced scenery records. */
  window.__instats = () => {
    const out = {};
    for (const key of ['catenary', 'city', 'trees']) {
      const a = renderer.world[key].inst;
      let bad = 0;
      let maxScale = 0;
      let minY = Infinity;
      let maxY = -Infinity;
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let i = 0; i < a.length; i += 20) {
        for (let k = 0; k < 20; k++) if (!Number.isFinite(a[i + k])) bad++;
        maxScale = Math.max(maxScale, Math.hypot(a[i], a[i + 1], a[i + 2]), Math.hypot(a[i + 4], a[i + 5], a[i + 6]), Math.hypot(a[i + 8], a[i + 9], a[i + 10]));
        minX = Math.min(minX, a[i + 12]);
        maxX = Math.max(maxX, a[i + 12]);
        minY = Math.min(minY, a[i + 13]);
        maxY = Math.max(maxY, a[i + 13]);
        minZ = Math.min(minZ, a[i + 14]);
        maxZ = Math.max(maxZ, a[i + 14]);
      }
      out[key] = { n: a.length / 20, bad, maxScale: Math.round(maxScale), x: [Math.round(minX), Math.round(maxX)], y: [Math.round(minY), Math.round(maxY)], z: [Math.round(minZ), Math.round(maxZ)] };
    }
    return out;
  };
  for (const [trainId, weather, mode] of SHOTS) {
    t = performance.now();
    sim.resetWorld({ trainId, weather, ai: true });
    const tr = sim.player;
    tr.controls.throttle = 0.7;
    for (let i = 0; i < 420; i++) sim.step(1 / 60);
    rig.setMode(mode);
    rig.snap();
    renderer.prepare(tr.pose[0], tr.pose[2]);
    const t1 = performance.now();
    for (let i = 0; i < 3; i++) {
      rig.update(1 / 60, tr, network);
      renderer.frame(rig, sim, 20 + i / 60, 1 / 60);
    }
    gl.finish();
    const ms = (performance.now() - t1) / 3;
    const px = new Uint8Array(4);
    const samples = [];
    for (const [fx, fy] of [
      [0.5, 0.5],
      [0.2, 0.3],
      [0.8, 0.3],
      [0.5, 0.8],
      [0.5, 0.12],
    ]) {
      gl.readPixels(Math.floor(W * fx), Math.floor(H * fy), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      samples.push(Array.from(px));
    }
    out.shots.push({
      trainId,
      weather,
      mode,
      ms: Math.round(ms * 10) / 10,
      speed: Math.round(tr.speedKmh),
      stats: { ...renderer.stats },
      samples,
      png: canvas.toDataURL('image/png'),
    });
    step(`shot ${trainId}/${weather}/${mode}`, t);
    await new Promise((r) => setTimeout(r, 0));
  }
  out.glError = gl.getError();
  out.ok = true;
} catch (e) {
  out.error = String((e && e.stack) || e);
}
window.__result = out;
