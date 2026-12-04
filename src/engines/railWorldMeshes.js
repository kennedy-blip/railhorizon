/**
 * railWorldMeshes.js
 * RAIL-HORIZON: TRANSCONTINENTAL — Pure ES2024 (no TypeScript)
 *
 * Static world geometry for the renderer: ballasted track with rails and catenary,
 * viaducts and piers, the gorge truss bridge, tunnel bores and portals, station
 * platforms / canopies / name boards, signals, the Neon Harbor skyline and trees.
 */
import { MeshBuilder, GpuMesh } from './railGlCore.js';
import { edgeFrame } from './routeBuilderReplayEngine.js';
import { noise2, fbm } from './railWorldTerrain.js';

const COL = {
  ballast: [118, 112, 104],
  rail: [150, 146, 140],
  wire: [46, 42, 38],
  concrete: [160, 158, 152],
  stone: [142, 136, 126],
  steel: [126, 58, 42],
  dark: [52, 54, 58],
  platform: [146, 146, 150],
  yellow: [232, 190, 44],
  roof: [128, 138, 158],
  glass: [96, 128, 160],
  tunnel: [62, 62, 66],
  light: [255, 236, 190],
  building: [150, 140, 130],
  white: [235, 235, 235],
};

const F = {};
const G = {};
const P = (f, lat, h) => [f.x + f.rx * lat + f.ux * h, f.y + f.ry * lat + f.uy * h, f.z + f.rz * lat + f.uz * h];

/**
 * Ribbon through a list of [p, q] point pairs (one pair per sample), flat shaded,
 * wound so the face normal points along `outward`. Optional per-sample uv [u0, v0, u1, v1].
 */
function strip(mb, pairs, color, outward, emissive = 0, uvs = null, normals = null) {
  const n = pairs.length;
  if (n < 2) return;
  const [r, g, b] = color;
  const base = mb.n;
  for (let i = 0; i < n; i++) {
    const [p, q] = pairs[i];
    const u = uvs ? uvs[i] : null;
    mb.vert(p[0], p[1], p[2], 0, 1, 0, r, g, b, emissive, u ? u[0] : 0, u ? u[1] : 0);
    mb.vert(q[0], q[1], q[2], 0, 1, 0, r, g, b, emissive, u ? u[2] : 0, u ? u[3] : 0);
  }
  const [p0, q0] = pairs[0];
  const [p1] = pairs[1];
  const ux = q0[0] - p0[0];
  const uy = q0[1] - p0[1];
  const uz = q0[2] - p0[2];
  const vx = p1[0] - p0[0];
  const vy = p1[1] - p0[1];
  const vz = p1[2] - p0[2];
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz) || 1;
  nx /= l;
  ny /= l;
  nz /= l;
  const flip = nx * outward[0] + ny * outward[1] + nz * outward[2] < 0;
  if (flip) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }
  for (let i = 0; i < n; i++) {
    const nn = normals ? normals[i] : [nx, ny, nz];
    for (let k = 0; k < 2; k++) {
      const o = (base + i * 2 + k) * 3;
      mb.nrm[o] = nn[0];
      mb.nrm[o + 1] = nn[1];
      mb.nrm[o + 2] = nn[2];
    }
  }
  for (let i = 0; i < n - 1; i++) {
    const a = base + i * 2;
    const b = a + 1;
    const c = a + 3;
    const d = a + 2;
    if (flip) mb.quad(b, a, d, c);
    else mb.quad(a, b, c, d);
  }
}

/** Square-section beam between two points. */
function beam(mb, p0, p1, thick, color, emissive = 0) {
  let ax = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
  const len = Math.hypot(ax[0], ax[1], ax[2]) || 1;
  ax = [ax[0] / len, ax[1] / len, ax[2] / len];
  const ref = Math.abs(ax[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let u = [ref[1] * ax[2] - ref[2] * ax[1], ref[2] * ax[0] - ref[0] * ax[2], ref[0] * ax[1] - ref[1] * ax[0]];
  const ul = Math.hypot(u[0], u[1], u[2]) || 1;
  u = [u[0] / ul, u[1] / ul, u[2] / ul];
  const w = [ax[1] * u[2] - ax[2] * u[1], ax[2] * u[0] - ax[0] * u[2], ax[0] * u[1] - ax[1] * u[0]];
  const c = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2];
  mb.box(c, u, w, ax, thick / 2, thick / 2, len / 2, color, emissive);
}

function frames(edge) {
  const out = [];
  for (let i = 0; i < edge.n; i++) {
    const f = edgeFrame(edge, edge.cum[i], {});
    f.s = edge.cum[i];
    out.push(f);
  }
  return out;
}

// ── track: ballast, rails, contact wire ──────────────────────────────────────
function buildTrack(network) {
  const mb = new MeshBuilder();
  const chunks = [];
  const CH = 48;
  for (const e of network.edgeList) {
    const fr = frames(e);
    for (let c0 = 0; c0 < fr.length - 1; c0 += CH) {
      const c1 = Math.min(fr.length - 1, c0 + CH);
      const seg = fr.slice(c0, c1 + 1);
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      for (const f of seg) {
        x0 = Math.min(x0, f.x - 6);
        x1 = Math.max(x1, f.x + 6);
        y0 = Math.min(y0, f.y - 2);
        y1 = Math.max(y1, f.y + 8);
        z0 = Math.min(z0, f.z - 6);
        z1 = Math.max(z1, f.z + 6);
      }
      const ballastStart = mb.idx.length;
      const uv = (a, b) => seg.map((f) => [f.s, a, f.s, b]);
      const up = seg.map((f) => [f.ux, f.uy, f.uz]);
      const mid = seg[seg.length >> 1];
      strip(mb, seg.map((f) => [P(f, -2.7, -1.0), P(f, -1.75, -0.2)]), COL.ballast, [-mid.rx, 0.6, -mid.rz], 0, uv(-2.7, -1.75));
      strip(mb, seg.map((f) => [P(f, -1.75, -0.2), P(f, 1.75, -0.2)]), COL.ballast, [mid.ux, mid.uy, mid.uz], 0, uv(-1.75, 1.75), up);
      strip(mb, seg.map((f) => [P(f, 1.75, -0.2), P(f, 2.7, -1.0)]), COL.ballast, [mid.rx, 0.6, mid.rz], 0, uv(1.75, 2.7));
      const ballastCount = mb.idx.length - ballastStart;
      const railStart = mb.idx.length;
      for (const side of [-1, 1]) {
        const c = side * 0.7175;
        strip(mb, seg.map((f) => [P(f, c - 0.036, 0), P(f, c + 0.036, 0)]), COL.rail, [mid.ux, mid.uy, mid.uz], 0.5, null, up);
        strip(mb, seg.map((f) => [P(f, c - 0.036, -0.17), P(f, c - 0.036, 0)]), COL.rail, [-mid.rx, 0, -mid.rz], 0.5);
        strip(mb, seg.map((f) => [P(f, c + 0.036, -0.17), P(f, c + 0.036, 0)]), COL.rail, [mid.rx, 0, mid.rz], 0.5);
      }
      if (e.electrified) {
        const wire = seg.map((f, k) => {
          const tun = e.tunnel[c0 + k];
          return tun ? null : [P(f, 0, 5.27), P(f, 0, 5.34)];
        });
        // split the strip where the tunnel flag changes
        let run = [];
        const flush = () => {
          if (run.length > 1) {
            strip(mb, run, COL.wire, [mid.rx, 0, mid.rz]);
            strip(mb, run, COL.wire, [-mid.rx, 0, -mid.rz]);
          }
          run = [];
        };
        for (const w of wire) {
          if (!w) flush();
          else run.push(w);
        }
        flush();
      }
      const railCount = mb.idx.length - railStart;
      let tun = 0;
      for (let k = c0; k <= c1; k++) if (e.tunnel[k]) tun++;
      chunks.push({ ballastStart, ballastCount, railStart, railCount, b: [x0, y0, z0, x1, y1, z1], cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, tunnel: tun / (c1 - c0 + 1) });
    }
  }
  return { data: mb.toData(), chunks, vertices: mb.n, triangles: mb.triangleCount };
}

// ── structures ───────────────────────────────────────────────────────────────
function classify(e, terrain) {
  const kinds = new Uint8Array(e.n); // 0 ground, 1 viaduct, 2 bridge, 3 tunnel
  const gaps = new Float32Array(e.n);
  const bridge = e.meta.bridgeS !== undefined ? [e.meta.bridgeS, e.meta.bridgeS + (e.meta.bridgeLen ?? 600)] : null;
  for (let i = 0; i < e.n; i++) {
    const gap = e.y[i] - 1 - terrain.height(e.x[i], e.z[i]);
    gaps[i] = gap;
    if (e.tunnel[i]) kinds[i] = 3;
    else if (bridge && e.cum[i] >= bridge[0] && e.cum[i] <= bridge[1]) kinds[i] = 2;
    else if (gap > 0.7) kinds[i] = 1; // embankments are graded into the terrain; anything higher is a viaduct
  }
  return { kinds, gaps };
}

function runs(kinds, value) {
  const out = [];
  let start = -1;
  for (let i = 0; i <= kinds.length; i++) {
    const on = i < kinds.length && kinds[i] === value;
    if (on && start < 0) start = i;
    if (!on && start >= 0) {
      out.push([start, i - 1]);
      start = -1;
    }
  }
  return out;
}

function buildStructures(network, terrain) {
  const cells = new Map();
  const cell = (x, z) => {
    const key = `${Math.floor(x / 1000)}:${Math.floor(z / 1000)}`;
    let c = cells.get(key);
    if (!c) cells.set(key, (c = new MeshBuilder()));
    return c;
  };
  const portals = [];
  let viaducts = 0;
  let piers = 0;
  let tunnelMetres = 0;
  for (const e of network.edgeList) {
    const fr = frames(e);
    const { kinds, gaps } = classify(e, terrain);
    const alpine = e.biome[0] === 3;
    // ── viaducts ──
    for (const [a, b] of runs(kinds, 1)) {
      if (b - a < 2) continue;
      viaducts += fr[b].s - fr[a].s;
      const seg = fr.slice(a, b + 1);
      const col = alpine ? COL.stone : COL.concrete;
      const mid = seg[seg.length >> 1];
      const R = [mid.rx, 0, mid.rz];
      const L = [-mid.rx, 0, -mid.rz];
      const D = [0, -1, 0];
      const U = [0, 1, 0];
      strip(cell(mid.x, mid.z), seg.map((f) => [P(f, -3.3, -0.98), P(f, -2.4, -2.5)]), col, L);
      strip(cell(mid.x, mid.z), seg.map((f) => [P(f, -2.4, -2.5), P(f, 2.4, -2.5)]), col, D);
      strip(cell(mid.x, mid.z), seg.map((f) => [P(f, 2.4, -2.5), P(f, 3.3, -0.98)]), col, R);
      for (const s of [-1, 1]) {
        strip(cell(mid.x, mid.z), seg.map((f) => [P(f, s * 2.95, -0.98), P(f, s * 2.95, 0.55)]), col, [-s * R[0], 0, -s * R[2]]);
        strip(cell(mid.x, mid.z), seg.map((f) => [P(f, s * 2.95, 0.55), P(f, s * 3.25, 0.55)]), col, U);
        strip(cell(mid.x, mid.z), seg.map((f) => [P(f, s * 3.25, 0.55), P(f, s * 3.25, -0.98)]), col, [s * R[0], 0, s * R[2]]);
      }
      // piers every 40 m down to the natural ground
      let next = fr[a].s + 20;
      for (let i = a; i <= b; i++) {
        if (fr[i].s >= next) {
          next += 40;
          const f = fr[i];
          const top = P(f, 0, -2.4);
          const ground = terrain.height(f.x, f.z) - 1;
          if (top[1] - ground > 2) {
            const hl = Math.hypot(f.tx, f.tz) || 1;
            const c = cell(f.x, f.z);
            c.box([top[0], (top[1] + ground) / 2, top[2]], [-f.rx, 0, -f.rz], [0, 1, 0], [f.tx / hl, 0, f.tz / hl], 1.7, (top[1] - ground) / 2, 1.2, col);
            piers++;
          }
        }
      }
    }
    // ── gorge truss bridge ──
    for (const [a, b] of runs(kinds, 2)) {
      const seg = fr.slice(a, b + 1).filter((_, i) => i % 2 === 0 || i === b - a);
      const mid = seg[seg.length >> 1];
      const c = cell(mid.x, mid.z);
      const R = [mid.rx, 0, mid.rz];
      const L = [-mid.rx, 0, -mid.rz];
      const D = [0, -1, 0];
      const U = [0, 1, 0];
      strip(c, seg.map((f) => [P(f, -3.4, -0.98), P(f, -2.6, -2.6)]), COL.steel, L);
      strip(c, seg.map((f) => [P(f, -2.6, -2.6), P(f, 2.6, -2.6)]), COL.steel, D);
      strip(c, seg.map((f) => [P(f, 2.6, -2.6), P(f, 3.4, -0.98)]), COL.steel, R);
      const panel = 10;
      for (const s of [-1, 1]) {
        const lat = s * 3.3;
        const s0 = seg[0].s;
        const s1 = seg[seg.length - 1].s;
        for (let sp = s0; sp < s1 - 0.1; sp += panel) {
          const fa = edgeFrame(e, sp, G);
          const fb = edgeFrame(e, Math.min(s1, sp + panel), F);
          const ba = P(fa, lat, -1.2);
          const bb = P(fb, lat, -1.2);
          const ta = P(fa, lat, 7.4);
          const tb = P(fb, lat, 7.4);
          beam(c, ba, bb, 0.45, COL.steel);
          beam(c, ta, tb, 0.45, COL.steel);
          beam(c, ba, ta, 0.32, COL.steel);
          beam(c, ba, tb, 0.26, COL.steel);
          if (sp + panel * 2 > s1) beam(c, tb, bb, 0.32, COL.steel);
        }
        // top lateral bracing
        for (let sp = s0; sp < s1 - 0.1; sp += panel * 2) {
          const fa = edgeFrame(e, sp, G);
          const fb = edgeFrame(e, Math.min(s1, sp + panel * 2), F);
          beam(c, P(fa, lat, 7.4), P(fb, -lat, 7.4), 0.24, COL.steel);
        }
      }
      for (let sp = seg[0].s + 30; sp < seg[seg.length - 1].s; sp += 60) {
        const f = edgeFrame(e, sp, G);
        const top = P(f, 0, -2.6);
        const ground = terrain.height(f.x, f.z) - 1;
        const hl = Math.hypot(f.tx, f.tz) || 1;
        c.box([top[0], (top[1] + ground) / 2, top[2]], [-f.rx, 0, -f.rz], [0, 1, 0], [f.tx / hl, 0, f.tz / hl], 2.2, (top[1] - ground) / 2, 1.6, COL.concrete);
        piers++;
      }
    }
    // ── tunnels ──
    for (const [a, b] of runs(kinds, 3)) {
      const sA = fr[a].s - 2.5;
      const sB = fr[b].s + 2.5;
      tunnelMetres += sB - sA;
      const pts = [];
      for (let sp = sA; sp < sB; sp += 10) pts.push(edgeFrame(e, sp, {}));
      pts.push(edgeFrame(e, sB, {}));
      const arch = [];
      for (let k = 0; k <= 8; k++) arch.push((-25 + k * 28.75) * (Math.PI / 180));
      const mid = pts[pts.length >> 1];
      const c = cell(mid.x, mid.z);
      for (let k = 0; k < 8; k++) {
        const p = arch[k];
        const q = arch[k + 1];
        const pm = (p + q) / 2;
        const inward = [-(Math.cos(pm) * mid.rx + Math.sin(pm) * mid.ux), -(Math.sin(pm) * mid.uy), -(Math.cos(pm) * mid.rz + Math.sin(pm) * mid.uz)];
        strip(c, pts.map((f) => [P(f, Math.cos(p) * 4.9, 2.3 + Math.sin(p) * 4.9), P(f, Math.cos(q) * 4.9, 2.3 + Math.sin(q) * 4.9)]), COL.tunnel, inward, 0.7);
      }
      // light strips
      for (let sp = sA + 12; sp < sB - 8; sp += 24) {
        const fa = edgeFrame(e, sp, G);
        const fb = edgeFrame(e, sp + 5, F);
        for (const s of [-1, 1]) {
          const a0 = P(fa, s * 4.45, 3.3);
          const a1 = P(fb, s * 4.45, 3.3);
          const b0 = P(fa, s * 4.3, 3.75);
          const b1 = P(fb, s * 4.3, 3.75);
          strip(c, [[a0, b0], [a1, b1]], COL.light, [-s * mid.rx, -0.5, -s * mid.rz], 0.45);
        }
      }
      // portals
      for (const [sp, dir] of [
        [sA, -1],
        [sB, 1],
      ]) {
        const f = edgeFrame(e, sp, {});
        const hl = Math.hypot(f.tx, f.tz) || 1;
        const fw = [f.tx / hl, 0, f.tz / hl];
        const pc = cell(f.x, f.z);
        const out = [fw[0] * dir, 0, fw[2] * dir];
        const inner = arch.map((a) => P(f, Math.cos(a) * 4.9, 2.3 + Math.sin(a) * 4.9));
        const outer = arch.map((a) => {
          const cs = Math.cos(a);
          const sn = Math.sin(a);
          const k = Math.min(11 / Math.max(Math.abs(cs), 1e-3), sn > 0 ? 11.5 / Math.max(sn, 1e-3) : 1e9);
          const kk = Math.min(k, sn < 0 ? 4.2 / Math.max(-sn, 1e-3) : 1e9);
          return P(f, cs * kk, 2.3 + sn * kk);
        });
        for (let k = 0; k < 8; k++) strip(pc, [[inner[k], outer[k]], [inner[k + 1], outer[k + 1]]], COL.concrete, out);
        // hood
        const hz = 2.6;
        for (let k = 0; k < 8; k++) {
          const a = inner[k];
          const b = inner[k + 1];
          const a2 = [a[0] + out[0] * hz, a[1], a[2] + out[2] * hz];
          const b2 = [b[0] + out[0] * hz, b[1], b[2] + out[2] * hz];
          const pm = (arch[k] + arch[k + 1]) / 2;
          const radial = [Math.cos(pm) * f.rx + Math.sin(pm) * f.ux, Math.sin(pm) * f.uy, Math.cos(pm) * f.rz + Math.sin(pm) * f.uz];
          strip(pc, [[a, b], [a2, b2]], COL.concrete, radial);
        }
        portals.push({ x: f.x, y: f.y, z: f.z, edge: e.id, s: sp, dir });
      }
    }
    void gaps;
  }

  // ── trackside fencing on desert and branch lines ──
  for (const e of network.edgeList) {
    if (e.kind !== 'branch' && e.biome[2] < 0.5) continue; // desert biome or branch lines
    const fr = frames(e);
    let next = 25;
    for (let i = 0; i < fr.length; i++) {
      if (fr[i].s < next) continue;
      next += 25;
      const f = fr[i];
      const hl = Math.hypot(f.tx, f.tz) || 1;
      const lat = -5.6;
      const fx = f.x + f.rx * lat;
      const fy = f.y - 0.7;
      const fz = f.z + f.rz * lat;
      // post
      cell(fx, fz).box([fx, fy + 0.55, fz], [-f.rx, 0, -f.rz], [0, 1, 0], [f.tx / hl, 0, f.tz / hl], 0.035, 1.1, 0.035, [70, 66, 62]);
      // wire runs to the next post
      if (i + 1 < fr.length) {
        const g = fr[i + 1];
        const gh = Math.hypot(g.tx, g.tz) || 1;
        const gx = g.x + g.rx * lat;
        const gy = g.y - 0.7;
        const gz = g.z + g.rz * lat;
        cell(fx, fz).box([(fx + gx) / 2, fy + 0.45, (fz + gz) / 2], [-f.rx, 0, -f.rz], [0, 1, 0], [f.tx / hl, 0, f.tz / hl], 0.012, 0.05, Math.hypot(gx - fx, gz - fz) / 2, [130, 124, 118]);
      }
    }
  }

  // ── mile markers along main and branch lines ──
  for (const e of network.edgeList) {
    if (e.kind !== 'main' && e.kind !== 'branch') continue;
    const nMarkers = Math.floor(e.length / 1000);
    for (let m = 1; m <= nMarkers; m++) {
      const s = m * 1000;
      if (s < 100 || s > e.length - 100) continue;
      const f = edgeFrame(e, s, {});
      const hl = Math.hypot(f.tx, f.tz) || 1;
      const lat = -4.2; // outside the rails
      const mx = f.x + f.rx * lat;
      const my = f.y - 0.9;
      const mz = f.z + f.rz * lat;
      // post
      cell(mx, mz).box([mx, my + 0.6, mz], [-f.rx, 0, -f.rz], [0, 1, 0], [f.tx / hl, 0, f.tz / hl], 0.05, 1.2, 0.05, COL.steel);
      // number plate (flat, facing the track)
      cell(mx, mz).box([mx - f.tx / hl * 0.3, my + 1.25, mz - f.tz / hl * 0.3], [-f.rx, 0, -f.rz], [0, 1, 0], [f.tx / hl, 0, f.tz / hl], 0.2, 0.14, 0.02, COL.white);
      cell(mx, mz).box([mx + f.tx / hl * 0.3, my + 1.25, mz + f.tz / hl * 0.3], [-f.rx, 0, -f.rz], [0, 1, 0], [f.tx / hl, 0, f.tz / hl], 0.2, 0.14, 0.02, COL.white);
    }
  }

  return { cells, portals, stats: { viaducts, piers, tunnelMetres, mileMarkers: Math.floor(network.mainline.length / 1000) } };
}

// ── stations ─────────────────────────────────────────────────────────────────
function buildStations(network, terrain) {
  const cells = new Map();
  const cell = (x, z) => {
    const key = `${Math.floor(x / 1000)}:${Math.floor(z / 1000)}`;
    let c = cells.get(key);
    if (!c) cells.set(key, (c = new MeshBuilder()));
    return c;
  };
  const signs = new MeshBuilder();
  const boards = [];
  const platforms = [];
  for (const st of network.stations) {
    const e = network.edges[st.edge];
    const sA = st.s0;
    const sB = st.s0 + st.length;
    const hall = st.id === 'harbor';
    for (const pf of st.platforms) {
      const frames = [];
      for (let s = sA; s <= sB + 0.01; s += (sB - sA) / Math.ceil((sB - sA) / 10)) frames.push(edgeFrame(e, s, {}));
      const mid = frames[frames.length >> 1];
      const c = cell(mid.x, mid.z);
      const top = 1.15;
      const lat0 = pf.lat0;
      const lat1 = pf.lat1;
      const U = [0, 1, 0];
      const L = [-mid.rx, 0, -mid.rz];
      const R = [mid.rx, 0, mid.rz];
      strip(c, frames.map((f) => [P(f, lat0, top), P(f, lat1, top)]), COL.platform, U);
      strip(c, frames.map((f) => [P(f, lat0, -1.0), P(f, lat0, top)]), COL.concrete, L);
      strip(c, frames.map((f) => [P(f, lat1, -1.0), P(f, lat1, top)]), COL.concrete, R);
      for (const [ff, out] of [
        [frames[0], [-mid.tx, 0, -mid.tz]],
        [frames[frames.length - 1], [mid.tx, 0, mid.tz]],
      ]) {
        strip(c, [[P(ff, lat0, -1.0), P(ff, lat0, top)], [P(ff, lat1, -1.0), P(ff, lat1, top)]], COL.concrete, out);
      }
      // elevated stations: carry the platform down to the ground on its outer edge(s)
      const outs = pf.lat0 < 0 && pf.lat1 > 0 ? [pf.lat0, pf.lat1] : [Math.abs(pf.lat0) > Math.abs(pf.lat1) ? pf.lat0 : pf.lat1];
      for (const lat of outs) {
        const sg = Math.sign(lat) || 1;
        const pairs = frames.map((f) => {
          const top = P(f, lat, -1.0);
          return [top, [top[0], Math.min(top[1] - 0.05, terrain.height(top[0], top[2]) - 0.6), top[2]]];
        });
        if (pairs.some(([a, b]) => a[1] - b[1] > 1.2)) strip(c, pairs, COL.concrete, [sg * mid.rx, 0, sg * mid.rz]);
      }
      // tactile safety line on both platform edges
      for (const lat of [lat0 + 0.45, lat1 - 0.45]) strip(c, frames.map((f) => [P(f, lat - 0.15, top + 0.012), P(f, lat + 0.15, top + 0.012)]), COL.yellow, U);
      // canopy + columns
      const roofH = hall ? 9.2 : 4.7;
      const cr = 0.7;
      const cA = sA + (sB - sA) * 0.08;
      const cB = sB - (sB - sA) * 0.08;
      const cf = [];
      for (let s = cA; s <= cB + 0.01; s += (cB - cA) / Math.ceil((cB - cA) / 10)) cf.push(edgeFrame(e, s, {}));
      const cm = cf[cf.length >> 1];
      const cc = cell(cm.x, cm.z);
      strip(cc, cf.map((f) => [P(f, lat0 - cr, roofH), P(f, lat1 + cr, roofH)]), COL.roof, U);
      strip(cc, cf.map((f) => [P(f, lat0 - cr, roofH - 0.35), P(f, lat1 + cr, roofH - 0.35)]), COL.dark, [0, -1, 0]);
      strip(cc, cf.map((f) => [P(f, lat0 - cr, roofH - 0.35), P(f, lat0 - cr, roofH)]), COL.roof, L);
      strip(cc, cf.map((f) => [P(f, lat1 + cr, roofH - 0.35), P(f, lat1 + cr, roofH)]), COL.roof, R);
      const lc = (lat0 + lat1) / 2;
      strip(cc, cf.map((f) => [P(f, lc - 0.18, roofH - 0.36), P(f, lc + 0.18, roofH - 0.36)]), COL.light, [0, -1, 0], 0.45);
      for (let s = cA + 6; s < cB; s += hall ? 22 : 14) {
        const f = edgeFrame(e, s, G);
        const hl = Math.hypot(f.tx, f.tz) || 1;
        const base = P(f, lc, top);
        const h = roofH - 0.35 - top;
        const cols = hall ? [lat0 + 0.6, lat1 - 0.6] : [lc];
        for (const lat of cols) {
          const b = P(f, lat, top);
          cc.box([b[0], b[1] + h / 2, b[2]], [-f.rx, 0, -f.rz], [0, 1, 0], [f.tx / hl, 0, f.tz / hl], 0.16, h / 2, 0.16, COL.dark);
        }
        void base;
      }
      // benches along the platform
      for (let s = sA + 12; s < sB - 12; s += 24) {
        const f = edgeFrame(e, s, {});
        const lat = (lat0 + lat1) / 2;
        const hl = Math.hypot(f.tx, f.tz) || 1;
        const fw = [f.tx / hl, 0, f.tz / hl];
        const lw = [-mid.rx, 0, -mid.rz];
        const bx = f.x + f.rx * lat;
        const by = top;
        const bz = f.z + f.rz * lat;
        // bench seat
        c.box([bx + lw[0] * 0.62, by + 0.5, bz + lw[2] * 0.62], fw, [0, 1, 0], lw, 1.4, 0.14, 0.42, [110, 80, 60]);
        // bench backrest
        c.box([bx + lw[0] * 0.62, by + 1.2, bz + lw[2] * 0.62], fw, [0, 1, 0], lw, 1.4, 0.8, 0.06, [110, 80, 60]);
        // bench legs
        for (const off of [-0.6, 0.6]) {
          c.box([bx + lw[0] * (off + 0.3), by + 0.25, bz + lw[2] * (off + 0.3)], fw, [0, 1, 0], lw, 0.06, 0.45, 0.06, [80, 60, 45]);
          c.box([bx + lw[0] * (off + 0.3), by + 0.25, bz + lw[2] * (off - 0.3)], fw, [0, 1, 0], lw, 0.06, 0.45, 0.06, [80, 60, 45]);
        }
      }
      // waiting shelters at intervals along the platform (smaller than the main canopy)
      for (let s = sA + 18; s < sB - 18; s += 48) {
        const f = edgeFrame(e, s, {});
        const lat = lc;
        const hl = Math.hypot(f.tx, f.tz) || 1;
        const fw = [f.tx / hl, 0, f.tz / hl];
        const lw = [-mid.rx, 0, -mid.rz];
        const sx = f.x + f.rx * lat;
        const sy = top;
        const sz = f.z + f.rz * lat;
        const shedW = 4.6;
        const shedD = 2.6;
        const shedH = 3.1;
        // shelter roof
        c.box([sx, sy + shedH - 0.14, sz], fw, [0, 1, 0], lw, shedW / 2 + 0.18, 0.14, shedD / 2 + 0.18, [140, 134, 124]);
        // shelter back wall
        c.box([sx - lw[0] * (shedW / 2 - 0.1), sy + shedH / 2, sz - lw[2] * (shedW / 2 - 0.1)], fw, [0, 1, 0], lw, 0.1, shedH / 2 - 0.1, shedD / 2, [130, 124, 114]);
        // shelter posts (four corners)
        for (const sw of [-1, 1]) {
          for (const sd of [-1, 1]) {
            c.box([sx + lw[0] * sw * (shedW / 2 - 0.06), sy + shedH / 2 - 0.25, sz + lw[2] * sw * (shedD / 2 - 0.06)], fw, [0, 1, 0], lw, 0.1, shedH - 0.5, 0.1, [90, 86, 78]);
          }
        }
        // shelter bench under roof
        c.box([sx + lw[0] * 0.6, sy + 0.5, sz + lw[2] * 0.6], fw, [0, 1, 0], lw, 1.2, 0.14, 0.38, [100, 72, 52]);
        c.box([sx + lw[0] * 0.6, sy + 1.1, sz + lw[2] * 0.6], fw, [0, 1, 0], lw, 1.2, 0.62, 0.06, [100, 72, 52]);
      }
      // trash bins on the platform
      for (let s = sA + 30; s < sB - 30; s += 60) {
        const f = edgeFrame(e, s, {});
        const lat = lat1 - 1.6;
        const hl = Math.hypot(f.tx, f.tz) || 1;
        const fw = [f.tx / hl, 0, f.tz / hl];
        const lw = [-mid.rx, 0, -mid.rz];
        const tx = f.x + f.rx * lat;
        const ty = top;
        const tz = f.z + f.rz * lat;
        // bin body
        c.box([tx + lw[0] * 0.1, ty + 0.5, tz + lw[2] * 0.1], fw, [0, 1, 0], lw, 0.12, 0.85, 0.12, [60, 58, 54]);
        // bin rim
        c.box([tx + lw[0] * 0.1, ty + 0.95, tz + lw[2] * 0.1], fw, [0, 1, 0], lw, 0.14, 0.08, 0.14, [100, 98, 94]);
      }
      // name boards
      for (let k = 0; k < 3; k++) {
        const s = cA + ((cB - cA) * (k + 0.5)) / 3;
        const f = edgeFrame(e, s, {});
        const hl = Math.hypot(f.tx, f.tz) || 1;
        const fw = [f.tx / hl, 0, f.tz / hl];
        const y0 = top + 2.5;
        const y1 = top + 3.8;
        const hw = 3.4;
        const c0 = P(f, lc, 0);
        const a = [c0[0] - fw[0] * hw, y0 + f.y, c0[2] - fw[2] * hw];
        const b = [c0[0] + fw[0] * hw, y0 + f.y, c0[2] + fw[2] * hw];
        const c2 = [b[0], y1 + f.y, b[2]];
        const d = [a[0], y1 + f.y, a[2]];
        const [u0, v0, u1, v1] = signCell(network, st);
        signs.face(a, b, c2, d, COL.white, 0, [u0, v1, u1, v1, u1, v0, u0, v0]);
        signs.face(b, a, d, c2, COL.white, 0, [u0, v1, u1, v1, u1, v0, u0, v0]);
        boards.push({ x: c0[0], z: c0[2], station: st.id });
      }
      platforms.push({ station: st.id, lat0, lat1, walk: pf.walk, sA, sB, edge: st.edge, y: mid.y });
    }
    // station building behind the walkable platform
    const walk = st.platforms.find((p) => p.walk) ?? st.platforms[0];
    const outer = walk.lat0 < 0 ? walk.lat0 - 9 : walk.lat1 + 9;
    const f = edgeFrame(e, (sA + sB) / 2, {});
    const hl = Math.hypot(f.tx, f.tz) || 1;
    const c = cell(f.x, f.z);
    const len = Math.min(70, st.length * 0.3);
    const depth = 12;
    const height = hall ? 22 : 11;
    const b0 = P(f, outer, -1);
    const ground = Math.min(b0[1], terrain.height(b0[0], b0[2]) - 1);
    c.box([b0[0], (ground + b0[1] + height) / 2, b0[2]], [-f.rx, 0, -f.rz], [0, 1, 0], [f.tx / hl, 0, f.tz / hl], depth / 2, (b0[1] + height - ground) / 2, len / 2, COL.building);
    // glowing window band + roof
    const inner = walk.lat0 < 0 ? outer + depth / 2 + 0.06 : outer - depth / 2 - 0.06;
    const wb = P(f, inner, 2.2);
    c.box([wb[0], wb[1] + 3.4, wb[2]], [-f.rx, 0, -f.rz], [0, 1, 0], [f.tx / hl, 0, f.tz / hl], 0.05, 1.7, len * 0.46, [255, 214, 150], 0.32);
    c.box([b0[0], b0[1] + height + 0.3, b0[2]], [-f.rx, 0, -f.rz], [0, 1, 0], [f.tx / hl, 0, f.tz / hl], depth / 2 + 1.2, 0.3, len / 2 + 1.2, COL.roof);
    if (hall) {
      // clock tower
      const tb = P(f, outer - (walk.lat0 < 0 ? 6 : -6), -1);
      c.box([tb[0], (ground + tb[1] + 52) / 2, tb[2]], [-f.rx, 0, -f.rz], [0, 1, 0], [f.tx / hl, 0, f.tz / hl], 3, (tb[1] + 52 - ground) / 2, 3, COL.building);
      c.box([tb[0], tb[1] + 49, tb[2]], [-f.rx, 0, -f.rz], [0, 1, 0], [f.tx / hl, 0, f.tz / hl], 3.3, 2.2, 3.3, [120, 240, 255], 0.4);
    }
  }
  return { cells, signs, boards, platforms };
}

// ── instanced scenery ────────────────────────────────────────────────────────
function unitBox(baseY = 0.5, emissive = 0) {
  const mb = new MeshBuilder();
  mb.box([0, baseY, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], 0.5, 0.5, 0.5, [255, 255, 255], emissive);
  return mb.toData();
}

function unitCone() {
  const mb = new MeshBuilder();
  const seg = 6;
  const tip = mb.vert(0, 1, 0, 0, 1, 0, 255, 255, 255, 0);
  const ring = [];
  for (let i = 0; i < seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    ring.push(mb.vert(Math.cos(a), 0.12, Math.sin(a), Math.cos(a) * 0.8, 0.6, Math.sin(a) * 0.8, 255, 255, 255, 0));
  }
  for (let i = 0; i < seg; i++) mb.tri(tip, ring[(i + 1) % seg], ring[i]);
  const c0 = mb.vert(0, 0.12, 0, 0, -1, 0, 200, 200, 200, 0);
  const r2 = [];
  for (let i = 0; i < seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    r2.push(mb.vert(Math.cos(a), 0.12, Math.sin(a), 0, -1, 0, 200, 200, 200, 0));
  }
  for (let i = 0; i < seg; i++) mb.tri(c0, r2[i], r2[(i + 1) % seg]);
  return mb.toData();
}

function inst(mb, x, y, z, yaw, sx, sy, sz, r, g, b, seed) {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  mb.push(c * sx, 0, -s * sx, 0, 0, sy, 0, 0, s * sz, 0, c * sz, 0, x, y, z, 1, r, g, b, seed);
}

function hash(n) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

function buildCatenary(network) {
  const mb = [];
  for (const e of network.edgeList) {
    if (!e.electrified) continue;
    const bridge = e.meta.bridgeS !== undefined ? [e.meta.bridgeS - 30, e.meta.bridgeS + (e.meta.bridgeLen ?? 600) + 30] : null;
    for (let s = 20; s < e.length - 10; s += 55) {
      if (e.tunnel[indexOf(e, s)]) continue;
      if (bridge && s > bridge[0] && s < bridge[1]) continue;
      const f = edgeFrame(e, s, {});
      const yaw = Math.atan2(f.tx, f.tz);
      const pole = P(f, -3.35, -1.0);
      inst(mb, pole[0], pole[1], pole[2], yaw, 0.24, 8.3, 0.24, 0.32, 0.34, 0.36, 0);
      const arm = P(f, -1.65, 6.38);
      inst(mb, arm[0], arm[1], arm[2], yaw, 1.8, 0.14, 0.14, 0.36, 0.38, 0.4, 0);
      const drop = P(f, -0.15, 5.34);
      inst(mb, drop[0], drop[1], drop[2], yaw, 0.08, 1.1, 0.08, 0.36, 0.38, 0.4, 0);
    }
  }
  return new Float32Array(mb);
}
function indexOf(e, s) {
  let lo = 0;
  let hi = e.n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (e.cum[mid] <= s) lo = mid;
    else hi = mid;
  }
  return lo;
}

function buildCity(network, terrain) {
  const mb = [];
  const q = {};
  const CELL = 112;
  let n = 0;
  for (let gz = 4250; gz <= 8650; gz += CELL) {
    for (let gx = -4400; gx <= 4400; gx += CELL) {
      const k = n++;
      const jx = (hash(k * 1.7) - 0.5) * CELL * 0.5;
      const jz = (hash(k * 2.9 + 5) - 0.5) * CELL * 0.5;
      const x = gx + jx;
      const z = gz + jz;
      const w = terrain.biomeWeights(x, z, [0, 0, 0, 0]);
      if (w[0] < 0.62) continue;
      if (fbm(x / 620, z / 620, 3) < -0.2) continue; // parks and plazas
      const h = terrain.baseHeight(x, z);
      if (h < 1.6 || h > 34) continue;
      const core = Math.exp(-((x - 0) ** 2 + (z - 6300) ** 2) / (950 * 950));
      const rnd = hash(k * 7.3 + 1);
      let height = 16 + 46 * hash(k * 3.1) + 230 * core * core * (0.35 + 0.65 * rnd);
      if (hash(k * 5.7) > 0.93) height *= 1.5;
      // towers keep their distance: the taller the block, the further it stands from the line and the stations
      terrain.trackQuery(x, z, q);
      if (q.hit && q.d < Math.max(62, height * 1.1)) continue;
      let nearStation = false;
      for (const st of network.stations) {
        const smp = edgeFrame(network.edges[st.edge], st.s, G);
        if (Math.hypot(smp.x - x, smp.z - z) < 190 + height * 1.6) nearStation = true;
      }
      if (nearStation) continue;
      const fw = 30 + 34 * hash(k * 4.3);
      const fd = 30 + 34 * hash(k * 6.1);
      const tone = 0.5 + 0.5 * hash(k * 8.9);
      const r = 0.42 + 0.22 * tone;
      const g = 0.46 + 0.2 * tone;
      const b = 0.54 + 0.22 * (1 - tone);
      inst(mb, x, h - 1, z, hash(k * 9.7) * 0.5 - 0.25, fw, height, fd, r, g, b, hash(k * 11.3));
      if (height > 120) inst(mb, x, h - 1 + height, z, 0, 1.4, 16, 1.4, 0.5, 0.5, 0.55, 0);
    }
  }
  return new Float32Array(mb);
}

function buildTrees(network, terrain) {
  const mb = [];
  const nrm = {};
  let k = 0;
  for (const e of network.edgeList) {
    if (e.kind === 'yard') continue;
    for (let s = 10; s < e.length; s += 34) {
      const f = edgeFrame(e, s, {});
      for (const side of [-1, 1]) {
        for (let j = 0; j < 2; j++) {
          k++;
          const lat = side * (38 + 380 * hash(k * 1.31 + j));
          const along = (hash(k * 2.17) - 0.5) * 30;
          const hl = Math.hypot(f.tx, f.tz) || 1;
          const x = f.x + f.rx * lat + (f.tx / hl) * along;
          const z = f.z + f.rz * lat + (f.tz / hl) * along;
          const w = terrain.biomeWeights(x, z, [0, 0, 0, 0]);
          const dens = w[3] * 0.85 + w[1] * 0.32 + w[0] * 0.22 + w[2] * 0.07;
          if (hash(k * 3.71) > dens) continue;
          const h = terrain.height(x, z);
          if (h < 2.2 || h > 236) continue;
          terrain.normal(x, z, nrm, 3);
          if (nrm.y < 0.78) continue;
          const q = terrain.trackQuery(x, z, {});
          if (q.hit && q.d < 26) continue;
          const big = 0.7 + 0.9 * hash(k * 5.3);
          const r = 3.2 * big;
          const ht = 10.5 * big;
          const snow = Math.min(1, Math.max(0, (h - 150) / 60));
          const v = 0.75 + 0.5 * hash(k * 7.9);
          const gr = (0.07 + 0.1 * w[2]) * v;
          const gg = (0.2 + 0.05 * w[1]) * v;
          const gb = (0.09 + 0.1 * w[2]) * v;
          inst(mb, x, h - 1.6, z, hash(k * 9.1) * 6.28, r, ht, r, gr + (0.86 - gr) * snow, gg + (0.9 - gg) * snow, gb + (0.95 - gb) * snow, hash(k * 4.7));
        }
      }
    }
  }
  return new Float32Array(mb);
}

function buildSignals(network) {
  const masts = [];
  const boards = [];
  const heads = [];
  const ids = [];
  for (const sig of network.signals) {
    const e = network.edges[sig.edge];
    const f = edgeFrame(e, sig.s, {});
    const yaw = Math.atan2(f.tx, f.tz);
    const base = P(f, -3.3, -1.0);
    inst(masts, base[0], base[1], base[2], yaw, 0.18, 4.2, 0.18, 0.2, 0.21, 0.23, 0);
    const head = P(f, -3.3, 3.6);
    inst(boards, head[0], head[1], head[2], yaw, 0.56, 1.3, 0.2, 0.05, 0.055, 0.06, 0);
    // lamp slot 0 (top = red); the renderer moves it down for yellow / green
    const lamp = [head[0] - f.tx * 0.1, head[1] + 0.4, head[2] - f.tz * 0.1];
    inst(heads, lamp[0], lamp[1], lamp[2], yaw, 0.27, 0.27, 0.2, 1, 0.12, 0.08, 0);
    ids.push(sig.id);
  }
  return { masts: new Float32Array(masts), boards: new Float32Array(boards), heads: new Float32Array(heads), ids };
}

// ── biome scenery props & wildlife ───────────────────────────────────────

const WILDLIFE = {
  gull:   { kind: 'bird', color: [0.84, 0.88, 0.92], size: [0.55, 0.28, 0.55] },
  heron:  { kind: 'bird', color: [0.60, 0.64, 0.68], size: [0.85, 0.42, 0.85] },
  camel:  { kind: 'quad', color: [0.86, 0.74, 0.60], size: [1.05, 1.05, 2.2] },
  scorpion: { kind: 'quad', color: [0.52, 0.46, 0.40], size: [0.5, 0.24, 0.85] },
  ibex:   { kind: 'quad', color: [0.60, 0.50, 0.42], size: [0.8, 1.0, 1.6] },
  elk:    { kind: 'quad', color: [0.54, 0.46, 0.38], size: [1.0, 1.1, 2.0] },
};

const BIOME_WILDLIFE = {
  0: ['gull'],
  1: ['gull', 'heron'],
  2: ['camel', 'scorpion'],
  3: ['ibex', 'elk'],
};

function buildBiomeProps(network, terrain) {
  const props = [];
  const animalData = [];
  const animalList = [];
  let aid = 0;

  for (const e of network.edgeList) {
    if (e.kind === 'yard') continue;
    for (let s = 40; s < e.length - 40; s += 55) {
      const f = edgeFrame(e, s, {});
      const hl = Math.hypot(f.tx, f.tz) || 1;
      const tx = f.tx / hl, tz = f.tz / hl;
      const rx = -f.rz, rz = f.rx;

      const w = [0, 0, 0, 0];
      terrain.biomeWeights(f.x, f.z, w);
      let biome = 0, bw = 0;
      for (let b = 0; b < 4; b++) if (w[b] > bw) { bw = w[b]; biome = b; }
      const h = terrain.height(f.x, f.z);
      if (h < 1.5 || h > 240) continue;

      // ── static biome props (rock / scrub / flowers) ──
      const nProp = 1 + Math.floor(hash(aid * 2.1) * 2);
      for (let p = 0; p < nProp; p++) {
        const off = (hash(aid * 5.3 + p) - 0.5) * 45;
        const lat = (hash(aid * 8.1 + p) - 0.5) * 30;
        const px = f.x + tx * off + f.rx * lat;
        const pz = f.z + tz * off + f.rz * lat;
        const ph = terrain.height(px, pz);
        if (ph < 1.2 || ph > 240) continue;
        const nrm = {};
        terrain.normal(px, pz, nrm, 3);
        if (nrm.y < 0.72) continue;
        const q = terrain.trackQuery(px, pz, {});
        if (q.hit && q.d < 12) continue;
        const sc = 0.55 + 0.9 * hash(aid * 11.7 + p);
        const tone = 0.4 + 0.35 * hash(aid * 14.9 + p);
        const snow = Math.min(1, Math.max(0, (ph - 150) / 60));
        inst(props, px, ph - 0.35, pz, hash(aid * 27.1) * 6.28, sc, 0.5 * sc, sc,
          tone + (1 - tone) * snow, tone + (1 - tone) * snow, tone + (1 - tone) * snow, aid * 100 + p);
      }

      // ── wildlife ──
      const kinds = BIOME_WILDLIFE[biome];
      if (kinds && hash(aid * 3.7) > 0.55) {
        const kind = kinds[Math.floor(hash(aid * 15.3) * kinds.length)];
        const spec = WILDLIFE[kind];
        // herd size: birds in flocks, grazers in small herds, solitary otherwise
        const isBird = spec.kind === 'bird';
        const herdSize = isBird ? (3 + Math.floor(hash(aid * 9.7) * 5)) : (2 + Math.floor(hash(aid * 9.7) * 3));
        const herdYaw = hash(aid * 21.1) * 6.28;
        const off = (hash(aid * 4.9) - 0.5) * 55;
        const lat = 16 + 14 * hash(aid * 6.7);
        const ax = f.x + tx * off + f.rx * lat;
        const az = f.z + tz * off + f.rz * lat;
        const ah = terrain.height(ax, az);
        if (ah < 1.2 || ah > 240) continue;
        const q = terrain.trackQuery(ax, az, {});
        if (q.hit && q.d < 16) continue;

        const herdLeaderId = aid; // first animal in this herd is the leader
        for (let m = 0; m < herdSize; m++) {
          // offset each herd member from the herd centre
          const mOff = (hash((aid * 131 + m) * 2.3) - 0.5) * (isBird ? 12 : 6);
          const mLat = (hash((aid * 131 + m) * 5.7) - 0.5) * (isBird ? 10 : 4);
          const mx = ax + tx * mOff + f.rx * mLat;
          const mz = az + tz * mOff + f.rz * mLat;
          const mh = terrain.height(mx, mz);
          if (mh < 1.2 || mh > 240) continue;
          const q2 = terrain.trackQuery(mx, mz, {});
          if (q2.hit && q2.d < 14) continue;
          const myaw = herdYaw + (hash((aid * 131 + m) * 11.3) - 0.5) * 0.8;
          animalList.push({
            id: aid, x: mx, y: mh, z: mz, kind, yaw: myaw,
            speed: 0.5 + hash(aid * 2.3 + m) * 1.2, wander: hash(aid * 33.7 + m) * 6.28,
            herd: herdLeaderId, // all members follow the herd leader
          });
          aid++;
          const c = Math.cos(myaw), s = Math.sin(myaw);
          const sx = spec.size[0], sy = spec.size[1], sz = spec.size[2];
          const [r, g, b] = spec.color;
          animalData.push(c * sx, 0, -s * sx, 0, 0, sy, 0, 0, s * sz, 0, c * sz, 0, mx, mh, mz, 1, r, g, b, aid);
        }
      }
    }
  }
  return { props: new Float32Array(props), animals: animalList, data: new Float32Array(animalData) };
}

function updateAnimals(animals, data, dt, terrain) {
  // build leader lookup for herding
  const leaders = new Map();
  for (let i = 0; i < animals.length; i++) {
    const a = animals[i];
    if (a.herd === a.id) leaders.set(a.id, a); // leader is its own herd id
  }
  for (let i = 0; i < animals.length; i++) {
    const a = animals[i];
    const o = i * 20;
    a.wander += (hash(a.id * 7.1 + i) - 0.5) * 1.5 * dt;

    // herding: non-leader animals follow their herd leader
    if (a.herd && a.herd !== a.id) {
      const leader = leaders.get(a.herd);
      if (leader) {
        const ldx = leader.x - a.x;
        const ldz = leader.z - a.z;
        const ldist = Math.hypot(ldx, ldz);
        if (ldist > 8) {
          a.yaw = Math.atan2(ldx, ldz); // face leader
          const sp = leader.speed * 1.1 * dt; // slightly faster to catch up
          a.x += Math.sin(a.yaw) * sp;
          a.z += Math.cos(a.yaw) * sp;
        } else {
          a.yaw = leader.yaw + (hash(a.id * 5.3) - 0.5) * 0.6; // follow leader's heading
          const sp = leader.speed * (0.5 + 0.5 * Math.sin(a.wander)) * dt;
          a.x += Math.sin(a.yaw) * sp;
          a.z += Math.cos(a.yaw) * sp;
        }
      }
    } else {
      // leader: independent wandering
      const sp = a.speed * (0.7 + 0.6 * Math.sin(a.wander));
      const dx = Math.sin(a.yaw + a.wander * 0.3) * sp * dt;
      const dz = Math.cos(a.yaw + a.wander * 0.3) * sp * dt;
      a.x += dx; a.z += dz;
    }

    let nx = a.x, nz = a.z;
    const nh = terrain.height(nx, nz);
    if (nh < 1.0 || nh > 245) { a.yaw += 3.14; continue; }
    const q = terrain.trackQuery(nx, nz, {});
    if (q.hit && q.d < 14) { a.yaw += 1.0; continue; }
    a.x = nx; a.z = nz; a.y = nh;
    if (!a.herd || a.herd === a.id) a.yaw += (hash(a.id * 13.1 + i) - 0.5) * 0.8 * dt;

    const spec = WILDLIFE[a.kind];
    const c = Math.cos(a.yaw), s = Math.sin(a.yaw);
    const sx = spec.size[0], sy = spec.size[1], sz = spec.size[2];
    data[o] = c * sx; data[o + 1] = 0; data[o + 2] = -s * sx; data[o + 3] = 0;
    data[o + 4] = 0; data[o + 5] = sy; data[o + 6] = 0; data[o + 7] = 0;
    data[o + 8] = s * sz; data[o + 9] = 0; data[o + 10] = c * sz; data[o + 11] = 0;
    data[o + 12] = a.x; data[o + 13] = a.y; data[o + 14] = a.z; data[o + 15] = 1;
  }
}

// Station name atlas: 512×128 px cells in two columns (any number of stations).
const SIGN_COLS = 2;
const signRows = (network) => Math.max(1, Math.ceil(network.stations.length / SIGN_COLS));
function signCell(network, st) {
  const i = Math.max(0, network.stations.indexOf(st));
  const rows = signRows(network);
  const col = i % SIGN_COLS;
  const row = Math.floor(i / SIGN_COLS);
  return [col / SIGN_COLS, row / rows, (col + 1) / SIGN_COLS, (row + 1) / rows];
}
/** Station name atlas drawn with the 2D canvas API (browser only). */
function buildSignAtlas(network) {
  const rows = signRows(network);
  const canvas = document.createElement('canvas');
  canvas.width = 512 * SIGN_COLS;
  canvas.height = 128 * rows;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#0b1220';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  network.stations.forEach((st, i) => {
    const x = (i % SIGN_COLS) * 512;
    const y = Math.floor(i / SIGN_COLS) * 128;
    ctx.fillStyle = '#101a30';
    ctx.fillRect(x, y, 512, 128);
    ctx.fillStyle = '#00e5ff';
    ctx.fillRect(x, y + 4, 512, 6);
    ctx.fillStyle = '#f8fafc';
    ctx.font = '600 46px "Segoe UI", "Helvetica Neue", Arial, sans-serif';
    ctx.fillText(st.name.toUpperCase(), x + 256, y + 72, 476);
  });
  return canvas;
}

/** Build every static mesh. Returns GPU resources plus metadata for culling and the UI. */
export function buildWorld(gl, network, terrain) {
  const track = buildTrack(network);
  const structures = buildStructures(network, terrain);
  const stations = buildStations(network, terrain);
  const allCells = new Map();
  for (const [k, mb] of structures.cells) allCells.set(k, mb);
  for (const [k, mb] of stations.cells) {
    if (allCells.has(k)) allCells.get(k).append(mb);
    else allCells.set(k, mb);
  }
  const structureMeshes = [];
  let sTris = 0;
  for (const mb of allCells.values()) {
    if (!mb.n) continue;
    const b = mb.bounds();
    structureMeshes.push({ mesh: GpuMesh.from(gl, mb.toData()), b });
    sTris += mb.triangleCount;
  }
  const catenary = buildCatenary(network);
  const city = buildCity(network, terrain);
  const trees = buildTrees(network, terrain);
  const signals = buildSignals(network);
  const biome = buildBiomeProps(network, terrain);
  const box = unitBox(0.5);
  const cone = unitCone();
  // instanced scenery meshes with their static instance records (20 floats each: mat4 + tint)
  const instanced = [
    [GpuMesh.from(gl, box), catenary],
    [GpuMesh.from(gl, box), city],
    [GpuMesh.from(gl, cone), trees],
    [GpuMesh.from(gl, box), signals.masts],
    [GpuMesh.from(gl, unitBox(-0.5)), signals.boards],
    [GpuMesh.from(gl, box), biome.props],
  ];
  for (const [mesh, inst] of instanced) mesh.setInstances(inst, 20, gl.STATIC_DRAW);
  // wildlife: dynamic per-frame instances (box mesh, DYNAMIC_DRAW)
  const animalMesh = GpuMesh.from(gl, box, gl.DYNAMIC_DRAW);
  animalMesh.setInstances(biome.data, 20, gl.DYNAMIC_DRAW);
  const water = GpuMesh.from(gl, { pos: new Float32Array([-70000, 0, -70000, 70000, 0, -70000, 70000, 0, 70000, -70000, 0, 70000]), index: new Uint16Array([0, 2, 1, 0, 3, 2]) });
  const stats = {
    trackVertices: track.vertices,
    trackTriangles: track.triangles,
    structureTriangles: sTris,
    structureCells: structureMeshes.length,
    catenaryMasts: catenary.length / 20,
    buildings: city.length / 20,
    trees: trees.length / 20,
    signals: signals.ids.length,
    portals: structures.portals.length,
    ...structures.stats,
  };
  return {
    track: { mesh: GpuMesh.from(gl, track.data), chunks: track.chunks },
    structures: structureMeshes,
    signs: { mesh: GpuMesh.from(gl, stations.signs.toData()), canvas: buildSignAtlas(network), boards: stations.boards },
    platforms: stations.platforms,
    catenary: { mesh: instanced[0][0], inst: catenary },
    city: { mesh: instanced[1][0], inst: city },
    trees: { mesh: instanced[2][0], inst: trees },
    signals: {
      masts: { mesh: instanced[3][0], inst: signals.masts },
      boards: { mesh: instanced[4][0], inst: signals.boards },
      heads: { mesh: GpuMesh.from(gl, unitBox(-0.5, 0.5), gl.DYNAMIC_DRAW), inst: signals.heads },
      ids: signals.ids,
      base: signals.heads,
    },
    biomeProps: { mesh: instanced[5][0], inst: biome.props },
    animals: { mesh: animalMesh, list: biome.animals, data: biome.data },
    stationPassengers: (() => {
      const p = buildStationPassengers(network, terrain);
      const m = GpuMesh.from(gl, unitBox(0.5), gl.DYNAMIC_DRAW);
      m.setInstances(p.data, 20, gl.DYNAMIC_DRAW);
      return { mesh: m, groups: p.stations, data: p.data };
    })(),
    water,
    portals: structures.portals,
    stats,
  };
}

export { updateAnimals, updateStationPassengers };

// ── station passenger figures ────────────────────────────────────────────

function buildStationPassengers(network, terrain) {
  const data = [];
  const stationGroups = [];

  for (const st of network.stations) {
    const e = network.edges[st.edge];
    const sA = st.s0;
    const sB = st.s0 + st.length;
    const offset = data.length / 20;
    let count = 0;

    for (const pf of st.platforms) {
      const lat = (pf.lat0 + pf.lat1) / 2;
      const nFrames = Math.max(2, Math.ceil((sB - sA) / 12));
      for (let i = 0; i < nFrames; i++) {
        const s = sA + (sB - sA) * i / (nFrames - 1);
        const f = edgeFrame(e, s, {});
        const top = 1.15;
        const px = f.x + f.rx * lat;
        const py = f.y + top;
        const pz = f.z + f.rz * lat;
        const gh = terrain.height(px, pz);
        if (gh < 0 || Math.abs(gh - f.y) > 3) continue;
        const yaw = Math.atan2(f.tx, f.tz);
        inst(data, px, py, pz, yaw, 0.4, 1.7, 0.4, 0.72, 0.78, 0.82, st.id.charCodeAt(0) + count);
        count++;
      }
    }
    stationGroups.push({ stationId: st.id, offset, count });
  }
  return { data: new Float32Array(data), stations: stationGroups };
}

function updateStationPassengers(groups, data, sim) {
  for (const g of groups) {
    const waiting = sim.stationPassengers.get(g.stationId) ?? 0;
    const visible = Math.min(waiting, g.count);
    for (let i = 0; i < g.count; i++) {
      const o = (g.offset + i) * 20;
      const show = i < visible ? 1 : 0;
      data[o + 0] *= show;
      data[o + 5] *= show;
      data[o + 10] *= show;
    }
  }
}
