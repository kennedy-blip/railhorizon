/**
 * railMissions.js
 * RAIL-HORIZON: TRANSCONTINENTAL — Pure ES2024 (no TypeScript)
 *
 * Six dispatch missions and their runtime (legs, dwell, pass / fail rules, rewards).
 */
import { defaultConsist } from './railRollingStock.js';

export const MISSIONS = [
  {
    id: 'golden-express',
    title: 'Golden Hour Express',
    icon: '🌅',
    role: 'engineer',
    difficulty: 1,
    train: 'shinkansen',
    weather: 'sunset',
    ai: false,
    start: { station: 'harbor', speed: 0 },
    legs: [{ station: 'coast', dwell: 10 }],
    timeLimit: 420,
    comfort: 80,
    reward: 4200,
    brief: 'Take the 320 km/h Shinkansen-X9 from Neon Harbor Central to Sunset Cove before the sun dips below the cliffs.',
    goals: ['Stop at Sunset Cove within 420 s', 'Keep comfort ≥ 80', 'No SPAD'],
  },
  {
    id: 'titan-heavy-haul',
    title: 'Titan Heavy Haul',
    icon: '🚂',
    role: 'engineer',
    difficulty: 2,
    train: 'titan',
    weather: 'noon',
    ai: false,
    start: { station: 'redrock', speed: 0 },
    legs: [{ station: 'edelweiss', dwell: 12 }],
    timeLimit: 1500,
    maxCoupler: 1500,
    reward: 6800,
    brief: 'Haul 1,290 t of mixed freight from Red-Rock Junction up the 3.4 % alpine grade to Edelweiss Valley. Ease the throttle to avoid run-in shocks.',
    goals: ['Stop at Edelweiss Valley within 1,500 s', 'Coupler force ≤ 1,500 kN', 'Tip: double-head in the Consist Builder for the climb'],
  },
  {
    id: 'alpine-panorama',
    title: 'Alpine Panorama',
    icon: '🏔️',
    role: 'engineer',
    difficulty: 2,
    train: 'alpen',
    weather: 'fog',
    ai: false,
    start: { station: 'edelweiss', speed: 0 },
    legs: [{ station: 'summit', dwell: 10 }],
    timeLimit: 480,
    comfort: 85,
    reward: 5200,
    brief: 'Thread the Alpen-4449 and its panorama coaches through the morning fog from Edelweiss Valley to Alpen-Spitze summit.',
    goals: ['Stop at Alpen-Spitze within 480 s', 'Comfort ≥ 85 on the 3.4 % climb', 'Dewy rail: μ 0.26'],
  },
  {
    id: 'coastal-steam',
    title: 'Coastal Steam Special',
    icon: '💨',
    role: 'engineer',
    difficulty: 3,
    train: 'vista',
    weather: 'midnightRain',
    ai: false,
    start: { station: 'harbor', speed: 0 },
    legs: [{ station: 'coast', dwell: 10 }],
    timeLimit: 720,
    sand: 6,
    reward: 5600,
    brief: 'A wet midnight run with the Vista-Alpine steam special. Wet rail cuts adhesion to μ 0.19 — the drivers will slip unless you sand and feather the regulator.',
    goals: ['Stop at Sunset Cove within 720 s', 'Sand for at least 6 s', 'No wheel slip for more than a moment'],
  },
  {
    id: 'gorge-runaway',
    title: 'Runaway on the Gorge',
    icon: '⚠️',
    role: 'dispatcher',
    difficulty: 3,
    train: 'titan',
    consist: ['titan', ...Array.from({ length: 20 }, () => 'tanker')],
    weather: 'noon',
    ai: false,
    start: { edge: 'gorge_branch', s: 250, speed: 10 },
    legs: [{ bridge: { edge: 'gorge_branch', s0: 4110, s1: 4610 }, label: 'Red-Rock Gorge Bridge', dwell: 6 }],
    timeLimit: 600,
    maxSpeed: 70,
    reward: 7500,
    brief: 'A 20-tanker cut has broken away at the top of the 2.4 % gorge branch with the brake pipe still charged. Bring it to a stand on the bridge without exceeding 70 km/h.',
    goals: ['Stop with the locomotive on the gorge bridge', 'Never exceed 70 km/h', 'Recharge the brake pipe to 90 PSI and hold for 6 s'],
  },
  {
    id: 'transcontinental-dash',
    title: 'Transcontinental Dash',
    icon: '🌐',
    role: 'dispatcher',
    difficulty: 4,
    train: 'shinkansen',
    weather: 'sunset',
    ai: true,
    start: { station: 'harbor', speed: 0 },
    legs: [
      { station: 'coast', dwell: 8 },
      { station: 'redrock', dwell: 8 },
      { station: 'edelweiss', dwell: 8 },
      { station: 'summit', dwell: 8 },
      { station: 'harbor', dwell: 8 },
    ],
    timeLimit: 1900,
    comfort: 75,
    reward: 25000,
    brief: 'The full 48 km transcontinental loop at golden hour: all five stations, the canyon, the gorge junction and the alpine summit — with the Alpen-4449 regional sharing the line.',
    goals: ['Call at all five stations in order', 'Finish within 1,900 s', 'Comfort ≥ 75', 'Route the regional into a loop if it blocks you'],
  },
  {
    id: 'cargo-desert',
    title: 'Desert Ore Run',
    icon: '📦',
    role: 'engineer',
    difficulty: 2,
    train: 'titan',
    consist: ['titan', ...Array.from({ length: 12 }, () => 'hopper')],
    weather: 'sunset',
    ai: false,
    start: { edge: 'desert_line', s: 100, speed: 0 },
    legs: [{ station: 'camel', dwell: 15 }],
    timeLimit: 900,
    maxCoupler: 1800,
    reward: 9400,
    brief: 'A loaded 12-hopper ore train along the Desert Line to Camel Wells. Long consists need early braking — plan your stops.',
    goals: ['Deliver ore to Camel Wells within 900 s', 'Coupler force ≤ 1,800 kN', 'Stop within 14 m of the platform marker'],
  },
  {
    id: 'shunting-yard',
    title: 'Yard Shunting',
    icon: '🔀',
    role: 'dispatcher',
    difficulty: 1,
    train: 'titan',
    consist: ['titan', 'tanker', 'boxcar', 'intermodal'],
    weather: 'noon',
    ai: false,
    start: { station: 'redrock', speed: 0 },
    legs: [{ station: 'redrock', dwell: 45 }],
    timeLimit: 300,
    maxSpeed: 25,
    reward: 3200,
    brief: 'Switch wagons at Red-Rock Junction yard. Throw the junction (Q/E), couple to tanker, boxcar and intermodal wagons, and spot them at the loading dock. Keep under 25 km/h.',
    goals: ['Complete the switching run within 300 s', 'Never exceed 25 km/h', 'Use Q/E to throw the junction'],
  },
];

export function missionById(id) {
  return MISSIONS.find((m) => m.id === id) ?? null;
}

export function createMissionRuntime(sim) {
  const rt = {
    active: null,
    history: [],
    completed: new Set(),
  };

  function resolveLeg(leg) {
    if (leg.bridge) return { label: leg.label, edge: leg.bridge.edge, s: (leg.bridge.s0 + leg.bridge.s1) / 2, dwell: leg.dwell ?? 6, bridge: leg.bridge };
    const info = sim.stopInfo(leg.station, leg.track);
    return { label: info.name, edge: info.edge, s: info.s, dwell: leg.dwell ?? 10, station: leg.station };
  }

  rt.start = (id) => {
    const def = missionById(id);
    if (!def) throw new Error(`Unknown mission "${id}"`);
    const start = def.start.station ? sim.stopInfo(def.start.station) : def.start;
    const consist = def.consist ?? defaultConsist(def.train);
    const tr = sim.resetWorld({ trainId: def.train, consist, weather: def.weather, ai: def.ai, edge: start.edge, s: start.s });
    if (def.start.speed) {
      tr.phys.setSpeed(def.start.speed);
      tr.speedKmh = def.start.speed * 3.6;
    }
    rt.active = {
      def,
      id: def.id,
      legIndex: 0,
      legs: def.legs.map(resolveLeg),
      elapsed: 0,
      status: 'running',
      dist: null,
      dwellLeft: 0,
      routeOk: true,
      maxSpeed: tr.speedKmh,
      maxCoupler: 0,
      minComfort: 100,
      spad0: sim.stats.spad,
      reason: '',
      cash0: sim.cash,
    };
    sim.emit('mission', `Mission start — ${def.title}`, { id: def.id });
    return rt.active;
  };

  rt.abort = () => {
    if (!rt.active) return;
    sim.emit('mission', `Mission aborted — ${rt.active.def.title}`);
    rt.active = null;
  };

  rt.objective = () => {
    const a = rt.active;
    if (!a) return '';
    if (a.status === 'done') return 'Mission complete';
    if (a.status === 'failed') return a.reason;
    const leg = a.legs[a.legIndex];
    const where =
      a.dist === null
        ? 'check the junction switch'
        : a.dist < -14
          ? `overshot by ${Math.round(-a.dist)} m — stop, press R and back up`
          : a.dist > 1000
            ? `${(a.dist / 1000).toFixed(1)} km`
            : a.dist < 0
              ? 'on the marker'
              : `${Math.round(a.dist)} m`;
    if (a.status === 'dwell') {
      const bp = sim.player.phys.bp[0];
      if (leg.bridge && bp < 85) return `Release the brake (A) to recharge the pipe — ${Math.round(bp)} / 85 PSI`;
      return `Hold at ${leg.label} — ${Math.ceil(a.dwellLeft)} s`;
    }
    return `Stop at ${leg.label} · ${where}`;
  };

  rt.update = (dt) => {
    const a = rt.active;
    const tr = sim.player;
    if (!a || !tr || a.status === 'done' || a.status === 'failed') return;
    a.elapsed += dt;
    if (tr.speedKmh > a.maxSpeed) a.maxSpeed = tr.speedKmh;
    if (tr.phys.maxCouplerKn > a.maxCoupler) a.maxCoupler = tr.phys.maxCouplerKn;
    if (tr.comfort < a.minComfort) a.minComfort = tr.comfort;
    const def = a.def;
    const fail = (reason) => {
      a.status = 'failed';
      a.reason = reason;
      sim.emit('mission-fail', `Mission failed — ${reason}`, { id: def.id });
    };
    if (a.elapsed > def.timeLimit) return fail(`out of time (${def.timeLimit} s)`);
    if (def.comfort && tr.comfort < def.comfort) return fail(`comfort fell below ${def.comfort}`);
    if (def.maxSpeed && a.maxSpeed > def.maxSpeed + 1.5) return fail(`exceeded ${def.maxSpeed} km/h`);
    if (def.maxCoupler && a.maxCoupler > def.maxCoupler) return fail(`coupler force ${Math.round(a.maxCoupler)} kN exceeded ${def.maxCoupler} kN`);
    if (sim.stats.spad > a.spad0) return fail('passed a signal at danger');
    if (def.sand && a.elapsed > 30 && tr.phys.sandUsed < Math.min(def.sand, a.elapsed * 0.05)) {
      // gentle reminder rather than a hard fail
      if (!a.sandWarned) {
        a.sandWarned = true;
        sim.emit('warn', 'The drivers are slipping — apply sand (X)');
      }
    }
    const leg = a.legs[a.legIndex];
    const ahead = sim.findAhead(tr, leg.edge, leg.s, 12000);
    a.dist = ahead ? ahead.dist : null;
    a.routeOk = !!ahead;
    const stopped = Math.abs(tr.phys.speed) < 0.15;
    const onTarget = leg.bridge ? tr.path.edges[tr.path.i].id === leg.bridge.edge && tr.path.s >= leg.bridge.s0 && tr.path.s <= leg.bridge.s1 : ahead !== null && Math.abs(ahead.dist) < 14;
    if (a.status === 'running') {
      if (onTarget && stopped) {
        a.status = 'dwell';
        a.dwellLeft = leg.dwell;
        tr.doorTarget = leg.bridge ? 0 : 1;
        sim.emit('mission', `${leg.label} reached`, { leg: a.legIndex });
      }
    } else if (a.status === 'dwell') {
      a.dwellLeft -= dt;
      if (!stopped && !onTarget) {
        a.status = 'running';
        tr.doorTarget = 0;
      } else if (a.dwellLeft <= 0) {
        tr.doorTarget = 0;
        if (leg.bridge && tr.phys.bp[0] < 85) {
          a.dwellLeft = 1;
        } else {
          a.legIndex++;
          a.status = 'running';
          a.dist = null;
          if (a.legIndex >= a.legs.length) {
            if (def.sand && tr.phys.sandUsed < def.sand) return fail(`sanding was used for only ${tr.phys.sandUsed.toFixed(1)} s`);
            a.status = 'done';
            const bonus = Math.round(def.reward * (sim.punctuality / 100) * (tr.comfort / 100));
            sim.cash += bonus;
            rt.completed.add(def.id);
            rt.history.push({ id: def.id, title: def.title, time: a.elapsed, reward: bonus, at: new Date().toISOString() });
            sim.emit('mission-done', `Mission complete — ${def.title} · +${bonus} ¤`, { id: def.id, reward: bonus });
          } else {
            sim.emit('mission', `Next leg — ${a.legs[a.legIndex].label}`, { leg: a.legIndex });
          }
        }
      }
    }
  };

  return rt;
}
