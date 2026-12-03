/**
 * railParticles.js
 * RAIL-HORIZON: TRANSCONTINENTAL — Pure ES2024 (no TypeScript)
 *
 * CPU particle pool rendered as camera-facing billboards: steam, diesel exhaust,
 * brake / slip sparks and transient additive glows (headlamps, signal lamps).
 */

/** Instance record: iCenter(xyz,size) · iAxisX(xyz,alpha) · iAxisY(xyz,shade) · iColor(rgba). */
export const SPRITE_STRIDE = 16;

export class Particles {
  constructor(max = 1400) {
    this.max = max;
    this.n = 0;
    this.p = new Float32Array(max * 3);
    this.v = new Float32Array(max * 3);
    this.age = new Float32Array(max);
    this.life = new Float32Array(max);
    this.s0 = new Float32Array(max);
    this.s1 = new Float32Array(max);
    this.c = new Float32Array(max * 4);
    this.shade = new Float32Array(max);
    this.add = new Uint8Array(max);
    this.drag = new Float32Array(max);
    this.grav = new Float32Array(max);
    this.data = new Float32Array((max + 256) * SPRITE_STRIDE);
    this.frame = [];
    this.solidCount = 0;
    this.glowCount = 0;
  }

  /** Persistent particle. `grav` > 0 rises (buoyancy), < 0 falls. */
  spawn(x, y, z, vx, vy, vz, life, s0, s1, r, g, b, a, shade = 0.7, additive = 0, drag = 0.6, grav = 0) {
    if (this.n >= this.max) return;
    const i = this.n++;
    this.p[i * 3] = x;
    this.p[i * 3 + 1] = y;
    this.p[i * 3 + 2] = z;
    this.v[i * 3] = vx;
    this.v[i * 3 + 1] = vy;
    this.v[i * 3 + 2] = vz;
    this.age[i] = 0;
    this.life[i] = life;
    this.s0[i] = s0;
    this.s1[i] = s1;
    this.c[i * 4] = r;
    this.c[i * 4 + 1] = g;
    this.c[i * 4 + 2] = b;
    this.c[i * 4 + 3] = a;
    this.shade[i] = shade;
    this.add[i] = additive;
    this.drag[i] = drag;
    this.grav[i] = grav;
  }

  /** Transient additive glow for this frame only. */
  glow(x, y, z, size, r, g, b, a) {
    if (this.frame.length < 250) this.frame.push(x, y, z, size, r, g, b, a);
  }

  update(dt, wx = 0, wy = 0, wz = 0) {
    const { p, v, age, life, drag, grav } = this;
    for (let i = 0; i < this.n; ) {
      const t = age[i] + dt;
      if (t >= life[i]) {
        const j = --this.n;
        if (i !== j) {
          p[i * 3] = p[j * 3];
          p[i * 3 + 1] = p[j * 3 + 1];
          p[i * 3 + 2] = p[j * 3 + 2];
          v[i * 3] = v[j * 3];
          v[i * 3 + 1] = v[j * 3 + 1];
          v[i * 3 + 2] = v[j * 3 + 2];
          this.c[i * 4] = this.c[j * 4];
          this.c[i * 4 + 1] = this.c[j * 4 + 1];
          this.c[i * 4 + 2] = this.c[j * 4 + 2];
          this.c[i * 4 + 3] = this.c[j * 4 + 3];
          age[i] = age[j];
          life[i] = life[j];
          this.s0[i] = this.s0[j];
          this.s1[i] = this.s1[j];
          this.shade[i] = this.shade[j];
          this.add[i] = this.add[j];
          drag[i] = drag[j];
          grav[i] = grav[j];
        }
        continue;
      }
      age[i] = t;
      const k = Math.min(1, drag[i] * dt);
      v[i * 3] += (wx - v[i * 3]) * k;
      v[i * 3 + 1] += (wy - v[i * 3 + 1]) * k + grav[i] * dt;
      v[i * 3 + 2] += (wz - v[i * 3 + 2]) * k;
      p[i * 3] += v[i * 3] * dt;
      p[i * 3 + 1] += v[i * 3 + 1] * dt;
      p[i * 3 + 2] += v[i * 3 + 2] * dt;
      i++;
    }
  }

  /** Write instance records (solid first, then additive). `right` / `up` are camera axes. */
  fill(right, up) {
    const d = this.data;
    let o = 0;
    let solid = 0;
    const put = (x, y, z, size, alpha, shade, r, g, b, a) => {
      d[o] = x;
      d[o + 1] = y;
      d[o + 2] = z;
      d[o + 3] = size;
      d[o + 4] = right[0];
      d[o + 5] = right[1];
      d[o + 6] = right[2];
      d[o + 7] = alpha;
      d[o + 8] = up[0];
      d[o + 9] = up[1];
      d[o + 10] = up[2];
      d[o + 11] = shade;
      d[o + 12] = r;
      d[o + 13] = g;
      d[o + 14] = b;
      d[o + 15] = a;
      o += SPRITE_STRIDE;
    };
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < this.n; i++) {
        if (this.add[i] !== pass) continue;
        const t = this.age[i] / this.life[i];
        const fade = Math.min(1, t * 9) * (1 - t);
        const size = this.s0[i] + (this.s1[i] - this.s0[i]) * Math.sqrt(t);
        put(this.p[i * 3], this.p[i * 3 + 1], this.p[i * 3 + 2], size, pass ? fade : 1, this.shade[i], this.c[i * 4], this.c[i * 4 + 1], this.c[i * 4 + 2], this.c[i * 4 + 3] * fade);
      }
      if (pass === 0) solid = o / SPRITE_STRIDE;
    }
    const f = this.frame;
    for (let i = 0; i < f.length; i += 8) put(f[i], f[i + 1], f[i + 2], f[i + 3], 1, 0, f[i + 4], f[i + 5], f[i + 6], f[i + 7]);
    f.length = 0;
    this.solidCount = solid;
    this.glowCount = o / SPRITE_STRIDE - solid;
    return this;
  }

  clear() {
    this.n = 0;
    this.frame.length = 0;
  }
}
