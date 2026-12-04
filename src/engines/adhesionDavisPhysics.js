/**
 * adhesionDavisPhysics.js
 * RAIL-HORIZON: TRANSCONTINENTAL — Pure ES2024 (no TypeScript)
 *
 * ES2024 mirror of rust/src/adhesion_davis_physics.rs. Every constant, equation and
 * integration step matches the Rust reference so the browser build runs the same
 * physics without a WebAssembly toolchain:
 *
 *   • rail adhesion  μ dry 0.34 / rain 0.19 / snow 0.13 (+40 % when sanding)
 *   • Davis running resistance  R = a·m + b·m·v + c·v²   (N, t, km/h)
 *   • Röckl curve resistance, grade resistance
 *   • power-limited tractive effort, wheel slip and traction control
 *   • 90 PSI brake pipe with finite wave propagation, brake cylinder build-up,
 *     cast-iron / disc friction and wheel-slide protection
 */
import { ConsistDynamics } from './couplerSlackDynamics.js';

export const GRAVITY = 9.81;
export const ADHESION_MU = Object.freeze({ dry: 0.34, rain: 0.19, snow: 0.13, fog: 0.26 });
export const SANDING_GAIN = 0.4;
export const BRAKE_PIPE_MAX_PSI = 90;
export const BRAKE_PIPE_FULL_SERVICE_PSI = 60;
export const BRAKE_CYLINDER_MAX_PSI = 90;
export const BRAKE_PIPE_CHARGE_RATE = 12;      // PSI per second recharge
export const BRAKE_PIPE_SERVICE_REDUCTION = 6; // PSI per service application step
export const SLIP_KINETIC_LOSS = 0.28;
export const SAND_USE_PER_SECOND = 1 / 240;
export const DYNAMIC_BRAKE_MAX_KN = 60;       // kN per powered axle at full dynamic brake
export const NOTCH_COUNT = 8;                 // power notches

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const approach = (v, target, step) => (v < target ? Math.min(target, v + step) : Math.max(target, v - step));

/** Rail adhesion coefficient for a weather condition, sanding state and speed. */
export function adhesionMu(condition, sanding, speedKmh) {
  const base = ADHESION_MU[condition] ?? ADHESION_MU.dry;
  const speedFactor = 1 - 0.0009 * Math.min(Math.abs(speedKmh), 300);
  return base * (sanding ? 1 + SANDING_GAIN : 1) * speedFactor;
}

/** Davis running resistance in newtons (m in tonnes, v in km/h). */
export function davisResistanceN(davis, massT, speedKmh) {
  const v = Math.abs(speedKmh);
  return davis.a * massT + davis.b * massT * v + davis.c * v * v;
}

/** Röckl curve resistance in newtons for a curvature in 1/m. */
export function curveResistanceN(massT, curvature) {
  const k = Math.abs(curvature);
  if (k < 1 / 5000) return 0;
  const radius = 1 / k;
  const w = 650 / Math.max(radius - 55, 40); // N per kN of vehicle weight
  return massT * GRAVITY * w;
}

/** Grade resistance in newtons (grade as a signed slope, + = uphill). */
export function gradeResistanceN(massT, grade) {
  return massT * GRAVITY * 1000 * grade;
}

/** Tractive effort in newtons at the rail for a throttle fraction and speed in m/s. */
export function tractiveEffortN(spec, throttle, speedMs) {
  const t = clamp(throttle, 0, 1);
  const fMax = spec.tractiveKn * 1000 * t;
  if (speedMs < 0.5) return fMax;
  return Math.min(fMax, (spec.powerKw * 1000 * t) / speedMs);
}

/** Map a throttle fraction 0–1 to an integer notch 1–NOTCH_COUNT. */
export function throttleToNotch(frac) {
  return Math.min(NOTCH_COUNT, Math.max(0, Math.round(frac * NOTCH_COUNT)));
}

/** Map an integer notch 1–NOTCH_COUNT back to a throttle fraction. */
export function notchToThrottle(notch) {
  return clamp(notch / NOTCH_COUNT, 0, 1);
}

/** Dynamic brake force in newtons for a dynamic brake fraction and speed in m/s.
 *  Dynamic brakes are ineffective at very low speed (no motor back-EMF) and fade
 *  at very high speed (grid/resistor limits). Returns a positive braking force. */
export function dynamicBrakeN(spec, frac, speedMs) {
  if (!spec.electric || !spec.dynamicBrake) return 0;
  const f = clamp(frac, 0, 1);
  const v = Math.abs(speedMs);
  if (v < 2) return 0; // needs speed to generate
  // peak around 15–25 m/s, fall off at high speed
  const curve = Math.min(1, v / 15) * Math.max(0, 1 - (v - 25) / 60);
  const axles = spec.adhesiveT / 15; // rough powered-axle count from adhesive weight
  return DYNAMIC_BRAKE_MAX_KN * 1000 * axles * f * curve;
}

/** Normalised shoe / disc friction (1.0 at standstill). */
export function shoeFriction(kind, speedKmh) {
  if (kind === 'disc') return 1;
  return Math.max(0.42, 1 - 0.0017 * Math.abs(speedKmh)); // cast-iron blocks fade with speed
}

/** Brake force in newtons for a brake cylinder pressure (PSI) and speed. */
export function brakeForceN(spec, cylinderPsi, speedKmh) {
  const frac = clamp(cylinderPsi / BRAKE_CYLINDER_MAX_PSI, 0, 1);
  return spec.maxBrakeKn * 1000 * frac * shoeFriction(spec.brakeKind, speedKmh);
}

/** Largest force the rail can transmit from one vehicle (N). */
export function adhesionLimitN(spec, mu) {
  return spec.adhesiveT * 1000 * GRAVITY * mu;
}

/** Uncompensated lateral acceleration (m/s²) felt by passengers. */
export function lateralAcceleration(speedMs, curvature, cantM) {
  return speedMs * speedMs * curvature - GRAVITY * (cantM / 1.435);
}

/**
 * Whole-train physics: brake pipe + brake cylinders + traction + slip + coupler chain.
 * `specs` is the consist (vehicle 0 is the leading vehicle in the direction of travel).
 */
export class TrainPhysics {
  constructor(specs) {
    this.specs = specs;
    const n = specs.length;
    this.n = n;
    this.len = Float64Array.from(specs, (s) => s.length);
    this.mass = Float64Array.from(specs, (s) => s.massT * 1000);
    this.dyn = new ConsistDynamics(this.mass, this.len);
    this.bp = new Float64Array(n).fill(BRAKE_PIPE_MAX_PSI);
    this.bc = new Float64Array(n);
    this.slip = new Float64Array(n);
    this.traction = new Float64Array(n);
    this.brake = new Float64Array(n);
    this.drive = new Float64Array(n);
    this.hold = new Float64Array(n);
    this.res = new Float64Array(n);
    this.grade = new Float64Array(n);
    this.curv = new Float64Array(n);
    this.cant = new Float64Array(n);
    // controls
    this.throttle = 0;        // 0–1 continuous (from notches)
    this.notch = 0;           // 0–8 power notch
    this.reverser = 1;
    this.brakeHandle = 0;     // train brake (air) 0–1
    this.independentBrake = 0; // loco-only brake 0–1
    this.dynamicBrake = 0;    // dynamic/regenerative brake 0–1
    this.emergency = false;
    this.sanding = false;
    this.tractionControl = true;
    this.autoHold = false;
    this.electric = specs.some((s) => s.electric);
    this.poweredCount = specs.filter((s) => s.powered).length;
    // outputs
    this.speed = 0;
    this.accel = 0;
    this.meanAccel = 0;
    this.headAccel = 0;
    this.jerk = 0;
    this.tractiveKn = 0;
    this.powerKw = 0;
    this.brakeKn = 0;
    this.maxSlip = 0;
    this.slipping = false;
    this.sliding = false;
    this.maxCouplerKn = 0;
    this.shock = 0;
    this.shockIndex = -1;
    this.energyKwh = 0;
    this.regenKwh = 0;
    this.sand = 1;
    this.sandUsed = 0;
    this.distance = 0;
    this.mu = ADHESION_MU.dry;
    this.latAcc = 0;
    this.bpTail = BRAKE_PIPE_MAX_PSI;
    this.bcHead = 0;
    this.dynamicKn = 0;
    this.independentKn = 0;
    this.length = this.len.reduce((a, b) => a + b, 0);
    this.massT = specs.reduce((a, s) => a + s.massT, 0);
    this.totalMass = this.massT * 1000;
  }

  reset() {
    this.dyn.reset();
    this.bp.fill(BRAKE_PIPE_MAX_PSI);
    this.bc.fill(0);
    this.slip.fill(0);
    this.traction.fill(0);
    this.brake.fill(0);
    this.speed = 0;
    this.accel = 0;
    this.meanAccel = 0;
    this.headAccel = 0;
    this.jerk = 0;
    this.sand = 1;
    this.sandUsed = 0;
    this.energyKwh = 0;
    this.regenKwh = 0;
    this.distance = 0;
    this.emergency = false;
  }

  /** Uniform speed for every vehicle (spawn / respawn). */
  setSpeed(v) {
    this.dyn.v.fill(v);
    this.speed = v;
  }

  /**
   * Advance by dt seconds.
   * env    – { condition: 'dry'|'rain'|'snow'|'fog' }
   * sample – (behind, index, out) => track sample { grade, curv, cant } for a vehicle centre
   */
  step(env, sample, dt) {
    const n = this.n;
    const { bp, bc, slip, traction, brake, drive, hold, res, specs, dyn } = this;
    const cond = env.condition ?? 'dry';
    const sanding = this.sanding && this.sand > 0;

    // ── 0. controls → derived values ──
    // Back-compat: if throttle was set directly (legacy API) and no notch is set, convert it.
    if (this.notch === 0 && this.throttle > 0) this.notch = Math.round(this.throttle * NOTCH_COUNT);
    this.throttle = notchToThrottle(this.notch); // notch-based throttle

    // ── 1. brake pipe: head end follows the handle, wave travels down the train ──
    // When the brake handle is released, the pipe recharges toward MAX_PSI.
    // When applied, it drops toward the service reduction target.
    const released = this.brakeHandle < 0.05 && !this.emergency;
    if (released) {
      bp[0] = approach(bp[0], BRAKE_PIPE_MAX_PSI, BRAKE_PIPE_CHARGE_RATE * dt);
    } else {
      const target = this.emergency ? 0 : BRAKE_PIPE_MAX_PSI - (BRAKE_PIPE_MAX_PSI - BRAKE_PIPE_FULL_SERVICE_PSI) * clamp(this.brakeHandle, 0, 1);
      const headRate = target < bp[0] ? (this.emergency ? 30 : 9) : 6;
      bp[0] = approach(bp[0], target, headRate * dt);
    }
    const wave = this.emergency ? 320 : 260; // m/s
    for (let i = 1; i < n; i++) {
      const tau = this.len[i] / wave;
      bp[i] += (bp[i - 1] - bp[i]) * Math.min(1, dt / tau);
    }
    // ── 2. brake cylinders ──
    const emergencyNow = this.emergency || bp[0] < 30;
    for (let i = 0; i < n; i++) {
      const want = clamp((BRAKE_PIPE_MAX_PSI - bp[i]) * 2, 0, BRAKE_CYLINDER_MAX_PSI); // 30 PSI reduction → 60 PSI cylinder
      const rate = want > bc[i] ? (emergencyNow ? 48 : 14) : 9;
      bc[i] = approach(bc[i], want, rate * dt);
    }

    // ── 3. per-vehicle forces ──
    const v0 = dyn.v[0];
    const holding = this.autoHold && Math.abs(v0) < 0.3 && this.notch === 0 && this.brakeHandle < 0.05 && !this.emergency;
    let fSum = 0;
    let pSum = 0;
    let bSum = 0;
    let dynSum = 0;
    let indSum = 0;
    let maxSlip = 0;
    let sliding = false;
    for (let i = 0; i < n; i++) {
      const spec = specs[i];
      sample(dyn.rel[i], i, this._s ?? (this._s = {}));
      const grade = this._s.grade ?? 0;
      const curv = this._s.curv ?? 0;
      this.grade[i] = grade;
      this.curv[i] = curv;
      this.cant[i] = this._s.cant ?? 0;
      const v = dyn.v[i];
      const vKmh = Math.abs(v) * 3.6;
      const mu = adhesionMu(cond, sanding, vKmh);
      if (i === 0) this.mu = mu;

      // ── traction with adhesion limit, slip and traction control ──
      let fT = 0;
      if (spec.powered && this.notch > 0 && this.reverser !== 0) {
        const req = tractiveEffortN(spec, this.throttle, Math.abs(v)) * this.reverser;
        const lim = adhesionLimitN(spec, mu);
        const aReq = Math.abs(req);
        let slipTarget = aReq > lim ? clamp((aReq / lim - 1) * 1.5, 0, 1) : 0;
        if (this.tractionControl && aReq > 0.985 * lim) slipTarget = 0; // creep control holds the rail
        slip[i] += (slipTarget - slip[i]) * Math.min(1, dt * (slipTarget > slip[i] ? 6 : 2.5));
        let f = Math.min(aReq, lim) * (1 - SLIP_KINETIC_LOSS * slip[i]);
        if (this.tractionControl && aReq > 0.985 * lim) f = 0.985 * lim;
        fT = Math.sign(req) * f;
      } else {
        slip[i] *= Math.max(0, 1 - dt * 4);
      }
      traction[i] = fT;
      if (slip[i] > maxSlip) maxSlip = slip[i];

      // ── dynamic / regenerative brake (electric vehicles only) ──
      const fDyn = spec.powered && spec.electric ? dynamicBrakeN(spec, this.dynamicBrake, v) : 0;
      const fDynDir = this.reverser >= 0 ? -fDyn : fDyn; // dynamic brake always opposes motion
      dynSum += fDyn;

      // ── independent brake (locomotives only, direct cylinder pressure) ──
      const fInd = spec.kind === 'loco' ? spec.maxBrakeKn * 1000 * clamp(this.independentBrake, 0, 1) * shoeFriction(spec.brakeKind, vKmh) : 0;
      indSum += fInd;

      // running resistance + grade
      const r = davisResistanceN(spec.davis, spec.massT, vKmh) + curveResistanceN(spec.massT, curv);
      res[i] = r;
      drive[i] = fT - gradeResistanceN(spec.massT, grade) - fDyn - fInd;

      // train brake force (air brake from brake cylinders), limited by adhesion (wheel slide protection)
      let fB = brakeForceN(spec, bc[i], vKmh);
      if (holding) fB = Math.max(fB, spec.maxBrakeKn * 1000 * 0.45);
      const slideLimit = 0.95 * mu * spec.massT * 1000 * GRAVITY;
      if (fB > slideLimit) {
        fB = slideLimit;
        if (Math.abs(v) > 0.5) sliding = true;
      }
      brake[i] = fB;
      hold[i] = fB + r;

      fSum += fT;
      pSum += fT * v;
      bSum += fB;
    }

    // ── 4. coupler chain + Coulomb hold ──
    const prev = dyn.v[0];
    dyn.step(drive, hold, dt);

    // ── 5. outputs ──
    this.speed = dyn.v[0];
    this.headAccel = (dyn.v[0] - prev) / dt;
    // mass-weighted train acceleration, low-pass filtered so coupler slack noise does not
    // register as passenger discomfort
    let ma = 0;
    for (let i = 0; i < n; i++) ma += dyn.acc[i] * this.mass[i];
    ma /= this.totalMass;
    const prevMean = this.meanAccel;
    this.meanAccel += (ma - this.meanAccel) * Math.min(1, dt / 0.5);
    this.jerk += ((this.meanAccel - prevMean) / dt - this.jerk) * Math.min(1, dt / 0.4);
    this.accel = this.meanAccel;
    this.tractiveKn = fSum / 1000;
    this.powerKw = pSum / 1000;
    this.brakeKn = bSum / 1000;
    this.dynamicKn = dynSum / 1000;
    this.independentKn = indSum / 1000;
    this.maxSlip = maxSlip;
    this.slipping = maxSlip > 0.08;
    this.sliding = sliding;
    this.maxCouplerKn = dyn.maxCoupler / 1000;
    this.shock = dyn.shock;
    this.shockIndex = dyn.shockIndex;
    this.bpTail = bp[n - 1];
    this.bcHead = bc[0];
    this.distance += Math.abs(this.speed) * dt;
    const pKw = pSum / 1000;
    if (pKw > 0) this.energyKwh += (pKw * dt) / 3600;
    else if (this.electric && bSum > 0) this.regenKwh += (Math.min(-pKw, bSum * 0.0003 * Math.abs(this.speed) * 1000) * dt) / 3600;
    if (sanding) {
      this.sand = Math.max(0, this.sand - SAND_USE_PER_SECOND * dt);
      this.sandUsed += dt;
    }
    this.latAcc = lateralAcceleration(Math.abs(this.speed), this.curv[0] ?? 0, this.cant[0] ?? 0);
  }
}
