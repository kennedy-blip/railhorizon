/**
 * railTrainMeshes.js
 * RAIL-HORIZON: TRANSCONTINENTAL — Pure ES2024 (no TypeScript)
 *
 * Procedural rolling-stock meshes. Local frame: +z forward, +y up, +x left, origin at
 * the vehicle centre on top of the rail. Painted bodies are flagged (vertex alpha 255)
 * so the lit shader can apply the livery, window band and night lighting.
 */
import { MeshBuilder } from './railGlCore.js';

const PAINT = [255, 255, 255, 140]; // alpha 0.5–0.6 = livery flag for the lit shader
const DARK = [34, 36, 40];
const STEEL = [70, 72, 76];
const BLACK = [18, 18, 20];
const GLASS = [22, 30, 46];
const HEAD = [255, 246, 214, 128];
const TAIL = [255, 40, 30, 110];
const WARM = [255, 214, 150, 90];
const X = [1, 0, 0];
const Y = [0, 1, 0];
const Z = [0, 0, 1];

/** 15-point rounded body cross-section (counter-clockwise seen from +z). */
function section(z, hw, y0, y1, o = {}) {
  const { r = 0.3, taper = 0.22, crown = 0.08, sx = 1, yb = y0, sy = 1 } = o;
  const r2 = Math.min(0.55, r * 1.4);
  const pts = [];
  const add = (x, y) => pts.push([x * sx, yb + (y - y0) * sy, z]);
  add(-hw + r, y0);
  add(hw - r, y0);
  add(hw - r * 0.29, y0 + r * 0.29);
  add(hw, y0 + r);
  add(hw, (y0 + y1) * 0.5);
  add(hw, y1 - r2);
  add(hw - taper - r2 * 0.29, y1 - r2 * 0.29);
  add(hw - taper - r2, y1);
  add(0, y1 + crown);
  add(-hw + taper + r2, y1);
  add(-hw + taper + r2 * 0.29, y1 - r2 * 0.29);
  add(-hw, y1 - r2);
  add(-hw, (y0 + y1) * 0.5);
  add(-hw, y0 + r);
  add(-hw + r * 0.29, y0 + r * 0.29);
  return pts;
}

function paintedBody(mb, sections, capColor = DARK) {
  mb.loft(sections.map((pts, i) => ({ z: pts[0][2], pts })), (s, i) => (i < 0 ? [...capColor, 0] : PAINT), true, true);
}

function bogie(mb, z, axles = 2, wheelR = 0.46, spacing = 2.5) {
  const len = spacing * (axles - 1) + 1.4;
  const hf = len / 2;
  mb.box([0, 0.56, z], X, Y, Z, 1.2, 0.26, hf, DARK); // bolster
  mb.box([0, 0.34, z], X, Y, Z, 1.0, 0.14, hf - 0.2, STEEL); // frame
  for (let a = 0; a < axles; a++) {
    const az = z + (a - (axles - 1) / 2) * spacing;
    mb.cylinder([-0.82, wheelR, az], [0.82, wheelR, az], 0.09, 6, STEEL, false); // axle
    for (const s of [-1, 1]) {
      mb.cylinder([s * 0.65, wheelR, az], [s * 0.79, wheelR, az], wheelR, 10, STEEL, true); // wheel
      mb.box([s * 0.88, wheelR + 0.12, az], X, Y, Z, 0.03, 0.14, 0.5, STEEL); // brake hanger
      mb.cylinder([s * 0.88, wheelR + 0.04, az - 0.14], [s * 0.88, wheelR + 0.04, az + 0.14], 0.035, 6, BLACK); // brake cylinder
    }
    if (a < axles - 1) {
      mb.cylinder([-0.66, wheelR + 0.38, az + spacing / 2], [0.66, wheelR + 0.38, az + spacing / 2], 0.025, 6, STEEL, false); // equalizer beam
    }
  }
  // brake pipe along the bogie
  mb.cylinder([0, 0.62, z - hf + 0.2], [0, 0.62, z + hf - 0.2], 0.022, 6, [150, 40, 30], false);
}

function couplers(mb, L, y = 0.92) {
  for (const s of [-1, 1]) mb.box([0, y, s * (L / 2 - 0.2)], X, Y, Z, 0.16, 0.14, 0.42, STEEL);
}

function underframe(mb, L, bogieOffset, y = 0.75) {
  const z0 = -bogieOffset + 2.4;
  const z1 = bogieOffset - 2.4;
  if (z1 - z0 > 1) mb.box([0, y, (z0 + z1) / 2], X, Y, Z, 1.25, 0.3, (z1 - z0) / 2, DARK);
  // air reservoirs and brake equipment along the underframe
  for (const s of [-1, 1]) {
    mb.cylinder([s * 1.05, y + 0.32, z0 + 0.8], [s * 1.05, y + 0.32, z0 + 1.6], 0.14, 8, BLACK, false); // air tank
    mb.cylinder([s * 1.05, y + 0.32, z1 - 0.8], [s * 1.05, y + 0.32, z1 - 1.6], 0.14, 8, BLACK, false);
  }
  mb.cylinder([0, y + 0.28, z0 + 0.6], [0, y + 0.28, z1 - 0.6], 0.02, 6, [120, 120, 120], false); // brake pipe
}

function pantograph(mb, z, y0, dir = 1) {
  const top = y0 + 1.55;
  mb.box([0, y0 + 0.06, z], X, Y, Z, 0.7, 0.06, 0.6, STEEL);
  mb.box([0, y0 + 0.42, z + dir * 0.45], X, Y, Z, 0.05, 0.05, 0.62, STEEL);
  mb.box([0, y0 + 1.0, z + dir * 0.42], X, Y, Z, 0.05, 0.05, 0.6, STEEL);
  mb.box([0, top, z], X, Y, Z, 0.95, 0.045, 0.09, [200, 170, 120]);
}

function lights(mb, z, y, hw, tail = false) {
  for (const s of [-1, 1]) mb.box([s * hw, y, z], X, Y, Z, 0.2, 0.13, 0.06, tail ? TAIL : HEAD, tail ? 0.43 : 0.5);
}

// ── Shinkansen-X ─────────────────────────────────────────────────────────────
function bulletCar(mb, spec, motor) {
  const L = spec.length;
  const z0 = -L / 2 + 0.12;
  const z1 = L / 2 - 0.12;
  const hw = spec.width / 2;
  paintedBody(mb, [section(z0, hw, 0.42, spec.height - 0.1), section(0, hw, 0.42, spec.height - 0.1), section(z1, hw, 0.42, spec.height - 0.1)]);
  bogie(mb, spec.bogieOffset, 2, 0.44, 2.5);
  bogie(mb, -spec.bogieOffset, 2, 0.44, 2.5);
  underframe(mb, L, spec.bogieOffset);
  couplers(mb, L);
  if (motor) pantograph(mb, -L * 0.26, spec.height - 0.02, -1);
  mb.box([0, spec.height - 0.12, 0], X, Y, Z, 0.5, 0.1, L * 0.36, [120, 128, 140]);
}

function bulletCab(mb, spec) {
  const L = spec.length;
  const hw = spec.width / 2;
  const top = spec.height - 0.1;
  const zr = -L / 2 + 0.12;
  // d = distance behind the nose tip · sx = width scale · lift = floor rise · drop = roof drop
  const nose = [
    [9.0, 1.0, 0.0, 0.0],
    [7.0, 0.99, 0.0, 0.1],
    [5.0, 0.95, 0.02, 0.5],
    [3.2, 0.86, 0.08, 1.1],
    [1.8, 0.7, 0.22, 1.75],
    [0.8, 0.48, 0.42, 2.3],
    [0.15, 0.22, 0.62, 2.6],
  ];
  const sections = [section(zr, hw, 0.42, top), section(0, hw, 0.42, top)];
  for (const [d, sx, lift, drop] of nose) {
    const yb = 0.42 + lift;
    sections.push(section(L / 2 - d, hw, 0.42, top, { sx, yb, sy: (top - drop - yb) / (top - 0.42) }));
  }
  paintedBody(mb, sections);
  // windscreen canopy lying on the upper nose
  const canopy = nose.slice(1, 4).map(([d, sx, , drop]) => {
    const w = hw * sx * 0.68;
    const y = top - drop + 0.1;
    return [
      [w, y, L / 2 - d],
      [-w, y, L / 2 - d],
    ];
  });
  for (let i = 0; i < canopy.length - 1; i++) {
    const [a0, b0] = canopy[i];
    const [a1, b1] = canopy[i + 1];
    mb.face(a0, b0, b1, a1, GLASS, 0);
  }
  lights(mb, L / 2 - 1.9, 1.18, hw * 0.62);
  bogie(mb, spec.bogieOffset, 2, 0.44, 2.5);
  bogie(mb, -spec.bogieOffset, 2, 0.44, 2.5);
  underframe(mb, L, spec.bogieOffset);
  couplers(mb, L);
  pantograph(mb, -L * 0.2, spec.height - 0.02, -1);
}

// ── locomotives ──────────────────────────────────────────────────────────────
function locoDiesel(mb, spec) {
  const L = spec.length;
  const body = spec.tintRGB.map((v) => Math.round(v * 255));
  const hw = spec.width / 2;
  mb.box([0, 1.08, 0], X, Y, Z, hw, 0.2, L / 2 - 0.3, DARK); // frame
  mb.box([0, 2.65, -2.4], X, Y, Z, hw - 0.28, 1.35, 7.6, body); // long hood
  mb.box([0, 2.95, 6.6], X, Y, Z, hw, 1.65, 1.75, body); // cab
  mb.box([0, 2.15, 9.2], X, Y, Z, hw - 0.3, 0.85, 0.95, body); // short nose
  mb.box([0, 3.4, 8.38], X, Y, Z, hw - 0.25, 0.5, 0.04, GLASS); // cab windscreen
  for (const s of [-1, 1]) mb.box([s * (hw + 0.01), 3.4, 6.9], X, Y, Z, 0.03, 0.45, 0.8, GLASS);
  mb.box([0, 4.66, 6.6], X, Y, Z, hw + 0.05, 0.07, 1.9, DARK); // cab roof
  mb.box([0, 0.62, 0], X, Y, Z, hw - 0.2, 0.42, 3.6, BLACK); // fuel tank
  for (const z of [-7.2, -5.4, -3.6]) mb.cylinder([0, 4.0, z], [0, 4.22, z], 0.55, 10, BLACK); // radiator fans
  mb.box([0, 4.18, -0.6], X, Y, Z, 0.28, 0.26, 0.4, BLACK); // exhaust
  mb.box([0, 2.3, -9.95], X, Y, Z, hw - 0.3, 0.5, 0.05, [240, 240, 240]); // rear stripe panel
  for (const z of [L / 2 - 0.32, -L / 2 + 0.32]) {
    mb.box([0, 1.0, z], X, Y, Z, hw, 0.5, 0.12, [220, 60, 30]); // buffer beam
    mb.box([0, 1.0, z + Math.sign(z) * 0.13], X, Y, Z, hw, 0.12, 0.02, [250, 250, 250]);
  }
  lights(mb, L / 2 - 0.28, 1.35, hw - 0.5);
  mb.box([0, 4.42, 8.2], X, Y, Z, 0.22, 0.14, 0.05, HEAD, 0.5);
  lights(mb, -L / 2 + 0.28, 1.35, hw - 0.5, true);
  bogie(mb, spec.bogieOffset, 3, 0.52, 1.85);
  bogie(mb, -spec.bogieOffset, 3, 0.52, 1.85);
  couplers(mb, L);
}

function locoElectric(mb, spec) {
  const L = spec.length;
  const body = spec.tintRGB.map((v) => Math.round(v * 255));
  const hw = spec.width / 2;
  const z0 = -L / 2 + 0.3;
  const z1 = L / 2 - 0.3;
  const secs = [section(z0, hw - 0.3, 1.0, 3.7, { r: 0.3, taper: 0.3 }), section(z0 + 1.4, hw, 1.0, 4.0, { r: 0.3, taper: 0.3 }), section(z1 - 1.4, hw, 1.0, 4.0, { r: 0.3, taper: 0.3 }), section(z1, hw - 0.3, 1.0, 3.7, { r: 0.3, taper: 0.3 })];
  mb.loft(secs.map((pts) => ({ z: pts[0][2], pts })), () => [...body, 0], true, true);
  for (const s of [-1, 1]) {
    mb.box([s * (hw + 0.012), 1.62, 0], X, Y, Z, 0.02, 0.16, L / 2 - 1.6, [245, 245, 240]); // stripe
    for (const z of [z1 - 1.9, z0 + 1.9]) mb.box([s * (hw + 0.012), 3.1, z], X, Y, Z, 0.02, 0.42, 0.7, GLASS);
    for (const z of [-2.2, 0, 2.2]) mb.box([s * (hw + 0.012), 2.75, z], X, Y, Z, 0.02, 0.3, 0.55, DARK);
  }
  mb.box([0, 3.15, z1 + 0.02], X, Y, Z, hw - 0.45, 0.45, 0.03, GLASS);
  mb.box([0, 3.15, z0 - 0.02], X, Y, Z, hw - 0.45, 0.45, 0.03, GLASS);
  mb.box([0, 4.16, 0], X, Y, Z, hw - 0.5, 0.1, L / 2 - 2.2, DARK);
  pantograph(mb, 4.4, 4.22, 1);
  pantograph(mb, -4.4, 4.22, -1);
  mb.box([0, 4.3, 0], X, Y, Z, 0.8, 0.14, 1.6, STEEL);
  mb.box([0, 0.72, 0], X, Y, Z, hw - 0.25, 0.3, 3.2, BLACK);
  lights(mb, z1 + 0.03, 1.75, hw - 0.55);
  lights(mb, z0 - 0.03, 1.75, hw - 0.55, true);
  bogie(mb, spec.bogieOffset, 2, 0.52, 2.6);
  bogie(mb, -spec.bogieOffset, 2, 0.52, 2.6);
  couplers(mb, L);
}

function steam(mb, spec) {
  const L = spec.length;
  const body = spec.tintRGB.map((v) => Math.round(v * 255));
  const hw = spec.width / 2;
  mb.box([0, 1.12, 0.4], X, Y, Z, 0.95, 0.2, L / 2 - 0.8, BLACK); // frame
  mb.cylinder([0, 2.62, -2.6], [0, 2.62, 5.3], 1.06, 16, body, false); // boiler
  mb.cylinder([0, 2.62, 5.3], [0, 2.62, 6.5], 1.1, 16, BLACK, true); // smokebox
  mb.cylinder([0, 2.62, 6.5], [0, 2.62, 6.62], 0.8, 14, [40, 40, 44], true);
  mb.cylinder([0, 3.6, 5.5], [0, 4.5, 5.5], 0.27, 10, BLACK, true); // chimney
  mb.cylinder([0, 3.55, 2.6], [0, 4.12, 2.6], 0.44, 12, [214, 170, 80], true); // steam dome
  mb.cylinder([0, 3.55, 0.2], [0, 3.98, 0.2], 0.38, 12, body, true); // sand dome
  mb.box([0, 2.7, -5.1], X, Y, Z, hw, 1.4, 1.75, body); // cab
  mb.box([0, 4.16, -5.1], X, Y, Z, hw + 0.08, 0.07, 2.0, BLACK);
  for (const s of [-1, 1]) {
    mb.box([s * (hw + 0.012), 3.3, -5.1], X, Y, Z, 0.02, 0.4, 0.75, GLASS);
    mb.box([s * 1.3, 1.5, 1.4], X, Y, Z, 0.22, 0.06, 4.4, BLACK); // running board
    mb.box([s * 1.32, 1.25, 4.9], X, Y, Z, 0.34, 0.42, 0.95, BLACK); // cylinder
    mb.box([s * 1.18, 2.62, 1.6], X, Y, Z, 0.04, 0.05, 3.9, [214, 170, 80]); // boiler band
    for (const z of [-2.4, 0, 2.4]) mb.cylinder([s * 0.66, 0.86, z], [s * 0.82, 0.86, z], 0.86, 14, [150, 40, 30], true);
    for (const z of [5.3, 6.3]) mb.cylinder([s * 0.66, 0.45, z], [s * 0.82, 0.45, z], 0.45, 10, [150, 40, 30], true);
    mb.box([s * 1.3, 1.62, 4.9], X, Y, Z, 0.05, 0.05, 3.4, STEEL); // coupling rod
  }
  mb.box([0, 3.3, -3.33], X, Y, Z, hw - 0.4, 0.36, 0.03, GLASS, 0, 16);
  mb.box([0, 1.0, L / 2 - 0.45], X, Y, Z, hw, 0.5, 0.14, [200, 40, 30]); // buffer beam
  lights(mb, L / 2 - 0.3, 1.9, 0.7);
  mb.cylinder([0, 4.02, 6.52], [0, 4.02, 6.56], 0.22, 10, HEAD, true);
  couplers(mb, L);
}

// ── coaches ──────────────────────────────────────────────────────────────────
function coach(mb, spec) {
  const L = spec.length;
  const hw = spec.width / 2;
  const z0 = -L / 2 + 0.15;
  const z1 = L / 2 - 0.15;
  paintedBody(mb, [section(z0, hw, 0.78, spec.height - 0.25, { r: 0.25, taper: 0.3, crown: 0.16 }), section(0, hw, 0.78, spec.height - 0.25, { r: 0.25, taper: 0.3, crown: 0.16 }), section(z1, hw, 0.78, spec.height - 0.25, { r: 0.25, taper: 0.3, crown: 0.16 })]);
  bogie(mb, spec.bogieOffset, 2, 0.46, 2.5);
  bogie(mb, -spec.bogieOffset, 2, 0.46, 2.5);
  underframe(mb, L, spec.bogieOffset, 0.62);
  couplers(mb, L);
  mb.box([0, spec.height - 0.3, 0], X, Y, Z, 0.55, 0.14, L * 0.4, [70, 74, 80]);
}

function dome(mb, spec) {
  coach(mb, spec);
  const hw = spec.width / 2 - 0.28;
  const y0 = spec.height - 0.36;
  const pts = [];
  for (let k = 0; k <= 8; k++) {
    const a = (k / 8) * Math.PI;
    pts.push([Math.cos(a) * hw, y0 + Math.sin(a) * 1.05]);
  }
  const zA = -5.6;
  const zB = 5.6;
  for (let k = 0; k < 8; k++) {
    const [x0, yy0] = pts[k];
    const [x1, yy1] = pts[k + 1];
    const a = [x0, yy0, zB];
    const b = [x1, yy1, zB];
    const c = [x1, yy1, zA];
    const d = [x0, yy0, zA];
    mb.face(d, c, b, a, [110, 150, 180], 0.16);
  }
  for (const z of [zA, zB]) {
    const s = z > 0 ? 1 : -1;
    for (let k = 0; k < 8; k++) {
      const [x0, yy0] = pts[k];
      const [x1, yy1] = pts[k + 1];
      const a = [0, y0, z];
      const b = [x0 * s, yy0, z];
      const c = [x1 * s, yy1, z];
      mb.face(a, b, c, [0, y0, z], [90, 125, 150], 0.1);
    }
  }
}

// ── freight ──────────────────────────────────────────────────────────────────
function freightFrame(mb, spec, y = 1.02) {
  const L = spec.length;
  mb.box([0, y, 0], X, Y, Z, spec.width / 2 - 0.2, 0.14, L / 2 - 0.25, DARK);
  bogie(mb, spec.bogieOffset, 2, 0.42, 1.8);
  bogie(mb, -spec.bogieOffset, 2, 0.42, 1.8);
  couplers(mb, L, 0.9);
}

function tanker(mb, spec) {
  const L = spec.length;
  const body = spec.tintRGB.map((v) => Math.round(v * 255));
  freightFrame(mb, spec);
  const r = 1.45;
  const cy = 2.72;
  const z0 = -L / 2 + 0.9;
  const z1 = L / 2 - 0.9;
  mb.cylinder([0, cy, z0], [0, cy, z1], r, 16, (ring) => (ring ? body : [body[0] * 0.85, body[1] * 0.85, body[2] * 0.85]), false);
  mb.cylinder([0, cy, z1], [0, cy, z1 + 0.55], r, 16, body, true, r * 0.55);
  mb.cylinder([0, cy, z0], [0, cy, z0 - 0.55], r, 16, body, true, r * 0.55);
  mb.cylinder([0, cy + r - 0.05, 0], [0, cy + r + 0.42, 0], 0.42, 10, STEEL, true);
  for (const z of [-3.6, 0, 3.6]) mb.cylinder([0, cy, z - 0.06], [0, cy, z + 0.06], r + 0.03, 16, [body[0] * 0.7, body[1] * 0.7, body[2] * 0.7], false);
  for (const s of [-1, 1]) mb.box([s * (r * 0.72), cy - 0.2, 0], X, Y, Z, 0.02, 0.28, 0.28, [240, 150, 30], 0.25);
}

function hopper(mb, spec) {
  const L = spec.length;
  const body = spec.tintRGB.map((v) => Math.round(v * 255));
  freightFrame(mb, spec);
  const hw = spec.width / 2;
  const z0 = -L / 2 + 0.6;
  const z1 = L / 2 - 0.6;
  mb.box([0, 2.6, 0], X, Y, Z, hw, 1.4, (z1 - z0) / 2, body);
  for (let z = z0 + 0.6; z < z1; z += 1.55) for (const s of [-1, 1]) mb.box([s * (hw + 0.05), 2.6, z], X, Y, Z, 0.06, 1.38, 0.08, [body[0] * 0.75, body[1] * 0.75, body[2] * 0.75]);
  mb.box([0, 4.02, 0], X, Y, Z, hw - 0.25, 0.16, (z1 - z0) / 2 - 0.5, [28, 26, 26]);
  for (const z of [z0, z1]) mb.box([0, 1.8, z], X, Y, Z, hw, 0.6, 0.05, [body[0] * 0.8, body[1] * 0.8, body[2] * 0.8]);
}

function boxcar(mb, spec) {
  const L = spec.length;
  const body = spec.tintRGB.map((v) => Math.round(v * 255));
  freightFrame(mb, spec);
  const hw = spec.width / 2;
  const z0 = -L / 2 + 0.5;
  const z1 = L / 2 - 0.5;
  mb.box([0, 2.75, 0], X, Y, Z, hw, 1.55, (z1 - z0) / 2, body);
  mb.box([0, 4.38, 0], X, Y, Z, hw + 0.06, 0.09, (z1 - z0) / 2 + 0.05, [70, 66, 62]);
  for (const s of [-1, 1]) {
    mb.box([s * (hw + 0.04), 2.7, 0], X, Y, Z, 0.05, 1.42, 1.6, [body[0] * 0.72, body[1] * 0.72, body[2] * 0.72]);
    for (const z of [-6, -3, 3, 6]) mb.box([s * (hw + 0.03), 2.75, z], X, Y, Z, 0.04, 1.5, 0.07, [body[0] * 0.8, body[1] * 0.8, body[2] * 0.8]);
  }
}

function intermodal(mb, spec) {
  const L = spec.length;
  freightFrame(mb, spec, 0.78);
  const hw = spec.width / 2;
  mb.box([0, 1.0, 0], X, Y, Z, hw, 0.12, L / 2 - 0.8, [60, 62, 66]);
  const c1 = spec.tintRGB.map((v) => Math.round(v * 255));
  const c2 = [196, 84, 38];
  mb.box([0, 2.48, -2.4], X, Y, Z, 1.22, 1.3, 6.1, c1);
  mb.box([0, 2.48, 5.2], X, Y, Z, 1.22, 1.3, 3.05, c2);
  for (const z of [-6.5, -4.4, -2.3, -0.2, 3.4, 5.2, 7.0]) for (const s of [-1, 1]) mb.box([s * 1.235, 2.48, z], X, Y, Z, 0.02, 1.26, 0.05, [c1[0] * 0.8, c1[1] * 0.8, c1[2] * 0.8]);
}

function gondola(mb, spec) {
  const L = spec.length;
  const body = spec.tintRGB.map((v) => Math.round(v * 255));
  freightFrame(mb, spec);
  const hw = spec.width / 2;
  const z0 = -L / 2 + 0.5;
  const z1 = L / 2 - 0.5;
  mb.box([0, 2.1, 0], X, Y, Z, hw, 0.9, (z1 - z0) / 2, body);
  for (let z = z0 + 0.5; z < z1; z += 1.7) for (const s of [-1, 1]) mb.box([s * (hw + 0.05), 2.1, z], X, Y, Z, 0.06, 0.88, 0.08, [body[0] * 0.75, body[1] * 0.75, body[2] * 0.75]);
  mb.box([0, 3.02, 0], X, Y, Z, hw - 0.2, 0.14, (z1 - z0) / 2 - 0.4, [112, 100, 88]);
}

function tender(mb, spec) {
  const L = spec.length;
  const body = spec.tintRGB.map((v) => Math.round(v * 255));
  const hw = spec.width / 2;
  mb.box([0, 1.1, 0], X, Y, Z, hw - 0.15, 0.18, L / 2 - 0.3, BLACK);
  mb.box([0, 2.45, 0], X, Y, Z, hw, 1.2, L / 2 - 0.5, body);
  mb.box([0, 3.75, -0.4], X, Y, Z, hw - 0.25, 0.22, L / 2 - 1.6, [24, 22, 22]);
  for (const s of [-1, 1]) mb.box([s * (hw + 0.012), 2.4, 0], X, Y, Z, 0.02, 0.05, L / 2 - 0.7, [214, 170, 80]);
  bogie(mb, spec.bogieOffset, 2, 0.5, 1.9);
  bogie(mb, -spec.bogieOffset, 2, 0.5, 1.9);
  couplers(mb, L);
}

const BUILDERS = {
  bulletCar: (mb, spec) => bulletCar(mb, spec, spec.kind === 'motor'),
  bulletCab,
  locoDiesel,
  locoElectric,
  steam,
  tender,
  coach,
  dome,
  tanker,
  hopper,
  boxcar,
  intermodal,
  gondola,
};

const cache = new Map();

/** Geometry data for a vehicle spec (cached per shape + length). */
export function vehicleMeshData(spec) {
  const key = `${spec.shape}:${spec.length}:${spec.kind}`;
  let data = cache.get(key);
  if (!data) {
    const mb = new MeshBuilder();
    const build = BUILDERS[spec.shape];
    if (!build) throw new Error(`No mesh builder for vehicle shape "${spec.shape}"`);
    build(mb, spec);
    data = mb.toData();
    data.triangles = mb.triangleCount;
    cache.set(key, data);
  }
  return data;
}

/** Paint uniforms for the lit shader. */
export function paintUniforms(spec) {
  if (!spec.paint) return null;
  const p = spec.paint;
  const half = spec.width / 2;
  const winZ = spec.shape === 'bulletCab' ? [-spec.length / 2 + 1.6, spec.length / 2 - 7.2] : [-spec.length / 2 + 1.4, spec.length / 2 - 1.4];
  return {
    uPaintBody: spec.paintRGB.body,
    uPaintStripe: spec.paintRGB.stripe,
    uPaintRoof: spec.paintRGB.roof,
    uPaintUnder: spec.paintRGB.under,
    uPaintBands: [p.win[0], p.win[1], p.stripeY[0], p.stripeY[1]],
    uPaintDims: [p.roofY, p.underY, half],
    uPaintWinZ: winZ,
  };
}
