/**
 * couplerSlackDynamics.js
 * RAIL-HORIZON: TRANSCONTINENTAL — Pure ES2024 (no TypeScript)
 *
 * ES2024 mirror of rust/src/coupler_slack_dynamics.rs.
 *
 * Longitudinal train dynamics as a chain of rigid vehicles joined by draft gears with
 * free slack (±45 mm), a stiff spring and a viscous damper. Run-in / run-out shocks,
 * brake-pipe induced slack action and coupler forces all fall out of the chain.
 *
 *   gap_i    = rel[i+1] − rel[i] − (L_i + L_{i+1}) / 2      (0 = buffers just touching)
 *   F_i      = k·(gap ∓ slack) + c·(v_i − v_{i+1})           when |gap| > slack
 */
export const COUPLER_DEFAULTS = Object.freeze({
  slack: 0.045, // m of free play each side of the centre position
  stiffness: 4.2e6, // N/m draft gear
  damping: 4.6e5, // N·s/m
  maxForce: 1.9e6, // N — draft gear / knuckle limit
});

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/**
 * Coupler force (N) for a gap (m) and the relative velocity of the leading vehicle
 * with respect to the trailing one (m/s). Positive = tension (draft), negative = buff.
 */
export function couplerForceN(gap, relVel, p = COUPLER_DEFAULTS) {
  let e = 0;
  if (gap > p.slack) e = gap - p.slack;
  else if (gap < -p.slack) e = gap + p.slack;
  if (e === 0) return 0;
  let f = p.stiffness * e + p.damping * relVel;
  if (e > 0) f = Math.max(0, f);
  else f = Math.min(0, f);
  return clamp(f, -p.maxForce, p.maxForce);
}

export class ConsistDynamics {
  /**
   * @param {ArrayLike<number>} massesKg  vehicle masses in kg (vehicle 0 leads)
   * @param {ArrayLike<number>} lengthsM  vehicle lengths in m
   */
  constructor(massesKg, lengthsM, params = COUPLER_DEFAULTS) {
    const n = massesKg.length;
    this.n = n;
    this.p = params;
    this.m = Float64Array.from(massesKg);
    this.len = Float64Array.from(lengthsM);
    this.v = new Float64Array(n); // m/s along the track
    this.rel = new Float64Array(n); // distance of each vehicle centre behind the train head
    this.acc = new Float64Array(n);
    this.coupler = new Float64Array(Math.max(0, n - 1));
    this.contact = new Uint8Array(Math.max(0, n - 1));
    this.maxCoupler = 0;
    this.shock = 0;
    this.shockIndex = -1;
    this.reset();
  }

  reset() {
    const { n, len, rel, v } = this;
    v.fill(0);
    rel[0] = len[0] * 0.5;
    for (let i = 1; i < n; i++) rel[i] = rel[i - 1] + (len[i - 1] + len[i]) * 0.5;
    this.coupler.fill(0);
    this.contact.fill(0);
    this.acc.fill(0);
    this.maxCoupler = 0;
    this.shock = 0;
    this.shockIndex = -1;
  }

  /**
   * Integrate one step.
   * @param {ArrayLike<number>} drive  signed applied force per vehicle (N, + forward)
   * @param {ArrayLike<number>} hold   force per vehicle (N, ≥ 0) that opposes motion but can
   *                                   never reverse it (brake + rolling resistance)
   * @param {number} dt
   * @returns {number} largest run-in / run-out impact speed this step (m/s)
   */
  step(drive, hold, dt) {
    const { n, v, rel, m, len, coupler: cf, contact, p } = this;
    let maxF = 0;
    this.shock = 0;
    for (let i = 0; i < n - 1; i++) {
      const gap = rel[i + 1] - rel[i] - (len[i] + len[i + 1]) * 0.5;
      const touching = gap > p.slack || gap < -p.slack;
      const rv = v[i] - v[i + 1];
      const f = couplerForceN(gap, rv, p);
      cf[i] = f;
      if (touching && !contact[i]) {
        const impact = Math.abs(rv);
        if (impact > this.shock) {
          this.shock = impact;
          this.shockIndex = i;
        }
      }
      contact[i] = touching ? 1 : 0;
      const af = f < 0 ? -f : f;
      if (af > maxF) maxF = af;
    }
    this.maxCoupler = maxF;
    for (let i = 0; i < n; i++) {
      let net = drive[i];
      if (i > 0) net += cf[i - 1];
      if (i < n - 1) net -= cf[i];
      let vn = v[i] + (net / m[i]) * dt;
      const h = hold[i];
      if (h > 0) {
        const dv = (h / m[i]) * dt;
        if (vn <= dv && vn >= -dv) vn = 0;
        else vn -= vn > 0 ? dv : -dv;
      }
      this.acc[i] = (vn - v[i]) / dt;
      v[i] = vn;
    }
    const v0 = v[0];
    for (let i = 1; i < n; i++) rel[i] += (v0 - v[i]) * dt;
    return this.shock;
  }
}
