/**
 * railWorldTerrain.js
 * RAIL-HORIZON: TRANSCONTINENTAL — Pure ES2024 (no TypeScript)
 *
 * Analytic open-world terrain for the 48 km rail kingdom: four blended biome height
 * fields (harbor plain, coastal cliffs, red-rock mesas, alpine ranges), river valleys,
 * a central lake basin, and track conformance (cuttings, embankments, viaduct gaps,
 * tunnel cover) evaluated against a spatial hash of every track sample.
 */
import { biomeWeights } from './railNetworkModel.js';
import { edgeSample, clamp, lerp, smoothstep } from './routeBuilderReplayEngine.js';

// ── deterministic gradient noise ─────────────────────────────────────────────
function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const PERM = new Uint8Array(512);
{
  const rnd = mulberry32(20380);
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const t = p[i];
    p[i] = p[j];
    p[j] = t;
  }
  for (let i = 0; i < 512; i++) PERM[i] = p[i & 255];
}
const GX = [1, -1, 1, -1, 1, -1, 0, 0];
const GY = [1, 1, -1, -1, 0, 0, 1, -1];

export function noise2(x, y) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const X = xi & 255;
  const Y = yi & 255;
  const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
  const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
  const aa = PERM[PERM[X] + Y] & 7;
  const ab = PERM[PERM[X] + Y + 1] & 7;
  const ba = PERM[PERM[X + 1] + Y] & 7;
  const bb = PERM[PERM[X + 1] + Y + 1] & 7;
  const n00 = GX[aa] * xf + GY[aa] * yf;
  const n10 = GX[ba] * (xf - 1) + GY[ba] * yf;
  const n01 = GX[ab] * xf + GY[ab] * (yf - 1);
  const n11 = GX[bb] * (xf - 1) + GY[bb] * (yf - 1);
  return lerp(lerp(n00, n10, u), lerp(n01, n11, u), v) * 1.25;
}

export function fbm(x, y, octaves = 4) {
  let amp = 0.5;
  let f = 1;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise2(x * f + i * 17.3, y * f - i * 9.1);
    norm += amp;
    amp *= 0.5;
    f *= 2.03;
  }
  return sum / norm;
}

export function ridged(x, y, octaves = 4) {
  let amp = 0.5;
  let f = 1;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const r = 1 - Math.abs(noise2(x * f + i * 31.7, y * f + i * 11.9));
    sum += amp * r * r;
    norm += amp;
    amp *= 0.5;
    f *= 2.1;
  }
  return sum / norm;
}

// ── terrain factory ──────────────────────────────────────────────────────────
export function createTerrain(network) {
  const full = network.mainline;
  const n = full.n;

  // unwrapped polar angle of every mainline sample (the loop is star-shaped about the origin)
  const ang = new Float64Array(n);
  const rad = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let a = Math.atan2(full.z[i], full.x[i]);
    if (i > 0) {
      const p = ang[i - 1];
      while (a - p > Math.PI) a -= 2 * Math.PI;
      while (a - p < -Math.PI) a += 2 * Math.PI;
    }
    ang[i] = a;
    rad[i] = Math.hypot(full.x[i], full.z[i]);
  }
  const A0 = ang[0];
  const A1 = ang[n - 1];

  /** Signed radial distance from the mainline loop (+ outside, − inside) and the track elevation there. */
  function radial(x, z, out = {}) {
    let a = Math.atan2(z, x);
    if (a > A0) a -= 2 * Math.PI;
    if (a < A1) a = A1;
    else if (a > A0) a = A0;
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (ang[mid] >= a) lo = mid;
      else hi = mid;
    }
    const span = ang[lo] - ang[hi];
    const t = span > 1e-9 ? (ang[lo] - a) / span : 0;
    out.r = Math.hypot(x, z);
    out.rho = out.r - lerp(rad[lo], rad[hi], t);
    out.yTrack = lerp(full.y[lo], full.y[hi], t);
    return out;
  }

  // ── track spatial hash ─────────────────────────────────────────────────────
  const CELL = 200;
  const hash = new Map();
  const sx = [];
  const sy = [];
  const sz = [];
  const sflat = [];
  const sblend = [];
  const stun = [];
  const svia = []; // 0..1 — the line is carried on a viaduct here, so the ground underneath is left alone
  const sdead = []; // 1 — sample belongs to a Rail-Forge line that has since been removed
  const extra = new Map(); // edge → ids of the samples added by addEdge()
  const J = network.junctionS;
  const yardLo = J.yardA - 60;
  const yardHi = J.yardB + 60;
  const stationRanges = [
    [J.harborW - 30, J.harborE + 30],
    [J.coastW - 30, J.coastE + 30],
    [J.summitW - 30, J.summitE + 30],
    // halts without a station loop: widen the formation along their platforms
    ...network.stations.filter((st) => st.edge.startsWith('main_') && !st.tracks.some((id) => network.edges[id].kind === 'siding')).map((st) => [st.sMain - st.length - 40, st.sMain + 40]),
  ];
  const key = (ix, iz) => ix * 73856093 + iz * 19349663;
  const pushSample = (e, i, via = 0, ids = null) => {
    const sMain = e.meta.sMain0 !== undefined ? e.meta.sMain0 + e.cum[i] : -1;
    let flat = 9;
    let blend = 90;
    if (e.kind === 'main') {
      if (sMain >= yardLo && sMain <= yardHi) flat = 64;
      else if (stationRanges.some(([a, b]) => sMain >= a && sMain <= b)) flat = 27;
    } else if (e.kind === 'siding') {
      flat = 6;
      blend = 50;
    } else if (e.kind === 'yard') {
      flat = 5;
      blend = 50;
    } else if (e.kind === 'branch') {
      flat = 9;
      blend = 60;
    } else if (e.kind === 'custom') {
      flat = 8;
      blend = 55;
    }
    const ix = Math.floor(e.x[i] / CELL);
    const iz = Math.floor(e.z[i] / CELL);
    const k = key(ix, iz);
    const id = sx.length;
    sx.push(e.x[i]);
    sy.push(e.y[i]);
    sz.push(e.z[i]);
    sflat.push(flat);
    sblend.push(blend);
    stun.push(e.tunnel[i]);
    svia.push(via);
    sdead.push(0);
    if (ids) ids.push(id);
    let list = hash.get(k);
    if (!list) hash.set(k, (list = []));
    list.push(id);
  };
  for (const e of network.edgeList) {
    const stride = Math.max(1, Math.round(20 / e.spacing));
    for (let i = 0; i < e.n; i += stride) pushSample(e, i);
    if ((e.n - 1) % stride !== 0) pushSample(e, e.n - 1);
  }

  const qTmp = { d: 0, y: 0, flat: 0, blend: 0, tunnel: 0, hit: false };
  /** Nearest-track query: distance, blended formation elevation, flat width, tunnel flag. */
  function trackQuery(x, z, out = qTmp) {
    const ix = Math.floor(x / CELL);
    const iz = Math.floor(z / CELL);
    let dmin2 = Infinity;
    let wsum = 0;
    let ysum = 0;
    let flat = 0;
    let blend = 90;
    let tunnel = 0;
    let via = 0;
    for (let dz = -1; dz <= 1; dz++)
      for (let dx = -1; dx <= 1; dx++) {
        const list = hash.get(key(ix + dx, iz + dz));
        if (!list) continue;
        for (let q = 0; q < list.length; q++) {
          const id = list[q];
          if (sdead[id]) continue;
          const ddx = sx[id] - x;
          const ddz = sz[id] - z;
          const d2 = ddx * ddx + ddz * ddz;
          if (d2 < dmin2) {
            dmin2 = d2;
            blend = sblend[id];
            tunnel = stun[id];
            via = svia[id];
          }
          const w = 1 / (d2 + 9);
          wsum += w;
          ysum += w * sy[id];
          if (d2 < 150 * 150 && sflat[id] > flat) flat = sflat[id];
        }
      }
    out.hit = dmin2 < 200 * 200;
    out.d = out.hit ? Math.sqrt(dmin2) : Infinity;
    out.y = wsum > 0 ? ysum / wsum : 0;
    out.flat = flat || 9;
    out.blend = blend;
    out.tunnel = tunnel;
    out.via = via;
    return out;
  }

  /** Rail-Forge: grade the terrain for a line that was built after the world was created. */
  function addEdge(e) {
    if (extra.has(e)) return;
    const ids = [];
    const stride = Math.max(1, Math.round(20 / e.spacing));
    const put = (i) => {
      const clear = e.y[i] - baseHeight(e.x[i], e.z[i]);
      // low enough to sit on an embankment / in a shallow cutting, high enough to be carried on a viaduct
      pushSample(e, i, e.tunnel[i] ? 0 : smoothstep(2.2, 3.2, clear), ids);
    };
    for (let i = 0; i < e.n; i += stride) put(i);
    if ((e.n - 1) % stride !== 0) put(e.n - 1);
    extra.set(e, ids);
  }

  /** Rail-Forge: forget a line that has been removed. */
  function removeEdge(e) {
    const ids = extra.get(e);
    if (!ids) return;
    for (const id of ids) sdead[id] = 1;
    extra.delete(e);
  }

  // ── valley / basin features ────────────────────────────────────────────────
  const tmp = {};
  // Grand Alpine Viaduct valley: a broad glacial trough crossing the climb
  const viaductMid = (() => {
    const s = network.stations.find((st) => st.id === 'edelweiss');
    void s;
    // centre of the 1.8 km viaduct on the alpine straight
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < n; i++) {
      const d = (full.x[i] + 6900 * network.scale) ** 2 + (full.z[i] + 700 * network.scale) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  })();
  const vx = full.x[viaductMid];
  const vz = full.z[viaductMid];
  const vy = full.y[viaductMid];
  const lx = full.tz[viaductMid] / Math.hypot(full.tx[viaductMid], full.tz[viaductMid]); // left normal (east here)
  const lz = -full.tx[viaductMid] / Math.hypot(full.tx[viaductMid], full.tz[viaductMid]);
  const valley = [
    { x: vx - lx * 5200, z: vz - lz * 5200 + 300, y: vy - 62, w: 300 }, // far west, up in the ranges
    { x: vx - lx * 2200, z: vz - lz * 2200 - 200, y: vy - 78, w: 560 },
    { x: vx, z: vz, y: vy - 86, w: 720 }, // under the Grand Stone Viaduct
    { x: vx + lx * 1500, z: vz + lz * 1500 + 250, y: vy - 122, w: 520 },
    { x: vx + lx * 3400, z: vz + lz * 3400 + 500, y: 12, w: 300 },
    { x: vx + lx * 4600, z: vz + lz * 4600 + 600, y: -8, w: 260 }, // reaches Lake Horizon
  ];
  const valleyBox = {
    x0: Math.min(...valley.map((p) => p.x)) - 1800,
    x1: Math.max(...valley.map((p) => p.x)) + 1800,
    z0: Math.min(...valley.map((p) => p.z)) - 1800,
    z1: Math.max(...valley.map((p) => p.z)) + 1800,
  };
  function valleyAt(x, z, out) {
    let best = Infinity;
    let floor = 0;
    let w = 300;
    for (let i = 0; i < valley.length - 1; i++) {
      const a = valley[i];
      const b = valley[i + 1];
      const ex = b.x - a.x;
      const ez = b.z - a.z;
      const l2 = ex * ex + ez * ez;
      const t = clamp(((x - a.x) * ex + (z - a.z) * ez) / l2, 0, 1);
      const px = a.x + ex * t;
      const pz = a.z + ez * t;
      const d2 = (x - px) ** 2 + (z - pz) ** 2;
      if (d2 < best) {
        best = d2;
        floor = lerp(a.y, b.y, t);
        w = lerp(a.w, b.w, t);
      }
    }
    out.g = Math.exp(-best / (w * w));
    out.floor = floor;
    return out;
  }
  // waterhole basin under the Red-Rock Gorge valley bridge
  const gorge = network.edges.gorge_branch;
  const basin = (() => {
    edgeSample(gorge, gorge.meta.bridgeS, tmp);
    return { x: tmp.x, z: tmp.z, r: 700, floor: tmp.y - 32 };
  })();

  // ── biome height fields ────────────────────────────────────────────────────
  const w = [0, 0, 0, 0];
  const rd = {};
  const vTmp = { g: 0, floor: 0 };
  // world-space box of the Red-Rock yard + station (kept free of mesas)
  const yardBox = (() => {
    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    for (let i = 0; i < n; i++) {
      const s = full.cum[i];
      if (s < J.yardA - 700 || s > J.yardB + 700) continue;
      x0 = Math.min(x0, full.x[i]);
      x1 = Math.max(x1, full.x[i]);
      z0 = Math.min(z0, full.z[i]);
      z1 = Math.max(z1, full.z[i]);
    }
    return { x0: x0 - 260, x1: x1 + 260, z0: z0 - 260, z1: z1 + 260 };
  })();
  // the Desert Line crosses mesa country on a cleared corridor (distance field on a 100 m grid)
  const corridor = (() => {
    const e = network.edges.desert_line;
    if (!e) return null;
    const CELL = 100;
    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    for (let i = 0; i < e.n; i++) {
      x0 = Math.min(x0, e.x[i]);
      x1 = Math.max(x1, e.x[i]);
      z0 = Math.min(z0, e.z[i]);
      z1 = Math.max(z1, e.z[i]);
    }
    x0 -= 700;
    z0 -= 700;
    x1 += 700;
    z1 += 700;
    const nx = Math.ceil((x1 - x0) / CELL) + 1;
    const nz = Math.ceil((z1 - z0) / CELL) + 1;
    const d = new Float32Array(nx * nz);
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const px = x0 + ix * CELL;
        const pz = z0 + iz * CELL;
        let best = Infinity;
        for (let i = 0; i < e.n; i += 3) {
          const dd = (e.x[i] - px) ** 2 + (e.z[i] - pz) ** 2;
          if (dd < best) best = dd;
        }
        d[iz * nx + ix] = Math.sqrt(best);
      }
    }
    return { x0, z0, CELL, nx, nz, d };
  })();
  function corridorMask(x, z) {
    if (!corridor) return 0;
    const fx = (x - corridor.x0) / corridor.CELL;
    const fz = (z - corridor.z0) / corridor.CELL;
    if (fx < 0 || fz < 0 || fx >= corridor.nx - 1 || fz >= corridor.nz - 1) return 0;
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const tz = fz - iz;
    const { d, nx } = corridor;
    const a = d[iz * nx + ix] * (1 - tx) + d[iz * nx + ix + 1] * tx;
    const b = d[(iz + 1) * nx + ix] * (1 - tx) + d[(iz + 1) * nx + ix + 1] * tx;
    return 1 - smoothstep(160, 520, a * (1 - tz) + b * tz);
  }
  function yardMask(x, z) {
    const m = 260;
    return (
      smoothstep(yardBox.x0 - m, yardBox.x0, x) *
      (1 - smoothstep(yardBox.x1, yardBox.x1 + m, x)) *
      smoothstep(yardBox.z0 - m, yardBox.z0, z) *
      (1 - smoothstep(yardBox.z1, yardBox.z1 + m, z))
    );
  }

  function harborBase(x, z, rho) {
    let h = 3.2 + 1.3 * noise2(x / 420, z / 420);
    h = lerp(h, -18, smoothstep(1500, 1950, rho + 120 * noise2(x / 900, z / 900)));
    return h;
  }
  function coastBase(x, z, rho, yT) {
    const rolling = 9 * fbm(x / 700, z / 700, 3);
    if (rho > 0) {
      let h = yT - 2.5 + rolling * smoothstep(60, 500, rho);
      h = lerp(h, -22, smoothstep(300, 500, rho + 70 * noise2(x / 330, z / 330)));
      return h;
    }
    return yT + 3 + 50 * smoothstep(90, 900, -rho) + 150 * smoothstep(600, 3600, -rho) * (0.55 + 0.45 * ridged(x / 1600, z / 1600, 3));
  }
  function canyonBase(x, z, rho, yT) {
    const m = fbm(x / 1150, z / 1150, 4);
    const mesa = smoothstep(0.06, 0.17, m) * 96 + smoothstep(0.36, 0.44, m) * 46;
    const dunes = 3.2 * fbm(x / 260, z / 260, 3);
    // mesas may swallow the line (slot-canyon cuttings) — but never the freight yard or the Desert Line corridor
    const open = (1 - yardMask(x, z)) * (1 - corridorMask(x, z));
    let h = yT + 4.5 + mesa * smoothstep(-60, 50, rho) * open + dunes * smoothstep(30, 320, Math.abs(rho));
    if (rho < 0) h = lerp(h, 46, smoothstep(900, 4300, -rho) * 0.8);
    else h = lerp(h, 118, smoothstep(2500, 9000, rho) * 0.7);
    return h;
  }
  function alpineBase(x, z, rho, yT) {
    const ridge = ridged(x / 1750, z / 1750, 4);
    const detail = 17 * fbm(x / 430, z / 430, 4);
    if (rho < 0) {
      return (
        yT +
        20 * smoothstep(70, 520, -rho) +
        1280 * smoothstep(380, 5200, -rho) * (0.32 + 0.68 * ridge) +
        detail * smoothstep(90, 620, -rho)
      );
    }
    return (
      yT -
      112 * smoothstep(95, 980, rho) +
      1550 * smoothstep(2300, 8800, rho) * (0.3 + 0.7 * ridge) +
      detail * smoothstep(90, 720, rho)
    );
  }

  /** Natural terrain before any track earthworks. */
  function baseHeight(x, z) {
    biomeWeights(x, z, w);
    radial(x, z, rd);
    const { rho, yTrack: yT, r } = rd;
    let h = 0;
    if (w[0] > 0.001) h += w[0] * harborBase(x, z, rho);
    if (w[1] > 0.001) h += w[1] * coastBase(x, z, rho, yT);
    if (w[2] > 0.001) h += w[2] * canyonBase(x, z, rho, yT);
    if (w[3] > 0.001) h += w[3] * alpineBase(x, z, rho, yT);
    // glacial valley under the Grand Stone Viaduct
    if (x > valleyBox.x0 && x < valleyBox.x1 && z > valleyBox.z0 && z < valleyBox.z1) {
      valleyAt(x, z, vTmp);
      if (vTmp.g > 0.004) h = lerp(h, vTmp.floor, vTmp.g);
    }
    // waterhole basin under the gorge bridge
    const bd2 = (x - basin.x) ** 2 + (z - basin.z) ** 2;
    if (bd2 < 1500 * 1500) h = lerp(h, basin.floor, Math.exp(-bd2 / (basin.r * basin.r)));
    // central lake basin (Lake Horizon)
    h = lerp(h, -30, smoothstep(3300, 1900, r));
    return h;
  }

  /** Final terrain height including cuttings, embankments, viaduct gaps and tunnel cover. */
  function height(x, z) {
    const base = baseHeight(x, z);
    const q = trackQuery(x, z);
    if (!q.hit) return base;
    let h = base;
    if (q.d <= q.flat + q.blend) {
      const target = q.y - 1.0;
      const raise = target - base;
      if (raise > 0) {
        // embankment (up to 8 m); anything taller is carried on a viaduct
        const k = (1 - q.via) * (1 - smoothstep(7.6, 8.4, raise)) * (1 - smoothstep(q.flat, q.flat + q.blend, q.d));
        h = base + raise * k;
      } else {
        // cutting
        h = lerp(target, base, smoothstep(q.flat, q.flat + q.blend, q.d));
      }
    }
    // a tunnel is always fully covered: at least 9.5 m of rock over the rail
    if (q.tunnel) h = Math.max(h, q.y + 9.5 + 3.5 * noise2(x / 60, z / 60));
    return h;
  }

  const hTmp = [0, 0, 0, 0];
  function normal(x, z, out = {}, eps = 2.5) {
    hTmp[0] = height(x + eps, z);
    hTmp[1] = height(x - eps, z);
    hTmp[2] = height(x, z + eps);
    hTmp[3] = height(x, z - eps);
    const nx = hTmp[1] - hTmp[0];
    const nz = hTmp[3] - hTmp[2];
    const ny = 2 * eps;
    const l = Math.hypot(nx, ny, nz) || 1;
    out.x = nx / l;
    out.y = ny / l;
    out.z = nz / l;
    return out;
  }

  /** Albedo + material weights for a terrain vertex. */
  function surface(x, z, h, ny, out = {}) {
    biomeWeights(x, z, w);
    const n1 = noise2(x / 310, z / 310);
    const n2 = noise2(x / 71, z / 71);
    let r = 0;
    let g = 0;
    let b = 0;
    const rock = smoothstep(0.8, 0.58, ny);
    if (w[0] > 0.001) {
      const park = smoothstep(0.22, 0.42, noise2(x / 430 + 7.7, z / 430 - 3.1));
      let cr = lerp(0.3, 0.24, park);
      let cg = lerp(0.31, 0.42, park);
      let cb = lerp(0.345, 0.2, park);
      if (h < 0.6) {
        cr = 0.42;
        cg = 0.39;
        cb = 0.31;
      }
      r += w[0] * cr;
      g += w[0] * cg;
      b += w[0] * cb;
    }
    if (w[1] > 0.001) {
      const t = 0.5 + 0.5 * n1;
      let cr = lerp(0.33, 0.5, t);
      let cg = lerp(0.38, 0.46, t);
      let cb = lerp(0.2, 0.28, t);
      cr = lerp(cr, 0.5, rock);
      cg = lerp(cg, 0.44, rock);
      cb = lerp(cb, 0.36, rock);
      const beach = 1 - smoothstep(1.5, 5, h);
      cr = lerp(cr, 0.83, beach);
      cg = lerp(cg, 0.75, beach);
      cb = lerp(cb, 0.55, beach);
      r += w[1] * cr;
      g += w[1] * cg;
      b += w[1] * cb;
    }
    if (w[2] > 0.001) {
      const t = 0.5 + 0.5 * n1;
      let cr = lerp(0.62, 0.77, t) * (0.94 + 0.06 * n2);
      let cg = lerp(0.29, 0.41, t) * (0.94 + 0.06 * n2);
      let cb = lerp(0.19, 0.25, t) * (0.94 + 0.06 * n2);
      const wash = 1 - smoothstep(-4, 6, h - 150);
      cr = lerp(cr, 0.56, wash * 0.5);
      cg = lerp(cg, 0.33, wash * 0.5);
      cb = lerp(cb, 0.23, wash * 0.5);
      r += w[2] * cr;
      g += w[2] * cg;
      b += w[2] * cb;
    }
    if (w[3] > 0.001) {
      const t = 0.5 + 0.5 * n1;
      let cr = lerp(0.19, 0.27, t);
      let cg = lerp(0.35, 0.42, t);
      let cb = lerp(0.16, 0.19, t);
      const hi = smoothstep(150, 215, h + 18 * n1);
      cr = lerp(cr, 0.45, Math.max(rock, hi));
      cg = lerp(cg, 0.43, Math.max(rock, hi));
      cb = lerp(cb, 0.41, Math.max(rock, hi));
      r += w[3] * cr;
      g += w[3] * cg;
      b += w[3] * cb;
    }
    out.r = r;
    out.g = g;
    out.b = b;
    out.snow = w[3] * smoothstep(186, 226, h + 22 * n1) * smoothstep(0.45, 0.75, ny);
    out.canyon = w[2];
    out.alpine = w[3];
    out.city = w[0];
    out.coast = w[1];
    out.rough = 0.92;
    return out;
  }

  return {
    height,
    baseHeight,
    normal,
    surface,
    trackQuery,
    addEdge,
    removeEdge,
    radial,
    noise2,
    fbm,
    ridged,
    valley,
    basin,
    biomeWeights: (x, z, out) => biomeWeights(x, z, out),
  };
}
