/**
 * railSimulation.js
 * RAIL-HORIZON: TRANSCONTINENTAL — Pure ES2024 (no TypeScript)
 *
 * The game simulation: player + AI trains on the live rail graph, 90 PSI brake-pipe
 * physics, block occupancy and signal aspects, junction switching, station stops,
 * comfort / punctuality / cash scoring and the event feed consumed by the HUD and audio.
 */
import {
  makePath,
  pathAdvance,
  pathPoint,
  vehiclePose,
  nextDivergeAhead,
  nextMergeBehind,
  trimPath,
  pathHistory,
  dominantBiome,
  BIOMES,
} from './railNetworkModel.js';
import { edgeSample, edgeFrame, clamp, lerp, WEATHER_PRESETS, resolveEnvironment } from './routeBuilderReplayEngine.js';
import { TrainPhysics, notchToThrottle } from './adhesionDavisPhysics.js';
import { TRAINS, VEHICLES, buildConsist, defaultConsist } from './railRollingStock.js';

const SUBSTEPS = 4;
const POSE = {};
const TMP = {};
function hash(n) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}
const CONDITION = { sunset: 'dry', noon: 'dry', midnightRain: 'rain', blizzard: 'snow', fog: 'fog' };
const SCHEDULE_KMH = { shinkansen: 130, titan: 62, alpen: 105, vista: 80, aero: 150, zephyr: 110 }; // timetable pace a clean run at the line speed makes

// cargo types: { rate ¤/ton, color }
const CARGO_TYPES = {
  fuel: { rate: 14 },
  ore:  { rate: 10 },
  goods: { rate: 12 },
  containers: { rate: 16 },
  scrap: { rate: 8 },
};
const CARGO_BY_CAR = { tanker: 'fuel', hopper: 'ore', boxcar: 'goods', intermodal: 'containers', gondola: 'scrap' };
const FREIGHT_STATIONS = ['harbor', 'skyport', 'redrock', 'camel'];

function walkAhead(network, path, maxDist, visit) {
  let e = path.edges[path.i];
  let s = path.s;
  let dist = 0;
  for (let guard = 0; guard < 48 && dist < maxDist; guard++) {
    const d = e.length - s;
    if (visit(e, s, dist)) return true;
    dist += d;
    e = network.nodes[e.to].outs[network.nodes[e.to].switchOut];
    s = 0;
  }
  return false;
}

function indexAt(edge, s) {
  let lo = 0;
  let hi = edge.n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (edge.cum[mid] <= s) lo = mid;
    else hi = mid;
  }
  return lo;
}

function minLimit(edge, s0, s1) {
  const a = indexAt(edge, s0);
  const b = Math.min(edge.n - 1, indexAt(edge, s1) + 1);
  let m = Infinity;
  for (let i = a; i <= b; i++) if (edge.limit[i] < m) m = edge.limit[i];
  return m;
}

function trimBoth(path, keep) {
  trimPath(path, keep);
  while (path.edges.length - 1 > path.i && path.edges[path.i].length - path.s > keep) path.edges.pop();
}

export function createSimulation(network) {
  for (const e of network.edgeList) e._signals = network.signals.filter((s) => s.edge === e.id).sort((a, b) => a.s - b.s);

  const sim = {
    network,
    time: 0,
    trains: [],
    player: null,
    weatherId: 'sunset',
    weatherOverride: {},
    env: resolveEnvironment(WEATHER_PRESETS.sunset),
    condition: 'dry',
    cash: 25000,
    comfort: 100,
    punctuality: 100,
    events: [],
    occupancy: new Map(),
    aspects: new Map(),
    switchInfo: { node: null, dist: Infinity, labels: [], index: 0, locked: false, reverse: false },
    nextStop: null,
    nextSignal: null,
    limitAhead: { limit: 320, dist: 0 },
    missionStop: null,
    stats: { km: 0, energyKwh: 0, regenKwh: 0, spad: 0, overspeed: 0, maxSpeed: 0, slipTime: 0 },
    _sigT: 0,
    _revenue: 0,
    // station passenger pools: station id → waiting passengers
    stationPassengers: new Map(),
    // passenger regeneration per station per second
    stationRegen: new Map(),
  };

  sim.emit = (type, text, data = {}) => {
    sim.events.push({ type, text, t: sim.time, ...data });
    if (sim.events.length > 64) sim.events.shift();
  };

  // initialise station passenger pools and regen rates
  for (const st of network.stations) {
    sim.stationPassengers.set(st.id, st.size * 6);
    sim.stationRegen.set(st.id, st.size * 0.4);
  }
  sim._lastAnnounce = 0;

  /** Emit a control-centre announcement (heard on the radio and shown on the HUD banner). */
  sim.announce = (text) => {
    if (sim.time - sim._lastAnnounce < 6) return; // avoid spam
    sim._lastAnnounce = sim.time;
    sim.emit('announce', `Control centre: ${text}`, {});
  };

  sim.setWeather = (id, overrides = {}) => {
    const preset = WEATHER_PRESETS[id] ?? WEATHER_PRESETS.sunset;
    sim.weatherId = preset.id;
    sim.weatherOverride = overrides;
    sim.env = resolveEnvironment(preset, overrides);
    sim.condition = CONDITION[preset.id] ?? 'dry';
  };

  /** Create a train on the network. */
  sim.spawn = ({ id, trainId, name, consist, edge, s, speed = 0, isPlayer = false, ai = null }) => {
    const ids = consist ?? defaultConsist(trainId);
    const built = buildConsist(ids);
    const phys = new TrainPhysics(built.vehicles);
    const info = TRAINS[trainId];
    phys.autoHold = info.autoHold;
    phys.tractionControl = info.tractionControl;
    if (speed) phys.setSpeed(speed);
    const e = network.edges[edge];
    if (!e) throw new Error(`Unknown edge "${edge}"`);
    const served = new Map(); // stop key → odometer reading when it was served
    for (const st of e.stops) if (Math.abs(st.s - s) < 30) served.set(`${e.id}:${st.s}`, 0);
    const path = makePath(e, clamp(s, 0, e.length));
    while (pathHistory(path) < built.length + 120) {
      const first = path.edges[0];
      const from = network.nodes[first.from];
      if (!from.ins.length) break;
      path.edges.unshift(from.ins[from.switchIn]);
      path.i++;
    }
    const tr = {
      id: id ?? `${trainId}-${sim.trains.length + 1}`,
      trainId,
      name: name ?? info.name,
      info,
      vehicles: built.vehicles,
      consist: built,
      phys,
      path,
      isPlayer,
      ai,
      controls: { throttle: 0, reverser: 1, brake: 0, emergency: false, sanding: false, tc: info.tractionControl, horn: false, lights: true, wipers: false, notch: 0, independentBrake: 0, dynamicBrake: 0 },
      doors: 0,
      doorTarget: 0,
      head: {},
      pose: new Float32Array(built.vehicles.length * 7),
      speedKmh: speed * 3.6,
      maxKmh: info.maxKmh,
      limitKmh: 0,
      signal: { aspect: 'green', dist: Infinity, id: null, s: 0, edge: null },
      stop: null,
      served,
      crossed: [],
      overspeedT: 0,
      spadCooldown: 0,
      schedule: null,
      dwell: 0,
      atStation: null,
      lastStation: null,
      comfort: 100,
      jerk: 0,
      prevAccel: 0,
      odometer: 0,
      maxSpeed: 0,
      arrived: false,
      spad: 0,
      // passengers
      onboard: 0,
      capacity: built.seats ?? 0,
      // cargo
      cargoT: built.cargoT ?? 0,
      cargoDelivered: 0,
    };
    // assign cargo manifest to freight cars
    if (built.cargoT > 0) {
      tr.cargoManifest = [];
      let ci = 0;
      for (const v of built.vehicles) {
        const ctype = CARGO_BY_CAR[v.id];
        if (ctype) {
          const dest = FREIGHT_STATIONS[Math.floor(hash(ci * 13.7) * FREIGHT_STATIONS.length)];
          tr.cargoManifest.push({ car: v.id, type: ctype, amount: v.cargoT ?? 0, destination: dest, delivered: false });
        }
        ci++;
      }
    }
    sim.trains.push(tr);
    if (isPlayer) sim.player = tr;
    updatePoses(tr);
    return tr;
  };

  sim.remove = (id) => {
    const i = sim.trains.findIndex((t) => t.id === id);
    if (i >= 0) sim.trains.splice(i, 1);
    if (sim.player && sim.player.id === id) sim.player = null;
  };

  sim.clearTrains = () => {
    sim.trains.length = 0;
    sim.player = null;
    sim.occupancy.clear();
    sim._sigT = 0;
    for (const node of network.nodeList) {
      node.switchOut = 0;
      node.switchIn = 0;
    }
  };

  /** Signed distance (m) from a train head to a node: + ahead, − behind, null if unrelated. */
  function distanceToNode(tr, nodeId) {
    let back = 0;
    for (let k = tr.path.i; k >= 0; k--) {
      const e = tr.path.edges[k];
      const sHead = k === tr.path.i ? tr.path.s : e.length;
      if (e.from === nodeId) return -back;
      if (e.to === nodeId) return -(back - sHead);
      back += sHead;
    }
    let found = null;
    walkAhead(network, tr.path, 400, (e, s0, d) => {
      if (e.to !== nodeId) return false;
      found = d + e.length - s0;
      return true;
    });
    return found;
  }

  sim.isSwitchLocked = (node) => {
    for (const tr of sim.trains) {
      const d = distanceToNode(tr, node.id);
      if (d !== null && d < 30 && d > -(tr.phys.length + 10)) return true;
    }
    return false;
  };

  /** Q / E — throw the next junction ahead (or the merge behind when running in reverse). */
  sim.toggleSwitch = (dir = 1) => {
    const tr = sim.player;
    if (!tr) return null;
    const reverse = tr.controls.reverser < 0;
    const out = {};
    const found = reverse ? nextMergeBehind(network, tr.path, 4000, out) : nextDivergeAhead(network, tr.path, 6000, out);
    if (!found) {
      sim.emit('info', reverse ? 'No merging junction behind within 4 km' : 'No junction ahead within 6 km');
      return null;
    }
    const node = out.node;
    if (sim.isSwitchLocked(node)) {
      sim.emit('warn', `${node.name} is locked — a train is over the points`);
      return null;
    }
    if (reverse) node.switchIn = (node.switchIn + dir + node.ins.length) % node.ins.length;
    else node.switchOut = (node.switchOut + dir + node.outs.length) % node.outs.length;
    const labels = reverse ? node.inLabels : node.labels;
    const label = labels[reverse ? node.switchIn : node.switchOut];
    sim.emit('switch', `${node.name} → ${label}`, { node: node.id, label });
    updateSwitchInfo();
    return label;
  };

  /** Dispatcher API: set a junction by id (out = facing-point route, in = trailing-point route). */
  sim.setSwitch = (nodeId, index, reverse = false) => {
    const node = network.nodes[nodeId];
    if (!node) return false;
    if (sim.isSwitchLocked(node)) {
      sim.emit('warn', `${node.name} is locked — a train is over the points`);
      return false;
    }
    const list = reverse ? node.ins : node.outs;
    const i = ((index % list.length) + list.length) % list.length;
    if (reverse) node.switchIn = i;
    else node.switchOut = i;
    const label = (reverse ? node.inLabels : node.labels)[i];
    sim.emit('switch', `${node.name} → ${label}`, { node: node.id, label });
    updateSwitchInfo();
    return true;
  };

  function updateSwitchInfo() {
    const tr = sim.player;
    const info = sim.switchInfo;
    info.node = null;
    info.dist = Infinity;
    info.labels = [];
    if (!tr) return;
    const reverse = tr.controls.reverser < 0;
    const out = {};
    const found = reverse ? nextMergeBehind(network, tr.path, 4000, out) : nextDivergeAhead(network, tr.path, 6000, out);
    if (!found) return;
    info.reverse = reverse;
    info.node = out.node;
    info.dist = out.dist;
    info.labels = reverse ? out.node.inLabels : out.node.labels;
    info.index = reverse ? out.node.switchIn : out.node.switchOut;
    info.locked = sim.isSwitchLocked(out.node);
  }

  /** Distance ahead to a specific (edge, s) following the live switch positions. */
  sim.findAhead = (tr, edgeId, s, maxDist = 9000) => {
    let found = null;
    walkAhead(network, tr.path, maxDist, (e, s0, dist) => {
      if (e.id !== edgeId) return false;
      if (s < s0 - 25) return false; // already well past it
      found = { dist: dist + s - s0, edge: e, s };
      return true;
    });
    return found;
  };

  sim.stopInfo = (stationId, trackId) => {
    const st = network.stations.find((x) => x.id === stationId);
    if (!st) return null;
    const edgeId = trackId ?? st.edge;
    return { station: st, edge: edgeId, s: st.stops[edgeId], name: st.name };
  };

  function updateOccupancy() {
    sim.occupancy.clear();
    for (const tr of sim.trains) {
      let behind = tr.phys.length + 5;
      for (let k = tr.path.i; k >= 0 && behind > 0; k--) {
        const e = tr.path.edges[k];
        const sHead = k === tr.path.i ? tr.path.s : e.length;
        const lo = Math.max(0, sHead - behind);
        const hi = Math.min(e.length, sHead);
        if (hi > lo) for (const b of e.blocks) if (b.s0 < hi && b.s1 > lo) sim.occupancy.set(`${e.id}:${b.index}`, tr.id);
        behind -= sHead;
      }
    }
  }

  function updateSignals() {
    for (const sig of network.signals) {
      const e = network.edges[sig.edge];
      let a;
      let b;
      if (!sig.junction) {
        a = `${e.id}:${sig.block}`;
        b = sig.block + 1 < e.blocks.length ? `${e.id}:${sig.block + 1}` : `${network.nodes[e.to].outs[network.nodes[e.to].switchOut].id}:0`;
      } else {
        const n1 = network.nodes[e.to].outs[network.nodes[e.to].switchOut];
        a = `${n1.id}:0`;
        b = `${network.nodes[n1.to].outs[network.nodes[n1.to].switchOut].id}:0`;
      }
      sim.aspects.set(sig.id, sim.occupancy.has(a) ? 'red' : sim.occupancy.has(b) ? 'yellow' : 'green');
    }
  }

  function updateAwareness(tr) {
    // next signal
    let hit = null;
    walkAhead(network, tr.path, 4000, (e, s0, dist) => {
      for (const sg of e._signals) {
        if (sg.s > s0 + 0.5) {
          hit = { sg, dist: dist + sg.s - s0 };
          return true;
        }
      }
      return false;
    });
    const prev = tr.signal;
    if (hit) {
      tr.signal = { aspect: sim.aspects.get(hit.sg.id) ?? 'green', dist: hit.dist, id: hit.sg.id, s: hit.sg.s, edge: hit.sg.edge };
    } else tr.signal = { aspect: 'green', dist: Infinity, id: null, s: 0, edge: null };
    // signal announcement for the player
    if (tr.isPlayer && hit && tr.signal.aspect === 'red' && (!prev.id || prev.id !== tr.signal.id)) {
      sim.announce(`Signal ${tr.signal.id} at danger — prepare to stop.`);
    }
    // SPAD: the previously tracked signal was red and the head has now passed it
    if (tr.isPlayer && prev.id && prev.id !== tr.signal.id && prev.aspect === 'red' && prev.dist < 600 && tr.phys.speed > 0.5 && tr.spadCooldown <= 0) {
      tr.spad++;
      tr.spadCooldown = 10;
      sim.stats.spad++;
      sim.cash -= 800;
      sim.emit('spad', `SPAD — passed ${prev.id} at danger (−800 ¤)`, { id: prev.id });
    }
    // next station stop on the route
    let stop = null;
    walkAhead(network, tr.path, 16000, (e, s0, dist) => {
      for (const st of e.stops) {
        if (st.s < s0 - 25) continue; // already well past this stop
        const done = tr.served.get(`${e.id}:${st.s}`);
        if (done !== undefined && tr.odometer - done < 1500) continue;
        stop = { name: st.name, station: st.station, edge: e.id, s: st.s, dist: dist + st.s - s0 };
        return true;
      }
      return false;
    });
    tr.stop = stop;
    // announce next stop to the player
    if (tr.isPlayer && stop && !tr._stopAnnounced) {
      tr._stopAnnounced = true;
      sim.announce(`Next stop: ${stop.name}.`);
    }
    // speed limit ahead: the lowest line speed within 1.8 km and the distance to where it starts
    let lim = { limit: tr.head.limit ?? 320, dist: 0 };
    walkAhead(network, tr.path, 1800, (e, s0, dist) => {
      const end = Math.min(e.length, s0 + 1800 - dist);
      for (let i = indexAt(e, s0); i < e.n && e.cum[i] < end; i++) {
        if (e.limit[i] < lim.limit) {
          lim = { limit: e.limit[i], dist: dist + Math.max(0, e.cum[i] - s0), edge: e.id };
          return true;
        }
      }
      return false;
    });
    tr.limitAhead = lim;
    // station dwell state
    const near = stop && stop.dist < 14 && Math.abs(tr.phys.speed) < 0.25;
    if (tr.atStation !== tr._lastStation) {
      tr._lastStation = tr.atStation;
      if (tr.ai && tr.atStation) sim.emit('ai', `${tr.name} calls at ${stop.name}`);
    }
    tr.atStation = near ? stop.station : null;
  }

  function updatePoses(tr) {
    const { path, phys, vehicles, pose } = tr;
    for (let i = 0; i < vehicles.length; i++) {
      vehiclePose(path, phys.dyn.rel[i], vehicles[i].bogieOffset, POSE);
      const o = i * 7;
      pose[o] = POSE.x;
      pose[o + 1] = POSE.y;
      pose[o + 2] = POSE.z;
      pose[o + 3] = POSE.fx;
      pose[o + 4] = POSE.fy;
      pose[o + 5] = POSE.fz;
      pose[o + 6] = POSE.roll;
    }
  }

  function aiControl(tr, dt) {
    const { phys, controls, ai } = tr;
    const setThrottle = (t) => { controls.notch = Math.round(Math.max(0, Math.min(1, t)) * 8); controls.throttle = t; };
    if (ai.dwell > 0) {
      ai.dwell -= dt;
      setThrottle(0);
      controls.brake = 0.7;
      if (ai.dwell <= 0) {
        tr.doorTarget = 0;
        if (tr.stop) tr.served.set(`${tr.stop.edge}:${tr.stop.s}`, tr.odometer);
      }
      return;
    }
    let target = Math.min(tr.limitKmh, tr.limitAhead?.limit ?? 320) / 3.6;
    const decel = 0.5;
    const ahead = tr.limitAhead;
    if (ahead && ahead.dist > 0) target = Math.min(target, Math.sqrt((ahead.limit / 3.6) ** 2 + 2 * decel * ahead.dist));
    const sig = tr.signal;
    if (sig.id && sig.dist < 2500) {
      if (sig.aspect === 'red') target = Math.min(target, Math.sqrt(2 * 0.6 * Math.max(0, sig.dist - 30)));
      else if (sig.aspect === 'yellow') target = Math.min(target, Math.sqrt((45 / 3.6) ** 2 + 2 * 0.6 * Math.max(0, sig.dist)));
    }
    if (tr.stop && tr.stop.dist < 3000) {
      const d = Math.max(0, tr.stop.dist - 1.5);
      target = Math.min(target, Math.sqrt(2 * 0.45 * d));
      if (tr.stop.dist < 3 && Math.abs(phys.speed) < 0.2) {
        ai.dwell = ai.stopDwell ?? 22;
        tr.doorTarget = 1;
        setThrottle(0);
        controls.brake = 0.7;
        return;
      }
    }
    const v = phys.speed;
    const err = target - v;
    if (target < 0.25 && Math.abs(v) < 0.6) {
      setThrottle(0);
      controls.brake = 0.7;
    } else if (err > 0.4) {
      setThrottle(clamp(err * 0.5, 0.05, 1));
      controls.brake = 0;
    } else if (err < -0.4) {
      setThrottle(0);
      controls.brake = clamp(-err * 0.3, 0.05, 1);
    } else {
      setThrottle(0.06);
      controls.brake = 0;
    }
    controls.sanding = phys.slipping;
    controls.reverser = 1;
  }

  function stepTrain(tr, dt) {
    const { phys, path, controls } = tr;
    // door interlock: no traction with doors open
    const interlock = tr.doors > 0.03 || tr.doorTarget > 0;
    // notch-based throttle: interlock zeroes it with doors open
    // Back-compat: legacy code sets controls.throttle; convert to notch.
    // Explicit throttle > 0 always wins over a stale notch value.
    let notch = controls.throttle > 0 ? Math.round(controls.throttle * 8) : (controls.notch ?? 0);
    phys.notch = interlock ? 0 : notch;
    phys.throttle = notchToThrottle(phys.notch); // keep throttle in sync with notch
    phys.reverser = controls.reverser;
    phys.brakeHandle = controls.brake;
    phys.independentBrake = controls.independentBrake;
    phys.dynamicBrake = controls.dynamicBrake;
    phys.emergency = controls.emergency;
    phys.sanding = controls.sanding;
    phys.tractionControl = controls.tc;
    const sample = (behind, i, out) => pathPoint(path, behind, out);
    const h = dt / SUBSTEPS;
    tr.crossed.length = 0;
    for (let k = 0; k < SUBSTEPS; k++) {
      phys.step(sim.env, sample, h);
      const ds = phys.speed * h;
      if (ds !== 0) {
        const crossed = pathAdvance(network, path, ds);
        for (let c = 0; c < crossed.length; c++) tr.crossed.push(crossed[c]);
      }
    }
    trimBoth(path, phys.length + 400);
    edgeFrame(path.edges[path.i], path.s, tr.head);
    tr.speedKmh = phys.speed * 3.6;
    tr.limitKmh = Math.min(tr.head.limit, tr.maxKmh);
    tr.odometer += Math.abs(phys.speed) * dt;
    if (tr.speedKmh > tr.maxSpeed) tr.maxSpeed = tr.speedKmh;
    // doors
    const dTarget = tr.doorTarget;
    tr.doors = clamp(tr.doors + (dTarget > tr.doors ? 1 : -1) * dt * 0.9, 0, 1);
    // jerk + comfort
    const a = phys.accel;
    tr.jerk = phys.jerk;
    tr.prevAccel = a;
    let penalty = 0;
    const lat = Math.abs(phys.latAcc);
    if (lat > 0.9) penalty += (lat - 0.9) * 6;
    if (Math.abs(a) > 1.15) penalty += (Math.abs(a) - 1.15) * 8;
    if (Math.abs(tr.jerk) > 1.6) penalty += (Math.abs(tr.jerk) - 1.6) * 3;
    if (phys.slipping) penalty += 3;
    if (phys.sliding) penalty += 5;
    const over = tr.speedKmh - tr.limitKmh;
    if (over > 3) {
      penalty += 2 + over * 0.15;
      tr.overspeedT += dt;
      if (tr.overspeedT > 3 && tr.isPlayer) {
        tr.overspeedT = -8;
        sim.stats.overspeed++;
        sim.cash -= 60;
        sim.emit('overspeed', `Overspeed — ${Math.round(tr.speedKmh)} km/h in a ${Math.round(tr.limitKmh)} km/h zone (−60 ¤)`);
      }
    } else if (tr.overspeedT > 0) tr.overspeedT = Math.max(0, tr.overspeedT - dt);
    else if (tr.overspeedT < 0) tr.overspeedT = Math.min(0, tr.overspeedT + dt);
    if (phys.maxCouplerKn > 1250) penalty += (phys.maxCouplerKn - 1250) / 150;
    tr.comfort = clamp(tr.comfort - penalty * dt + (penalty === 0 ? 0.6 * dt : 0), 0, 100);
    if (tr.spadCooldown > 0) tr.spadCooldown -= dt;
    updatePoses(tr);
  }

  function scorePlayer(tr, dt) {
    const km = (Math.abs(tr.phys.speed) * dt) / 1000;
    sim.stats.km += km;
    sim.stats.energyKwh = tr.phys.energyKwh;
    sim.stats.regenKwh = tr.phys.regenKwh;
    if (tr.phys.slipping) sim.stats.slipTime += dt;
    if (tr.speedKmh > sim.stats.maxSpeed) sim.stats.maxSpeed = tr.speedKmh;
    const info = tr.info;
    const revenue = info.kind === 'freight' ? tr.consist.cargoT * info.fare * km : tr.consist.seats * info.fare * 0.85 * km;
    sim._revenue += revenue; // banked at each station stop
    sim.comfort = tr.comfort;
    // punctuality against the schedule of the next stop
    if (tr.stop) {
      if (!tr.schedule || tr.schedule.key !== `${tr.stop.edge}:${tr.stop.s}`) {
        const vRef = (SCHEDULE_KMH[tr.trainId] ?? 100) / 3.6;
        tr.schedule = { key: `${tr.stop.edge}:${tr.stop.s}`, due: sim.time + Math.max(0, tr.stop.dist) / vRef + 25 };
        tr.arrived = false;
        tr.dwell = 0;
      }
      const late = sim.time - tr.schedule.due;
      sim.punctuality = clamp(100 - Math.max(0, late) * 0.55, 0, 100);
      if (tr.atStation && !tr.arrived) {
        tr.arrived = true;
        // alight then board passengers at this station
        const stId = tr.stop.station;
        const waiting = sim.stationPassengers.get(stId) ?? 0;
        const alight = Math.floor(tr.onboard * 0.5);
        tr.onboard -= alight;
        const board = Math.min(waiting, tr.capacity - tr.onboard);
        tr.onboard += board;
        sim.stationPassengers.set(stId, waiting - board + alight);
        const fare = tr.info.fare ?? 0.35;
        const pay = sim._revenue + tr.consist.seats * 6 + tr.consist.cargoT * 1.2 + board * 10;
        sim._revenue = 0;
        sim.cash += pay;
        tr.doorTarget = 1;
        tr.dwell = 14;
        const onTime = late <= 0;
        sim.emit('arrival', `${tr.stop.name} — ${onTime ? 'on time' : `${Math.round(late)} s late`} · +${Math.round(pay)} ¤`, { station: tr.stop.station, late });
        if (board > 0 || alight > 0) {
          sim.emit('passengers', `${board} boarded, ${alight} alighted at ${tr.stop.name}`, { station: tr.stop.station, board, alight });
        }
        // cargo delivery at freight-capable stations
        if (tr.cargoManifest && tr.cargoManifest.length) {
          const stId = tr.stop.station;
          if (FREIGHT_STATIONS.includes(stId)) {
            let cargoPay = 0;
            for (const item of tr.cargoManifest) {
              if (!item.delivered && item.destination === stId) {
                item.delivered = true;
                const rate = CARGO_TYPES[item.type]?.rate ?? 10;
                cargoPay += item.amount * rate;
                tr.cargoDelivered += item.amount;
              }
            }
            if (cargoPay > 0) {
              sim.cash += cargoPay;
              sim.emit('cargo-delivered', `Cargo delivered at ${tr.stop.name}: +${Math.round(cargoPay)} ¤`, { station: stId, pay: cargoPay });
            }
            // reassign manifest when all delivered
            if (tr.cargoManifest.every((it) => it.delivered)) {
              for (const item of tr.cargoManifest) {
                item.delivered = false;
                item.destination = FREIGHT_STATIONS[Math.floor(hash(item.amount * 7.3 + sim.time) * FREIGHT_STATIONS.length)];
              }
              sim.announce(`Freight manifest reassigned — new cargo run available.`);
            }
          }
        }
      }
    }
    if (tr.dwell > 0) {
      tr.dwell -= dt;
      if (tr.dwell <= 0) {
        tr.doorTarget = 0;
        tr.arrived = false;
        tr._stopAnnounced = false;
        if (tr.stop) tr.served.set(`${tr.stop.edge}:${tr.stop.s}`, tr.odometer);
      }
    }
  }

  sim.step = (dt) => {
    dt = Math.min(dt, 0.05);
    sim.time += dt;
    // regenerate waiting passengers at stations
    for (const [stId, waiting] of sim.stationPassengers) {
      const regen = sim.stationRegen.get(stId) ?? 0;
      sim.stationPassengers.set(stId, Math.min(waiting + regen * dt, 240));
    }
    // periodic control-centre dispatch announcements
    const ply = sim.player;
    if (ply) {
      sim._dispatchT = (sim._dispatchT ?? 0) + dt;
      if (sim._dispatchT > 80) {
        sim._dispatchT = 0;
        const msgs = [
          'All trains, proceed with caution.',
          'Signal clearance granted on the Desert Line.',
          'Weather advisory: expect reduced visibility ahead.',
          'Freight priority on the Skyport Line.',
          'Track workers near Red-Rock Junction — observe all speed limits.',
        ];
        const i = Math.floor((sim.time * 2.7) % msgs.length);
        sim.announce(msgs[i]);
      }
    }
    for (const tr of sim.trains) if (tr.ai) aiControl(tr, dt);
    for (const tr of sim.trains) stepTrain(tr, dt);
    sim._sigT -= dt;
    if (sim._sigT <= 0) {
      sim._sigT = 0.1;
      updateOccupancy();
      updateSignals();
      for (const tr of sim.trains) updateAwareness(tr);
      updateSwitchInfo();
    }
    const p = sim.player;
    if (p) {
      scorePlayer(p, dt);
      sim.nextStop = p.stop;
      sim.nextSignal = p.signal;
      sim.limitAhead = p.limitAhead ?? { limit: p.limitKmh, dist: 0 };
    }
  };

  /** Spawn the default free-roam world: player at Neon Harbor Central + one AI regional. */
  sim.resetWorld = ({ trainId = 'shinkansen', consist, weather = 'sunset', ai = true, edge, s } = {}) => {
    sim.clearTrains();
    sim.setWeather(weather);
    sim.time = 0;
    sim.events.length = 0;
    sim._revenue = 0;
    sim.punctuality = 100;
    const harbor = sim.stopInfo('harbor');
    const tr = sim.spawn({ id: 'player', trainId, consist, edge: edge ?? harbor.edge, s: s ?? harbor.s, isPlayer: true });
    if (ai) {
      sim.spawn({ id: 'ai-regional', trainId: 'alpen', name: 'Alpen-4449 Regional', edge: 'main_0', s: 2200, ai: { dwell: 0 } });
    }
    sim.step(0.02);
    return tr;
  };

  sim.biomeName = (x, z) => BIOMES[dominantBiome(x, z)].name;
  return sim;
}

