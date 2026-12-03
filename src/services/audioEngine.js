/**
 * audioEngine.js — fully synthesised soundscape (Web Audio, no samples).
 *
 * Continuous voices: traction (diesel / electric / EMU / steam), rail roar, wind, rain,
 * brake squeal, wheel slip, tunnel rumble and the horn. One-shots: UI blips, station chime,
 * door chime, switch clunk, SPAD alarm. Every method is a no-op until unlock() succeeds.
 */
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

const HORN = {
  emu: [370, 466],
  electric: [415, 523],
  diesel: [311, 370],
  steam: [587, 698, 880],
};

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.vol = { master: 0.8, engine: 0.8, ambience: 0.7, ui: 0.6 };
    this.muted = false;
    this._clack = 0;
    this._chuff = 0;
    this._kind = 'emu';
  }

  get running() {
    return !!this.ctx && this.ctx.state === 'running';
  }

  /** Must be called from a user gesture (browser autoplay policy). */
  async unlock() {
    try {
      if (!this.ctx) this._build();
      if (this.ctx && this.ctx.state === 'suspended') await this.ctx.resume();
    } catch {
      /* audio is optional */
    }
    return this.running;
  }

  _build() {
    const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC({ latencyHint: 'interactive' }));
    const gain = (v, to) => {
      const g = ctx.createGain();
      g.gain.value = v;
      if (to) g.connect(to);
      return g;
    };
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.knee.value = 20;
    comp.ratio.value = 5;
    comp.attack.value = 0.006;
    comp.release.value = 0.22;
    comp.connect(ctx.destination);
    this.master = gain(0, comp);
    this.bus = { engine: gain(0, this.master), ambience: gain(0, this.master), ui: gain(0, this.master) };

    const len = Math.floor(ctx.sampleRate * 2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let brown = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      brown = brown * 0.985 + w * 0.12;
      d[i] = w * 0.55 + brown * 1.6;
    }
    this.noiseBuf = buf;
    const noise = (type, freq, q, to) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      const g = gain(0, to);
      src.connect(f).connect(g);
      src.start();
      return { filter: f, gain: g };
    };
    const osc = (type, freq, to) => {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = freq;
      const g = gain(0, to);
      o.connect(g);
      o.start();
      return { osc: o, gain: g };
    };

    // ── traction ──
    const E = this.bus.engine;
    const dieselLp = ctx.createBiquadFilter();
    dieselLp.type = 'lowpass';
    dieselLp.frequency.value = 320;
    dieselLp.Q.value = 1.2;
    dieselLp.connect(gain(1, E));
    this.diesel = { a: osc('sawtooth', 30, dieselLp), b: osc('square', 45, dieselLp), lp: dieselLp, rumble: noise('bandpass', 130, 0.8, E) };
    const emuMix = gain(1, E);
    this.emu = { a: osc('triangle', 90, emuMix), b: osc('sine', 180, emuMix), c: osc('sine', 270, emuMix), hum: osc('sine', 50, E) };
    this.steam = { hiss: noise('bandpass', 760, 0.55, null), body: noise('lowpass', 240, 0.5, E) };
    this.steamGain = gain(0, E);
    this.steam.hiss.gain.connect(this.steamGain);

    // ── ambience ──
    const A = this.bus.ambience;
    this.rail = noise('bandpass', 250, 0.9, A);
    this.wind = noise('lowpass', 420, 0.5, A);
    this.rain = noise('highpass', 2300, 0.5, A);
    this.squeal = noise('bandpass', 2900, 14, A);
    this.slip = noise('bandpass', 1300, 5, A);
    this.rumble = noise('lowpass', 85, 0.7, A);

    // ── horn ──
    const hornLp = ctx.createBiquadFilter();
    hornLp.type = 'lowpass';
    hornLp.frequency.value = 1900;
    this.hornGain = gain(0, E);
    hornLp.connect(this.hornGain);
    this.hornOsc = [0, 1, 2].map((i) => osc('sawtooth', HORN.emu[i % 2], hornLp));
    this._applyVolumes(0);
  }

  _applyVolumes(tc = 0.05) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const set = (g, v) => g.gain.setTargetAtTime(v, t, tc);
    set(this.master, this.muted ? 0 : this.vol.master);
    set(this.bus.engine, this.vol.engine);
    set(this.bus.ambience, this.vol.ambience);
    set(this.bus.ui, this.vol.ui);
  }

  setVolumes(v) {
    Object.assign(this.vol, v);
    this._applyVolumes();
  }

  setMuted(m) {
    this.muted = !!m;
    this._applyVolumes();
  }

  /**
   * Per-frame update.
   * s: { active, kind, speed (m/s), throttle 0..1, powerKw, brakeKn, slipping, sliding,
   *      rain 0..1, wind 0..1, tunnel, horn, indoor }
   */
  update(dt, s) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    const set = (param, v, tc = 0.09) => param.setTargetAtTime(v, t, tc);
    const v = Math.abs(s.speed ?? 0);
    const kmh = v * 3.6;
    const on = s.active ? 1 : 0;
    const thr = clamp(s.throttle ?? 0, 0, 1);
    const kind = s.kind ?? 'emu';
    this._kind = kind;

    // traction
    set(this.diesel.a.gain.gain, on && kind === 'diesel' ? 0.5 : 0);
    set(this.diesel.b.gain.gain, on && kind === 'diesel' ? 0.22 : 0);
    set(this.diesel.rumble.gain.gain, on && kind === 'diesel' ? 0.25 + 0.5 * thr : 0);
    if (kind === 'diesel') {
      const f = 27 + 44 * thr + kmh * 0.2;
      set(this.diesel.a.osc.frequency, f, 0.15);
      set(this.diesel.b.osc.frequency, f * 1.5 + 1.3, 0.15);
      set(this.diesel.lp.frequency, 240 + 820 * thr + kmh * 1.6, 0.15);
    }
    const elec = on && (kind === 'emu' || kind === 'electric');
    const load = clamp((s.powerKw ?? 0) / 4500, 0, 1);
    const whine = elec ? 0.03 + 0.11 * load + 0.02 * Math.min(1, kmh / 60) : 0;
    set(this.emu.a.gain.gain, whine);
    set(this.emu.b.gain.gain, whine * 0.5);
    set(this.emu.c.gain.gain, whine * 0.22);
    set(this.emu.hum.gain.gain, elec ? 0.05 + 0.06 * load : 0);
    if (elec) {
      const f = 70 + kmh * (kind === 'emu' ? 5.2 : 4.1) + 30 * thr;
      set(this.emu.a.osc.frequency, f, 0.12);
      set(this.emu.b.osc.frequency, f * 2.01, 0.12);
      set(this.emu.c.osc.frequency, f * 3.02, 0.12);
    }
    if (on && kind === 'steam') {
      // exhaust beats: four per driving-wheel revolution
      const rate = clamp(v * 0.42, thr > 0.05 ? 0.9 : 0.35, 7.5);
      this._chuff += dt * rate;
      if (this._chuff >= 1) {
        this._chuff -= 1;
        const g = this.steamGain.gain;
        const peak = 0.16 + 0.34 * thr;
        g.cancelScheduledValues(t);
        g.setTargetAtTime(peak, t, 0.012);
        g.setTargetAtTime(0.02, t + 0.07, 0.075);
      }
      set(this.steam.body.gain.gain, 0.1 + 0.25 * thr);
      set(this.steam.hiss.gain.gain, 1);
    } else {
      set(this.steamGain.gain, 0);
      set(this.steam.body.gain.gain, 0);
      set(this.steam.hiss.gain.gain, 0);
    }

    // ambience
    const sp = clamp(kmh / 300, 0, 1);
    const cab = s.indoor ? 0.55 : 1;
    set(this.rail.gain.gain, on * cab * clamp(kmh / 90, 0, 1) * (0.16 + 0.5 * sp));
    set(this.rail.filter.frequency, 190 + 520 * sp);
    set(this.wind.gain.gain, on * cab * (0.05 + 0.5 * sp * sp) * (0.6 + 0.6 * (s.wind ?? 0)));
    set(this.rain.gain.gain, on * cab * 0.32 * clamp(s.rain ?? 0, 0, 1));
    set(this.rumble.gain.gain, on * (s.tunnel ? 0.5 * clamp(kmh / 60, 0.15, 1) : 0));
    const braking = clamp((s.brakeKn ?? 0) / 900, 0, 1) * clamp((kmh - 12) / 60, 0, 1) * (s.sliding ? 0.2 : 1);
    set(this.squeal.gain.gain, on * 0.07 * braking, 0.2);
    set(this.squeal.filter.frequency, 2500 + 900 * sp, 0.3);
    set(this.slip.gain.gain, on * (s.slipping || s.sliding ? 0.16 : 0), 0.05);

    // rail joints
    if (on && v > 1.5) {
      this._clack += (dt * v) / 25;
      if (this._clack >= 1) {
        this._clack -= 1;
        const g = 0.05 + 0.1 * clamp(v / 40, 0, 1);
        this._thump(t, g);
        this._thump(t + clamp(2.4 / v, 0.05, 0.5), g * 0.8);
      }
    }

    // horn
    const horn = on && s.horn ? 0.16 : 0;
    set(this.hornGain.gain, horn, 0.03);
    if (horn) {
      const notes = HORN[kind] ?? HORN.emu;
      this.hornOsc.forEach((o, i) => {
        o.gain.gain.setTargetAtTime(i < notes.length ? 1 : 0, t, 0.02);
        o.osc.frequency.setTargetAtTime(notes[i], t, 0.04);
      });
    }
  }

  _thump(when, level) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 340;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(level, when + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0008, when + 0.09);
    src.connect(f).connect(g).connect(this.bus.ambience);
    src.start(when, Math.random() * 1.5, 0.12);
  }

  _tone(freq, dur, { type = 'sine', level = 0.2, delay = 0, slide = 0, bus = 'ui' } = {}) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(20, freq * slide), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(level, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.bus[bus] ?? this.bus.ui);
    o.start(t);
    o.stop(t + dur + 0.03);
  }

  click() {
    this._tone(1250, 0.035, { type: 'triangle', level: 0.1 });
  }
  blip() {
    this._tone(880, 0.08, { level: 0.12, slide: 0.8 });
  }
  chime() {
    this._tone(659.3, 0.5, { level: 0.16 });
    this._tone(880, 0.7, { level: 0.16, delay: 0.14 });
  }
  door() {
    [784, 988, 1175].forEach((f, i) => this._tone(f, 0.22, { level: 0.12, delay: i * 0.11 }));
  }
  warn() {
    this._tone(520, 0.12, { type: 'square', level: 0.07 });
    this._tone(520, 0.12, { type: 'square', level: 0.07, delay: 0.18 });
  }
  alarm() {
    for (let i = 0; i < 4; i++) this._tone(i % 2 ? 660 : 880, 0.14, { type: 'square', level: 0.09, delay: i * 0.16 });
  }
  clunk() {
    if (!this.ctx || this.ctx.state !== 'running') return;
    this._thump(this.ctx.currentTime, 0.3);
    this._tone(140, 0.09, { type: 'triangle', level: 0.14, slide: 0.6 });
  }
  fanfare() {
    [523.3, 659.3, 784, 1046.5].forEach((f, i) => this._tone(f, 0.42, { level: 0.15, delay: i * 0.13, type: 'triangle' }));
  }
  fail() {
    this._tone(392, 0.3, { level: 0.14, type: 'triangle' });
    this._tone(261.6, 0.6, { level: 0.14, type: 'triangle', delay: 0.24 });
  }

  /** Control-centre announcement: radio chime followed by a synth-voice pattern. */
  announce() {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime;
    // radio chime (two-tone beep)
    this._tone(988, 0.08, { level: 0.14, bus: 'ui' });
    this._tone(1318.5, 0.1, { level: 0.14, delay: 0.07, bus: 'ui' });
    // synth voice: formant-like tone sequence suggesting a spoken line
    const v = 0.11;
    [196, 294, 246, 330, 262, 220].forEach((f, i) => {
      this._tone(f, 0.13, { level: v, delay: 0.22 + i * 0.11, type: 'square', bus: 'ui' });
    });
  }
}

export const audio = new AudioEngine();
