/**
 * railTerrainTiles.js
 * RAIL-HORIZON: TRANSCONTINENTAL — Pure ES2024 (no TypeScript)
 *
 * Quadtree terrain LOD: the 24.6 km square world is cut into 4096 m root tiles that
 * subdivide down to 256 m tiles (4 m cells) around the camera. Tiles are evaluated
 * straight from the analytic terrain (railWorldTerrain.js), cached as static GPU
 * meshes with skirts, generated under a per-frame time budget and frustum culled.
 */
import { GpuMesh } from './railGlCore.js';

const ROOT = 4096;
const LEVELS = 5;

function makeIndex(n) {
  const w = n + 1;
  const grid = w * w;
  const idx = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * w + i;
      const b = (j + 1) * w + i;
      const c = (j + 1) * w + i + 1;
      const d = j * w + i + 1;
      idx.push(a, b, d, d, b, c);
    }
  }
  // skirts: north (j = 0), south (j = n), west (i = 0), east (i = n)
  const sN = grid;
  const sS = grid + w;
  const sW = grid + 2 * w;
  const sE = grid + 3 * w;
  for (let i = 0; i < n; i++) {
    idx.push(i, i + 1, sN + i + 1, i, sN + i + 1, sN + i); // north
    const t = n * w + i;
    idx.push(t + 1, t, sS + i, t + 1, sS + i, sS + i + 1); // south
    const wv = i * w;
    idx.push(wv + w, wv, sW + i, wv + w, sW + i, sW + i + 1); // west
    const ev = i * w + n;
    idx.push(ev, ev + w, sE + i + 1, ev, sE + i + 1, sE + i); // east
  }
  return new Uint16Array(idx);
}

export class TerrainTiles {
  constructor(gl, terrain, opts = {}) {
    this.gl = gl;
    this.terrain = terrain;
    this.x0 = opts.x0 ?? -12288;
    this.z0 = opts.z0 ?? -12288;
    this.rootsX = opts.rootsX ?? 6;
    this.rootsZ = opts.rootsZ ?? 6;
    this.detail = opts.detail ?? 1.5;
    this.maxTiles = opts.maxTiles ?? 420;
    this.tiles = new Map();
    this.visible = [];
    this.missing = [];
    this.frame = 0;
    this.hbuf = new Float32Array(67 * 67);
    this.surf = {};
    this.stats = { tiles: 0, drawn: 0, generated: 0, genMs: 0, pending: 0 };
    this.shared = {
      64: this._sharedIndex(makeIndex(64)),
      32: this._sharedIndex(makeIndex(32)),
    };
  }

  _sharedIndex(data) {
    const gl = this.gl;
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    return { buf, count: data.length, type: gl.UNSIGNED_SHORT };
  }

  _tile(level, ix, iz) {
    const key = `${level}:${ix}:${iz}`;
    let t = this.tiles.get(key);
    if (!t) {
      const size = ROOT >> (LEVELS - 1 - level);
      const n = level >= 3 ? 32 : 64;
      t = { key, level, ix, iz, size, n, cell: size / n, x0: this.x0 + ix * size, z0: this.z0 + iz * size, state: 0, used: 0, mesh: null, b: null };
      this.tiles.set(key, t);
    }
    return t;
  }

  _want(t, dist) {
    t.used = this.frame;
    t.dist = dist;
    if (t.state === 2) this.visible.push(t);
    else if (t.state === 0) {
      t.state = 1;
      this.missing.push(t);
    }
  }

  _select(level, ix, iz, cx, cz) {
    const t = this._tile(level, ix, iz);
    const dx = Math.max(t.x0 - cx, 0, cx - (t.x0 + t.size));
    const dz = Math.max(t.z0 - cz, 0, cz - (t.z0 + t.size));
    const d = Math.hypot(dx, dz);
    if (level === 0 || d > t.size * this.detail) {
      this._want(t, d);
      return;
    }
    const kids = [this._tile(level - 1, ix * 2, iz * 2), this._tile(level - 1, ix * 2 + 1, iz * 2), this._tile(level - 1, ix * 2, iz * 2 + 1), this._tile(level - 1, ix * 2 + 1, iz * 2 + 1)];
    let ready = true;
    for (const k of kids) if (k.state !== 2) ready = false;
    if (!ready) {
      // draw this tile now and queue the children (parents are always generated first)
      this._want(t, d);
      for (const k of kids) if (k.state === 0) this._want(k, d + k.size);
      return;
    }
    t.used = this.frame; // keep the parent alive as a fallback
    for (const k of kids) this._select(level - 1, k.ix, k.iz, cx, cz);
  }

  _generate(t) {
    const { terrain, gl } = this;
    const n = t.n;
    const w = n + 1;
    const W = n + 3;
    const cell = t.cell;
    const h = this.hbuf;
    let yMin = Infinity;
    let yMax = -Infinity;
    for (let j = 0; j < W; j++) {
      const z = t.z0 + (j - 1) * cell;
      for (let i = 0; i < W; i++) {
        const v = terrain.height(t.x0 + (i - 1) * cell, z);
        h[j * W + i] = v;
      }
    }
    const V = w * w + 4 * w;
    const pos = new Float32Array(V * 3);
    const nrm = new Int8Array(V * 4);
    const col = new Uint8Array(V * 4);
    const s = this.surf;
    let o = 0;
    for (let j = 0; j <= n; j++) {
      const z = t.z0 + j * cell;
      for (let i = 0; i <= n; i++) {
        const k = (j + 1) * W + i + 1;
        const y = h[k];
        const nx = h[k - 1] - h[k + 1];
        const nz = h[k - W] - h[k + W];
        const ny = 2 * cell;
        const l = Math.hypot(nx, ny, nz) || 1;
        const nyn = ny / l;
        terrain.surface(t.x0 + i * cell, z, y, nyn, s);
        pos[o * 3] = i * cell;
        pos[o * 3 + 1] = y;
        pos[o * 3 + 2] = j * cell;
        nrm[o * 4] = Math.round((nx / l) * 127);
        nrm[o * 4 + 1] = Math.round(nyn * 127);
        nrm[o * 4 + 2] = Math.round((nz / l) * 127);
        col[o * 4] = Math.min(255, s.r * 255);
        col[o * 4 + 1] = Math.min(255, s.g * 255);
        col[o * 4 + 2] = Math.min(255, s.b * 255);
        col[o * 4 + 3] = Math.min(255, s.snow * 255);
        if (y < yMin) yMin = y;
        if (y > yMax) yMax = y;
        o++;
      }
    }
    // skirts hide the cracks between LOD levels
    const drop = cell * 1.3 + 1.5;
    const skirt = (src, dst) => {
      pos[dst * 3] = pos[src * 3];
      pos[dst * 3 + 1] = pos[src * 3 + 1] - drop;
      pos[dst * 3 + 2] = pos[src * 3 + 2];
      nrm[dst * 4] = nrm[src * 4];
      nrm[dst * 4 + 1] = nrm[src * 4 + 1];
      nrm[dst * 4 + 2] = nrm[src * 4 + 2];
      col[dst * 4] = col[src * 4];
      col[dst * 4 + 1] = col[src * 4 + 1];
      col[dst * 4 + 2] = col[src * 4 + 2];
      col[dst * 4 + 3] = col[src * 4 + 3];
    };
    for (let i = 0; i <= n; i++) {
      skirt(i, w * w + i); // north
      skirt(n * w + i, w * w + w + i); // south
      skirt(i * w, w * w + 2 * w + i); // west
      skirt(i * w + n, w * w + 3 * w + i); // east
    }
    const sh = this.shared[n];
    const mesh = GpuMesh.from(gl, { pos, normal: nrm, color: col, sharedIndex: sh });
    t.mesh = mesh;
    t.b = [t.x0, yMin - drop, t.z0, t.x0 + t.size, yMax, t.z0 + t.size];
    t.state = 2;
    this.stats.generated++;
  }

  /** Select the LOD set for a camera position and generate tiles within the budget. */
  update(camX, camZ, budgetMs = 4) {
    this.frame++;
    this.visible.length = 0;
    this.missing.length = 0;
    for (let rz = 0; rz < this.rootsZ; rz++) for (let rx = 0; rx < this.rootsX; rx++) this._select(LEVELS - 1, rx, rz, camX, camZ);
    const t0 = performance.now();
    let i = 0;
    for (; i < this.missing.length; i++) {
      this._generate(this.missing[i]);
      if (performance.now() - t0 > budgetMs) {
        i++;
        break;
      }
    }
    for (; i < this.missing.length; i++) this.missing[i].state = 0; // still pending next frame
    this.stats.genMs = performance.now() - t0;
    this.stats.pending = this.missing.length - i;
    this.stats.tiles = this.tiles.size;
    if (this.tiles.size > this.maxTiles) this._evict();
  }

  /**
   * Drop the generated detail tiles that touch a box because the terrain under them changed.
   * The two coarsest levels are kept as a fallback so the ground never disappears while the rest is rebuilt.
   */
  invalidate(x0, z0, x1, z1) {
    let n = 0;
    for (const t of this.tiles.values()) {
      if (t.level >= LEVELS - 2 || t.state !== 2) continue;
      if (t.x0 < x1 && t.x0 + t.size > x0 && t.z0 < z1 && t.z0 + t.size > z0) {
        t.mesh.dispose();
        t.mesh = null;
        t.state = 0;
        n++;
      }
    }
    return n;
  }

  /** Generate everything that is currently selected (used behind the loading screen). */
  flush(camX, camZ, maxPasses = 6) {
    for (let pass = 0; pass < maxPasses; pass++) {
      this.update(camX, camZ, Infinity);
      if (!this.stats.pending) break;
    }
  }

  _evict() {
    const old = [];
    for (const t of this.tiles.values()) if (t.used < this.frame && t.state === 2) old.push(t);
    old.sort((a, b) => a.used - b.used);
    let i = 0;
    while (this.tiles.size > this.maxTiles && i < old.length) {
      const t = old[i++];
      t.mesh.dispose();
      this.tiles.delete(t.key);
    }
  }

  /** Draw the visible tiles (frustum-culled). The terrain program must be bound. */
  draw(frustum, program) {
    const gl = this.gl;
    const u = program.u.uTileOrigin;
    let drawn = 0;
    for (const t of this.visible) {
      const b = t.b;
      if (!frustum.box(b[0], b[1], b[2], b[3], b[4], b[5])) continue;
      gl.uniform3f(u, t.x0, 0, t.z0);
      t.mesh.draw(gl.TRIANGLES);
      drawn++;
    }
    this.stats.drawn = drawn;
    return drawn;
  }

  dispose() {
    for (const t of this.tiles.values()) if (t.mesh) t.mesh.dispose();
    this.tiles.clear();
    this.gl.deleteBuffer(this.shared[64].buf);
    this.gl.deleteBuffer(this.shared[32].buf);
  }
}
