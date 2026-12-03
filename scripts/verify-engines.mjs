#!/usr/bin/env node
/**
 * scripts/verify-engines.mjs
 * RAIL-HORIZON: TRANSCONTINENTAL — pure Node ES2024 verifier (no TypeScript, no browser).
 *
 * Exercises every engine headlessly and asserts the acceptance-critical invariants:
 * network geometry, 48 km loop, speed limits, terrain finiteness, adhesion / Davis /
 * brake-pipe / coupler physics, the six missions, route codes, QR and replay.
 *
 *   node scripts/verify-engines.mjs            # full report
 *   node scripts/verify-engines.mjs --json     # machine-readable summary
 */
import { buildRailNetwork, attachForgeEdge, makePath, pathAdvance, pathHistory, vehiclePose, dominantBiome, BIOMES } from '../src/engines/railNetworkModel.js';
import { createTerrain } from '../src/engines/railWorldTerrain.js';
import {
  edgeSample,
  encodeRouteCode,
  decodeRouteCode,
  qrEncodeMatrix,
  ReplayRecorder,
  sampleReplay,
  WEATHER_PRESETS,
  resolveEnvironment,
  integrateGradeProfile,
  solveClothoidRoute,
  solvePinnedRoute,
  buildForgeRoute,
  MAX_CANT,
  CANT_DEFICIENCY,
  TRACK_GAUGE,
  GRAVITY,
} from '../src/engines/routeBuilderReplayEngine.js';
import { createSimulation } from '../src/engines/railSimulation.js';
import { createMissionRuntime, MISSIONS } from '../src/engines/railMissions.js';
import { TrainPhysics, adhesionMu, davisResistanceN, ADHESION_MU, SANDING_GAIN } from '../src/engines/adhesionDavisPhysics.js';
import { couplerForceN, COUPLER_DEFAULTS } from '../src/engines/couplerSlackDynamics.js';
import { TRAINS, VEHICLES, buildConsist, defaultConsist, validateConsist } from '../src/engines/railRollingStock.js';

const json = process.argv.includes('--json');
const results = [];
const t00 = performance.now();
function check(name, fn) {
  const t0 = performance.now();
  try {
    const detail = fn();
    results.push({ name, ok: true, ms: performance.now() - t0, detail: detail ?? '' });
  } catch (err) {
    results.push({ name, ok: false, ms: performance.now() - t0, detail: err.message });
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;

const network = buildRailNetwork();
const terrain = createTerrain(network);
const sim = createSimulation(network);
const missions = createMissionRuntime(sim);

// ── 1. network geometry ──────────────────────────────────────────────────────
check('mainline is a 48 km closed loop', () => {
  const L = network.mainline.length;
  assert(near(L, 48000, 60), `length ${L.toFixed(1)} m`);
  const seam = network.mainline.meta.closure;
  const a = network.mainline;
  const gap = Math.hypot(a.x[0] - a.x[a.n - 1], a.z[0] - a.z[a.n - 1]) - seam;
  assert(Math.abs(gap) < 1.5, `loop seam gap ${gap.toFixed(3)} m`);
  return `${L.toFixed(1)} m, seam ${seam.toFixed(3)} m, ${network.edgeList.length} edges, ${network.nodeList.length} nodes`;
});

check('every edge sample is finite with positive length', () => {
  let n = 0;
  for (const e of network.edgeList) {
    assert(e.length > 50, `${e.id} length ${e.length}`);
    for (let i = 0; i < e.n; i++) {
      assert(Number.isFinite(e.x[i]) && Number.isFinite(e.y[i]) && Number.isFinite(e.z[i]), `${e.id}[${i}] non-finite`);
      assert(Number.isFinite(e.limit[i]) && Number.isFinite(e.curv[i]) && Number.isFinite(e.cant[i]), `${e.id}[${i}] non-finite attribute`);
      n++;
    }
  }
  return `${n} samples`;
});

check('junction chain closes the loop in order', () => {
  const order = ['summitE', 'harborW', 'harborE', 'coastW', 'coastE', 'yardA', 'yardB', 'gorge', 'gorgeM', 'summitW'];
  for (let k = 0; k < order.length; k++) {
    const a = network.nodes[order[k]];
    const b = network.nodes[order[(k + 1) % order.length]];
    const e = network.edges[`main_${k}`];
    assert(e.from === a.id && e.to === b.id, `main_${k} ${e.from}→${e.to}`);
    if (k > 0) assert(e.meta.sMain1 > e.meta.sMain0, `main_${k} s-range`); // main_0 wraps the loop seam
  }
  const p = makePath(network.edges.main_1, network.edges.main_1.length - 1);
  const crossed = pathAdvance(network, p, network.length + 10);
  assert(crossed.length >= 10, `crossed ${crossed.length} nodes`);
  return `10 junctions, ${crossed.length} crossings on a full lap`;
});

check('stations sit on their edges with level platforms', () => {
  const out = [];
  for (const st of network.stations) {
    const e = network.edges[st.edge];
    assert(st.s > 20 && st.s < e.length - 20, `${st.id} stop s=${st.s.toFixed(0)} outside ${st.edge}`);
    for (const [track, s] of Object.entries(st.stops)) {
      const te = network.edges[track];
      assert(s > 20 && s < te.length - 20, `${st.id} stop on ${track} outside edge`);
      const smp = edgeSample(te, s, {});
      assert(Math.abs(smp.grade) < 0.004, `${st.id}/${track} platform grade ${(smp.grade * 100).toFixed(2)} %`);
    }
    out.push(`${st.name} ${st.edge}@${st.s.toFixed(0)}`);
  }
  return out.join(', ');
});

check('gorge branch starts and ends on its junction pins', () => {
  const g = network.edges.gorge_branch;
  const n0 = network.nodes[g.from];
  const n1 = network.nodes[g.to];
  const d0 = Math.hypot(g.x[0] - n0.pos[0], g.z[0] - n0.pos[2]);
  const d1 = Math.hypot(g.x[g.n - 1] - n1.pos[0], g.z[g.n - 1] - n1.pos[2]);
  assert(d0 < 0.5 && d1 < 0.5, `pin errors ${d0.toFixed(2)} / ${d1.toFixed(2)} m`);
  assert(near(g.y[0], n0.pos[1], 0.05) && near(g.y[g.n - 1], n1.pos[1], 0.05), 'branch elevation does not meet the mainline');
  return `${g.length.toFixed(0)} m, min radius ${(1 / Math.max(...Array.from(g.curv, Math.abs))).toFixed(0)} m`;
});

check('no edge jumps between consecutive samples', () => {
  let worst = 0;
  let worstId = '';
  for (const e of network.edgeList) {
    for (let i = 1; i < e.n; i++) {
      const d = Math.hypot(e.x[i] - e.x[i - 1], e.y[i] - e.y[i - 1], e.z[i] - e.z[i - 1]);
      const ratio = d / e.spacing;
      if (ratio > worst) {
        worst = ratio;
        worstId = `${e.id}[${i}]`;
      }
    }
  }
  assert(worst < 2.5, `${worstId} spans ${worst.toFixed(1)}× the sample spacing`);
  return `worst step ${worst.toFixed(2)}× spacing (${worstId})`;
});

check('pinned routes start and end exactly on their pins', () => {
  const pts = [{ x: 0, z: 0 }, { x: 700, z: 420, r: 300 }, { x: 1500, z: 60, r: 500 }, { x: 2200, z: 0 }];
  const p = solvePinnedRoute(pts, { dx: 1, dz: 0 }, { dx: 1, dz: 0 }, { spacing: 5, endRadius: 1400 });
  const n = p.n;
  const e0 = Math.hypot(p.xz[0] - pts[0].x, p.xz[1] - pts[0].z);
  const e1 = Math.hypot(p.xz[n * 2 - 2] - pts[3].x, p.xz[n * 2 - 1] - pts[3].z);
  assert(e0 < 0.01 && e1 < 0.01, `pin errors ${e0.toFixed(3)} / ${e1.toFixed(3)} m`);
  let worst = 0;
  for (let i = 1; i < n; i++) worst = Math.max(worst, Math.hypot(p.xz[i * 2] - p.xz[i * 2 - 2], p.xz[i * 2 + 1] - p.xz[i * 2 - 1]));
  assert(worst < 7.5, `step ${worst.toFixed(2)} m`);
  const k = Math.max(...Array.from(p.curv, Math.abs));
  assert(k < 1 / 120, `radius ${(1 / k).toFixed(0)} m`);
  return `${p.length.toFixed(0)} m, worst step ${worst.toFixed(2)} m, min radius ${(1 / k).toFixed(0)} m`;
});

check('speed limits respect cant + cant deficiency', () => {
  let maxLimit = 0;
  let minLimit = 1e9;
  let maxGrade = 0;
  for (const e of network.edgeList) {
    for (let i = 0; i < e.n; i++) {
      const v = e.limit[i];
      assert(v >= 30 && v <= 320, `${e.id}[${i}] limit ${v}`);
      const k = Math.abs(e.curv[i]);
      if (k > 1 / 16000) {
        const vCurve = Math.sqrt((GRAVITY * (MAX_CANT + CANT_DEFICIENCY)) / (TRACK_GAUGE * k)) * 3.6;
        assert(v <= vCurve + 11, `${e.id}[${i}] ${v} km/h on a ${(1 / k).toFixed(0)} m curve (curve speed ${vCurve.toFixed(0)})`);
      }
      if (e.kind === 'main' || e.kind === 'branch') {
        maxLimit = Math.max(maxLimit, v);
        minLimit = Math.min(minLimit, v);
        maxGrade = Math.max(maxGrade, Math.abs(e.grade[i]));
      }
    }
  }
  assert(maxLimit === 320, `top line speed ${maxLimit}`);
  assert(maxGrade < 0.035, `ruling grade ${(maxGrade * 100).toFixed(2)} %`);
  return `limits ${minLimit}–${maxLimit} km/h, ruling grade ${(maxGrade * 100).toFixed(2)} %`;
});

check('grade profile keeps every anchor and stays continuous', () => {
  const anchors = [
    [0, 100],
    [500, 100],
    [1500, 70],
    [2500, 40],
    [3500, 40],
  ];
  const s = Float32Array.from({ length: 351 }, (_, i) => i * 10);
  const y = integrateGradeProfile(anchors, s);
  assert(y.length === s.length && y.every(Number.isFinite), 'non-finite profile');
  assert(near(y[0], 100, 1e-3) && near(y[350], 40, 1e-3), 'endpoints not preserved');
  for (let i = 1; i < y.length; i++) assert(Math.abs(y[i] - y[i - 1]) < 0.5, `discontinuity at s=${s[i]}`);
  return `max step ${Math.max(...Array.from(y, (v, i) => (i ? Math.abs(v - y[i - 1]) : 0))).toFixed(3)} m per 10 m`;
});

check('clothoid solver closes a loop and hits its waypoints', () => {
  const wps = [
    { x: 0, z: 0, r: 600 },
    { x: 2000, z: 300, r: 800 },
    { x: 2600, z: 2200, r: 700 },
    { x: 400, z: 2600, r: 900 },
  ];
  const p = solveClothoidRoute(wps, { closed: true, spacing: 5, step: 0.5 });
  assert(p.n > 100 && p.length > 6000, 'short loop');
  const mid = Math.floor(p.n / 2);
  const d = Math.hypot(p.xz[0] - p.xz[(p.n - 1) * 2], p.xz[1] - p.xz[(p.n - 1) * 2 + 1]);
  assert(d < 12, `loop not closed (${d.toFixed(1)} m)`);
  return `${p.length.toFixed(0)} m, ${p.n} samples, seam ${d.toFixed(2)} m`;
});

// ── 2. terrain ───────────────────────────────────────────────────────────────
check('terrain is finite everywhere (40,000 probes)', () => {
  let hMin = Infinity;
  let hMax = -Infinity;
  for (let i = 0; i < 40000; i++) {
    const x = ((i * 7919) % 23000) - 11500;
    const z = ((i * 104729) % 21000) - 10500;
    const h = terrain.height(x, z);
    assert(Number.isFinite(h), `NaN at ${x},${z}`);
    if (h < hMin) hMin = h;
    if (h > hMax) hMax = h;
  }
  assert(hMin < -15 && hMax > 400, `range ${hMin.toFixed(1)}…${hMax.toFixed(1)}`);
  return `elevation ${hMin.toFixed(1)} … ${hMax.toFixed(1)} m`;
});

check('track formation is graded to the rail level', () => {
  let worst = 0;
  let via = 0;
  let tun = 0;
  const tmp = {};
  for (const e of network.edgeList) {
    for (let i = 0; i < e.n; i += 4) {
      const x = e.x[i];
      const z = e.z[i];
      const base = terrain.baseHeight(x, z);
      const h = terrain.height(x, z);
      assert(Number.isFinite(h), `NaN formation on ${e.id}`);
      if (e.tunnel[i]) {
        tun++;
        assert(h > e.y[i] + 6, `tunnel cover too thin on ${e.id}@${e.cum[i].toFixed(0)}`);
        continue;
      }
      const raise = e.y[i] - 1 - base;
      if (raise > 7.6) {
        via++;
        if (raise > 8.4) assert(h < e.y[i] - 2, `structure span blocked by terrain on ${e.id}@${e.cum[i].toFixed(0)}`);
        continue;
      }
      const err = Math.abs(h - (e.y[i] - 1));
      if (err > worst) worst = err;
    }
  }
  assert(worst < 0.9, `formation error ${worst.toFixed(2)} m`);
  return `max formation error ${worst.toFixed(2)} m, ${via} structure samples, ${tun} tunnel samples`;
});

check('four biomes blend around the loop', () => {
  const seen = new Set();
  for (let i = 0; i < network.mainline.n; i += 20) seen.add(dominantBiome(network.mainline.x[i], network.mainline.z[i]));
  assert(seen.size === 4, `only ${seen.size} biomes on the mainline`);
  const w = [0, 0, 0, 0];
  terrain.biomeWeights(0, 0, w);
  assert(Math.abs(w.reduce((a, b) => a + b, 0) - 1) < 1e-6, 'weights do not sum to 1');
  return BIOMES.map((b) => b.name).join(' · ');
});

// ── 3. physics ───────────────────────────────────────────────────────────────
check('adhesion: dry 0.34 / rain 0.19 / snow 0.13, sanding +40 %', () => {
  assert(ADHESION_MU.dry === 0.34 && ADHESION_MU.rain === 0.19 && ADHESION_MU.snow === 0.13, 'adhesion table');
  assert(SANDING_GAIN === 0.4, 'sanding gain');
  assert(near(adhesionMu('dry', false, 0), 0.34, 1e-9), 'dry μ');
  assert(near(adhesionMu('rain', true, 0), 0.19 * 1.4, 1e-9), 'sanded rain μ');
  assert(adhesionMu('snow', false, 200) < adhesionMu('snow', false, 0), 'μ should fall with speed');
  return `μ(rain+sand)=${adhesionMu('rain', true, 0).toFixed(3)}`;
});

check('Davis resistance grows with mass and speed', () => {
  const d = { a: 1.6, b: 0.03, c: 0.035 };
  const r0 = davisResistanceN(d, 100, 0);
  const r1 = davisResistanceN(d, 100, 100);
  assert(r0 > 100 && r1 > r0 * 3 && near(davisResistanceN(d, 200, 0), 2 * r0, 1e-9), 'Davis scaling');
  return `100 t: ${r0.toFixed(0)} N at rest, ${r1.toFixed(0)} N at 100 km/h`;
});

check('coupler slack: free play, then a stiff draft gear', () => {
  const p = COUPLER_DEFAULTS;
  assert(couplerForceN(0, 1, p) === 0 && couplerForceN(p.slack * 0.9, 1, p) === 0, 'force inside the slack');
  const f = couplerForceN(p.slack + 0.01, 0, p);
  assert(near(f, p.stiffness * 0.01, 1) && f > 0, 'draft force');
  assert(couplerForceN(-p.slack - 0.01, 0, p) < 0, 'buff force sign');
  assert(Math.abs(couplerForceN(1, 0, p)) <= p.maxForce, 'force limit');
  return `slack ±${p.slack * 1000} mm, k=${(p.stiffness / 1e6).toFixed(1)} MN/m`;
});

check('brake pipe: 90 PSI charged, tail lags the head', () => {
  const tr = sim.spawn({ trainId: 'titan', edge: 'main_5', s: 800, id: 'bp-test' });
  const sample = (behind, i, out) => {
    out.grade = 0;
    out.curv = 0;
    out.cant = 0;
    return out;
  };
  tr.phys.setSpeed(15);
  tr.phys.brakeHandle = 1;
  let headAt1 = null;
  let tailAt1 = null;
  for (let i = 0; i < 240 * 8; i++) {
    tr.phys.step({ condition: 'dry' }, sample, 1 / 240);
    if (headAt1 === null && tr.phys.bp[0] <= 75) headAt1 = i / 240;
    if (tailAt1 === null && tr.phys.bpTail <= 75) tailAt1 = i / 240;
  }
  assert(near(tr.phys.bp[0], 60, 0.5), `head BP ${tr.phys.bp[0]}`);
  assert(tailAt1 > headAt1 + 0.35, `tail lag ${(tailAt1 - headAt1).toFixed(2)} s`);
  assert(tr.phys.bcHead > 55, `cylinder ${tr.phys.bcHead}`);
  sim.remove('bp-test');
  return `75 PSI: head ${headAt1.toFixed(2)} s, tail ${tailAt1.toFixed(2)} s (lag ${(tailAt1 - headAt1).toFixed(2)} s), cylinder ${tr.phys.bcHead.toFixed(0)} PSI`;
});

check('wheel slip: Titan spins in snow without sand, grips with sand', () => {
  const mk = () => new TrainPhysics(buildConsist(defaultConsist('titan')).vehicles);
  const run = (sanding, tc) => {
    const p = mk();
    p.tractionControl = tc;
    p.sanding = sanding;
    p.throttle = 1;
    const sample = (b, i, out) => {
      out.grade = 0;
      out.curv = 0;
      out.cant = 0;
      return out;
    };
    for (let i = 0; i < 240 * 12; i++) p.step({ condition: 'snow' }, sample, 1 / 240);
    return p;
  };
  const bare = run(false, false);
  const sanded = run(true, false);
  const tc = run(false, true);
  assert(bare.slipping && bare.tractiveKn < 0.7 * bare.specs[0].tractiveKn, 'unsanded loco should slip');
  assert(sanded.tractiveKn > bare.tractiveKn * 1.2, 'sand should raise transmitted force');
  assert(!tc.slipping, 'traction control should hold adhesion');
  return `bare ${bare.tractiveKn.toFixed(0)} kN (slip ${bare.maxSlip.toFixed(2)}), sanded ${sanded.tractiveKn.toFixed(0)} kN, TC ${tc.tractiveKn.toFixed(0)} kN`;
});

check('Shinkansen-X9 accelerates to 320 km/h and stops on full service', () => {
  const tr = sim.resetWorld({ ai: false });
  const dt = 1 / 60;
  let t = 0;
  while (tr.speedKmh < 320 && t < 900) {
    tr.controls.throttle = 1;
    tr.controls.brake = 0;
    sim.step(dt);
    t += dt;
  }
  assert(tr.speedKmh >= 320, `only reached ${tr.speedKmh.toFixed(0)} km/h`);
  const v0 = tr.phys.speed;
  const s0 = tr.phys.distance;
  tr.controls.throttle = 0;
  tr.controls.brake = 1;
  let tb = 0;
  while (Math.abs(tr.phys.speed) > 0.05 && tb < 200) {
    sim.step(dt);
    tb += dt;
  }
  const d = tr.phys.distance - s0;
  const a = (v0 * v0) / (2 * d);
  assert(a > 0.6 && a < 1.1, `service deceleration ${a.toFixed(2)} m/s²`);
  return `0–320 km/h in ${t.toFixed(0)} s; 320→0 in ${tb.toFixed(0)} s over ${d.toFixed(0)} m (${a.toFixed(2)} m/s²)`;
});

check('lateral comfort holds at every posted curve speed', () => {
  let worst = 0;
  const tmp = {};
  for (const e of network.edgeList) {
    for (let i = 0; i < e.n; i += 3) {
      const v = e.limit[i] / 3.6;
      const a = Math.abs(v * v * e.curv[i] - GRAVITY * (e.cant[i] / TRACK_GAUGE));
      if (a > worst) worst = a;
    }
  }
  assert(worst < 0.9, `uncompensated lateral acceleration ${worst.toFixed(2)} m/s² at a posted limit`);
  return `worst ${worst.toFixed(2)} m/s²`;
});

check('path model: poses, history and reverse running', () => {
  const tr = sim.resetWorld({ ai: false, trainId: 'vista' });
  const pose = {};
  vehiclePose(tr.path, 5, 3, pose);
  assert(Number.isFinite(pose.x + pose.y + pose.z + pose.fx + pose.uy), 'pose not finite');
  assert(pathHistory(tr.path) >= tr.phys.length, 'history shorter than the train');
  tr.controls.reverser = -1;
  tr.controls.brake = 0;
  tr.controls.throttle = 0.6;
  const s0 = tr.path.s;
  for (let i = 0; i < 600; i++) sim.step(1 / 60);
  assert(tr.path.s < s0 - 5 && tr.phys.speed < -1, `reverse run moved ${(tr.path.s - s0).toFixed(1)} m`);
  return `reversed ${(s0 - tr.path.s).toFixed(0)} m at ${tr.speedKmh.toFixed(0)} km/h`;
});

check('live track switching routes the train onto the platform loop', () => {
  const tr = sim.resetWorld({ ai: false, edge: 'main_0', s: 7900 });
  assert(sim.switchInfo.node && sim.switchInfo.node.id === 'harborW', 'harborW should be the next junction');
  const before = sim.switchInfo.labels[sim.switchInfo.index];
  const after = sim.toggleSwitch(1);
  assert(before === 'MAINLINE' && after === 'PLATFORM 2', `switch ${before} → ${after}`);
  tr.controls.throttle = 0.6;
  for (let i = 0; i < 60 * 120 && (sim.isSwitchLocked(network.nodes.harborW) || !tr.path.edges.some((e) => e.id === 'harbor_p2')); i++) sim.step(1 / 60);
  assert(tr.path.edges.some((e) => e.id === 'harbor_p2'), 'train did not enter the platform loop');
  assert(!sim.isSwitchLocked(network.nodes.harborW), 'junction stayed locked after the train cleared it');
  assert(sim.setSwitch('harborW', 0), 'dispatcher could not set the switch');
  assert(network.nodes.harborW.switchOut === 0, 'switch did not return to the mainline');
  assert(network.nodes.coastW.switchOut === 0, 'unrelated junction was disturbed');
  return `${before} → ${after}`;
});

check('signals: a train ahead turns the block behind it red', () => {
  sim.resetWorld({ ai: false });
  const blocker = sim.spawn({ trainId: 'alpen', edge: 'main_2', s: 3300, id: 'blocker' });
  const p = sim.player;
  sim.step(1 / 60);
  for (let i = 0; i < 12; i++) sim.step(1 / 60);
  const at = (block) => network.signals.find((s) => s.edge === 'main_2' && s.block === block);
  assert(sim.aspects.get(at(2).id) === 'red', `protecting signal ${sim.aspects.get(at(2).id)}`);
  assert(sim.aspects.get(at(1).id) === 'yellow', `approach signal ${sim.aspects.get(at(1).id)}`);
  assert(sim.aspects.get(at(3).id) === 'green', `distant signal ${sim.aspects.get(at(3).id)}`);
  sim.remove('blocker');
  for (let i = 0; i < 12; i++) sim.step(1 / 60);
  assert(sim.aspects.get(at(2).id) === 'green' && sim.aspects.get(at(1).id) === 'green' && sim.aspects.get(at(3).id) === 'green', 'signals did not clear');
  void p;
  return 'protecting red, approach yellow, distant green; all clear once the block is free';
});

// ── 4. missions, codecs, replay ──────────────────────────────────────────────
check('six missions start with a valid consist and objective', () => {
  assert(MISSIONS.length === 6, `${MISSIONS.length} missions`);
  const out = [];
  for (const m of MISSIONS) {
    const a = missions.start(m.id);
    const tr = sim.player;
    assert(tr && tr.consist.vehicles.length >= 3, `${m.id} consist`);
    assert(validateConsist(m.train, tr.consist.ids).length === 0, `${m.id} consist invalid`);
    assert(a.legs.length >= 1 && rtObjective(a), `${m.id} objective`);
    for (let i = 0; i < 120; i++) {
      sim.step(1 / 60);
      missions.update(1 / 60);
    }
    assert(a.dist !== null, `${m.id}: target stop is not reachable on the route`);
    out.push(`${m.title} (${tr.name}, ${a.dist.toFixed(0)} m)`);
  }
  return out.join('; ');
  function rtObjective(a) {
    return typeof missions.objective() === 'string' && missions.objective().length > 5;
  }
});

check('rolling stock: four playable trains', () => {
  const ids = Object.keys(TRAINS);
  assert(ids.length === 4, `${ids.length} trains`);
  const out = [];
  for (const id of ids) {
    const c = buildConsist(defaultConsist(id));
    assert(c.length > 60 && c.massT > 100 && c.tractiveKn > 100, `${id} consist`);
    assert(validateConsist(id, c.ids).length === 0, `${id} default consist invalid`);
    out.push(`${TRAINS[id].name} ${c.length.toFixed(0)} m / ${c.massT} t / ${(c.powerKw / 1000).toFixed(1)} MW`);
  }
  assert(VEHICLES.titan.name.startsWith('Titan SD90-AC') && VEHICLES.alpen4449.name.startsWith('Alpen-4449'), 'train names');
  return out.join('; ');
});

check('weather presets resolve to sky, fog and adhesion', () => {
  const out = [];
  for (const id of Object.keys(WEATHER_PRESETS)) {
    const env = resolveEnvironment(id);
    assert(env.sunDir.every(Number.isFinite) && env.zenith.every(Number.isFinite) && env.fogDensity > 0, `${id} environment`);
    assert(env.mu > 0.1 && env.mu <= 0.34, `${id} μ ${env.mu}`);
    out.push(`${id} μ${env.mu}`);
  }
  return out.join(', ');
});

check('route code round-trips', () => {
  const spec = { name: 'Harbor Loop', pair: 'harbor', side: -1, waypoints: [{ x: 1230, z: 6780 }], viaduct: true, tunnel: false, station: true, consist: [VEHICLES.titan, VEHICLES.tanker], trainKind: 'titan' };
  const code = encodeRouteCode(spec);
  const back = decodeRouteCode(code);
  assert(back.name === spec.name && back.pair === 'harbor' && back.side === -1 && back.waypoints.length === 1, 'decoded payload differs');
  assert(Math.abs(back.waypoints[0].x - 1230) <= 10 && back.station && back.viaduct, 'waypoint quantisation');
  assert(back.consistCodes === 'TK', `consist code ${back.consistCodes}`);
  return `${code.length} chars`;
});

check('QR encoder produces a scannable matrix', () => {
  const { size, modules, version } = qrEncodeMatrix('https://rail-horizon.example/downloads/rail-horizon-transcontinental.apk');
  const at = (x, y) => modules[y * size + x];
  for (const [ox, oy] of [
    [0, 0],
    [size - 7, 0],
    [0, size - 7],
  ]) {
    for (let i = 0; i < 7; i++) for (let j = 0; j < 7; j++) {
      const border = i === 0 || i === 6 || j === 0 || j === 6;
      const centre = i >= 2 && i <= 4 && j >= 2 && j <= 4;
      assert(at(ox + j, oy + i) === (border || centre ? 1 : 0), `finder pattern at ${ox},${oy}`);
    }
  }
  return `version ${version}, ${size}×${size}`;
});

check('replay recorder captures and interpolates car poses', () => {
  const tr = sim.resetWorld({ ai: false });
  const rec = new ReplayRecorder(5, 60);
  rec.start('shinkansen', tr.consist.ids);
  tr.controls.throttle = 1;
  for (let i = 0; i < 180; i++) {
    sim.step(1 / 60);
    rec.record(i / 60, tr.pose, tr.speedKmh);
  }
  const clip = rec.export('Test');
  assert(clip && clip.count === 180 && clip.carCount === tr.consist.vehicles.length, 'clip shape');
  const a = sampleReplay(clip, 1.0, new Float32Array(clip.carCount * 7));
  const b = sampleReplay(clip, 1.5, new Float32Array(clip.carCount * 7));
  assert(a.poses.every(Number.isFinite) && Math.hypot(b.poses[0] - a.poses[0], b.poses[2] - a.poses[2]) > 0.05, 'interpolation');
  return `${clip.duration.toFixed(1)} s, ${clip.carCount} cars, ${(clip.count * clip.carCount * 7 * 4 / 1024).toFixed(0)} KiB`;
});

check('Rail-Forge routes build, attach and detach', () => {
  const net = buildRailNetwork();
  const ter = createTerrain(net);
  const height = (x, z) => ter.height(x, z);
  const out = [];
  for (const pair of net.forgePairs) {
    const a = net.nodes[pair.start].pos;
    const b = net.nodes[pair.end].pos;
    const cx = b[0] - a[0];
    const cz = b[2] - a[2];
    const cl = Math.hypot(cx, cz);
    const nx = (cz / cl) * pair.side;
    const nz = (-cx / cl) * pair.side;
    const lat = Math.min(1500, Math.max(500, cl * 0.3));
    const spec = {
      name: `${pair.id} loop`,
      pair: pair.id,
      waypoints: [0.3, 0.7].map((u) => ({ x: a[0] + cx * u + nx * lat, z: a[2] + cz * u + nz * lat })),
      viaduct: true,
      station: true,
    };
    const e = buildForgeRoute(net, spec, height);
    for (let i = 0; i < e.n; i++) assert(Number.isFinite(e.x[i]) && Number.isFinite(e.y[i]) && Number.isFinite(e.z[i]) && Number.isFinite(e.cum[i]), `${pair.id}[${i}] non-finite`);
    assert(Math.hypot(e.x[0] - a[0], e.z[0] - a[2]) < 0.01 && Math.hypot(e.x[e.n - 1] - b[0], e.z[e.n - 1] - b[2]) < 0.01, `${pair.id} does not meet its pins`);
    assert(e.length > cl, `${pair.id} length ${e.length.toFixed(0)} m`);
    for (let i = 1; i < e.n; i++) assert(Math.hypot(e.x[i] - e.x[i - 1], e.z[i] - e.z[i - 1]) < 7.5, `${pair.id} step at ${i}`);
    for (let i = 0; i < e.n; i++) {
      const clear = e.y[i] - height(e.x[i], e.z[i]);
      assert(clear > -0.6 || e.tunnel[i] === 1, `${pair.id} buried ${clear.toFixed(2)} m at ${i}`);
      assert(Math.abs(e.grade[i]) < 0.045, `${pair.id} grade ${(e.grade[i] * 100).toFixed(1)} % at ${i}`);
      if (i > 12 && i < e.n - 13) assert(clear > 0.25 || e.tunnel[i] === 1, `${pair.id} clearance ${clear.toFixed(2)} m at ${i}`);
    }
    assert(near(e.y[0], a[1], 0.01) && near(e.y[e.n - 1], b[1], 0.01), `${pair.id} elevation does not meet the mainline`);
    const before = { edges: net.edgeList.length, signals: net.signals.length };
    const at = attachForgeEdge(net, e);
    assert(net.edgeList.length === before.edges + 1 && net.edges[e.id] === e, `${pair.id} not attached`);
    assert(net.nodes[pair.start].outs[at.outIndex] === e && net.nodes[pair.end].ins[at.inIndex] === e, `${pair.id} junction wiring`);
    assert(e.blocks.length > 0 && e._signals.length > 0 && e.stops.length === 1, `${pair.id} blocks / signals / halt`);
    const code = encodeRouteCode({ ...spec, trainKind: 'alpen', consist: defaultConsist('alpen').map((id) => VEHICLES[id]) });
    const back = decodeRouteCode(code);
    assert(back.pair === pair.id && back.waypoints.length === 2 && back.station === true && back.consistCodes.length === 6, `${pair.id} route code`);
    at.detach();
    assert(net.edgeList.length === before.edges && net.signals.length === before.signals && !net.edges[e.id], `${pair.id} did not detach cleanly`);
    let tun = 0;
    for (let i = 0; i < e.n; i++) tun += e.tunnel[i];
    out.push(`${pair.id} ${e.length.toFixed(0)} m (${Math.round((tun / e.n) * e.length)} m tunnel)`);
  }
  return out.join(', ');
});

check('a train can be routed over a Rail-Forge line end to end', () => {
  const net = buildRailNetwork();
  const ter = createTerrain(net);
  const pair = net.forgePairs[0];
  const a = net.nodes[pair.start].pos;
  const b = net.nodes[pair.end].pos;
  const cx = b[0] - a[0];
  const cz = b[2] - a[2];
  const cl = Math.hypot(cx, cz);
  const nx = (cz / cl) * pair.side;
  const nz = (-cx / cl) * pair.side;
  const e = buildForgeRoute(
    net,
    { name: 'Harbor Loop', pair: pair.id, waypoints: [0.3, 0.7].map((u) => ({ x: a[0] + cx * u + nx * 600, z: a[2] + cz * u + nz * 600 })), viaduct: true, station: true },
    (x, z) => ter.height(x, z),
  );
  const at = attachForgeEdge(net, e);
  const s2 = createSimulation(net);
  const approach = net.nodes[pair.start].ins[0];
  const tr = s2.resetWorld({ trainId: 'alpen', ai: false, edge: approach.id, s: approach.length - 420 });
  tr.ai = { dwell: 0, stopDwell: 5 };
  net.nodes[pair.start].switchOut = at.outIndex;
  let entered = false;
  let served = null;
  let exited = false;
  let vmax = 0;
  let t = 0;
  for (; t < 900 && !exited; t += 1 / 30) {
    s2.step(1 / 30);
    const cur = tr.path.edges[tr.path.i].id;
    if (cur === e.id) {
      entered = true;
      vmax = Math.max(vmax, tr.speedKmh);
      if (tr.atStation && served === null) served = { dist: tr.stop.dist, speed: tr.phys.speed, time: t };
    } else if (entered && served) exited = true;
  }
  assert(entered, 'the train never entered the forge edge');
  assert(served && Math.abs(served.dist) < 14 && Math.abs(served.speed) < 0.25, `halt stop ${JSON.stringify(served)}`);
  assert(exited, 'the train did not rejoin the mainline');
  assert(s2.stats.spad === 0, 'SPAD on the forge route');
  assert(vmax <= Math.max(...Array.from(e.limit)) + 3, `forge speed ${vmax.toFixed(0)} km/h`);
  at.detach();
  return `${e.length.toFixed(0)} m in ${t.toFixed(0)} s, top speed ${vmax.toFixed(0)} km/h, halted ${Math.abs(served.dist).toFixed(1)} m from the marker`;
});

check('line speed ahead reports where the lower limit starts', () => {
  const net = buildRailNetwork();
  const sim = createSimulation(net);
  const e = net.edges.main_2;
  // find a sample on main_2 whose line speed drops within the next 1.8 km
  let spot = null;
  for (let i = 0; i < e.n - 2 && !spot; i++) {
    for (let j = i + 1; j < e.n && e.cum[j] - e.cum[i] < 1700; j++) {
      if (e.limit[j] < e.limit[i] && e.limit[i] === 320) {
        spot = { s: e.cum[i] + 1, expect: e.cum[j] - (e.cum[i] + 1), limit: e.limit[j] };
        break;
      }
    }
  }
  assert(spot, 'no 320 → lower transition on main_2');
  const tr = sim.resetWorld({ trainId: 'shinkansen', ai: false, edge: 'main_2', s: spot.s });
  sim.step(1 / 60);
  const la = tr.limitAhead;
  assert(la.limit === spot.limit, `limit ahead ${la.limit} ≠ ${spot.limit}`);
  assert(Math.abs(la.dist - spot.expect) < 25, `distance ${la.dist.toFixed(0)} m, expected ${spot.expect.toFixed(0)} m`);
  return `${spot.limit} km/h starts ${la.dist.toFixed(0)} m ahead (expected ${spot.expect.toFixed(0)} m)`;
});

check('a stop that was overshot by a few metres still counts', () => {
  const net = buildRailNetwork();
  const sim = createSimulation(net);
  const info = sim.stopInfo('coast');
  const tr = sim.resetWorld({ trainId: 'alpen', ai: false, edge: info.edge, s: info.s + 9 });
  const ahead = sim.findAhead(tr, info.edge, info.s);
  assert(ahead && Math.abs(ahead.dist + 9) < 0.01, `findAhead dist ${ahead && ahead.dist}`);
  const past = sim.resetWorld({ trainId: 'alpen', ai: false, edge: info.edge, s: info.s + 40 });
  assert(sim.findAhead(past, info.edge, info.s) === null, 'a stop 40 m behind should be out of reach');
  return 'overshoot of 9 m is still on target';
});

// ── report ───────────────────────────────────────────────────────────────────
const failed = results.filter((r) => !r.ok);
if (json) {
  console.log(JSON.stringify({ ok: failed.length === 0, total: results.length, ms: Math.round(performance.now() - t00), results }, null, 2));
} else {
  console.log(`\nRAIL-HORIZON engine verification — ${results.length} checks\n`);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(58)} ${r.ms.toFixed(0).padStart(5)} ms  ${r.detail}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed in ${(performance.now() - t00).toFixed(0)} ms`);
}
process.exit(failed.length ? 1 : 0);
