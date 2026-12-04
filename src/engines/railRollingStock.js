/**
 * railRollingStock.js
 * RAIL-HORIZON: TRANSCONTINENTAL — Pure ES2024 (no TypeScript)
 *
 * Vehicle catalogue, consist builder rules and the four playable trains.
 * Physics fields mirror the Rust reference (adhesion_davis_physics.rs):
 *   massT, adhesiveT, powerKw, tractiveKn, decel (m/s² at 90 PSI cylinder), davis {a,b,c}.
 */
import { GRAVITY } from './adhesionDavisPhysics.js';

const hex = (h) => {
  const n = parseInt(h.replace('#', ''), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

/** Fill in derived fields (max brake force, colours, bogie geometry). */
function veh(v) {
  const spec = {
    powered: false,
    adhesiveT: 0,
    powerKw: 0,
    tractiveKn: 0,
    electric: false,
    dynamicBrake: false,   // can use traction motors as brake (electric/diesel-electric)
    brakeKind: 'iron',
    decel: 0.8,
    bogieOffset: v.length * 0.33,
    width: 2.95,
    height: 4.0,
    sound: 'none',
    seats: 0,
    cargoT: 0,
    ...v,
  };
  spec.maxBrakeKn = spec.decel * spec.massT; // t · m/s² = kN
  spec.davis = { a: 1.6, b: 0.03, c: 0.03, ...(v.davis ?? {}) };
  if (spec.paint) {
    spec.paintRGB = {
      body: hex(spec.paint.body),
      stripe: hex(spec.paint.stripe),
      roof: hex(spec.paint.roof),
      under: hex(spec.paint.under),
    };
  }
  if (spec.tint) spec.tintRGB = hex(spec.tint);
  return Object.freeze(spec);
}

const SX_PAINT = { body: '#f3f6fb', stripe: '#00b4ff', roof: '#aab4c2', under: '#1c2330', win: [1.82, 2.62], stripeY: [1.18, 1.52], roofY: 3.2, underY: 0.62 };
const ALPEN_PAINT = { body: '#b91c1c', stripe: '#f5f5f0', roof: '#5a6068', under: '#17191d', win: [1.95, 2.8], stripeY: [1.25, 1.5], roofY: 3.35, underY: 0.75 };
const VISTA_PAINT = { body: '#1f4d3a', stripe: '#e8c36a', roof: '#3a3f45', under: '#141414', win: [1.95, 2.8], stripeY: [1.3, 1.48], roofY: 3.35, underY: 0.78 };
const AERO_PAINT = { body: '#f8fafc', stripe: '#f97316', roof: '#94a3b8', under: '#1e293b', win: [1.82, 2.62], stripeY: [1.18, 1.52], roofY: 3.2, underY: 0.62 };
const ZEPHYR_PAINT = { body: '#e9d8a6', stripe: '#0f766e', roof: '#8a8f98', under: '#1b1b1b', win: [1.95, 2.8], stripeY: [1.3, 1.48], roofY: 3.35, underY: 0.78 };

export const VEHICLES = Object.freeze({
  // ── Shinkansen-X high-speed EMU ────────────────────────────────────────────
    sx9_cab: veh({
    code: 'X', id: 'sx9_cab', name: 'Shinkansen-X Cab Car', shape: 'bulletCab', kind: 'cab',
    length: 26, massT: 54, powered: true, adhesiveT: 42, powerKw: 1000, tractiveKn: 50,
    electric: true, dynamicBrake: true, brakeKind: 'disc', decel: 1.35, davis: { a: 1.3, b: 0.02, c: 0.06 },
    width: 3.36, height: 3.65, paint: SX_PAINT, sound: 'emu', seats: 48,
  }),
  sx9_motor: veh({
    code: 'M', id: 'sx9_motor', name: 'Shinkansen-X Motor Car', shape: 'bulletCar', kind: 'motor',
    length: 25, massT: 56, powered: true, adhesiveT: 52, powerKw: 1600, tractiveKn: 62,
    electric: true, dynamicBrake: true, brakeKind: 'disc', decel: 1.35, davis: { a: 1.3, b: 0.02, c: 0.06 },
    width: 3.36, height: 3.65, paint: SX_PAINT, sound: 'emu', seats: 72,
  }),
  sx9_coach: veh({
    code: 'C', id: 'sx9_coach', name: 'Shinkansen-X Coach', shape: 'bulletCar', kind: 'coach',
    length: 25, massT: 50, electric: true, dynamicBrake: true, brakeKind: 'disc', decel: 1.35,
    davis: { a: 1.3, b: 0.02, c: 0.06 }, width: 3.36, height: 3.65, paint: SX_PAINT, seats: 72,
  }),
  // ── Titan SD90-AC heavy freight diesel ────────────────────────────────────
  titan: veh({
    code: 'T', id: 'titan', name: 'Titan SD90-AC', shape: 'locoDiesel', kind: 'loco',
    length: 22.5, massT: 190, powered: true, adhesiveT: 190, powerKw: 4476, tractiveKn: 480,
    brakeKind: 'iron', decel: 1.0, davis: { a: 1.9, b: 0.03, c: 0.16 },
    width: 3.1, height: 4.6, tint: '#c2410c', sound: 'diesel', bogieOffset: 6.6,
  }),
  tanker: veh({
    code: 'K', id: 'tanker', name: 'Tank Car', shape: 'tanker', kind: 'freight',
    length: 16.2, massT: 118, decel: 0.75, davis: { a: 1.6, b: 0.03, c: 0.035 },
    width: 3.0, height: 4.3, tint: '#2b3440', cargoT: 96, bogieOffset: 5.4,
  }),
  hopper: veh({
    code: 'H', id: 'hopper', name: 'Coal Hopper', shape: 'hopper', kind: 'freight',
    length: 15.8, massT: 132, decel: 0.75, davis: { a: 1.6, b: 0.03, c: 0.035 },
    width: 3.0, height: 4.2, tint: '#7a2e22', cargoT: 108, bogieOffset: 5.2,
  }),
  boxcar: veh({
    code: 'B', id: 'boxcar', name: 'Box Car', shape: 'boxcar', kind: 'freight',
    length: 18, massT: 96, decel: 0.75, davis: { a: 1.6, b: 0.03, c: 0.04 },
    width: 3.0, height: 4.4, tint: '#8a5a2b', cargoT: 72, bogieOffset: 6.0,
  }),
  intermodal: veh({
    code: 'I', id: 'intermodal', name: 'Intermodal Well', shape: 'intermodal', kind: 'freight',
    length: 19.2, massT: 84, decel: 0.75, davis: { a: 1.6, b: 0.03, c: 0.045 },
    width: 2.9, height: 4.4, tint: '#1d4ed8', cargoT: 60, bogieOffset: 6.4,
  }),
  gondola: veh({
    code: 'G', id: 'gondola', name: 'Gondola', shape: 'gondola', kind: 'freight',
    length: 17, massT: 121, decel: 0.75, davis: { a: 1.6, b: 0.03, c: 0.035 },
    width: 3.0, height: 3.4, tint: '#3f4a3c', cargoT: 98, bogieOffset: 5.6,
  }),
  // ── Alpen-4449 electric + panorama coaches ────────────────────────────────
  alpen4449: veh({
    code: 'A', id: 'alpen4449', name: 'Alpen-4449 Electric', shape: 'locoElectric', kind: 'loco',
    length: 18.5, massT: 84, powered: true, adhesiveT: 84, powerKw: 4500, tractiveKn: 300,
    electric: true, dynamicBrake: true, brakeKind: 'disc', decel: 1.3, davis: { a: 1.7, b: 0.025, c: 0.1 },
    width: 3.0, height: 4.2, tint: '#b91c1c', sound: 'electric', bogieOffset: 5.4,
  }),
  pano_coach: veh({
    code: 'P', id: 'pano_coach', name: 'Panorama Coach', shape: 'coach', kind: 'coach',
    length: 24.5, massT: 42, electric: true, dynamicBrake: true, brakeKind: 'disc', decel: 1.2,
    davis: { a: 1.5, b: 0.025, c: 0.05 }, width: 2.95, height: 4.0, paint: ALPEN_PAINT, seats: 52,
  }),
  // ── Vista-Alpine steam special ────────────────────────────────────────────
  vista_steam: veh({
    code: 'V', id: 'vista_steam', name: 'Vista-Alpine 4-6-2', shape: 'steam', kind: 'steam',
    length: 14.2, massT: 108, powered: true, adhesiveT: 68, powerKw: 1500, tractiveKn: 170,
    brakeKind: 'iron', decel: 0.9, davis: { a: 2.2, b: 0.035, c: 0.07 },
    width: 2.9, height: 4.3, tint: '#16382b', sound: 'steam', bogieOffset: 4.2,
  }),
  vista_tender: veh({
    code: 'W', id: 'vista_tender', name: 'Vista Tender', shape: 'tender', kind: 'tender',
    length: 9, massT: 62, brakeKind: 'iron', decel: 0.8, davis: { a: 2.0, b: 0.035, c: 0.03 },
    width: 2.9, height: 3.9, tint: '#16382b', bogieOffset: 2.9,
  }),
  vista_coach: veh({
    code: 'S', id: 'vista_coach', name: 'Vista Coach', shape: 'coach', kind: 'coach',
    length: 21, massT: 38, electric: true, dynamicBrake: true, brakeKind: 'iron', decel: 0.8, davis: { a: 1.6, b: 0.03, c: 0.05 },
    width: 2.95, height: 4.0, paint: VISTA_PAINT, seats: 36,
  }),
  vista_dome: veh({
    code: 'D', id: 'vista_dome', name: 'Vista Panorama Dome', shape: 'dome', kind: 'coach',
    length: 21, massT: 44, electric: true, dynamicBrake: true, brakeKind: 'iron', decel: 0.8, davis: { a: 1.6, b: 0.03, c: 0.055 },
    width: 2.95, height: 4.6, paint: VISTA_PAINT, seats: 30,
  }),
  // ── Aero Express airport EMU (Skyport Line) ────────────────────────────────
  aero_cab: veh({
    code: 'E', id: 'aero_cab', name: 'Aero Express Cab Car', shape: 'bulletCab', kind: 'cab',
    length: 26, massT: 50, powered: true, adhesiveT: 40, powerKw: 1100, tractiveKn: 55,
    electric: true, dynamicBrake: true, brakeKind: 'disc', decel: 1.3, davis: { a: 1.3, b: 0.02, c: 0.06 },
    width: 3.36, height: 3.65, paint: AERO_PAINT, sound: 'emu', seats: 40,
  }),
  aero_car: veh({
    code: 'F', id: 'aero_car', name: 'Aero Express Coach', shape: 'bulletCar', kind: 'coach',
    length: 24, massT: 46, electric: true, dynamicBrake: true, brakeKind: 'disc', decel: 1.3,
    davis: { a: 1.3, b: 0.02, c: 0.06 }, width: 3.36, height: 3.65, paint: AERO_PAINT, seats: 64,
  }),
  // ── Desert Zephyr streamliner (Desert Line) ────────────────────────────────
  zephyr_loco: veh({
    code: 'Z', id: 'zephyr_loco', name: 'Zephyr Electric', shape: 'locoElectric', kind: 'loco',
    length: 18.5, massT: 80, powered: true, adhesiveT: 80, powerKw: 3200, tractiveKn: 220,
    electric: true, dynamicBrake: true, brakeKind: 'disc', decel: 1.25, davis: { a: 1.7, b: 0.025, c: 0.1 },
    width: 3.0, height: 4.2, tint: '#d97706', sound: 'electric', bogieOffset: 5.4,
  }),
  zephyr_coach: veh({
    code: 'Y', id: 'zephyr_coach', name: 'Zephyr Parlour Coach', shape: 'coach', kind: 'coach',
    length: 23, massT: 42, electric: true, dynamicBrake: true, brakeKind: 'disc', decel: 1.15,
    davis: { a: 1.5, b: 0.025, c: 0.05 }, width: 2.95, height: 4.0, paint: ZEPHYR_PAINT, seats: 44,
  }),
});

export const FREIGHT_CARS = Object.freeze(['tanker', 'hopper', 'boxcar', 'intermodal', 'gondola']);

export const TRAINS = Object.freeze({
  shinkansen: {
    id: 'shinkansen', name: 'Shinkansen-X9', model: 'Shinkansen-X', kind: 'emu', maxKmh: 320,
    blurb: '320 km/h high-speed EMU · 10 MW · distributed traction',
    autoHold: true, tractionControl: true, color: '#00b4ff', fare: 0.42,
  },
  titan: {
    id: 'titan', name: 'Titan SD90-AC', model: 'SD90-AC', kind: 'freight', maxKmh: 120,
    blurb: '6,000 hp heavy freight diesel · 480 kN starting effort',
    autoHold: false, tractionControl: false, color: '#f97316', fare: 0.085,
  },
  alpen: {
    id: 'alpen', name: 'Alpen-4449', model: 'Re 4/4 IV', kind: 'loco', maxKmh: 160,
    blurb: '4.5 MW alpine electric · panorama coaches',
    autoHold: true, tractionControl: true, color: '#ef4444', fare: 0.3,
  },
  vista: {
    id: 'vista', name: 'Vista-Alpine Panorama', model: '4-6-2 Pacific', kind: 'steam', maxKmh: 120,
    blurb: 'Heritage steam special · 1.5 MW · sand for grip',
    autoHold: false, tractionControl: false, color: '#34d399', fare: 0.36,
  },
  aero: {
    id: 'aero', name: 'Aero Express', model: 'Aero-200', kind: 'emu', maxKmh: 200,
    blurb: '200 km/h airport express EMU · luggage racks · Skyport Line',
    autoHold: true, tractionControl: true, color: '#fb923c', fare: 0.38,
  },
  zephyr: {
    id: 'zephyr', name: 'Desert Zephyr', model: 'Zephyr-3200', kind: 'loco', maxKmh: 140,
    blurb: '3.2 MW desert streamliner · sand-coloured parlour coaches',
    autoHold: true, tractionControl: true, color: '#eab308', fare: 0.33,
  },
});

/** Consist rules per train: { min, max, cars } where cars are vehicle ids. */
export const CONSIST_RULES = Object.freeze({
  shinkansen: { min: 6, max: 10, label: 'Shinkansen-X set length', build: (n) => {
    const out = ['sx9_cab'];
    const motors = n - 2;
    for (let i = 0; i < motors; i++) out.push(i === Math.floor(motors / 2) && n >= 8 ? 'sx9_coach' : 'sx9_motor');
    out.push('sx9_cab');
    return out;
  } },
  titan: { min: 1, max: 24, label: 'Freight wagons (max 3 Titans)', build: (n, opts = {}) => {
    const locos = Math.min(3, Math.max(1, opts.locos ?? 1));
    const pattern = opts.pattern ?? ['tanker', 'hopper', 'boxcar', 'intermodal', 'gondola', 'tanker', 'hopper', 'intermodal', 'boxcar', 'tanker'];
    const out = Array.from({ length: locos }, () => 'titan');
    const cars = opts.cars ?? pattern.slice(0, Math.max(0, n));
    for (let i = 0; i < Math.min(24, cars.length); i++) out.push(cars[i % cars.length] ?? 'tanker');
    return out;
  } },
  alpen: { min: 3, max: 7, label: 'Panorama coaches', build: (n) => ['alpen4449', ...Array.from({ length: n }, () => 'pano_coach')] },
  vista: { min: 2, max: 5, label: 'Vista coaches', build: (n) => {
    const out = ['vista_steam', 'vista_tender'];
    for (let i = 0; i < n; i++) out.push(i === Math.floor(n / 2) ? 'vista_dome' : 'vista_coach');
    return out;
  } },
  aero: { min: 3, max: 6, label: 'Aero Express set length', build: (n) => ['aero_cab', ...Array.from({ length: n }, () => 'aero_car'), 'aero_cab'] },
  zephyr: { min: 3, max: 6, label: 'Zephyr coaches', build: (n) => ['zephyr_loco', ...Array.from({ length: n }, () => 'zephyr_coach')] },
});

/** Vehicles that are not counted as cars by the set-up screen. */
export const LOCO_IDS = Object.freeze(['titan', 'alpen4449', 'zephyr_loco', 'vista_steam', 'vista_tender']);

/** Default consist for a train id (array of vehicle ids). */
export function defaultConsist(trainId, opts = {}) {
  const rule = CONSIST_RULES[trainId];
  if (!rule) throw new Error(`Unknown train "${trainId}"`);
  const n = opts.count ?? Math.min(rule.max, Math.max(rule.min, trainId === 'titan' ? 10 : trainId === 'shinkansen' ? 8 : trainId === 'alpen' ? 5 : trainId === 'titan' ? 10 : 4));
  return rule.build(n, opts);
}

/** Materialise a consist (vehicle ids → frozen specs) and summarise it. */
export function buildConsist(ids) {
  const vehicles = ids.map((id) => {
    const v = VEHICLES[id];
    if (!v) throw new Error(`Unknown vehicle "${id}"`);
    return v;
  });
  const massT = vehicles.reduce((a, v) => a + v.massT, 0);
  const length = vehicles.reduce((a, v) => a + v.length, 0);
  const powerKw = vehicles.reduce((a, v) => a + v.powerKw, 0);
  const tractiveKn = vehicles.reduce((a, v) => a + v.tractiveKn, 0);
  const adhesiveT = vehicles.reduce((a, v) => a + v.adhesiveT, 0);
  const seats = vehicles.reduce((a, v) => a + v.seats, 0);
  const cargoT = vehicles.reduce((a, v) => a + v.cargoT, 0);
  return {
    ids: vehicles.map((v) => v.id),
    vehicles,
    massT,
    length,
    powerKw,
    tractiveKn,
    adhesiveT,
    seats,
    cargoT,
    startAccel: (tractiveKn / massT) * (GRAVITY / GRAVITY), // m/s² at standstill, dry rail
    powerToWeight: powerKw / massT,
  };
}

/** Validate a consist against its train rules; returns a list of problems. */
export function validateConsist(trainId, ids) {
  const rule = CONSIST_RULES[trainId];
  const problems = [];
  if (!rule) return ['Unknown train'];
  const locoIds = { shinkansen: ['sx9_cab'], titan: ['titan'], alpen: ['alpen4449'], vista: ['vista_steam'], aero: ['aero_cab'], zephyr: ['zephyr_loco'] }[trainId] ?? [];
  const cars = ids.filter((id) => !locoIds.includes(id) && id !== 'vista_tender');
  const locos = ids.filter((id) => locoIds.includes(id)).length;
  if (ids.some((id) => !VEHICLES[id])) problems.push('Unknown vehicle in consist');
  if (cars.length < rule.min) problems.push(`Minimum ${rule.min} ${rule.label.toLowerCase()}`);
  if (cars.length > rule.max) problems.push(`Maximum ${rule.max} ${rule.label.toLowerCase()}`);
  if (locos < 1) problems.push('At least one locomotive is required');
  if (locos > 3) problems.push('Maximum 3 locomotives');
  const c = buildConsist(ids);
  if (c.massT > 0 && c.tractiveKn / c.massT < 0.16) problems.push('Power-to-weight below 0.16 kN/t — will stall on the 3.4 % alpine grade');
  return problems;
}
