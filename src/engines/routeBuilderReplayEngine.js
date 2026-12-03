/**
 * routeBuilderReplayEngine.js
 * RAIL-HORIZON: TRANSCONTINENTAL — Pure ES2024 (no TypeScript)
 *
 *  1. Euler clothoid route solver  (κ(s) = s / A²  transition spirals)
 *  2. Vertical profile solver      (monotone cubic / PCHIP grade profile)
 *  3. Track edge builder           (arc-length, tangents, curvature, superelevation cant,
 *                                   curve-aware speed-limit zones, grade, tunnel flags)
 *  4. Weather & time-of-day director presets + environment resolver
 *  5. "Rail-Forge" custom spline route builder + RAIL-ROUTE:// share codec
 *  6. 60 Hz fly-by replay recorder / sampler
 *  7. Inline SVG QR-code encoder (ISO/IEC 18004 byte mode, EC level M)
 *
 * The same solver builds the 48 km transcontinental mainline, the gorge branch and
 * every player-built Rail-Forge route, so trains glide through clothoid transitions
 * at 300+ km/h without curvature steps.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Small math helpers
// ─────────────────────────────────────────────────────────────────────────────
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

export const GRAVITY = 9.81;
export const TRACK_GAUGE = 1.435;
export const MAX_CANT = 0.11; // m of superelevation
export const CANT_DEFICIENCY = 0.1; // m of unbalanced cant allowed at the posted limit (0.68 m/s² lateral)

// ─────────────────────────────────────────────────────────────────────────────
// 1. Euler clothoid route solver
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Solve a horizontal alignment made of straights, circular arcs and Euler clothoid
 * transition spirals (curvature ramps linearly: κ(s) = s / A²).
 *
 * waypoints: [{ x, z, r, dirIn?, dirOut? }]
 *   r      – curve radius at this corner (0 / undefined = sharp corner, no fillet)
 *   dirIn  – unit heading {dx,dz} forced at the first waypoint of an open path
 *   dirOut – unit heading {dx,dz} forced at the last waypoint of an open path
 * opts: { closed, spacing (m), step (m) }
 * returns { n, xz: Float32Array(2n), curv: Float32Array(n) (left-positive 1/m),
 *           length, cornerS: number[], elements }
 */
export function solveClothoidRoute(waypoints, opts = {}) {
  const closed = !!opts.closed;
  const spacing = opts.spacing ?? 5;
  const n = waypoints.length;
  const segCount = closed ? n : n - 1;
  if (segCount < 1) throw new Error('solveClothoidRoute: need at least two waypoints');

  const seg = [];
  for (let i = 0; i < segCount; i++) {
    const a = waypoints[i];
    const b = waypoints[(i + 1) % n];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) throw new Error(`solveClothoidRoute: zero-length segment at ${i}`);
    seg.push({ dx: dx / len, dz: dz / len, len });
  }

  // clothoid-arc-clothoid fillet for a deflection `theta` (radians, signed)
  const mkFillet = (theta, R) => {
    const at = Math.abs(theta);
    let Ls = Math.min(0.5 * R * at, 0.3 * R); // transition spiral length
    if (Ls / R > at) Ls = R * at * 0.95; // no room for a circular arc
    const p = (Ls * Ls) / (24 * R);
    const q = Ls / 2 - (Ls * Ls * Ls) / (240 * R * R);
    const T = (R + p) * Math.tan(at / 2) + q; // tangent length
    return { theta, R, Ls, T, sign: Math.sign(theta) };
  };

  // fillet whose tangent length is fixed (pinned ends): the radius follows from T
  const mkFilletT = (theta, T) => {
    const at = Math.abs(theta);
    const k = at < 0.6 ? (1 + (at * at) / 96) * Math.tan(at / 2) + 0.25 * at - (at * at * at) / 1920 : 1.00375 * Math.tan(at / 2) + 0.1498875;
    const f = mkFillet(theta, T / k);
    f.pinned = true;
    return f;
  };
  // open routes may pin the tangent length of the first / last fillet (solvePinnedRoute)
  const pin0 = !closed && opts.pinT ? opts.pinT[0] ?? 0 : 0;
  const pin1 = !closed && opts.pinT ? opts.pinT[1] ?? 0 : 0;

  const corners = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const w = waypoints[i];
    const isFirst = !closed && i === 0;
    const isLast = !closed && i === n - 1;
    if ((isFirst && !w.dirIn) || (isLast && !w.dirOut)) continue;
    const inSeg = closed ? seg[(i - 1 + n) % n] : seg[i - 1];
    const dIn = isFirst ? w.dirIn : { dx: inSeg.dx, dz: inSeg.dz };
    const dOut = isLast ? w.dirOut : { dx: seg[i % segCount].dx, dz: seg[i % segCount].dz };
    const theta = Math.atan2(dIn.dx * dOut.dz - dIn.dz * dOut.dx, dIn.dx * dOut.dx + dIn.dz * dOut.dz);
    if (!(Math.abs(theta) > 1e-4)) continue;
    const pin = isFirst ? pin0 : isLast ? pin1 : 0;
    if (pin > 0) corners[i] = mkFilletT(theta, pin);
    else if (w.r > 0) corners[i] = mkFillet(theta, w.r);
  }

  // shrink radii until neighbouring fillets fit on every straight
  for (let iter = 0; iter < 10; iter++) {
    let changed = false;
    for (let i = 0; i < segCount; i++) {
      const ca = corners[i];
      const cb = corners[(i + 1) % n];
      const Ta = ca ? ca.T : 0;
      const Tb = cb ? cb.T : 0;
      const room = seg[i].len * 0.985;
      if (Ta + Tb > room) {
        const f = room / (Ta + Tb);
        if (ca && !ca.pinned && ca.R > 0) Object.assign(ca, mkFillet(ca.theta, ca.R * f));
        if (cb && !cb.pinned && cb.R > 0) Object.assign(cb, mkFillet(cb.theta, cb.R * f));
        changed = true;
      }
    }
    if (!changed) break;
  }

  // integrate the element sequence with a midpoint rule
  const h = Math.max(0.05, opts.step ?? Math.min(0.5, spacing / 2));
  const xs = [];
  const zs = [];
  const ks = [];
  const elements = [];
  const cornerS = new Array(n).fill(0);
  let x = 0;
  let z = 0;
  let psi = 0;
  let s = 0;
  let nextEmit = spacing;
  const emit = (k) => {
    xs.push(x);
    zs.push(z);
    ks.push(-k); // stored left-positive
  };
  const integrate = (length, kFn) => {
    let u = 0;
    while (u < length - 1e-9) {
      const step = Math.min(h, length - u);
      const k0 = kFn(u);
      const k1 = kFn(u + step);
      const dpsi = (k0 + k1) * 0.5 * step;
      const mid = psi + dpsi * 0.5;
      x += Math.cos(mid) * step;
      z += Math.sin(mid) * step;
      psi += dpsi;
      u += step;
      s += step;
      if (s >= nextEmit - 1e-7) {
        emit((k0 + k1) * 0.5);
        nextEmit += spacing;
      }
    }
  };
  const straight = (len) => {
    if (len <= 1e-9) return;
    elements.push({ type: 'straight', s0: s, length: len });
    integrate(len, () => 0);
  };
  const fillet = (c, idx) => {
    const { sign, R, Ls } = c;
    const tau = Ls / (2 * R);
    const arc = Math.max(0, R * (Math.abs(c.theta) - 2 * tau));
    cornerS[idx] = s + Ls + arc / 2;
    elements.push({ type: 'fillet', s0: s, length: 2 * Ls + arc, R, Ls, theta: c.theta });
    if (Ls > 0) integrate(Ls, (u) => (sign * (u / Ls)) / R);
    if (arc > 1e-9) integrate(arc, () => sign / R);
    if (Ls > 0) integrate(Ls, (u) => (sign * (1 - u / Ls)) / R);
  };

  const first = waypoints[0];
  if (closed) {
    // start right after the fillet of corner 0
    const c0 = corners[0];
    const d = seg[0];
    const T0 = c0 ? c0.T : 0;
    x = first.x + d.dx * T0;
    z = first.z + d.dz * T0;
    psi = Math.atan2(d.dz, d.dx);
    emit(0);
    for (let i = 0; i < n; i++) {
      const ca = corners[i];
      const cb = corners[(i + 1) % n];
      straight(seg[i].len - (ca ? ca.T : 0) - (cb ? cb.T : 0));
      const cNext = corners[(i + 1) % n];
      if (cNext) fillet(cNext, (i + 1) % n);
    }
  } else {
    const c0 = corners[0];
    const d0 = first.dirIn ?? { dx: seg[0].dx, dz: seg[0].dz };
    const lead0 = c0 ? c0.T : pin0; // pinned route without a fillet: straight lead-in from the pin
    x = first.x - lead0 * d0.dx;
    z = first.z - lead0 * d0.dz;
    psi = Math.atan2(d0.dz, d0.dx);
    emit(0);
    if (!c0 && lead0 > 0) straight(lead0);
    for (let i = 0; i < n; i++) {
      const ca = corners[i];
      if (ca) fillet(ca, i);
      if (i < segCount) {
        const cb = corners[i + 1];
        straight(seg[i].len - (ca ? ca.T : 0) - (cb ? cb.T : 0));
      }
    }
    if (!corners[n - 1] && pin1 > 0) straight(pin1);
  }
  if (!closed && xs.length >= 2 && s - (xs.length - 1) * spacing < 1) {
    // an open route ends exactly on its last element; a sample that landed within a metre of the
    // end is replaced (not duplicated) so the final step keeps a sane length and gradient
    xs.pop();
    zs.pop();
    ks.pop();
  }
  if (!closed || s > (xs.length - 1) * spacing + 1e-6 || xs.length < 2) emit(0);

  return {
    n: xs.length,
    xz: Float32Array.from(xs.flatMap((v, i) => [v, zs[i]])),
    curv: Float32Array.from(ks),
    length: s,
    cornerS,
    elements,
  };
}

/**
 * Open route whose first/last points AND headings are pinned to existing track
 * (used for the gorge branch and for Rail-Forge routes).
 * points: [{x,z,r?}] with points[0] / points[last] lying on the host track.
 */
export function solvePinnedRoute(points, dirIn, dirOut, opts = {}) {
  const n = points.length;
  const pts = points.map((p) => ({ ...p }));
  const setR = (i, r) => {
    if (!(pts[i].r > 0)) pts[i].r = r;
  };
  setR(0, opts.endRadius ?? 1500);
  setR(n - 1, opts.endRadius ?? 1500);
  // largest tangent length that still leaves half of the first / last straight for the next fillet
  const capFor = (along, lat) => (Math.sqrt(4 * along * along + 3 * lat * lat) - along) / 3;
  const v1x = pts[1].x - points[0].x;
  const v1z = pts[1].z - points[0].z;
  const v2x = points[n - 1].x - pts[n - 2].x;
  const v2z = points[n - 1].z - pts[n - 2].z;
  const along1 = Math.abs(v1x * dirIn.dx + v1z * dirIn.dz);
  const along2 = Math.abs(v2x * dirOut.dx + v2z * dirOut.dz);
  const cap1 = capFor(along1, Math.abs(dirIn.dx * v1z - dirIn.dz * v1x));
  const cap2 = capFor(along2, Math.abs(dirOut.dx * v2z - dirOut.dz * v2x));
  // iterate (damped) the virtual corner points so the fillets begin / end exactly on the pins
  for (let iter = 0; iter < 14; iter++) {
    const a = pts[0];
    const b = pts[n - 1];
    const T1 = Math.min(a._T ?? 0.25 * along1, cap1);
    const T2 = Math.min(b._T ?? 0.25 * along2, cap2);
    const va = { x: points[0].x + dirIn.dx * T1, z: points[0].z + dirIn.dz * T1 };
    const vb = { x: points[n - 1].x - dirOut.dx * T2, z: points[n - 1].z - dirOut.dz * T2 };
    const thetaA = Math.atan2(
      dirIn.dx * (pts[1].z - va.z) - dirIn.dz * (pts[1].x - va.x),
      dirIn.dx * (pts[1].x - va.x) + dirIn.dz * (pts[1].z - va.z),
    );
    const thetaB = Math.atan2(
      (vb.x - pts[n - 2].x) * dirOut.dz - (vb.z - pts[n - 2].z) * dirOut.dx,
      (vb.x - pts[n - 2].x) * dirOut.dx + (vb.z - pts[n - 2].z) * dirOut.dz,
    );
    const R1 = pts[0].r;
    const R2 = pts[n - 1].r;
    const La = Math.min(0.5 * R1 * Math.abs(thetaA), 0.3 * R1);
    const Lb = Math.min(0.5 * R2 * Math.abs(thetaB), 0.3 * R2);
    const newA = Math.min((R1 + (La * La) / (24 * R1)) * Math.tan(Math.abs(thetaA) / 2) + La / 2, cap1);
    const newB = Math.min((R2 + (Lb * Lb) / (24 * R2)) * Math.tan(Math.abs(thetaB) / 2) + Lb / 2, cap2);
    a._T = 0.5 * T1 + 0.5 * newA;
    b._T = 0.5 * T2 + 0.5 * newB;
  }
  pts[0] = { ...pts[0], x: points[0].x + dirIn.dx * pts[0]._T, z: points[0].z + dirIn.dz * pts[0]._T, dirIn };
  pts[n - 1] = {
    ...pts[n - 1],
    x: points[n - 1].x - dirOut.dx * pts[n - 1]._T,
    z: points[n - 1].z - dirOut.dz * pts[n - 1]._T,
    dirOut,
  };
  // the end fillets use exactly these tangent lengths, so the path starts / ends on the pins
  const path = solveClothoidRoute(pts, { ...opts, closed: false, pinT: [pts[0]._T, pts[n - 1]._T] });
  // snap the very first / last samples onto the exact pin positions
  path.xz[0] = points[0].x;
  path.xz[1] = points[0].z;
  path.xz[path.n * 2 - 2] = points[n - 1].x;
  path.xz[path.n * 2 - 1] = points[n - 1].z;
  return path;
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Vertical profile (monotone cubic Hermite / PCHIP)
// ─────────────────────────────────────────────────────────────────────────────
export function makeElevationProfile(anchors) {
  const a = anchors.slice().sort((p, q) => p[0] - q[0]);
  const n = a.length;
  if (n === 1) return () => a[0][1];
  const h = [];
  const delta = [];
  for (let i = 0; i < n - 1; i++) {
    h[i] = Math.max(1e-6, a[i + 1][0] - a[i][0]);
    delta[i] = (a[i + 1][1] - a[i][1]) / h[i];
  }
  const m = new Array(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    if (delta[i - 1] * delta[i] <= 0) m[i] = 0;
    else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      m[i] = (w1 + w2) / (w1 / delta[i - 1] + w2 / delta[i]);
    }
  }
  m[0] = delta[0];
  m[n - 1] = delta[n - 2];
  return (s) => {
    if (s <= a[0][0]) return a[0][1];
    if (s >= a[n - 1][0]) return a[n - 1][1];
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (a[mid][0] <= s) lo = mid;
      else hi = mid;
    }
    const t = (s - a[lo][0]) / h[lo];
    const t2 = t * t;
    const t3 = t2 * t;
    return (
      (2 * t3 - 3 * t2 + 1) * a[lo][1] +
      (t3 - 2 * t2 + t) * h[lo] * m[lo] +
      (-2 * t3 + 3 * t2) * a[lo + 1][1] +
      (t3 - t2) * h[lo] * m[lo + 1]
    );
  };
}

/**
 * Trapezoidal grade profile: constant ruling grade on every leg with symmetric linear
 * vertical curves at the anchors. Each leg's integral is preserved exactly, so the
 * profile passes through every anchor (stations stay dead level) and the gradient
 * never overshoots the steepest leg.
 */
export function integrateGradeProfile(anchors, sArray) {
  const a = anchors.slice().sort((p, q) => p[0] - q[0]);
  const n = a.length;
  const g = new Float64Array(Math.max(1, n - 1));
  for (let k = 0; k < n - 1; k++) g[k] = (a[k + 1][1] - a[k][1]) / Math.max(1e-6, a[k + 1][0] - a[k][0]);
  const ramp = new Float64Array(n);
  for (let k = 1; k < n - 1; k++) ramp[k] = Math.min(260, 0.9 * (a[k][0] - a[k - 1][0]), 0.9 * (a[k + 1][0] - a[k][0]));
  const gradeAt = (s) => {
    let k = 0;
    while (k < n - 2 && s >= a[k + 1][0]) k++;
    let gk = g[k];
    if (k > 0) {
      const d = s - a[k][0];
      if (d < ramp[k] / 2) gk = lerp(g[k - 1], g[k], 0.5 + d / ramp[k]);
    }
    if (k < n - 2) {
      const d = a[k + 1][0] - s;
      if (d < ramp[k + 1] / 2) gk = lerp(g[k], g[k + 1], 0.5 - d / ramp[k + 1]);
    }
    return gk;
  };
  const y = new Float32Array(sArray.length);
  let prevS = sArray[0];
  let acc = a[0][1];
  for (let i = 0; i < sArray.length; i++) {
    const s = sArray[i];
    if (i > 0) {
      acc += gradeAt(0.5 * (s + prevS)) * (s - prevS);
      y[i] = acc;
    } else y[i] = acc;
    prevS = s;
  }
  return y;
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Track edge builder
// ─────────────────────────────────────────────────────────────────────────────
/**
 * Turn a solved horizontal path into a full track edge with every per-sample array
 * the physics, AI, HUD and renderer need.
 */
export function buildEdgeFromPath(path, opts = {}) {
  const n = path.n;
  const edge = {
    id: opts.id,
    name: opts.name ?? opts.id,
    kind: opts.kind ?? 'main',
    index: opts.index ?? 0,
    n,
    spacing: opts.spacing ?? 5,
    length: 0,
    x: new Float32Array(n),
    y: new Float32Array(n),
    z: new Float32Array(n),
    cum: new Float32Array(n),
    tx: new Float32Array(n),
    ty: new Float32Array(n),
    tz: new Float32Array(n),
    curv: new Float32Array(n),
    cant: new Float32Array(n),
    grade: new Float32Array(n),
    limit: new Float32Array(n),
    tunnel: new Uint8Array(n),
    biome: new Uint8Array(n),
    lineMax: opts.lineMax ?? 160,
    electrified: !!opts.electrified,
    from: opts.from ?? null,
    to: opts.to ?? null,
    stops: [],
    blocks: [],
    meta: opts.meta ?? {},
  };
  for (let i = 0; i < n; i++) {
    edge.x[i] = path.xz[i * 2];
    edge.z[i] = path.xz[i * 2 + 1];
    edge.curv[i] = path.curv[i];
  }
  // vertical profile
  if (typeof opts.y === 'number') edge.y.fill(opts.y);
  else if (opts.y instanceof Float32Array) edge.y.set(opts.y);
  else if (opts.elevationAnchors) {
    const sArr = new Float32Array(n);
    for (let i = 0; i < n; i++) sArr[i] = (i * path.length) / (n - 1);
    edge.y.set(integrateGradeProfile(opts.elevationAnchors, sArr));
  }
  return finalizeEdge(edge, opts);
}

/** Recompute arc length, tangents, grade, cant and speed-limit zones. */
export function finalizeEdge(edge, opts = {}) {
  const { n, x, y, z, cum, tx, ty, tz } = edge;
  cum[0] = 0;
  for (let i = 1; i < n; i++) {
    cum[i] = cum[i - 1] + Math.hypot(x[i] - x[i - 1], y[i] - y[i - 1], z[i] - z[i - 1]);
  }
  edge.length = cum[n - 1];
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(n - 1, i + 1);
    const dx = x[b] - x[a];
    const dy = y[b] - y[a];
    const dz = z[b] - z[a];
    const l = Math.hypot(dx, dy, dz) || 1;
    tx[i] = dx / l;
    ty[i] = dy / l;
    tz[i] = dz / l;
    edge.grade[i] = dy / l;
  }
  // curvature straight from the polyline (for offset sidings / yard tracks)
  if (opts.computeCurvature) {
    const psi = new Float64Array(n);
    for (let i = 0; i < n; i++) psi[i] = Math.atan2(tz[i], tx[i]);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1);
      const b = Math.min(n - 1, i + 1);
      let d = psi[b] - psi[a];
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      const ds = cum[b] - cum[a];
      edge.curv[i] = ds > 1e-6 ? -d / ds : 0;
    }
  }
  // light curvature smoothing (removes integration ripple)
  if (opts.smoothCurvature !== false) {
    const src = edge.curv;
    const tmp = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 2);
      const b = Math.min(n - 1, i + 2);
      let acc = 0;
      for (let j = a; j <= b; j++) acc += src[j];
      tmp[i] = acc / (b - a + 1);
    }
    edge.curv.set(tmp);
  }
  // per-sample line maximum
  const line = new Float32Array(n).fill(edge.lineMax);
  for (const [s0, s1, kmh] of opts.lineMaxRanges ?? []) {
    for (let i = 0; i < n; i++) if (cum[i] >= s0 && cum[i] <= s1) line[i] = Math.min(line[i], kmh);
  }
  // curve speed zones (cant + cant deficiency at the posted limit) — worked in m/s
  const raw = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const k = Math.abs(edge.curv[i]);
    // v = sqrt(g · (cant + deficiency) / (G · κ))  — equilibrium cant for the permitted deficiency
    raw[i] = k > 1 / 16000 ? Math.sqrt((GRAVITY * (MAX_CANT + CANT_DEFICIENCY)) / (TRACK_GAUGE * k)) : Infinity;
  }
  const limitMs = new Float32Array(n);
  for (let i = 0; i < n; i++) limitMs[i] = line[i] / 3.6;
  let i = 0;
  while (i < n) {
    if (raw[i] < limitMs[i] - 0.3) {
      let j = i;
      let vmin = raw[i];
      while (j + 1 < n && raw[j + 1] < limitMs[j + 1] - 0.3) {
        j++;
        if (raw[j] < vmin) vmin = raw[j];
      }
      const vc = Math.max(30, Math.floor((vmin * 3.6) / 10) * 10) / 3.6; // posted in 10 km/h steps
      const prevIdx = Math.max(0, i - 1);
      const vPrev = Math.max(vc, limitMs[prevIdx]);
      const approach = clamp((vPrev * vPrev - vc * vc) / (2 * 0.8), 160, 1700);
      const sStart = cum[i] - approach;
      const sEnd = cum[j] + 45;
      let a = 0;
      while (a < n && cum[a] < sStart) a++;
      let b = j;
      while (b < n && cum[b] <= sEnd) b++;
      for (let q = a; q < b; q++) if (limitMs[q] > vc) limitMs[q] = vc;
      i = j + 1;
    } else i++;
  }
  const limit = edge.limit;
  for (let q = 0; q < n; q++) limit[q] = Math.round(limitMs[q] * 3.6);
  // superelevation cant (60 % of the equilibrium cant for the design speed)
  const cant = edge.cant;
  const cap = opts.cantCap ?? MAX_CANT;
  for (let q = 0; q < n; q++) {
    const vd = limit[q] / 3.6;
    const e = ((TRACK_GAUGE * vd * vd * edge.curv[q]) / GRAVITY) * 0.6;
    cant[q] = clamp(e, -cap, cap);
  }
  const tmp = new Float32Array(n);
  const win = Math.max(1, Math.round(30 / edge.spacing));
  for (let q = 0; q < n; q++) {
    let acc = 0;
    let c = 0;
    for (let j = Math.max(0, q - win); j <= Math.min(n - 1, q + win); j++) {
      acc += cant[j];
      c++;
    }
    tmp[q] = acc / c;
  }
  cant.set(tmp);
  // tunnel flags
  edge.tunnel.fill(0);
  for (const [s0, s1] of opts.tunnelRanges ?? []) {
    for (let q = 0; q < n; q++) if (cum[q] >= s0 && cum[q] <= s1) edge.tunnel[q] = 1;
  }
  if (opts.biomeFn) for (let q = 0; q < n; q++) edge.biome[q] = opts.biomeFn(x[q], z[q]);
  if (opts.closure !== undefined) edge.meta.closure = opts.closure;
  return edge;
}

/** Slice a sub-range [i0, i1] (sample indices) out of an edge, sharing boundary samples. */
export function sliceEdge(src, i0, i1, meta = {}) {
  const n = i1 - i0 + 1;
  const wraps = i1 >= src.n;
  const copy = (arr) => {
    if (!wraps) return arr.subarray(i0, i1 + 1);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = arr[(i0 + i) % src.n];
    return out;
  };
  const copyU8 = (arr) => {
    if (!wraps) return arr.subarray(i0, i1 + 1);
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = arr[(i0 + i) % src.n];
    return out;
  };
  const e = {
    ...src,
    ...meta,
    n,
    x: copy(src.x),
    y: copy(src.y),
    z: copy(src.z),
    cum: new Float32Array(n),
    tx: copy(src.tx),
    ty: copy(src.ty),
    tz: copy(src.tz),
    curv: copy(src.curv),
    cant: copy(src.cant),
    grade: copy(src.grade),
    limit: copy(src.limit),
    tunnel: copyU8(src.tunnel),
    biome: copyU8(src.biome),
    stops: [],
    blocks: [],
  };
  if (wraps) {
    // the source arc length restarts at the loop seam
    const seam = Math.max(0.01, src.meta?.closure ?? 0.01); // last sample → sample 0
    let acc = 0;
    for (let i = 1; i < n; i++) {
      const a = (i0 + i - 1) % src.n;
      const b = (i0 + i) % src.n;
      acc += a === src.n - 1 ? seam : src.cum[b] - src.cum[a];
      e.cum[i] = acc;
    }
  } else {
    const base = src.cum[i0];
    for (let i = 0; i < n; i++) e.cum[i] = src.cum[i0 + i] - base;
  }
  e.length = e.cum[n - 1];
  return e;
}

/** Interpolated sample of an edge at arc length s. */
export function edgeSample(edge, s, out = {}) {
  const { cum, n } = edge;
  if (!(s > 0)) s = 0;
  else if (s > edge.length) s = edge.length;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= s) lo = mid;
    else hi = mid;
  }
  const span = cum[hi] - cum[lo];
  const t = span > 1e-6 ? (s - cum[lo]) / span : 0;
  out.edge = edge;
  out.s = s;
  out.i = lo;
  out.x = edge.x[lo] + (edge.x[hi] - edge.x[lo]) * t;
  out.y = edge.y[lo] + (edge.y[hi] - edge.y[lo]) * t;
  out.z = edge.z[lo] + (edge.z[hi] - edge.z[lo]) * t;
  let ax = edge.tx[lo] + (edge.tx[hi] - edge.tx[lo]) * t;
  let ay = edge.ty[lo] + (edge.ty[hi] - edge.ty[lo]) * t;
  let az = edge.tz[lo] + (edge.tz[hi] - edge.tz[lo]) * t;
  const l = Math.hypot(ax, ay, az) || 1;
  out.tx = ax / l;
  out.ty = ay / l;
  out.tz = az / l;
  out.curv = edge.curv[lo] + (edge.curv[hi] - edge.curv[lo]) * t;
  out.cant = edge.cant[lo] + (edge.cant[hi] - edge.cant[lo]) * t;
  out.grade = edge.grade[lo] + (edge.grade[hi] - edge.grade[lo]) * t;
  out.limit = Math.min(edge.limit[lo], edge.limit[hi]);
  out.tunnel = edge.tunnel[lo];
  out.biome = edge.biome[lo];
  return out;
}

/** Full 3D frame (position, tangent, right, up) at arc length s, including cant roll. */
export function edgeFrame(edge, s, out = {}) {
  edgeSample(edge, s, out);
  // right = tangent × worldUp, horizontal-normalised
  let rx = -out.tz;
  let rz = out.tx;
  const rl = Math.hypot(rx, rz) || 1;
  rx /= rl;
  rz /= rl;
  // up = right × tangent
  let ux = -rz * out.ty;
  let uy = rz * out.tx - rx * out.tz;
  let uz = rx * out.ty;
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul;
  uy /= ul;
  uz /= ul;
  const roll = Math.atan(out.cant / TRACK_GAUGE); // + cant (left curve) raises the right rail
  const c = Math.cos(roll);
  const sn = Math.sin(roll);
  out.rx = rx * c + ux * sn;
  out.ry = uy * sn;
  out.rz = rz * c + uz * sn;
  out.ux = ux * c - rx * sn;
  out.uy = uy * c;
  out.uz = uz * c - rz * sn;
  out.roll = roll;
  return out;
}

/** Nearest arc length on an edge to a world point (coarse scan + refine). */
export function projectOnEdge(edge, px, pz) {
  let best = 0;
  let bestD = Infinity;
  const stride = Math.max(1, Math.round(40 / edge.spacing));
  for (let i = 0; i < edge.n; i += stride) {
    const d = (edge.x[i] - px) ** 2 + (edge.z[i] - pz) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  const a = Math.max(0, best - stride);
  const b = Math.min(edge.n - 1, best + stride);
  for (let i = a; i <= b; i++) {
    const d = (edge.x[i] - px) ** 2 + (edge.z[i] - pz) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return { s: edge.cum[best], i: best, dist: Math.sqrt(bestD) };
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Weather & time-of-day director
// ─────────────────────────────────────────────────────────────────────────────
export const WEATHER_PRESETS = {
  sunset: {
    id: 'sunset',
    label: 'Golden Coastal Sunset',
    icon: '🌅',
    time: 19.0,
    cloud: 0.38,
    fog: 0.000016,
    rain: 0,
    snow: 0,
    wet: 0,
    wind: 0.3,
    mu: 0.34,
    overcast: 0,
    blurb: 'Warm 7° sun, dry rail, μ 0.34',
  },
  midnightRain: {
    id: 'midnightRain',
    label: 'Neon Midnight Rainstorm',
    icon: '🌧️',
    time: 23.6,
    cloud: 0.96,
    fog: 0.00012,
    rain: 1,
    snow: 0,
    wet: 1,
    wind: 0.7,
    mu: 0.19,
    overcast: 0.85,
    blurb: 'Wet rail, μ 0.19 — sand for grip',
  },
  blizzard: {
    id: 'blizzard',
    label: 'Alpine Blizzard Snow',
    icon: '❄️',
    time: 15.4,
    cloud: 1,
    fog: 0.003,
    rain: 0,
    snow: 1,
    wet: 0.2,
    wind: 1,
    mu: 0.13,
    overcast: 1,
    blurb: 'Zero visibility, μ 0.13 — sanding essential',
  },
  fog: {
    id: 'fog',
    label: 'Crystal Morning Fog',
    icon: '🌫️',
    time: 7.1,
    cloud: 0.55,
    fog: 0.0026,
    rain: 0,
    snow: 0,
    wet: 0.55,
    wind: 0.05,
    mu: 0.26,
    overcast: 0.7,
    blurb: 'Dewy rail, μ 0.26, 250 m visibility',
  },
  noon: {
    id: 'noon',
    label: 'Crystal Alpine Noon',
    icon: '☀️',
    time: 12.6,
    cloud: 0.16,
    fog: 0.000011,
    rain: 0,
    snow: 0,
    wet: 0,
    wind: 0.2,
    mu: 0.34,
    overcast: 0,
    blurb: 'Dry rail, μ 0.34, long sight lines',
  },
};

const NIGHT_FLOOR = [0.04, 0.05, 0.08];
const SKY_KEYS = [
  { el: -18, zen: [0.012, 0.02, 0.055], hor: [0.03, 0.045, 0.09], sun: [0.4, 0.52, 0.85], sunI: 0.42 },
  { el: -6, zen: [0.03, 0.05, 0.14], hor: [0.3, 0.16, 0.2], sun: [0.7, 0.32, 0.22], sunI: 0.3 },
  { el: 0, zen: [0.07, 0.11, 0.3], hor: [1.0, 0.44, 0.17], sun: [1.0, 0.42, 0.16], sunI: 1.15 },
  { el: 8, zen: [0.13, 0.22, 0.5], hor: [1.0, 0.6, 0.3], sun: [1.0, 0.6, 0.32], sunI: 2.1 },
  { el: 25, zen: [0.15, 0.34, 0.74], hor: [0.72, 0.8, 0.92], sun: [1.0, 0.86, 0.7], sunI: 2.2 },
  { el: 60, zen: [0.14, 0.36, 0.82], hor: [0.62, 0.78, 0.96], sun: [1.0, 0.96, 0.9], sunI: 2.4 },
];

/** Sun / moon direction for a local clock time (hours). x east, y up, z south. */
export function sunDirection(timeHours) {
  const t = ((timeHours % 24) + 24) % 24;
  const rise = 6;
  const set = 19.5;
  if (t >= rise && t <= set) {
    const u = (t - rise) / (set - rise);
    const az = ((90 + u * 180) * Math.PI) / 180;
    const el = (62 * Math.sin(Math.PI * u) * Math.PI) / 180;
    return { az, el, night: false, x: Math.sin(az) * Math.cos(el), y: Math.sin(el), z: -Math.cos(az) * Math.cos(el) };
  }
  // moon rides high in the south-east
  const u = t > set ? (t - set) / (24 - set + rise) : (t + 24 - set) / (24 - set + rise);
  const az = ((120 + u * 110) * Math.PI) / 180;
  const el = ((18 + 34 * Math.sin(Math.PI * u)) * Math.PI) / 180;
  return { az, el, night: true, x: Math.sin(az) * Math.cos(el), y: Math.sin(el), z: -Math.cos(az) * Math.cos(el) };
}

/** Resolve a weather preset (+ optional time override) into render / physics parameters. */
export function resolveEnvironment(preset, overrides = {}) {
  const p = { ...(typeof preset === 'string' ? WEATHER_PRESETS[preset] : preset), ...overrides };
  const sun = sunDirection(p.time);
  const elDeg = sun.night ? -18 : (sun.el * 180) / Math.PI;
  let a = SKY_KEYS[0];
  let b = SKY_KEYS[SKY_KEYS.length - 1];
  let t = 0;
  for (let i = 0; i < SKY_KEYS.length - 1; i++) {
    if (elDeg >= SKY_KEYS[i].el && elDeg <= SKY_KEYS[i + 1].el) {
      a = SKY_KEYS[i];
      b = SKY_KEYS[i + 1];
      t = (elDeg - a.el) / (b.el - a.el);
      break;
    }
  }
  if (elDeg < SKY_KEYS[0].el) {
    a = b = SKY_KEYS[0];
    t = 0;
  }
  if (elDeg > SKY_KEYS[SKY_KEYS.length - 1].el) {
    a = b = SKY_KEYS[SKY_KEYS.length - 1];
    t = 0;
  }
  const day = clamp((elDeg + 8) / 26, 0, 1);
  const grey = 0.045 + 0.6 * day;
  const oc = p.overcast ?? 0;
  let zenith = mix3(a.zen, b.zen, t);
  let horizon = mix3(a.hor, b.hor, t);
  let sunColor = mix3(a.sun, b.sun, t);
  let sunI = lerp(a.sunI, b.sunI, t);
  const greyCol = [grey * 0.92, grey * 0.97, grey * 1.05];
  zenith = mix3(zenith, greyCol.map((v) => v * 0.75), oc * 0.9);
  horizon = mix3(horizon, greyCol, oc * 0.82);
  sunI *= 1 - 0.86 * oc;
  const night = 1 - day;
  const fogColor = mix3(horizon, [grey * 1.05, grey * 1.08, grey * 1.12], oc * 0.5 + p.fog * 900);
  return {
    id: p.id,
    label: p.label,
    time: p.time,
    night,
    sunDir: [sun.x, sun.y, sun.z],
    sunIsMoon: sun.night,
    sunElevation: elDeg,
    sunColor: sunColor.map((v) => v * sunI),
    zenith,
    horizon,
    ambientSky: mix3(zenith, horizon, 0.45).map((v, i) => v * (0.62 + 0.22 * oc) + NIGHT_FLOOR[i] * night),
    ambientGround: mix3(horizon, [0.2, 0.17, 0.14], 0.6).map((v, i) => v * 0.36 + NIGHT_FLOOR[i] * night * 0.5),
    fogColor,
    fogDensity: p.fog,
    cloud: p.cloud,
    overcast: oc,
    rain: p.rain,
    snow: p.snow,
    wet: p.wet,
    wind: p.wind,
    mu: p.mu,
    headlights: night > 0.45 || oc > 0.6 || p.fog > 0.0001,
    exposure: lerp(2.2, 0.8, day),
    stars: clamp((night - 0.62) * 3, 0, 1) * (1 - oc),
    waveAmp: 0.35 + 0.9 * p.wind,
    wipers: p.rain > 0.05 || p.snow > 0.05,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. Rail-Forge custom route builder + share codec
// ─────────────────────────────────────────────────────────────────────────────
export const ROUTE_CODE_PREFIX = 'RAIL-ROUTE://v1:';

function b64urlEncode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = typeof btoa === 'function' ? btoa(bin) : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = typeof atob === 'function' ? atob(b64) : Buffer.from(b64, 'base64').toString('binary');
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** Compact, QR-friendly route code. Waypoints are quantised to 10 m. */
export function encodeRouteCode(spec) {
  const payload = {
    n: String(spec.name ?? 'Forge Route').slice(0, 24),
    p: spec.pair ?? '',
    s: spec.side ?? 1,
    w: (spec.waypoints ?? []).map((w) => [Math.round(w.x / 10), Math.round(w.z / 10)]),
    o: [spec.viaduct === false ? 0 : 1, spec.tunnel ? 1 : 0, spec.station ? 1 : 0],
    c: (spec.consist ?? []).map((v) => v.code).join(''),
    k: spec.trainKind ?? '',
  };
  return ROUTE_CODE_PREFIX + b64urlEncode(JSON.stringify(payload));
}

export function decodeRouteCode(code) {
  const text = String(code ?? '').trim();
  if (!text.startsWith(ROUTE_CODE_PREFIX)) throw new Error('Not a RAIL-ROUTE://v1 code');
  const payload = JSON.parse(b64urlDecode(text.slice(ROUTE_CODE_PREFIX.length)));
  if (!Array.isArray(payload.w) || payload.w.length < 0) throw new Error('Corrupt route payload');
  return {
    name: String(payload.n ?? 'Forge Route').slice(0, 24),
    pair: String(payload.p ?? ''),
    side: payload.s === -1 ? -1 : 1,
    waypoints: payload.w.map(([x, z]) => ({ x: x * 10, z: z * 10 })),
    viaduct: payload.o?.[0] !== 0,
    tunnel: !!payload.o?.[1],
    station: !!payload.o?.[2],
    consistCodes: String(payload.c ?? ''),
    trainKind: String(payload.k ?? ''),
  };
}

/**
 * Build a drivable custom edge between a diverge node and its merge node.
 * network  – the live rail network (nodes / edges)
 * spec     – { name, pair, waypoints:[{x,z}], viaduct, tunnel, station }
 * terrain  – (x,z) => ground height, used to keep the alignment clear of the ground
 */
export function buildForgeRoute(network, spec, terrain) {
  const pair = network.forgePairs.find((p) => p.id === spec.pair);
  if (!pair) throw new Error(`Unknown Rail-Forge junction pair "${spec.pair}"`);
  const n0 = network.nodes[pair.start];
  const n1 = network.nodes[pair.end];
  const dirIn = { dx: n0.tangent[0], dz: n0.tangent[1] };
  const dirOut = { dx: n1.tangent[0], dz: n1.tangent[1] };
  // keep the user's waypoints on the allowed side of the mainline chord
  const cx = n1.pos[0] - n0.pos[0];
  const cz = n1.pos[2] - n0.pos[2];
  const cl = Math.hypot(cx, cz) || 1;
  // unit normal pointing to the allowed side (side: +1 = left of travel, -1 = right)
  const nx = (cz / cl) * pair.side;
  const nz = (-cx / cl) * pair.side;
  const pts = [];
  for (const w of spec.waypoints ?? []) {
    let lat = (w.x - n0.pos[0]) * nx + (w.z - n0.pos[2]) * nz;
    const along = (w.x - n0.pos[0]) * (cx / cl) + (w.z - n0.pos[2]) * (cz / cl);
    lat = clamp(lat, 60, 2600);
    pts.push({
      x: n0.pos[0] + (cx / cl) * clamp(along, 150, cl - 150) + nx * lat,
      z: n0.pos[2] + (cz / cl) * clamp(along, 150, cl - 150) + nz * lat,
    });
  }
  // auto radius per waypoint from the adjacent leg lengths
  const all = [{ x: n0.pos[0], z: n0.pos[2] }, ...pts, { x: n1.pos[0], z: n1.pos[2] }];
  const wp = all.map((p, i) => {
    if (i === 0 || i === all.length - 1) return { ...p };
    const l1 = Math.hypot(p.x - all[i - 1].x, p.z - all[i - 1].z);
    const l2 = Math.hypot(all[i + 1].x - p.x, all[i + 1].z - p.z);
    return { ...p, r: clamp(0.34 * Math.min(l1, l2), 260, 2600) };
  });
  const path = solvePinnedRoute(wp, dirIn, dirOut, { spacing: 5, endRadius: 1400 });
  // vertical profile: clear the ground (viaduct) wherever a 3.5 % ruling grade allows it,
  // otherwise bore under it (tunnel); a deep valley is crossed on a high viaduct
  const y0 = n0.pos[1];
  const y1 = n1.pos[1];
  const n = path.n;
  const clear = spec.viaduct === false ? 1.5 : 7.5;
  const GMAX = 0.035;
  const ramp = clamp(path.length * 0.3, 120, 360);
  const cum = new Float32Array(n);
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(path.xz[i * 2] - path.xz[i * 2 - 2], path.xz[i * 2 + 1] - path.xz[i * 2 - 1]);
  const L = cum[n - 1];
  const ground = (i) => (terrain ? terrain(path.xz[i * 2], path.xz[i * 2 + 1]) : -Infinity);
  const lo = new Float32Array(n); // rail level wanted by the ground
  const hi = new Float32Array(n); // highest grade-limited profile between the pins
  const lw = new Float32Array(n); // lowest grade-limited profile between the pins
  for (let i = 0; i < n; i++) {
    const s = cum[i];
    const w = Math.min(smoothstep(0, ramp, s), smoothstep(0, ramp, L - s));
    const near = Math.min(smoothstep(0, 60, s), smoothstep(0, 60, L - s)); // leave the mainline formation quickly
    lo[i] = ground(i) + Math.max(0.3 + 1.1 * near, 0.3 + (clear - 0.3) * w);
    if (s < 60) lo[i] = Math.max(lo[i], y0); // leave the mainline level, never dip below the pin
    if (L - s < 60) lo[i] = Math.max(lo[i], y1);
    hi[i] = Math.min(y0 + GMAX * s, y1 + GMAX * (L - s));
    lw[i] = Math.max(y0 - GMAX * s, y1 - GMAX * (L - s));
    if (hi[i] < lw[i]) hi[i] = lw[i] = 0.5 * (hi[i] + lw[i]);
  }
  // smooth the wanted profile, then walk the line keeping every step within the ruling grade
  for (let pass = 0; pass < 2; pass++) {
    const tmp = Float32Array.from(lo);
    for (let i = 0; i < n; i++) {
      let acc = 0;
      let c = 0;
      for (let j = Math.max(0, i - 5); j <= Math.min(n - 1, i + 5); j++) {
        acc += tmp[j];
        c++;
      }
      lo[i] = acc / c;
    }
  }
  lo[0] = y0;
  lo[n - 1] = y1;
  const y = new Float32Array(n);
  y[0] = y0;
  for (let i = 1; i < n; i++) {
    const ds = cum[i] - cum[i - 1];
    const a = Math.max(lw[i], y[i - 1] - GMAX * ds);
    const b = Math.min(hi[i], y[i - 1] + GMAX * ds);
    y[i] = clamp(clamp(lo[i], lw[i], hi[i]), a, b); // the feasible window is never empty
  }
  y[n - 1] = y1;
  // bores where the grade-limited line has to pass under the ground (40 m or longer)
  const bore = new Uint8Array(n);
  const under = (k) => {
    if (!terrain) return false;
    const d = y[k] - ground(k);
    return k > 3 && k < n - 4 ? d < 0.25 : d < -0.6; // buried unless flagged as a bore
  };
  for (let i = 0; i < n; ) {
    if (!under(i)) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < n && under(j + 1)) j++;
    if (j - i + 1 >= 8) for (let k = i; k <= j; k++) bore[k] = 1;
    i = j + 1;
  }
  const id = `forge_${Date.now().toString(36)}`;
  const edge = buildEdgeFromPath(path, {
    id,
    name: spec.name ?? 'Forge Route',
    kind: 'custom',
    lineMax: 200,
    y,
    electrified: true,
    meta: { forge: true, pair: pair.id, tunnel: bore.some((v) => v === 1), station: !!spec.station },
  });
  edge.tunnel.set(bore);
  edge.from = pair.start;
  edge.to = pair.end;
  edge.meta.stops = spec.station
    ? [{ id: `${id}_st`, name: spec.name ?? 'Forge Halt', s: edge.length * 0.5, kind: 'forge' }]
    : [];
  return edge;
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. 60 Hz fly-by replay recorder / sampler
// ─────────────────────────────────────────────────────────────────────────────
export const REPLAY_CAR_STRIDE = 7; // x y z  fwdx fwdy fwdz  roll

export class ReplayRecorder {
  constructor(seconds = 60, hz = 60) {
    this.seconds = seconds;
    this.hz = hz;
    this.max = seconds * hz;
    this.frames = [];
    this.consist = null;
    this.kind = '';
    this.recording = false;
  }

  start(kind, consist) {
    this.frames = [];
    this.consist = consist.slice();
    this.kind = kind;
    this.recording = true;
  }

  stop() {
    this.recording = false;
  }

  /** poses: Float32Array(nCars * 7) — world position, forward unit vector, cant roll. */
  record(t, poses, speed) {
    if (!this.recording || !this.consist) return;
    this.frames.push({ t, cars: Float32Array.from(poses), speed });
    if (this.frames.length > this.max) this.frames.shift();
  }

  get secondsRecorded() {
    if (this.frames.length < 2) return 0;
    return this.frames[this.frames.length - 1].t - this.frames[0].t;
  }

  export(name = 'Fly-By Replay') {
    if (this.frames.length < 2) return null;
    const count = this.frames.length;
    const n = this.consist.length;
    const cars = new Float32Array(count * n * REPLAY_CAR_STRIDE);
    const times = new Float32Array(count);
    const speeds = new Float32Array(count);
    for (let f = 0; f < count; f++) {
      times[f] = this.frames[f].t;
      speeds[f] = this.frames[f].speed;
      cars.set(this.frames[f].cars, f * n * REPLAY_CAR_STRIDE);
    }
    return {
      v: 1,
      name,
      kind: this.kind,
      consist: this.consist.slice(),
      carCount: n,
      count,
      hz: this.hz,
      duration: times[count - 1] - times[0],
      createdAt: new Date().toISOString(),
      times,
      speeds,
      cars,
    };
  }
}

/** Interpolated car poses at replay time t (seconds from the start of the clip). */
export function sampleReplay(replay, t, out) {
  const { times, cars, count, carCount } = replay;
  const t0 = times[0];
  const t1 = times[count - 1];
  const tt = clamp(t0 + t, t0, t1);
  let lo = 0;
  let hi = count - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= tt) lo = mid;
    else hi = mid;
  }
  const span = times[hi] - times[lo];
  const u = span > 1e-6 ? (tt - times[lo]) / span : 0;
  const a = lo * carCount * REPLAY_CAR_STRIDE;
  const b = hi * carCount * REPLAY_CAR_STRIDE;
  const need = carCount * REPLAY_CAR_STRIDE;
  if (!out || out.length !== need) out = new Float32Array(need);
  for (let i = 0; i < need; i += REPLAY_CAR_STRIDE) {
    for (let k = 0; k < 3; k++) out[i + k] = lerp(cars[a + i + k], cars[b + i + k], u);
    let fx = lerp(cars[a + i + 3], cars[b + i + 3], u);
    let fy = lerp(cars[a + i + 4], cars[b + i + 4], u);
    let fz = lerp(cars[a + i + 5], cars[b + i + 5], u);
    const l = Math.hypot(fx, fy, fz) || 1;
    out[i + 3] = fx / l;
    out[i + 4] = fy / l;
    out[i + 5] = fz / l;
    out[i + 6] = lerp(cars[a + i + 6], cars[b + i + 6], u);
  }
  return { poses: out, speed: lerp(replay.speeds[lo], replay.speeds[hi], u), frame: lo };
}

// ─────────────────────────────────────────────────────────────────────────────
// 7. Inline SVG QR code encoder (byte mode, error-correction level M)
// ─────────────────────────────────────────────────────────────────────────────
const QR_ECC_M = [
  null,
  [26, 10, 1, 16, 0, 0],
  [44, 16, 1, 28, 0, 0],
  [70, 26, 1, 44, 0, 0],
  [100, 18, 2, 32, 0, 0],
  [134, 24, 2, 43, 0, 0],
  [172, 16, 4, 27, 0, 0],
  [196, 18, 4, 31, 0, 0],
  [242, 22, 2, 38, 2, 39],
  [292, 22, 3, 36, 2, 37],
  [346, 26, 4, 43, 1, 44],
  [404, 30, 1, 50, 4, 51],
  [466, 22, 6, 36, 2, 37],
  [532, 22, 8, 37, 1, 38],
  [581, 24, 4, 40, 5, 41],
  [655, 24, 5, 41, 5, 42],
  [733, 28, 7, 45, 3, 46],
  [815, 28, 10, 46, 1, 47],
  [901, 26, 9, 43, 4, 44],
  [991, 26, 3, 44, 11, 45],
  [1085, 26, 3, 41, 13, 42],
];
const QR_ALIGN = [
  null,
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let v = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = v;
    GF_LOG[v] = i;
    v <<= 1;
    if (v & 0x100) v ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}
const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]);

function rsGenerator(deg) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < deg; i++) {
    const next = new Uint8Array(poly.length + 1);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecLen) {
  const gen = rsGenerator(ecLen);
  const rem = new Uint8Array(ecLen);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    for (let j = 0; j < ecLen; j++) rem[j] ^= gfMul(gen[j + 1], factor);
  }
  return rem;
}

const QR_MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** Encode text (UTF-8, byte mode) into a QR matrix: { size, modules: Uint8Array(size*size), version }. */
export function qrEncodeMatrix(text) {
  const bytes = new TextEncoder().encode(String(text));
  let version = 0;
  for (let v = 1; v <= 20; v++) {
    const [, ecPerBlock, g1, d1, g2, d2] = QR_ECC_M[v];
    const dataCap = g1 * d1 + g2 * d2;
    const headerBits = 4 + (v < 10 ? 8 : 16);
    if (dataCap * 8 - headerBits >= bytes.length * 8) {
      version = v;
      break;
    }
  }
  if (!version) throw new Error(`QR payload too large (${bytes.length} bytes; max ≈ 361)`);
  const [total, ecPerBlock, g1, d1, g2, d2] = QR_ECC_M[version];
  const dataCap = g1 * d1 + g2 * d2;

  // bit stream
  const bits = [];
  const push = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  push(0, Math.min(4, dataCap * 8 - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  const data = new Uint8Array(dataCap);
  for (let i = 0; i < bits.length; i++) data[i >> 3] |= bits[i] << (7 - (i & 7));
  for (let i = bits.length >> 3, k = 0; i < dataCap; i++, k++) data[i] = k % 2 === 0 ? 0xec : 0x11;

  // split into blocks, compute EC, interleave
  const blocks = [];
  const ecs = [];
  let off = 0;
  for (let b = 0; b < g1 + g2; b++) {
    const len = b < g1 ? d1 : d2;
    const blk = data.subarray(off, off + len);
    off += len;
    blocks.push(blk);
    ecs.push(rsRemainder(blk, ecPerBlock));
  }
  const codewords = new Uint8Array(total);
  let w = 0;
  const maxData = Math.max(d1, d2);
  for (let i = 0; i < maxData; i++) for (const blk of blocks) if (i < blk.length) codewords[w++] = blk[i];
  for (let i = 0; i < ecPerBlock; i++) for (const ec of ecs) codewords[w++] = ec[i];
  const stream = new Uint8Array(total * 8);
  for (let i = 0; i < total; i++) for (let b = 0; b < 8; b++) stream[i * 8 + b] = (codewords[i] >>> (7 - b)) & 1;

  const size = 17 + version * 4;
  const modules = new Uint8Array(size * size);
  const isFunc = new Uint8Array(size * size);
  const set = (x, y, dark) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    modules[y * size + x] = dark ? 1 : 0;
    isFunc[y * size + x] = 1;
  };
  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, d !== 2 && d !== 4);
      }
  };
  finder(3, 3);
  finder(size - 4, 3);
  finder(3, size - 4);
  for (let i = 0; i < size; i++) {
    if (!isFunc[6 * size + i]) set(i, 6, i % 2 === 0);
    if (!isFunc[i * size + 6]) set(6, i, i % 2 === 0);
  }
  const align = QR_ALIGN[version];
  for (let a = 0; a < align.length; a++)
    for (let b = 0; b < align.length; b++) {
      if ((a === 0 && b === 0) || (a === 0 && b === align.length - 1) || (a === align.length - 1 && b === 0)) continue;
      const cx = align[b];
      const cy = align[a];
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  // reserve format-info modules
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      set(i, 8, false);
      set(8, i, false);
    }
  }
  for (let i = 0; i < 8; i++) {
    set(size - 1 - i, 8, false);
    set(8, size - 1 - i, false);
  }
  set(8, size - 8, true); // dark module
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const vbits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = (vbits >>> i) & 1;
      const p = size - 11 + (i % 3);
      const q = Math.floor(i / 3);
      set(p, q, bit);
      set(q, p, bit);
    }
  }

  const build = (mask) => {
    const m = modules.slice();
    let k = 0;
    let up = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        const y = up ? size - 1 - vert : vert;
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          if (isFunc[y * size + x]) continue;
          let dark = k < stream.length ? stream[k++] : 0;
          if (QR_MASKS[mask](x, y)) dark ^= 1;
          m[y * size + x] = dark;
        }
      }
      up = !up;
    }
    // format info (EC level M = 0b00)
    const dat = (0b00 << 3) | mask;
    let rem = dat << 10;
    for (let i = 14; i >= 10; i--) if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
    const fbits = ((dat << 10) | rem) ^ 0x5412;
    const bit = (i) => ((fbits >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) m[i * size + 8] = bit(i) ? 1 : 0;
    m[7 * size + 8] = bit(6) ? 1 : 0;
    m[8 * size + 8] = bit(7) ? 1 : 0;
    m[8 * size + 7] = bit(8) ? 1 : 0;
    for (let i = 9; i < 15; i++) m[8 * size + (14 - i)] = bit(i) ? 1 : 0;
    for (let i = 0; i < 8; i++) m[8 * size + (size - 1 - i)] = bit(i) ? 1 : 0;
    for (let i = 8; i < 15; i++) m[(size - 15 + i) * size + 8] = bit(i) ? 1 : 0;
    m[(size - 8) * size + 8] = 1;
    return m;
  };

  const penalty = (m) => {
    let score = 0;
    const at = (x, y) => m[y * size + x];
    const runScore = (get) => {
      let run = 1;
      let prev = get(0);
      for (let i = 1; i < size; i++) {
        const cur = get(i);
        if (cur === prev) {
          run++;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else {
          run = 1;
          prev = cur;
        }
      }
    };
    const patScore = (get) => {
      for (let i = 0; i + 10 < size; i++) {
        const a = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(get);
        const p1 = a[0] && !a[1] && a[2] && a[3] && a[4] && !a[5] && a[6] && !a[7] && !a[8] && !a[9] && !a[10];
        const p2 = !a[0] && !a[1] && !a[2] && !a[3] && a[4] && !a[5] && a[6] && a[7] && a[8] && !a[9] && a[10];
        if (p1 || p2) score += 40;
      }
    };
    for (let y = 0; y < size; y++) {
      runScore((i) => at(i, y));
      patScore((i) => at(i, y));
    }
    for (let x = 0; x < size; x++) {
      runScore((i) => at(x, i));
      patScore((i) => at(x, i));
    }
    for (let y = 0; y < size - 1; y++)
      for (let x = 0; x < size - 1; x++) {
        const c = at(x, y);
        if (c === at(x + 1, y) && c === at(x, y + 1) && c === at(x + 1, y + 1)) score += 3;
      }
    let dark = 0;
    for (let i = 0; i < m.length; i++) dark += m[i];
    const pct = (dark * 100) / m.length;
    score += Math.floor(Math.abs(pct - 50) / 5) * 10;
    return score;
  };

  let best = null;
  let bestScore = Infinity;
  let bestMask = 0;
  for (let mask = 0; mask < 8; mask++) {
    const m = build(mask);
    const sc = penalty(m);
    if (sc < bestScore) {
      bestScore = sc;
      best = m;
      bestMask = mask;
    }
  }
  return { size, modules: best, version, mask: bestMask };
}

/** Render text as a crisp inline SVG QR code (dark modules as one path). */
export function qrToSvg(text, opts = {}) {
  const { size, modules, version } = qrEncodeMatrix(text);
  const margin = opts.margin ?? 3;
  const dim = size + margin * 2;
  let d = '';
  for (let y = 0; y < size; y++) {
    let x = 0;
    while (x < size) {
      if (modules[y * size + x]) {
        let w = 1;
        while (x + w < size && modules[y * size + x + w]) w++;
        d += `M${x + margin} ${y + margin}h${w}v1h-${w}z`;
        x += w;
      } else x++;
    }
  }
  const fg = opts.dark ?? '#060913';
  const bg = opts.light ?? '#ffffff';
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="${dim}" height="${dim}" fill="${bg}"/><path d="${d}" fill="${fg}"/></svg>`,
    modules: size,
    version,
  };
}
