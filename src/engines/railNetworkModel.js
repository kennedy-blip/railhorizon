/**
 * railNetworkModel.js
 * RAIL-HORIZON: TRANSCONTINENTAL — Pure ES2024 (no TypeScript)
 *
 * The 48 km transcontinental rail network: a closed clothoid mainline loop through four
 * biomes, three station loops, the six-track Red-Rock freight yard and the Red-Rock Gorge
 * branch — expressed as a graph of nodes (turnouts / throats) and track edges.
 *
 * Also provides the path model (a train occupies a chain of edges with a head position),
 * switch following, block division and signal placement.
 */
import {
  solveClothoidRoute,
  solvePinnedRoute,
  buildEdgeFromPath,
  finalizeEdge,
  sliceEdge,
  edgeSample,
  edgeFrame,
  projectOnEdge,
  integrateGradeProfile,
  clamp,
  smoothstep,
} from './routeBuilderReplayEngine.js';

export const BIOMES = [
  { id: 0, key: 'harbor', name: 'Neon Harbor Megacity', icon: '🌆', color: '#00F0FF' },
  { id: 1, key: 'coast', name: 'Sunset Coastal Cliffs', icon: '🌅', color: '#F59E0B' },
  { id: 2, key: 'canyon', name: 'Red-Rock Canyon', icon: '🏜️', color: '#F97316' },
  { id: 3, key: 'alpine', name: 'Alpine Viaducts', icon: '🏔️', color: '#A5F3FC' },
];

// Sector boundaries in degrees of atan2(z, x)  (x east, z south) — canyon|coast|harbor|alpine
const SECTOR_EDGES = [-147, -45, 55, 133, 213];
const SECTOR_BIOME = [2, 1, 0, 3, 2]; // biome on the low side of each boundary
const SECTOR_BLEND = 12;

/** Smooth biome weights [harbor, coast, canyon, alpine] at a world position. */
export function biomeWeights(x, z, out = [0, 0, 0, 0]) {
  let deg = (Math.atan2(z, x) * 180) / Math.PI;
  if (deg < SECTOR_EDGES[0]) deg += 360;
  out[0] = out[1] = out[2] = out[3] = 0;
  for (let i = 0; i < 4; i++) {
    const b = SECTOR_EDGES[i];
    if (deg >= b + SECTOR_BLEND && deg < SECTOR_EDGES[i + 1] - SECTOR_BLEND) {
      out[SECTOR_BIOME[i]] = 1;
      return out;
    }
    if (deg >= b - SECTOR_BLEND && deg < b + SECTOR_BLEND) {
      // low side of the boundary belongs to the previous sector
      const t = smoothstep(b - SECTOR_BLEND, b + SECTOR_BLEND, deg);
      out[SECTOR_BIOME[(i + 3) % 4]] = 1 - t;
      out[SECTOR_BIOME[i]] = t;
      return out;
    }
  }
  out[2] = 1;
  return out;
}

export function dominantBiome(x, z) {
  const w = biomeWeights(x, z);
  let best = 0;
  for (let i = 1; i < 4; i++) if (w[i] > w[best]) best = i;
  return best;
}

// Mainline corner points (km, x east / z south) with clothoid-arc-clothoid radii (m).
const MAINLINE_WAYPOINTS = [
  [-5.2, 5.6, 1800], // SW — alpine descent meets the harbor plain
  [-2.6, 6.9, 5000], // harbor west
  [2.4, 6.9, 2500], // harbor east
  [6.4, 5.4, 2200], // SE
  [7.4, 2.6, 3000], // coast south
  [7.4, -0.6, 2500], // coast north
  [8.45, -2.45, 1400], // cliff wiggle 1
  [7.3, -3.9, 2000], // cliff wiggle 2
  [6.6, -5.6, 1600], // NE
  [4.6, -6.8, 4000], // canyon east
  [-4.6, -6.8, 3000], // canyon west
  [-6.4, -5.4, 1600], // NW
  [-6.9, -3.0, 2500], // alpine north
  [-6.9, 3.4, 3000], // alpine south
];

// Vertical profile anchors: [x km, z km, elevation m]
const ELEV_ANCHORS = [
  [-2.6, 6.9, 42],
  [-1.6, 6.9, 20],
  [-0.8, 6.9, 14],
  [0.8, 6.9, 14],
  [2.0, 6.9, 14],
  [4.5, 6.15, 22],
  [6.2, 5.6, 30],
  [7.4, 2.6, 52],
  [7.4, 1.5, 62],
  [7.4, 0.5, 62],
  [7.4, -0.6, 66],
  [8.45, -2.45, 88],
  [7.3, -3.9, 108],
  [6.6, -5.6, 128],
  [4.6, -6.8, 158],
  [3.0, -6.8, 165],
  [-2.6, -6.8, 165],
  [-4.6, -6.8, 150],
  [-6.4, -5.4, 95],
  [-6.75, -3.78, 85],
  [-6.85, -3.18, 85],
  [-6.9, -3.0, 88],
  [-6.9, -2.5, 104.5],
  [-6.9, -1.9, 124.3],
  [-6.9, -1.6, 134.2],
  [-6.9, 0.2, 193.6],
  [-6.9, 0.9, 207],
  [-6.9, 1.8, 207],
  [-6.9, 3.4, 187],
];

// Extra mainline stations carry a `level` elevation; the profile is made level over the whole platform.
const LEVEL_PAD = 140; // m of level track kept beyond each end of a platform (vertical curves live in the pad)

const YARD_LEAD_OFFSET = 14; // m, yard lead / bypass centre spacing from the mainline
const YARD_TRACK_SPACING = 6;
const YARD_TRACKS = 6;

export const SIDING_OFFSET = 8.5; // m between mainline and station loop track

function offsetTrack(full, s0, s1, offsetFn, meta) {
  const n = Math.max(2, Math.ceil((s1 - s0) / 2.5) + 1);
  const xz = new Float32Array(n * 2);
  const y = new Float32Array(n);
  const tmp = {};
  for (let i = 0; i < n; i++) {
    const s = Math.min(s1, s0 + (i * (s1 - s0)) / (n - 1));
    edgeSample(full, s, tmp);
    const off = offsetFn(s - s0, s1 - s0);
    const rl = Math.hypot(tmp.tx, tmp.tz) || 1;
    xz[i * 2] = tmp.x + (tmp.tz / rl) * off;
    xz[i * 2 + 1] = tmp.z + (-tmp.tx / rl) * off;
    y[i] = tmp.y;
  }
  const path = { n, xz, curv: new Float32Array(n), length: s1 - s0 };
  return buildEdgeFromPath(path, { ...meta, y, computeCurvature: true });
}

export function assignBlocks(edge, maxLen = 1500) {
  const blocks = [];
  let s0 = 0;
  while (s0 < edge.length - 1) {
    let s1 = Math.min(edge.length, s0 + maxLen);
    if (edge.length - s1 > 0 && edge.length - s1 < 400) s1 = edge.length;
    blocks.push({ index: blocks.length, s0, s1, edge });
    s0 = s1;
  }
  edge.blocks = blocks;
  return blocks;
}

/** Build the complete rail network. */
export function buildRailNetwork(opts = {}) {
  const targetLength = opts.length ?? 48000;
  const raw = MAINLINE_WAYPOINTS.map(([x, z, r]) => ({ x: x * 1000, z: z * 1000, r }));
  const probe = solveClothoidRoute(raw, { closed: true, spacing: 20, step: 1 });
  const scale = targetLength / probe.length;
  const K = 1000 * scale;
  const wps = MAINLINE_WAYPOINTS.map(([x, z, r]) => ({ x: x * K, z: z * K, r: r * scale }));
  const path = solveClothoidRoute(wps, { closed: true, spacing: 5, step: 0.5 });

  const full = buildEdgeFromPath(path, {
    id: 'main_full',
    name: 'Transcontinental Mainline',
    kind: 'main',
    lineMax: 320,
    y: 0,
    smoothCurvature: false,
    closure: path.length - (path.n - 1) * 5,
  });
  const sAt = (px, pz) => projectOnEdge(full, px * K, pz * K).s;
  const idxAt = (s) => {
    let lo = 0;
    let hi = full.n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (full.cum[mid] <= s) lo = mid;
      else hi = mid;
    }
    return full.cum[hi] - s < s - full.cum[lo] ? hi : lo;
  };

  // ── vertical profile (trapezoidal ruling grades, level stations) ──────────
  const anchors = ELEV_ANCHORS.map(([px, pz, y]) => [sAt(px, pz), y]);
  anchors.unshift([0, 115]);
  anchors.push([full.length, 115]);

  // ── junction positions along the mainline ─────────────────────────────────
  const J = {
    harborW: sAt(-0.65, 6.9),
    harborE: sAt(0.65, 6.9),
    coastW: sAt(7.4, 1.95),
    coastE: sAt(7.4, 0.05),
    yardA: sAt(2.05, -6.8),
    yardB: sAt(-2.59, -6.8),
    gorge: sAt(-3.0, -6.8),
    gorgeM: sAt(-6.675, -4.08),
    summitW: sAt(-6.9, 0.55),
    summitE: sAt(-6.9, 2.5),
  };
  const YARD = { lead: 700, throat: 420, body: 2400 };
  J.yardTE = J.yardA + YARD.lead;
  J.yardTW = J.yardTE + YARD.throat * 2 + YARD.body;

  // `at` = a point on the mainline (km); `s0` = platform start in mainline metres; `edge` + `s` = a stop on a branch line.
  // `level` = elevation of a dead-level platform section; size 1–3 drives the passenger demand,
  // `freight` marks the cargo terminals, `line` names the route the station belongs to.
  const stationsDef = [
    { id: 'harbor', name: 'Neon Harbor Central', at: [0.0, 6.9], len: 400, siding: 'harbor_p2', side: 1, biome: 0, size: 3, freight: true, line: 'main' },
    { id: 'skyport', name: 'Skyport Terminal', edge: 'airport_line_2', s: 5638, len: 400, walkSide: 1, biome: 1, size: 3, freight: true, line: 'airport' },
    { id: 'kelp', name: 'Kelp Bay', at: [4.5, 6.15], len: 300, level: 22, side: 0, biome: 0, size: 1, freight: false, line: 'main' },
    { id: 'coast', name: 'Sunset Cove', at: [7.4, 1.0], len: 380, siding: 'coast_siding', side: -1, biome: 1, size: 2, freight: false, line: 'main' },
    { id: 'redrock', name: 'Red-Rock Junction', at: [2.5, -6.8], len: 380, siding: null, side: 0, biome: 2, size: 2, freight: true, line: 'main' },
    { id: 'camel', name: 'Camel Wells', edge: 'desert_line', s: 1348, len: 260, walkSide: -1, biome: 2, size: 1, freight: true, line: 'desert' },
    { id: 'mirage', name: 'Mirage Oasis', edge: 'desert_line', s: 3988, len: 300, walkSide: -1, biome: 2, size: 1, freight: false, line: 'desert' },
    { id: 'edelweiss', name: 'Edelweiss Valley', at: [-6.8, -3.48], len: 300, siding: null, side: 0, biome: 3, size: 2, freight: false, line: 'main' },
    { id: 'summit', name: 'Alpen-Spitze', at: [-6.9, 1.4], len: 340, siding: 'summit_siding', side: 1, biome: 3, size: 2, freight: false, line: 'main' },
    { id: 'pelican', name: 'Pelican Point', at: [7.3, -3.9], len: 300, level: 108, side: 0, biome: 1, size: 1, freight: false, line: 'main' },
  ];
  for (const st of stationsDef) {
    if (st.s0 !== undefined) st.sMain = st.s0 + st.len - 12;
    else if (st.at) st.sMain = sAt(st.at[0], st.at[1]) + st.len * 0.5 - 12; // stop marker at the far end of the platform
    if (st.level !== undefined) anchors.push([st.sMain - st.len - LEVEL_PAD, st.level], [st.sMain + LEVEL_PAD, st.level]);
  }
  anchors.sort((a, b) => a[0] - b[0]);
  full.y.set(integrateGradeProfile(anchors, full.cum));

  // ── line speed, tunnels ───────────────────────────────────────────────────
  const sSummitEnd = stationsDef.find((st) => st.id === 'summit').sMain + 60;
  const lineMaxRanges = [
    [0, sAt(-2.6, 6.9) - 250, 200],
    [J.harborW - 250, J.harborE + 250, 200],
    [J.coastW - 250, J.coastE + 250, 200],
    [sAt(3.3, -6.8), sAt(-3.1, -6.8), 160],
    [sAt(-3.1, -6.8), sAt(-6.4, -5.4), 200],
    [sAt(-6.4, -5.4) - 200, sSummitEnd, 160],
    [J.summitW - 150, J.summitE + 150, 120],
    [sSummitEnd, full.length, 200],
  ];
  const tunnelRanges = [
    [sAt(-6.9, -2.7), sAt(-6.9, -1.78)],
    [sAt(-6.35, 4.4), sAt(-4.95, 5.95)],
    [sAt(-3.35, -6.8), sAt(-4.25, -6.7)],
  ];
  finalizeEdge(full, {
    lineMaxRanges,
    tunnelRanges,
    biomeFn: dominantBiome,
    smoothCurvature: false,
  });

  // ── graph assembly ────────────────────────────────────────────────────────
  const edges = {};
  const nodes = {};
  const edgeList = [];
  const nodeList = [];
  const addEdge = (e) => {
    e.index = edgeList.length;
    edges[e.id] = e;
    edgeList.push(e);
    return e;
  };
  const addNode = (id, name, sMain, kind = 'through') => {
    const i = idxAt(sMain);
    const node = {
      id,
      name,
      kind,
      sMain,
      index: nodeList.length,
      pos: [full.x[i], full.y[i], full.z[i]],
      tangent: [full.tx[i], full.tz[i]],
      ins: [],
      outs: [],
      labels: [],
      inLabels: [],
      switchOut: 0,
      switchIn: 0,
    };
    nodes[id] = node;
    nodeList.push(node);
    return node;
  };

  const order = ['summitE', 'harborW', 'harborE', 'coastW', 'coastE', 'yardA', 'yardB', 'gorge', 'gorgeM', 'summitW'];
  const names = {
    summitE: 'Alpen-Spitze South Junction',
    harborW: 'Harbor West Junction',
    harborE: 'Harbor East Junction',
    coastW: 'Sunset Cove West Junction',
    coastE: 'Sunset Cove East Junction',
    yardA: 'Red-Rock Yard East Throat',
    yardB: 'Red-Rock Yard West Throat',
    gorge: 'Red-Rock Gorge Junction',
    gorgeM: 'Gorge Merge Junction',
    summitW: 'Alpen-Spitze North Junction',
  };
  for (const id of order) addNode(id, names[id], J[id]);

  // mainline edges between consecutive junction nodes (wrapping around the loop)
  const mainIds = [];
  for (let k = 0; k < order.length; k++) {
    const a = order[k];
    const b = order[(k + 1) % order.length];
    let i0 = idxAt(J[a]);
    let i1 = idxAt(J[b]);
    if (i1 <= i0) i1 += full.n - 1; // wrap through the loop seam
    const e = sliceEdge(full, i0, i1, {
      id: `main_${k}`,
      name: `Mainline ${k + 1}`,
      kind: 'main',
      index: k,
      from: a,
      to: b,
      lineMax: 320,
      electrified: true,
      meta: { sMain0: full.cum[i0], sMain1: full.cum[i0] + (full.cum[i1] - full.cum[i0]) },
    });
    addEdge(e);
    mainIds.push(e.id);
    nodes[a].outs.push(e.id);
    nodes[b].ins.push(e.id);
  }

  // station loops (parallel sidings)
  const makeSiding = (id, name, from, to, side, ramp = 350) => {
    const s0 = J[from];
    const s1 = J[to];
    const e = offsetTrack(
      full,
      s0,
      s1,
      (d, total) => side * SIDING_OFFSET * smoothstep(0, ramp, d) * (1 - smoothstep(total - ramp, total, d)),
      {
        id,
        name,
        kind: 'siding',
        lineMax: 120,
        lineMaxRanges: [
          [0, ramp + 60, 80],
          [s1 - s0 - ramp - 60, s1 - s0, 80],
        ],
        electrified: true,
        from,
        to,
        biomeFn: dominantBiome,
      },
    );
    addEdge(e);
    nodes[from].outs.push(e.id);
    nodes[to].ins.push(e.id);
    return e;
  };
  makeSiding('harbor_p2', 'Harbor Platform 2 Loop', 'harborW', 'harborE', 1);
  makeSiding('coast_siding', 'Pelican Bay Cliff Siding', 'coastW', 'coastE', -1);
  makeSiding('summit_siding', 'Alpen-Spitze Summit Loop', 'summitW', 'summitE', 1, 280);

  // Red-Rock freight yard (inside of the mainline): lead → throat fan → 6 tracks → throat → lead
  addNode('yardTE', 'Red-Rock Yard East Ladder', J.yardTE, 'throat');
  addNode('yardTW', 'Red-Rock Yard West Ladder', J.yardTW, 'throat');
  const leadOffset = (d) => YARD_LEAD_OFFSET * smoothstep(0, 520, d);
  const eLead = offsetTrack(full, J.yardA, J.yardTE, leadOffset, {
    id: 'yard_lead_e',
    name: 'Yard East Lead',
    kind: 'yard',
    lineMax: 80,
    from: 'yardA',
    to: 'yardTE',
    biomeFn: dominantBiome,
  });
  addEdge(eLead);
  nodes.yardA.outs.push(eLead.id);
  nodes.yardTE.ins.push(eLead.id);
  const eBypass = offsetTrack(full, J.yardTE, J.yardTW, () => YARD_LEAD_OFFSET, {
    id: 'yard_bypass',
    name: 'Yard Bypass Track',
    kind: 'yard',
    lineMax: 160,
    electrified: true,
    from: 'yardTE',
    to: 'yardTW',
    biomeFn: dominantBiome,
  });
  addEdge(eBypass);
  nodes.yardTE.outs.push(eBypass.id);
  nodes.yardTW.ins.push(eBypass.id);
  for (let k = 1; k <= YARD_TRACKS; k++) {
    const L = 150 + 45 * k;
    const total = J.yardTW - J.yardTE;
    const e = offsetTrack(
      full,
      J.yardTE,
      J.yardTW,
      (d) => YARD_LEAD_OFFSET + YARD_TRACK_SPACING * k * smoothstep(0, L, d) * (1 - smoothstep(total - L, total, d)),
      {
        id: `yard_t${k}`,
        name: `Yard Track ${k}`,
        kind: 'yard',
        lineMax: 60,
        from: 'yardTE',
        to: 'yardTW',
        biomeFn: dominantBiome,
        meta: { yardTrack: k },
      },
    );
    addEdge(e);
    nodes.yardTE.outs.push(e.id);
    nodes.yardTW.ins.push(e.id);
  }
  const eLeadW = offsetTrack(full, J.yardTW, J.yardB, (d, total) => YARD_LEAD_OFFSET * (1 - smoothstep(total - 520, total, d)), {
    id: 'yard_lead_w',
    name: 'Yard West Lead',
    kind: 'yard',
    lineMax: 80,
    from: 'yardTW',
    to: 'yardB',
    biomeFn: dominantBiome,
  });
  addEdge(eLeadW);
  nodes.yardTW.outs.push(eLeadW.id);
  nodes.yardB.ins.push(eLeadW.id);

  // ── new lines ──────────────────────────────────────────────────────────────
  // A branch line pinned to two mainline junction nodes; `via` = [[x km, z km, radius m], …].
  const addBranch = ({ id, name, from, to, via, lineMax, anchors: yAnchors, meta = {} }) => {
    const n0 = nodes[from];
    const n1 = nodes[to];
    const pts = via.map(([x, z, r]) => ({ x: x * K, z: z * K, r: r * scale }));
    pts.unshift({ x: n0.pos[0], z: n0.pos[2] });
    pts.push({ x: n1.pos[0], z: n1.pos[2] });
    const path = solvePinnedRoute(pts, { dx: n0.tangent[0], dz: n0.tangent[1] }, { dx: n1.tangent[0], dz: n1.tangent[1] }, {
      spacing: 5,
      endRadius: 1500,
    });
    const e = buildEdgeFromPath(path, {
      id,
      name,
      kind: 'branch',
      lineMax,
      electrified: true,
      elevationAnchors: yAnchors(path.length, n0.pos[1], n1.pos[1]),
      from,
      to,
      biomeFn: dominantBiome,
      meta,
    });
    addEdge(e);
    nodes[from].outs.push(e.id);
    nodes[to].ins.push(e.id);
    return e;
  };
  // a junction node in the middle of a branch line (for Rail-Forge loops)
  const addBranchNode = (id, name, edge, s) => {
    const f = edgeSample(edge, s, {});
    const node = {
      id,
      name,
      kind: 'through',
      sMain: -1,
      index: nodeList.length,
      pos: [f.x, f.y, f.z],
      tangent: [f.tx, f.tz],
      ins: [],
      outs: [],
      labels: [],
      inLabels: [],
      switchOut: 0,
      switchIn: 0,
    };
    nodes[id] = node;
    nodeList.push(node);
    return node;
  };
  // Skyport Line: Harbor East Junction → airport plateau (Skyport Terminal) → Sunset Cove West Junction
  {
    const whole = addBranch({
      id: 'airport_line',
      name: 'Skyport Line',
      from: 'harborE',
      to: 'coastW',
      via: [
        [3.0, 6.2, 1500],
        [5.2, 4.8, 1500],
        [6.55, 3.7, 1300],
      ],
      lineMax: 200,
      // low along the harbor plain, 2.5 % viaduct climb to the terminal plateau, level across it,
      // 2.3 % down to the coast and then up the same 1.2 % as the mainline into Sunset Cove West Junction
      anchors: (L, y0, y1) => [
        [0, y0],
        [2000, y0],
        [5080, 91],
        [6600, 91],
        [L - 400, y1 - 4.8],
        [L, y1],
      ],
    });
    // split at two junction nodes so Rail-Forge loops can leave and rejoin the line
    const iA = Math.round(900 / whole.spacing);
    const iB = Math.round(7300 / whole.spacing);
    const parts = [
      ['airport_line_1', 0, iA, 'harborE', 'airportS'],
      ['airport_line_2', iA, iB, 'airportS', 'airportN'],
      ['airport_line_3', iB, whole.n - 1, 'airportN', 'coastW'],
    ];
    addBranchNode('airportS', 'Skyport South Junction', whole, whole.cum[iA]);
    addBranchNode('airportN', 'Skyport North Junction', whole, whole.cum[iB]);
    // stations on the middle section give their position in whole-line metres
    stationsDef.find((st) => st.edge === 'airport_line_2').offset = whole.cum[iA];
    for (const [id, a, b, from, to] of parts) {
      const e = sliceEdge(whole, a, b, { id, name: 'Skyport Line', index: 0, from, to, meta: { line: 'airport' } });
      addEdge(e);
      nodes[from].outs.push(e.id);
      nodes[to].ins.push(e.id);
    }
    nodes.harborE.outs.splice(nodes.harborE.outs.indexOf('airport_line'), 1);
    nodes.coastW.ins.splice(nodes.coastW.ins.indexOf('airport_line'), 1);
    edgeList.splice(edgeList.indexOf(whole), 1);
    delete edges.airport_line;
    edgeList.forEach((e, i) => (e.index = i));
  }
  // Desert Line: Red-Rock yard east throat → dune country (Camel Wells, Mirage Oasis) → yard west throat
  addBranch({
    id: 'desert_line',
    name: 'Desert Line',
    from: 'yardA',
    to: 'yardB',
    via: [
      [0.65, -7.4, 1200],
      [-0.25, -7.8, 1200],
      [-1.19, -7.4, 1200],
    ],
    lineMax: 160,
    anchors: (L, y0, y1) => [
      [0, y0],
      [L, y1],
    ],
    meta: { line: 'desert' },
  });

  // Red-Rock Gorge branch (outside of the mainline) — the runaway tanker line
  {
    const n0 = nodes.gorge;
    const n1 = nodes.gorgeM;
    const g = (x, z, r) => ({ x: x * K, z: z * K, r: r * scale });
    const pts = [g(-3.0, -6.8, 1500), g(-4.7, -8.1, 1500), g(-6.4, -8.4, 1500), g(-7.9, -7.5, 1500), g(-7.8, -5.8, 1500), g(-6.675, -4.08, 2000)];
    pts[0].x = n0.pos[0];
    pts[0].z = n0.pos[2];
    pts[pts.length - 1].x = n1.pos[0];
    pts[pts.length - 1].z = n1.pos[2];
    const gpath = solvePinnedRoute(pts, { dx: n0.tangent[0], dz: n0.tangent[1] }, { dx: n1.tangent[0], dz: n1.tangent[1] }, {
      spacing: 5,
      endRadius: 1500,
    });
    const y0 = n0.pos[1];
    const y1 = n1.pos[1];
    const L = gpath.length;
    const descentLen = (y0 - 76) / 0.024; // ruling grade 2.4 % down to the valley floor
    const bridgeS = 250 + descentLen + 220;
    const e = buildEdgeFromPath(gpath, {
      id: 'gorge_branch',
      name: 'Red-Rock Gorge Branch',
      kind: 'branch',
      lineMax: 145,
      elevationAnchors: [
        [0, y0],
        [250, y0 - 1],
        [250 + descentLen, 75],
        [bridgeS + 520, 75],
        [L - 700, y1 - 1.5],
        [L, y1],
      ],
      from: 'gorge',
      to: 'gorgeM',
      biomeFn: dominantBiome,
      meta: { bridgeS, bridgeLen: 620, runawaySpawnS: 700 },
    });
    addEdge(e);
    nodes.gorge.outs.push(e.id);
    nodes.gorgeM.ins.push(e.id);
  }

  // ── node kinds, labels and default switch positions ───────────────────────
  {
    const te = nodes.yardTE;
    const tw = nodes.yardTW;
    const le = edges.yard_lead_e;
    const lw = edges.yard_lead_w;
    te.pos = [le.x[le.n - 1], le.y[le.n - 1], le.z[le.n - 1]];
    te.tangent = [le.tx[le.n - 1], le.tz[le.n - 1]];
    tw.pos = [lw.x[0], lw.y[0], lw.z[0]];
    tw.tangent = [lw.tx[0], lw.tz[0]];
  }
  for (const node of nodeList) {
    node.ins = node.ins.map((id) => edges[id]);
    node.outs = node.outs.map((id) => edges[id]);
    if (node.outs.length > 1) node.kind = 'diverge';
    else if (node.ins.length > 1) node.kind = 'merge';
    const label = (e) =>
      e.kind === 'main' ? 'MAINLINE' : e.id === 'harbor_p2' ? 'PLATFORM 2' : e.id === 'coast_siding' ? 'CLIFF SIDING' : e.id === 'summit_siding' ? 'SUMMIT LOOP' : e.id === 'yard_bypass' ? 'YARD BYPASS' : e.id === 'gorge_branch' ? 'GORGE BRANCH' : e.id === 'yard_lead_e' || e.id === 'yard_lead_w' ? 'FREIGHT YARD' : e.kind === 'custom' ? (e.name || 'FORGE ROUTE').toUpperCase() : e.kind === 'yard' ? `TRACK ${e.meta.yardTrack}` : e.name.toUpperCase();
    node.labels = node.outs.map(label);
    node.inLabels = node.ins.map(label);
    node.switchOut = 0;
    node.switchIn = 0;
  }
  // the yard throat starts on the bypass; diverge nodes start on the mainline (index 0)

  // ── stations ──────────────────────────────────────────────────────────────
  const stations = [];
  const tmp = {};
  for (const def of stationsDef) {
    const st = {
      id: def.id,
      name: def.name,
      biome: def.biome,
      sMain: def.sMain,
      length: def.len,
      size: def.size ?? 2,
      freight: !!def.freight,
      line: def.line ?? 'main',
      tracks: [],
      stops: {},
      platforms: [],
    };
    if (def.edge) {
      // station on a branch line
      const e = edges[def.edge];
      const sStop = def.s - (def.offset ?? 0);
      edgeSample(e, sStop, tmp);
      st.sMain = projectOnEdge(full, tmp.x, tmp.z).s; // nearest mainline position (ordering / minimap only)
      st.edge = e.id;
      st.s = sStop;
      st.s0 = Math.max(8, sStop - def.len);
      st.tracks.push(e.id);
      e.stops.push({ station: st.id, name: st.name, s: sStop });
      st.stops[e.id] = sStop;
      const w = def.walkSide ?? 1;
      st.platforms.push({ kind: 'side', lat0: w > 0 ? 1.6 : -7.6, lat1: w > 0 ? 7.6 : -1.6, walk: true });
      st.platforms.push({ kind: 'side', lat0: w > 0 ? -7.6 : 1.6, lat1: w > 0 ? -1.6 : 7.6, walk: false });
      stations.push(st);
      continue;
    }
    // locate the mainline edge + local stop position
    let found = null;
    for (const id of mainIds) {
      const e = edges[id];
      const s0 = e.meta.sMain0;
      if (def.sMain >= s0 && def.sMain <= s0 + e.length) {
        found = { edge: e, s: def.sMain - s0 };
        break;
      }
    }
    st.edge = found.edge.id;
    st.s = found.s;
    st.s0 = Math.max(8, found.s - def.len);
    st.tracks.push(found.edge.id);
    found.edge.stops.push({ station: st.id, name: st.name, s: found.s });
    st.stops[found.edge.id] = found.s;
    const side = def.side;
    if (def.siding) {
      const se = edges[def.siding];
      edgeSample(full, def.sMain, tmp);
      const ps = projectOnEdge(se, tmp.x, tmp.z);
      se.stops.push({ station: st.id, name: st.name, s: ps.s });
      st.stops[se.id] = ps.s;
      st.tracks.push(se.id);
      const lo = Math.min(0, side * SIDING_OFFSET);
      const hi = Math.max(0, side * SIDING_OFFSET);
      // island platform between the two tracks + two side platforms
      st.platforms.push({ kind: 'island', lat0: lo + 1.6, lat1: hi - 1.6, walk: true });
      st.platforms.push({ kind: 'side', lat0: lo - 1.6 - 6, lat1: lo - 1.6, walk: side === 1 });
      st.platforms.push({ kind: 'side', lat0: hi + 1.6, lat1: hi + 1.6 + 6, walk: side === -1 });
    } else {
      st.platforms.push({ kind: 'side', lat0: -7.6, lat1: -1.6, walk: true });
      st.platforms.push({ kind: 'side', lat0: 1.6, lat1: 7.6, walk: false });
    }
    stations.push(st);
  }

  // ── blocks + signals ──────────────────────────────────────────────────────
  const signals = [];
  for (const e of edgeList) {
    assignBlocks(e);
    for (const b of e.blocks) {
      if (b.index === 0) continue;
      signals.push({ id: `${e.id}_b${b.index}`, edge: e.id, s: b.s0 - 6, boundary: b.s0, block: b.index, junction: false });
    }
    signals.push({ id: `${e.id}_end`, edge: e.id, s: e.length - 8, boundary: e.length, block: -1, junction: true });
  }

  const network = {
    edges,
    edgeList,
    nodes,
    nodeList,
    stations,
    signals,
    mainIds,
    mainline: full,
    length: full.length,
    scale,
    yard: { ...YARD, tracks: YARD_TRACKS, leadOffset: YARD_LEAD_OFFSET, spacing: YARD_TRACK_SPACING, sA: J.yardA, sTE: J.yardTE, sTW: J.yardTW, sB: J.yardB },
    junctionS: J,
    forgePairs: [
      { id: 'harbor', label: 'Neon Harbor — sea-side loop', start: 'harborW', end: 'harborE', side: -1 },
      { id: 'skyport', label: 'Skyport Line — city-side loop', start: 'airportS', end: 'airportN', side: 1 },
      { id: 'gorge', label: 'Red-Rock Gorge — inner loop', start: 'gorge', end: 'gorgeM', side: 1 },
      { id: 'summit', label: 'Alpen-Spitze — valley loop', start: 'summitW', end: 'summitE', side: -1 },
    ],
  };
  return network;
}

/**
 * Attach a Rail-Forge edge (diverge node → merge node) to the live network: blocks, signals,
 * stop markers and switch labels. Returns { outIndex, inIndex, detach() }.
 */
export function attachForgeEdge(network, edge) {
  const n0 = network.nodes[edge.from];
  const n1 = network.nodes[edge.to];
  if (!n0 || !n1) throw new Error(`Rail-Forge edge ${edge.id} has unknown end nodes`);
  const label = (edge.name || 'FORGE ROUTE').toUpperCase();
  const outIndex = n0.outs.length;
  const inIndex = n1.ins.length;
  const kind0 = n0.kind;
  const kind1 = n1.kind;
  const signalCount = network.signals.length;
  const edgeCount = network.edgeList.length;
  edge.index = edgeCount;
  network.edges[edge.id] = edge;
  network.edgeList.push(edge);
  n0.outs.push(edge);
  n1.ins.push(edge);
  n0.labels.push(label);
  n1.inLabels.push(label);
  n0.kind = 'diverge';
  n1.kind = 'merge';
  assignBlocks(edge);
  for (const b of edge.blocks) {
    if (b.index === 0) continue;
    network.signals.push({ id: `${edge.id}_b${b.index}`, edge: edge.id, s: b.s0 - 6, boundary: b.s0, block: b.index, junction: false });
  }
  network.signals.push({ id: `${edge.id}_end`, edge: edge.id, s: edge.length - 8, boundary: edge.length, block: -1, junction: true });
  edge._signals = network.signals.filter((s) => s.edge === edge.id).sort((a, b) => a.s - b.s);
  for (const st of edge.meta.stops ?? []) edge.stops.push({ station: st.id, name: st.name, s: st.s, kind: 'forge' });
  return {
    outIndex,
    inIndex,
    detach() {
      n0.outs.splice(outIndex, 1);
      n1.ins.splice(inIndex, 1);
      n0.labels.splice(outIndex, 1);
      n1.inLabels.splice(inIndex, 1);
      n0.kind = kind0;
      n1.kind = kind1;
      n0.switchOut = Math.min(n0.switchOut, n0.outs.length - 1);
      n1.switchIn = Math.min(n1.switchIn, n1.ins.length - 1);
      network.signals.length = signalCount;
      network.edgeList.length = edgeCount;
      delete network.edges[edge.id];
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Path model — a train occupies a chain of edges; `s` is the head position on edges[i]
// ─────────────────────────────────────────────────────────────────────────────
export function makePath(edge, s) {
  return { edges: [edge], i: 0, s };
}

/** Move the head by ds (signed) following the live switch positions. Returns crossed node ids. */
export function pathAdvance(network, path, ds) {
  const crossed = [];
  let remaining = ds;
  let guard = 0;
  while (remaining > 0 && guard++ < 64) {
    const e = path.edges[path.i];
    const room = e.length - path.s;
    if (remaining <= room) {
      path.s += remaining;
      break;
    }
    remaining -= room;
    const node = network.nodes[e.to];
    const next = node.outs[node.switchOut];
    path.edges.splice(path.i + 1, 0, next);
    path.i++;
    path.s = 0;
    crossed.push(node.id);
  }
  while (remaining < 0 && guard++ < 64) {
    const e = path.edges[path.i];
    if (-remaining <= path.s) {
      path.s += remaining;
      break;
    }
    remaining += path.s;
    const node = network.nodes[e.from];
    const prev = node.ins[node.switchIn];
    path.edges.splice(path.i, 0, prev);
    path.s = prev.length;
    crossed.push(node.id);
  }
  return crossed;
}

/** Distance of track stored behind the head (history length). */
export function pathHistory(path) {
  let len = path.s;
  for (let k = 0; k < path.i; k++) len += path.edges[k].length;
  return len;
}

/** Drop history edges that are further behind than `keep` metres. */
export function trimPath(path, keep) {
  while (path.i > 0 && pathHistory(path) - path.edges[0].length >= keep) {
    path.edges.shift();
    path.i--;
  }
}

/** Sample the track `behind` metres behind the head. */
export function pathPoint(path, behind, out = {}) {
  let i = path.i;
  let s = path.s - behind;
  while (s < 0 && i > 0) {
    i--;
    s += path.edges[i].length;
  }
  if (s < 0) s = 0;
  return edgeSample(path.edges[i], s, out);
}

/** Edge + local s `dist` metres ahead of the head, following the current switch positions. */
export function pathAhead(network, path, dist, out = {}) {
  let i = path.i;
  let s = path.s + dist;
  let guard = 0;
  while (s > path.edges[i].length && guard++ < 32) {
    const node = network.nodes[path.edges[i].to];
    s -= path.edges[i].length;
    i++;
    path.edges[i] = node.outs[node.switchOut];
  }
  out.edge = path.edges[i];
  out.s = Math.min(s, out.edge.length);
  return out;
}

/** Edge + local s `dist` metres behind the head (uses stored history). */
export function pathBehind(path, dist, out = {}) {
  let i = path.i;
  let s = path.s - dist;
  while (s < 0 && i > 0) {
    i--;
    s += path.edges[i].length;
  }
  out.edge = path.edges[i];
  out.s = Math.max(0, s);
  return out;
}

/** Next diverging junction ahead of the head within maxDist (for the SWITCH TRACK control). */
export function nextDivergeAhead(network, path, maxDist = 5000, out = {}) {
  let i = path.i;
  let s = path.s;
  let dist = 0;
  let e = path.edges[i];
  for (let guard = 0; guard < 40 && dist < maxDist; guard++) {
    const node = network.nodes[e.to];
    const d = e.length - s;
    if (node.outs.length > 1) {
      out.node = node;
      out.dist = dist + d;
      out.edge = e;
      return out;
    }
    dist += d;
    e = node.outs[node.switchOut];
    i++;
    s = 0;
  }
  return null;
}

/** Next merging junction behind the head (for a train running in reverse). */
export function nextMergeBehind(network, path, maxDist = 3000, out = {}) {
  let dist = path.s;
  for (let i = path.i; i >= 0 && dist < maxDist; i--) {
    const e = path.edges[i];
    const node = network.nodes[e.from];
    if (node.ins.length > 1) {
      out.node = node;
      out.dist = dist;
      out.edge = e;
      return out;
    }
    dist += i > 0 ? path.edges[i - 1].length : 0;
  }
  return null;
}

/** Full canted track frame `behind` metres behind the head. */
export function pathFrame(path, behind, out = {}) {
  let i = path.i;
  let s = path.s - behind;
  while (s < 0 && i > 0) {
    i--;
    s += path.edges[i].length;
  }
  if (s < 0) s = 0;
  return edgeFrame(path.edges[i], s, out);
}

/** Body pose of a rail vehicle from its two bogie pivots on the path. */
export function vehiclePose(path, behindCenter, bogieOffset, out = {}) {
  const a = pathFrame(path, behindCenter - bogieOffset, out._a ?? (out._a = {}));
  const ax = a.x;
  const ay = a.y;
  const az = a.z;
  const aux = a.ux;
  const auy = a.uy;
  const auz = a.uz;
  const arx = a.rx;
  const ary = a.ry;
  const arz = a.rz;
  const b = pathFrame(path, behindCenter + bogieOffset, out._b ?? (out._b = {}));
  let fx = ax - b.x;
  let fy = ay - b.y;
  let fz = az - b.z;
  const fl = Math.hypot(fx, fy, fz) || 1;
  fx /= fl;
  fy /= fl;
  fz /= fl;
  out.x = (ax + b.x) * 0.5;
  out.y = (ay + b.y) * 0.5;
  out.z = (az + b.z) * 0.5;
  out.fx = fx;
  out.fy = fy;
  out.fz = fz;
  // up = average of the two cant frames, re-orthogonalised against forward
  let ux = aux + b.ux;
  let uy = auy + b.uy;
  let uz = auz + b.uz;
  const d = ux * fx + uy * fy + uz * fz;
  ux -= fx * d;
  uy -= fy * d;
  uz -= fz * d;
  const ul = Math.hypot(ux, uy, uz) || 1;
  out.ux = ux / ul;
  out.uy = uy / ul;
  out.uz = uz / ul;
  out.rx = out.fy * out.uz - out.fz * out.uy;
  out.ry = out.fz * out.ux - out.fx * out.uz;
  out.rz = out.fx * out.uy - out.fy * out.ux;
  out.roll = Math.asin(clamp((ary + b.ry) * 0.5, -1, 1));
  out.speedLimit = Math.min(a.limit, b.limit);
  out.tunnel = a.tunnel;
  out.biome = a.biome;
  out.curv = (a.curv + b.curv) * 0.5;
  out.grade = (a.grade + b.grade) * 0.5;
  return out;
}

/** World position of a (s, lateral) point on an edge — used by platforms and walking. */
export function lateralPoint(edge, s, lat, out = {}) {
  edgeFrame(edge, s, out);
  out.x += out.rx * lat;
  out.y += out.ry * lat;
  out.z += out.rz * lat;
  return out;
}
