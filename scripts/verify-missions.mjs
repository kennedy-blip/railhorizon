#!/usr/bin/env node
/**
 * verify-missions.mjs — drives all six missions with a scripted driver and checks that each
 * one can actually be completed inside its own rules (time, comfort, coupler, speed, SPAD).
 *
 * The driver is deliberately simple so that it behaves like a competent human: it holds the
 * line speed, brakes on a stopping curve for stations / bridges / red signals, and waits out
 * the dwell. It is a feasibility check for the missions, not a reference for the AI traffic.
 *
 *   node scripts/verify-missions.mjs [--json] [--verbose] [--trace=<mission id>] [--calibrate]
 */
import { buildRailNetwork } from '../src/engines/railNetworkModel.js';
import { createSimulation } from '../src/engines/railSimulation.js';
import { createMissionRuntime, MISSIONS } from '../src/engines/railMissions.js';

const JSON_OUT = process.argv.includes('--json');
const VERBOSE = process.argv.includes('--verbose');
const TRACE = (process.argv.find((x) => x.startsWith('--trace=')) ?? '').slice(8) || null;
const DT = 1 / 60;
/** Full-service deceleration on level track (m/s²), measured with scripts/verify-missions.mjs --calibrate. */
const DECEL = { shinkansen: 0.9, titan: 0.49, alpen: 0.82, vista: 0.52, aero: 0.87, zephyr: 0.79 };
const LEAD = 2.0; // s — brake pipe + cylinder build-up that the stopping curve has to allow for
const MARGIN = 3; // m — aim this far short of the marker

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const approach = (v, target, step) => (v < target ? Math.min(target, v + step) : Math.max(target, v - step));

function tractionAccel(tr, v) {
  let f = 0;
  let m = 0;
  for (const s of tr.vehicles) {
    m += s.massT * 1000;
    if (s.powered) f += Math.min(s.tractiveKn * 1000, v > 0.5 ? (s.powerKw * 1000) / v : Infinity);
  }
  return Math.max(0.01, f / m);
}

function drive(sim, a, tr, st) {
  const c = tr.controls;
  const v = tr.phys.speed;
  const grade = tr.phys.grade[0] ?? 0; // + climbing
  const gUp = 9.81 * Math.max(0, grade);
  const gDown = 9.81 * Math.max(0, -grade);
  const base = DECEL[tr.trainId];
  const aFull = Math.max(0.05, base + gUp - gDown); // net deceleration at full service
  const aPlan = Math.max(0.45 * aFull, 0.62 * base + gUp - gDown);

  // where must the train be at a standstill?
  let stopAt = Infinity;
  if (a.dist !== null) stopAt = a.dist;
  const sig = tr.signal;
  if (sig.id && sig.aspect === 'red') stopAt = Math.min(stopAt, sig.dist - 45);

  // deceleration demanded by the stop and by a lower line speed ahead
  const dStop = stopAt - MARGIN - v * LEAD;
  const aStop = dStop > 0.5 ? (v * v) / (2 * dStop) : v > 0.2 ? 9 : 0;
  const la = tr.limitAhead;
  const vLim = la ? la.limit / 3.6 : Infinity;
  const dLim = la ? la.dist - 15 - v * LEAD : 0;
  const aLim = la && la.dist > 1 && vLim < v ? (v * v - vLim * vLim) / (2 * Math.max(1, dLim)) : 0;
  const aReq = Math.max(aStop / 0.95, aLim / 0.5); // decel the driver wants, expressed in units of the planned rate

  // speed the driver is aiming for when nothing forces a brake application
  let vT = Math.min(tr.limitKmh, 320) / 3.6;
  if (a.def.maxSpeed) vT = Math.min(vT, (a.def.maxSpeed - 4) / 3.6);
  if (sig.id && sig.aspect === 'yellow') vT = Math.min(vT, 50 / 3.6);
  if (la && la.dist > 1 && vLim < vT) vT = Math.min(vT, Math.sqrt(vLim * vLim + 2 * aPlan * Math.max(0, la.dist - 15)));
  vT = Math.min(vT, Math.sqrt(2 * aPlan * Math.max(0, dStop)));

  if (a.status === 'dwell') {
    st.braking = false;
    c.throttle = approach(c.throttle, 0, 1.5 * DT);
    // on the gorge bridge the pipe has to be recharged to 90 PSI: release the handle, the automatic hold keeps the train
    const leg = a.legs[a.legIndex];
    c.brake = approach(c.brake, leg.bridge ? 0 : 0.7, 1.2 * DT);
    st.mode = 'dwell';
    return;
  }
  if (aReq > aPlan) st.braking = true;
  else if (aReq < 0.7 * aPlan) st.braking = false;

  let thr = 0;
  let brk = 0;
  if (st.braking) {
    // brake hard enough for the demanded deceleration (gravity taken into account), a little more when behind the curve
    brk = clamp((aReq + gDown - gUp) / base + (0.35 * Math.max(0, aReq - aPlan)) / base, 0.08, 1);
    if (stopAt < MARGIN + 1 && v < 0.6) brk = 0.8; // on the marker — hold it
    st.mode = 'brake';
  } else {
    const err = vT - v;
    const hold = (gDown - gUp) / base; // brake fraction that just holds speed on the grade
    const lift = Math.max(0, gUp) / tractionAccel(tr, v); // throttle that just holds speed on the grade
    if (err > 0.15) {
      thr = clamp(err * 0.35 + 0.05 + lift, 0, 1);
      brk = 0;
    } else if (err < -0.3) {
      thr = 0;
      brk = clamp(-err + Math.max(0, hold), 0, 1);
    } else {
      thr = clamp(0.06 + lift, 0, 1);
      brk = clamp(Math.max(0, hold), 0, 1);
    }
    st.mode = 'cruise';
  }
  c.throttle = approach(c.throttle, thr, 0.6 * DT);
  c.brake = approach(c.brake, brk, 0.9 * DT);
  c.sanding = tr.trainId === 'vista' || !!tr.phys.slipping;
  st.vT = vT;
  st.aReq = aReq;
}

function run(sim, rt, id) {
  const a = rt.start(id);
  const tr = sim.player;
  const st = { braking: false };
  let t = 0;
  let minComfort = 100;
  const marks = [];
  const pen = { lateral: 0, accel: 0, jerk: 0, slip: 0, slide: 0, overspeed: 0, coupler: 0 };
  let lastLeg = 0;
  let nextTrace = 0;
  while (a.status !== 'done' && a.status !== 'failed' && t < a.def.timeLimit + 5) {
    drive(sim, a, tr, st);
    sim.step(DT);
    rt.update(DT);
    t += DT;
    minComfort = Math.min(minComfort, tr.comfort);
    const ph = tr.phys;
    if (Math.abs(ph.latAcc) > 0.9) pen.lateral += DT;
    if (Math.abs(ph.accel) > 1.15) pen.accel += DT;
    if (Math.abs(ph.jerk) > 1.6) pen.jerk += DT;
    if (ph.slipping) pen.slip += DT;
    if (ph.sliding) pen.slide += DT;
    if (tr.speedKmh - tr.limitKmh > 3) pen.overspeed += DT;
    if (ph.maxCouplerKn > 1250) pen.coupler += DT;
    if (TRACE === id && t >= nextTrace) {
      nextTrace += 5;
      const la = tr.limitAhead;
      const sg = tr.signal;
      console.log(
        `  ${t.toFixed(0).padStart(4)}s ${tr.path.edges[tr.path.i].id}@${tr.path.s.toFixed(0).padStart(5)} v${tr.speedKmh.toFixed(0).padStart(4)} vT${((st.vT ?? 0) * 3.6).toFixed(0).padStart(4)} lim${tr.limitKmh.toFixed(0).padStart(4)} la${la.limit.toFixed(0)}@${la.dist.toFixed(0)} ` +
          `sig ${sg.id ? sg.aspect[0] : '-'}@${Number.isFinite(sg.dist) ? sg.dist.toFixed(0) : '-'} stop ${a.dist === null ? '-' : a.dist.toFixed(0)} aReq ${(st.aReq ?? 0).toFixed(2)} ${st.mode.padEnd(6)} ` +
          `thr ${tr.controls.throttle.toFixed(2)} brk ${tr.controls.brake.toFixed(2)} a ${ph.accel.toFixed(2)} lat ${ph.latAcc.toFixed(2)} j ${ph.jerk.toFixed(2)} g ${(ph.grade[0] ?? 0).toFixed(3)} ` +
          `${ph.slipping ? 'SLIP ' : ''}${ph.sliding ? 'SLIDE ' : ''}cpl ${ph.maxCouplerKn.toFixed(0)} comf ${tr.comfort.toFixed(0)} ${a.status}`,
      );
    }
    if (a.legIndex !== lastLeg) {
      marks.push(`leg ${lastLeg + 1} done at ${t.toFixed(0)} s (${tr.path.edges[tr.path.i].id}@${tr.path.s.toFixed(0)}, comfort ${tr.comfort.toFixed(0)})`);
      lastLeg = a.legIndex;
    }
  }
  const res = {
    id,
    ok: a.status === 'done',
    status: a.status,
    reason: a.reason,
    time: t,
    limit: a.def.timeLimit,
    legs: `${Math.min(a.legIndex + (a.status === 'done' ? 0 : 1), a.legs.length)}/${a.legs.length}`,
    comfort: Math.round(minComfort),
    punctuality: Math.round(sim.punctuality),
    maxSpeed: Math.round(a.maxSpeed),
    maxCoupler: Math.round(a.maxCoupler),
    sand: +tr.phys.sandUsed.toFixed(1),
    spad: sim.stats.spad,
    overspeed: sim.stats.overspeed,
    cash: Math.round(sim.cash),
    reward: Math.round(sim.cash - a.cash0),
    pen: Object.fromEntries(Object.entries(pen).map(([k, v]) => [k, +v.toFixed(1)])),
    marks,
  };
  sim.events.length = 0;
  return res;
}

function calibrate() {
  const net = buildRailNetwork();
  const out = {};
  for (const id of Object.keys(DECEL)) {
    const sim = createSimulation(net);
    const tr = sim.resetWorld({ trainId: id, ai: false, edge: 'main_2', s: 300 });
    tr.phys.setSpeed(60 / 3.6);
    let t = 0;
    let v1 = 0;
    let t1 = 0;
    while (t < 12) {
      tr.controls.brake = Math.min(1, t / 1.5);
      sim.step(DT);
      t += DT;
      if (!t1 && t >= 8) {
        v1 = tr.phys.speed;
        t1 = t;
      }
    }
    out[id] = +((v1 - tr.phys.speed) / (t - t1)).toFixed(2);
  }
  console.log('full-service deceleration (m/s²):', JSON.stringify(out));
}

if (process.argv.includes('--calibrate')) {
  calibrate();
  process.exit(0);
}

const t0 = performance.now();
const net = buildRailNetwork();
const sim = createSimulation(net);
const rt = createMissionRuntime(sim);
const results = MISSIONS.map((m) => run(sim, rt, m.id));
const ms = performance.now() - t0;
let failed = 0;
for (const r of results) if (!r.ok) failed++;

if (JSON_OUT) {
  console.log(JSON.stringify({ ok: failed === 0, passed: results.length - failed, total: results.length, ms: Math.round(ms), results }, null, 1));
} else {
  for (const r of results) {
    const head = `${r.ok ? 'PASS' : 'FAIL'}  ${r.id.padEnd(22)} ${String(r.time.toFixed(0)).padStart(5)}/${r.limit} s  legs ${r.legs}  comfort ${r.comfort}  punct ${r.punctuality}  vmax ${r.maxSpeed}  coupler ${r.maxCoupler}  sand ${r.sand}  spad ${r.spad}  over ${r.overspeed}  +${r.reward} ¤`;
    console.log(head + (r.ok ? '' : `  ← ${r.reason || r.status}`));
    if (VERBOSE || !r.ok) {
      for (const m of r.marks) console.log('        ' + m);
      const hot = Object.entries(r.pen).filter(([, v]) => v > 0);
      if (hot.length) console.log('        seconds with a comfort penalty: ' + hot.map(([k, v]) => `${k} ${v}`).join(', '));
    }
  }
  console.log(`\n${results.length - failed}/${results.length} missions completed by the scripted driver in ${Math.round(ms)} ms`);
}
process.exit(failed ? 1 : 0);
