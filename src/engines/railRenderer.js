/**
 * railRenderer.js
 * RAIL-HORIZON: TRANSCONTINENTAL — Pure ES2024 (no TypeScript)
 *
 * WebGL2 frame renderer: procedural sky, quadtree terrain, ballasted track, structures,
 * stations, instanced scenery, rolling stock, water, particles and weather.
 */
import { Program, GpuMesh, m4, Frustum, registerShaderChunk, createTexture } from './railGlCore.js';
import { TerrainTiles } from './railTerrainTiles.js';
import { buildWorld, updateAnimals, updateStationPassengers } from './railWorldMeshes.js';
import { vehicleMeshData, paintUniforms } from './railTrainMeshes.js';
import { vehicleBasis } from './railCamera.js';
import { Particles, SPRITE_STRIDE } from './railParticles.js';
import commonSrc from '../shaders/common.glsl?raw';
import skyVert from '../shaders/sky.vert.glsl?raw';
import skyFrag from '../shaders/sky.frag.glsl?raw';
import terrainVert from '../shaders/terrain.vert.glsl?raw';
import terrainFrag from '../shaders/terrain.frag.glsl?raw';
import litVert from '../shaders/lit.vert.glsl?raw';
import litInstancedVert from '../shaders/litInstanced.vert.glsl?raw';
import litFrag from '../shaders/lit.frag.glsl?raw';
import waterVert from '../shaders/water.vert.glsl?raw';
import waterFrag from '../shaders/water.frag.glsl?raw';
import weatherVert from '../shaders/weather.vert.glsl?raw';
import weatherFrag from '../shaders/weather.frag.glsl?raw';
import spriteVert from '../shaders/sprite.vert.glsl?raw';
import spriteFrag from '../shaders/sprite.frag.glsl?raw';

export const QUALITY = {
  low: { pixelRatio: 1, detail: 1.0, maxTiles: 260, railDist: 700, ballastDist: 5000, weather: 0.5, tileBudget: 3 },
  medium: { pixelRatio: 1.5, detail: 1.5, maxTiles: 420, railDist: 1100, ballastDist: 8000, weather: 1, tileBudget: 4 },
  high: { pixelRatio: 2, detail: 2.0, maxTiles: 640, railDist: 1500, ballastDist: 12000, weather: 1.5, tileBudget: 5 },
};

const SIGNAL_LAMP = {
  red: [1.0, 0.1, 0.05, 0],
  yellow: [1.0, 0.7, 0.08, -0.4],
  green: [0.12, 1.0, 0.42, -0.8],
};

const B = {};
const M = m4.create();
const IDENT = m4.create();
const TMP = [0, 0, 0];
const XA = [0, 0, 0];
const YA = [0, 0, 0];
const ZA = [0, 0, 0];

/** Simple unit cube centred at origin, sitting on y=0 (baseY = half height). */
function unitBox(baseY = 0.5) {
  const h = baseY;
  const p = new Float32Array([
    -h, -h, -h,  h, -h, -h,  h,  h, -h, -h,  h, -h,
    -h, -h,  h,  h, -h,  h,  h,  h,  h, -h,  h,  h,
    -h,  h, -h,  h,  h, -h,  h,  h,  h, -h,  h,  h,
    -h, -h, -h, -h,  h, -h, -h,  h,  h, -h, -h,  h,
     h, -h, -h,  h,  h, -h,  h,  h,  h,  h, -h,  h,
    -h, -h, -h, -h, -h,  h,  h, -h,  h,  h, -h, -h,
  ]);
  const n = new Float32Array([
     0, 0, -1,  0, 0, -1,  0, 0, -1,  0, 0, -1,
     0, 0,  1,  0, 0,  1,  0, 0,  1,  0, 0,  1,
     0, 1,  0,  0, 1,  0,  0, 1,  0,  0, 1,  0,
     0,-1,  0,  0,-1,  0,  0,-1,  0,  0,-1,  0,
    -1, 0,  0, -1, 0,  0, -1, 0,  0, -1, 0,  0,
     1, 0,  0,  1, 0,  0,  1, 0,  0,  1, 0,  0,
  ]);
  const c = new Float32Array(24 * 4);
  for (let i = 0; i < 24; i++) { c[i * 4] = 200; c[i * 4 + 1] = 200; c[i * 4 + 2] = 200; c[i * 4 + 3] = 255; }
  const uv = new Float32Array([
    0,1, 1,1, 1,0, 0,0,
    0,1, 1,1, 1,0, 0,0,
    0,1, 1,1, 1,0, 0,0,
    0,1, 1,1, 1,0, 0,0,
    0,1, 1,1, 1,0, 0,0,
    0,1, 1,1, 1,0, 0,0,
  ]);
  const idx = new Uint16Array([
    0,1,2, 0,2,3,
    4,5,6, 4,6,7,
    8,9,10, 8,10,11,
    12,13,14, 12,14,15,
    16,17,18, 16,18,19,
    20,21,22, 20,22,23,
  ]);
  return { pos: p, normal: n, color: c, uv: uv, index: idx };
}

export class RailRenderer {
  constructor(canvas, { network, terrain, quality = 'medium', preserveDrawingBuffer = false } = {}) {
    this.canvas = canvas;
    this.network = network;
    this.terrain = terrain;
    this.qualityName = QUALITY[quality] ? quality : 'medium';
    this.quality = QUALITY[this.qualityName];
    const gl = canvas.getContext('webgl2', {
      antialias: true,
      alpha: false,
      depth: true,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer,
    });
    if (!gl) throw new Error('WebGL2 is not available in this browser');
    this.gl = gl;
    registerShaderChunk('common', commonSrc);
    this.prog = {
      sky: new Program(gl, 'sky', skyVert, skyFrag),
      terrain: new Program(gl, 'terrain', terrainVert, terrainFrag),
      lit: new Program(gl, 'lit', litVert, litFrag),
      litInstanced: new Program(gl, 'litInstanced', litInstancedVert, litFrag),
      water: new Program(gl, 'water', waterVert, waterFrag),
      weather: new Program(gl, 'weather', weatherVert, weatherFrag),
      sprite: new Program(gl, 'sprite', spriteVert, spriteFrag),
    };
    this.proj = m4.create();
    this.view = m4.create();
    this.viewProj = m4.create();
    this.invViewProj = m4.create();
    this.frustum = new Frustum();
    this.world = buildWorld(gl, network, terrain);
    this.signTex = createTexture(gl, this.world.signs.canvas, { mipmaps: true });
    this.tiles = new TerrainTiles(gl, terrain, { detail: this.quality.detail, maxTiles: this.quality.maxTiles });
    this.vehicleMeshes = new Map();
    this.particles = new Particles(1400);
    this._acc = new Map();
    this._sigAspect = new Array(this.world.signals.ids.length).fill('');
    this._sigData = Float32Array.from(this.world.signals.base);
    this.world.signals.heads.mesh.setInstances(this._sigData, 20, gl.DYNAMIC_DRAW);
    this._initSprites();
    this._initWeather();
    this.U = {};
    this.debug = {}; // pass names to skip, e.g. { water: true, terrain: true }
    this.stats = { calls: 0, tris: 0, tiles: 0, drawn: 0, pending: 0, genMs: 0, particles: 0, vehicles: 0 };
    this._info = gl.getParameter(gl.VERSION);
  }

  get info() {
    return this._info;
  }

  _initSprites() {
    const gl = this.gl;
    const P = this.particles;
    this.spriteVao = gl.createVertexArray();
    gl.bindVertexArray(this.spriteVao);
    const corner = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, corner);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.spriteBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteBuf);
    gl.bufferData(gl.ARRAY_BUFFER, P.data.byteLength, gl.DYNAMIC_DRAW);
    for (let k = 0; k < 4; k++) {
      gl.enableVertexAttribArray(1 + k);
      gl.vertexAttribDivisor(1 + k, 1);
    }
    gl.bindVertexArray(null);
  }

  _initWeather() {
    const gl = this.gl;
    const q = this.quality.weather;
    const rainN = Math.round(7000 * q);
    const snowN = Math.round(5200 * q);
    const rain = new Float32Array(rainN * 2 * 4);
    for (let i = 0; i < rainN; i++) {
      const a = Math.random();
      const b = Math.random();
      const c = Math.random();
      rain.set([a, b, c, 0, a, b, c, 1], i * 8);
    }
    const snow = new Float32Array(snowN * 4);
    for (let i = 0; i < snowN * 4; i++) snow[i] = Math.random();
    const vao = (data) => {
      const v = gl.createVertexArray();
      gl.bindVertexArray(v);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 16, 12);
      gl.bindVertexArray(null);
      return v;
    };
    this.rain = { vao: vao(rain), count: rainN * 2 };
    this.snow = { vao: vao(snow), count: snowN };
  }

  /** Match the drawing buffer to the CSS size (device pixel ratio capped by quality). */
  resize(cssW, cssH, dpr = 1) {
    const pr = Math.min(dpr, this.quality.pixelRatio);
    const w = Math.max(2, Math.round(cssW * pr));
    const h = Math.max(2, Math.round(cssH * pr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  /** Generate every terrain tile around a point (used behind the loading screen). */
  prepare(x, z) {
    this.tiles.flush(x, z, 8);
  }

  /** Rebuild the static world after the network changed (Rail-Forge routes are added / removed). */
  /** Rebuild the track, structures and scenery; pass [x0, z0, x1, z1] when the terrain changed under that box. */
  rebuildWorld(box) {
    const gl = this.gl;
    const old = this.world;
    this.world = buildWorld(gl, this.network, this.terrain);
    gl.deleteTexture(this.signTex);
    this.signTex = createTexture(gl, this.world.signs.canvas, { mipmaps: true });
    this._sigAspect = new Array(this.world.signals.ids.length).fill('');
    this._sigData = Float32Array.from(this.world.signals.base);
    this.world.signals.heads.mesh.setInstances(this._sigData, 20, gl.DYNAMIC_DRAW);
    const meshes = new Set([
      old.track.mesh,
      old.signs.mesh,
      old.water,
      old.catenary.mesh,
      old.city.mesh,
      old.trees.mesh,
      old.signals.masts.mesh,
      old.signals.boards.mesh,
      old.signals.heads.mesh,
    ]);
    for (const s of old.structures) meshes.add(s.mesh);
    for (const m of meshes) m.dispose();
    this.particles.clear();
    if (box) this.tiles.invalidate(box[0], box[1], box[2], box[3]);
    this._acc.clear();
    return this.world.stats;
  }

  _vehicleMesh(spec) {
    let mesh = this.vehicleMeshes.get(spec.id);
    if (!mesh) {
      const data = vehicleMeshData(spec);
      mesh = GpuMesh.from(this.gl, data);
      mesh.triangles = data.triangles;
      this.vehicleMeshes.set(spec.id, mesh);
    }
    return mesh;
  }

  _updateSignals(sim) {
    const { ids, base, heads } = this.world.signals;
    let changed = false;
    for (let i = 0; i < ids.length; i++) {
      const a = sim.aspects.get(ids[i]) ?? 'green';
      if (this._sigAspect[i] !== a) {
        this._sigAspect[i] = a;
        changed = true;
      }
    }
    if (!changed) return;
    const arr = this._sigData;
    arr.set(base);
    for (let i = 0; i < ids.length; i++) {
      const o = i * 20;
      const lamp = SIGNAL_LAMP[this._sigAspect[i]] ?? SIGNAL_LAMP.green;
      arr[o + 13] = base[o + 13] + lamp[3];
      arr[o + 16] = lamp[0];
      arr[o + 17] = lamp[1];
      arr[o + 18] = lamp[2];
    }
    heads.mesh.setInstances(arr, 20, this.gl.DYNAMIC_DRAW);
  }

  /** Smoke, steam, sparks and sand for every train; then advance the particle pool. */
  _emit(sim, dt, env) {
    const P = this.particles;
    const wind = env.wind * 5;
    for (const tr of sim.trains) {
      const v0 = tr.vehicles[0];
      const b = vehicleBasis(tr.pose, 0, B);
      const sp = tr.phys.speed;
      const vx = b.fx * sp;
      const vy = b.fy * sp;
      const vz = b.fz * sp;
      const thr = tr.controls.throttle;
      let acc = this._acc.get(tr.id) ?? 0;
      const rnd = Math.random;
      if (v0.shape === 'steam') {
        acc += dt * (5 + 26 * thr + (Math.abs(sp) < 4 ? 7 : 0));
        const cx = b.px + b.fx * 5.5 + b.ux * 4.6;
        const cy = b.py + b.fy * 5.5 + b.uy * 4.6;
        const cz = b.pz + b.fz * 5.5 + b.uz * 4.6;
        while (acc >= 1) {
          acc -= 1;
          const r1 = rnd();
          const r2 = rnd();
          const r3 = rnd();
          P.spawn(cx + (r1 - 0.5) * 0.2, cy, cz + (r2 - 0.5) * 0.2, vx * 0.3 + (r3 - 0.5) * 0.8, vy * 0.3 + 3.2 + r1 * 2.2, vz * 0.3 + (r2 - 0.5) * 0.8, 3.2 + r3 * 2.4, 0.45, 3.6 + r2 * 2.2, 0.9, 0.9, 0.93, 0.5, 0.85, 0, 0.55, 0.7);
        }
        if (Math.abs(sp) < 5 && thr > 0.15 && rnd() < dt * 26) {
          const s = rnd() < 0.5 ? -1 : 1;
          P.spawn(b.px + b.fx * 4.9 + b.ux * 0.9 + b.lx * 1.5 * s, b.py + b.fy * 4.9 + b.uy * 0.9 + b.ly * 1.5 * s, b.pz + b.fz * 4.9 + b.uz * 0.9 + b.lz * 1.5 * s, vx * 0.5 + b.lx * 3 * s, 0.4, vz * 0.5 + b.lz * 3 * s, 1.4 + rnd(), 0.3, 2.2, 0.92, 0.92, 0.95, 0.42, 0.85, 0, 1.2, 0.3);
        }
      } else if (v0.shape === 'locoDiesel') {
        acc += dt * (2 + 13 * thr);
        const cx = b.px - b.fx * 0.6 + b.ux * 4.5;
        const cy = b.py - b.fy * 0.6 + b.uy * 4.5;
        const cz = b.pz - b.fz * 0.6 + b.uz * 4.5;
        while (acc >= 1) {
          acc -= 1;
          const r1 = rnd();
          const r2 = rnd();
          const r3 = rnd();
          P.spawn(cx, cy, cz, vx * 0.35 + (r3 - 0.5) * 0.6, vy * 0.35 + 2.2 + r1 * 1.6, vz * 0.35 + (r2 - 0.5) * 0.6, 2.4 + r3 * 1.6, 0.4, 2.6 + r2 * 1.6, 0.13, 0.12, 0.12, 0.36 + 0.2 * thr, 0.6, 0, 0.6, 0.5);
        }
      }
      this._acc.set(tr.id, acc);
      if (tr.phys.slipping && rnd() < dt * 70) {
        const s = rnd() < 0.5 ? -1 : 1;
        const o = (rnd() < 0.5 ? 1 : -1) * v0.bogieOffset;
        P.spawn(b.px + b.fx * o + b.lx * 0.75 * s, b.py + 0.12, b.pz + b.fz * o + b.lz * 0.75 * s, vx * 0.6 - b.fx * 3 + (rnd() - 0.5) * 2, 1 + rnd() * 2.5, vz * 0.6 - b.fz * 3 + (rnd() - 0.5) * 2, 0.35 + rnd() * 0.4, 0.14, 0.04, 1, 0.62, 0.2, 1, 0, 1, 0.3, -9.8);
      }
      if (tr.phys.sliding && rnd() < dt * 50) {
        const i = Math.floor(rnd() * tr.vehicles.length);
        const m = vehicleBasis(tr.pose, i, B);
        const s = rnd() < 0.5 ? -1 : 1;
        const o = (rnd() < 0.5 ? 1 : -1) * tr.vehicles[i].bogieOffset;
        P.spawn(m.px + m.fx * o + m.lx * 0.75 * s, m.py + 0.1, m.pz + m.fz * o + m.lz * 0.75 * s, m.fx * sp * 0.7 + (rnd() - 0.5) * 2, 0.6 + rnd() * 1.6, m.fz * sp * 0.7 + (rnd() - 0.5) * 2, 0.3 + rnd() * 0.35, 0.12, 0.03, 1, 0.55, 0.16, 1, 0, 1, 0.3, -9.8);
      }
      if (tr.controls.sanding && rnd() < dt * 16) {
        P.spawn(b.px - b.fx * 3 + b.lx * (rnd() - 0.5) * 1.5, b.py + 0.2, b.pz - b.fz * 3 + b.lz * (rnd() - 0.5) * 1.5, vx * 0.5, 0.5 + rnd(), vz * 0.5, 0.9 + rnd() * 0.6, 0.3, 1.5, 0.62, 0.55, 0.42, 0.3, 0.7, 0, 1.5, 0);
      }
    }
    P.update(dt, wind * 0.8, 0, wind * 0.35);
  }

  /** Transient additive glows: head / tail lamps and signal lamps. */
  _lights(sim, env, eye) {
    const P = this.particles;
    const dark = env.night > 0.3 || env.overcast > 0.6 || env.fogDensity > 0.0001;
    if (dark) {
      for (const tr of sim.trains) {
        if (!tr.controls.lights) continue;
        const n = tr.vehicles.length;
        for (const [i, dir, col, base] of [
          [0, 1, [1, 0.93, 0.72], 1.3],
          [n - 1, -1, [1, 0.08, 0.04], 0.8],
        ]) {
          const spec = tr.vehicles[i];
          const b = vehicleBasis(tr.pose, i, B);
          const off = dir * (spec.length / 2 - 0.35);
          const d = Math.hypot(b.px - eye[0], b.py - eye[1], b.pz - eye[2]);
          const size = Math.max(base, d * 0.014);
          for (const s of [-1, 1]) {
            const x = b.px + b.fx * off + b.ux * 1.25 + b.lx * 0.85 * s;
            const y = b.py + b.fy * off + b.uy * 1.25 + b.ly * 0.85 * s;
            const z = b.pz + b.fz * off + b.uz * 1.25 + b.lz * 0.85 * s;
            P.glow(x, y, z, size, col[0], col[1], col[2], 0.9);
          }
        }
      }
    }
    const { ids, base } = this.world.signals;
    const arr = this._sigData;
    for (let i = 0; i < ids.length; i++) {
      const o = i * 20;
      const dx = base[o + 12] - eye[0];
      const dz = base[o + 14] - eye[2];
      const d2 = dx * dx + dz * dz;
      if (d2 > 900 * 900) continue;
      const lamp = SIGNAL_LAMP[this._sigAspect[i]] ?? SIGNAL_LAMP.green;
      const d = Math.sqrt(d2);
      P.glow(base[o + 12], arr[o + 13], base[o + 14], Math.max(0.55, d * 0.012), lamp[0], lamp[1], lamp[2], 0.85);
    }
  }

  /**
   * Render one frame.
   * view: { eye, target, up, fov (deg), near, far, clip (vehicle-local z), indoor }
   */
  frame(view, sim, time, dt) {
    const gl = this.gl;
    const { eye, target } = view;
    const up = view.up ?? [0, 1, 0];
    const far = view.far ?? 16000;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const env = sim.env;
    gl.viewport(0, 0, W, H);
    m4.perspective(this.proj, ((view.fov ?? 58) * Math.PI) / 180, W / H, view.near ?? 1.5, far);
    m4.lookAt(this.view, eye, target, up);
    m4.multiply(this.viewProj, this.proj, this.view);
    m4.invert(this.invViewProj, this.viewProj);
    this.frustum.set(this.viewProj);
    const U = this.U;
    U.uCamPos = eye;
    U.uSunDir = env.sunDir;
    U.uSunColor = env.sunColor;
    U.uAmbSky = env.ambientSky;
    U.uAmbGround = env.ambientGround;
    U.uZenith = env.zenith;
    U.uHorizon = env.horizon;
    U.uFogColor = env.fogColor;
    U.uFogDensity = env.fogDensity;
    U.uTime = time;
    U.uNight = env.night;
    U.uExposure = env.exposure;
    U.uWet = env.wet;
    U.uCloud = env.cloud;
    U.uFarFade = [far * 0.6, far * 0.96];
    U.uViewProj = this.viewProj;
    U.uInvViewProj = this.invViewProj;
    this.tiles.update(eye[0], eye[2], this.quality.tileBudget);
    this._updateSignals(sim);
    this._emit(sim, dt, env);
    this._lights(sim, env, eye);
    const stats = this.stats;
    stats.calls = 0;
    stats.tris = 0;
    stats.vehicles = 0;

    // ── sky ──
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    this.prog.sky.use().set(U).set({ uStars: env.stars });
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // ── opaque world ──
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.clear(gl.DEPTH_BUFFER_BIT);

    const skip = this.debug;
    const pt = this.prog.terrain.use().set(U);
    if (!skip.terrain) stats.calls += this.tiles.draw(this.frustum, pt);

    const q = this.quality;
    const pl = this.prog.lit.use().set(U).set({ uModel: IDENT, uLight: 1, uClipZ: 0 });
    pl.setInt('uMode', 3);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(-2, -2);
    const track = this.world.track;
    const rail2 = q.railDist * q.railDist;
    const bal2 = q.ballastDist * q.ballastDist;
    for (const c of skip.track ? [] : track.chunks) {
      const dx = c.cx - eye[0];
      const dz = c.cz - eye[2];
      const d2 = dx * dx + dz * dz;
      if (d2 > bal2 || !this.frustum.box(c.b[0], c.b[1], c.b[2], c.b[3], c.b[4], c.b[5])) continue;
      pl.set({ uLight: 1 - 0.78 * c.tunnel });
      track.mesh.draw(gl.TRIANGLES, c.ballastStart, c.ballastCount);
      stats.calls++;
      stats.tris += (c.ballastCount + c.railCount) / 3;
      if (d2 < rail2) {
        track.mesh.draw(gl.TRIANGLES, c.railStart, c.railCount);
        stats.calls++;
      }
    }
    gl.disable(gl.POLYGON_OFFSET_FILL);

    pl.setInt('uMode', 0).set({ uLight: 1 });
    for (const s of skip.structures ? [] : this.world.structures) {
      if (!this.frustum.box(s.b[0], s.b[1], s.b[2], s.b[3], s.b[4], s.b[5])) continue;
      s.mesh.draw(gl.TRIANGLES);
      stats.calls++;
    }

    pl.setInt('uMode', 4);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.signTex);
    pl.setInt('uTex', 0);
    if (!skip.signs) {
      this.world.signs.mesh.draw(gl.TRIANGLES);
      stats.calls++;
    }

    // ── trains ──
    const player = sim.player;
    const clip = view.clip ?? Infinity;
    for (const tr of skip.trains ? [] : sim.trains) {
      const tunnel = tr.head.tunnel ? 1 : 0;
      for (let i = 0; i < tr.vehicles.length; i++) {
        const spec = tr.vehicles[i];
        const b = vehicleBasis(tr.pose, i, B);
        if (!this.frustum.sphere(b.px, b.py + 2, b.pz, spec.length * 0.5 + 3)) continue;
        const mesh = this._vehicleMesh(spec);
        TMP[0] = b.px;
        TMP[1] = b.py;
        TMP[2] = b.pz;
        XA[0] = b.lx;
        XA[1] = b.ly;
        XA[2] = b.lz;
        YA[0] = b.ux;
        YA[1] = b.uy;
        YA[2] = b.uz;
        ZA[0] = b.fx;
        ZA[1] = b.fy;
        ZA[2] = b.fz;
        m4.fromBasis(M, XA, YA, ZA, TMP);
        pl.set({ uModel: M, uLight: 1 - 0.62 * tunnel, uClipZ: tr === player && i === 0 && clip < Infinity ? clip : 0 });
        if (spec.paint) {
          pl.setInt('uMode', 1).set(paintUniforms(spec));
        } else pl.setInt('uMode', 0);
        mesh.draw(gl.TRIANGLES);
        stats.calls++;
        stats.tris += mesh.triangles;
        stats.vehicles++;

        // ── moving passengers inside coaches ──
        if ((spec.kind === 'coach' || spec.kind === 'emu') && spec.seats) {
          const nPass = Math.min(spec.seats / 4, 8); // up to 8 visible passengers per coach
          const pi2 = this.prog.litInstanced.use().set(U).set({ uLight: 1 });
          pi2.setInt('uMode', 0);
          // build a small instance array for passengers in this coach
          const passData = new Float32Array(nPass * 20);
          const sway = Math.sin(sim.time * 3 + i) * 0.05;
          for (let j = 0; j < nPass; j++) {
            const o = j * 20;
            const seatX = (j % 2 === 0 ? -0.8 : 0.8) + sway;
            const seatY = 1.0 + Math.sin(sim.time * 2 + j * 0.7) * 0.02;
            const seatZ = -spec.length / 2 + (j / nPass) * spec.length + 2;
            passData[o] = 0.35; passData[o+1] = 0; passData[o+2] = 0; passData[o+3] = 0;
            passData[o+4] = 0; passData[o+5] = 0.7; passData[o+6] = 0; passData[o+7] = 0;
            passData[o+8] = 0; passData[o+9] = 0; passData[o+10] = 0.35; passData[o+11] = 0;
            passData[o+12] = seatX; passData[o+13] = seatY; passData[o+14] = seatZ; passData[o+15] = 1;
            passData[o+16] = 0.72; passData[o+17] = 0.78; passData[o+18] = 0.82; passData[o+19] = j;
          }
          // use a temporary mesh for passenger instances
          const passMesh = GpuMesh.from(gl, unitBox(0.35), gl.DYNAMIC_DRAW);
          passMesh.setInstances(passData, 20, gl.DYNAMIC_DRAW);
          pl.set({ uModel: M, uLight: 1 - 0.62 * tunnel, uClipZ: 0 });
          pl.setInt('uMode', 0);
          passMesh.draw(gl.TRIANGLES);
          stats.calls++;
          passMesh.dispose();
        }
      }
    }

    // ── instanced scenery ──
    const pi = this.prog.litInstanced.use().set(U).set({ uLight: 1 });
    pi.setInt('uMode', 0);
    const inst = (o, tris) => {
      o.mesh.draw(gl.TRIANGLES);
      stats.calls++;
      stats.tris += o.inst.length / 20 * tris;
    };
    if (!skip.scenery) {
      if (!skip.catenary) inst(this.world.catenary, 12);
      if (!skip.trees) inst(this.world.trees, 18);
      if (!skip.signals) {
        inst(this.world.signals.masts, 12);
        inst(this.world.signals.boards, 12);
        inst(this.world.signals.heads, 12);
      }
      if (!skip.biome) inst(this.world.biomeProps, 12);
      // wildlife: update positions each frame, re-upload dynamic instances
      const an = this.world.animals;
      if (an && an.list.length && !skip.biome) {
        updateAnimals(an.list, an.data, dt, this.terrain);
        an.mesh.setInstances(an.data, 20, this.gl.DYNAMIC_DRAW);
        an.mesh.draw(gl.TRIANGLES);
        stats.calls++;
        stats.tris += an.list.length * 12;
      }
      // station passengers: show/hide figures based on waiting count
      const sp = this.world.stationPassengers;
      if (sp && sp.groups.length && !skip.biome) {
        updateStationPassengers(sp.groups, sp.data, sim);
        sp.mesh.setInstances(sp.data, 20, this.gl.DYNAMIC_DRAW);
        sp.mesh.draw(gl.TRIANGLES);
        stats.calls++;
        stats.tris += (sp.data.length / 20) * 12;
      }
      pi.setInt('uMode', 2);
      if (!skip.city) inst(this.world.city, 12);
    }

    // ── water ──
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    this.prog.water.use().set(U).set({ uWave: env.waveAmp });
    if (!skip.water) {
      this.world.water.draw(gl.TRIANGLES);
      stats.calls++;
    }

    // ── particles ──
    const P = this.particles;
    const v = this.view;
    P.fill([v[0], v[1], v[2]], [v[4], v[5], v[6]]);
    const total = P.solidCount + P.glowCount;
    stats.particles = total;
    if (total > 0 && !skip.sprites) {
      gl.bindVertexArray(this.spriteVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, P.data, 0, total * SPRITE_STRIDE);
      gl.disable(gl.CULL_FACE);
      const ps = this.prog.sprite.use().set(U).set({ uSoft: 0.15 });
      const draw = (base, count, solid) => {
        if (!count) return;
        const off = base * SPRITE_STRIDE * 4;
        for (let k = 0; k < 4; k++) gl.vertexAttribPointer(1 + k, 4, gl.FLOAT, false, SPRITE_STRIDE * 4, off + k * 16);
        ps.set({ uSolid: solid });
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
        stats.calls++;
      };
      draw(0, P.solidCount, 1);
      draw(P.solidCount, P.glowCount, 0);
      gl.enable(gl.CULL_FACE);
    }

    // ── weather ──
    const indoor = view.indoor ? 0 : 1;
    if (indoor && (env.rain > 0.02 || env.snow > 0.02)) {
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      const pw = this.prog.weather.use().set(U);
      const lum = 0.2126 * env.ambientSky[0] + 0.7152 * env.ambientSky[1] + 0.0722 * env.ambientSky[2];
      const lit = Math.min(1, Math.max(0.3, 0.25 + lum * 2.5));
      if (env.rain > 0.02) {
        gl.bindVertexArray(this.rain.vao);
        pw.set({ uBox: [70, 45, 70], uVelocity: [env.wind * 7, -24, env.wind * 3], uStretch: 1.5, uSize: 1, uColor: [0.72 * lit, 0.8 * lit, 0.95 * lit, 0.36 * env.rain], uRound: 0 });
        gl.drawArrays(gl.LINES, 0, this.rain.count);
        stats.calls++;
      }
      if (env.snow > 0.02) {
        gl.bindVertexArray(this.snow.vao);
        pw.set({ uBox: [52, 36, 52], uVelocity: [env.wind * 6, -2.4, env.wind * 2.5], uStretch: 0, uSize: 70, uColor: [lit, lit, lit, 0.9 * env.snow], uRound: 1 });
        gl.drawArrays(gl.POINTS, 0, this.snow.count);
        stats.calls++;
      }
    }
    gl.bindVertexArray(null);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    stats.tiles = this.tiles.stats.tiles;
    stats.drawn = this.tiles.stats.drawn;
    stats.pending = this.tiles.stats.pending;
    stats.genMs = this.tiles.stats.genMs;
  }

  dispose() {
    const gl = this.gl;
    this.tiles.dispose();
    for (const m of this.vehicleMeshes.values()) m.dispose();
    this.vehicleMeshes.clear();
    gl.deleteTexture(this.signTex);
    gl.deleteVertexArray(this.spriteVao);
    gl.deleteBuffer(this.spriteBuf);
    gl.deleteVertexArray(this.rain.vao);
    gl.deleteVertexArray(this.snow.vao);
    for (const p of Object.values(this.prog)) gl.deleteProgram(p.prog);
  }
}
