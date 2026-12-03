/**
 * railGlCore.js
 * RAIL-HORIZON: TRANSCONTINENTAL — Pure ES2024 (no TypeScript)
 *
 * Minimal WebGL2 toolkit used by the renderer: column-major mat4 / vec3 helpers,
 * a shader preprocessor (#include of shared GLSL chunks), program wrapper with
 * cached uniforms, and GPU mesh / texture helpers with fixed attribute locations.
 */
export const ATTR = Object.freeze({ pos: 0, normal: 1, color: 2, uv: 3, inst: 4, tint: 8 });

// ── vec3 ─────────────────────────────────────────────────────────────────────
export const v3 = {
  create: (x = 0, y = 0, z = 0) => new Float32Array([x, y, z]),
  set(out, x, y, z) {
    out[0] = x;
    out[1] = y;
    out[2] = z;
    return out;
  },
  add(out, a, b) {
    out[0] = a[0] + b[0];
    out[1] = a[1] + b[1];
    out[2] = a[2] + b[2];
    return out;
  },
  sub(out, a, b) {
    out[0] = a[0] - b[0];
    out[1] = a[1] - b[1];
    out[2] = a[2] - b[2];
    return out;
  },
  scale(out, a, s) {
    out[0] = a[0] * s;
    out[1] = a[1] * s;
    out[2] = a[2] * s;
    return out;
  },
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross(out, a, b) {
    const x = a[1] * b[2] - a[2] * b[1];
    const y = a[2] * b[0] - a[0] * b[2];
    const z = a[0] * b[1] - a[1] * b[0];
    out[0] = x;
    out[1] = y;
    out[2] = z;
    return out;
  },
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  normalize(out, a) {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    out[0] = a[0] / l;
    out[1] = a[1] / l;
    out[2] = a[2] / l;
    return out;
  },
  lerp(out, a, b, t) {
    out[0] = a[0] + (b[0] - a[0]) * t;
    out[1] = a[1] + (b[1] - a[1]) * t;
    out[2] = a[2] + (b[2] - a[2]) * t;
    return out;
  },
};

// ── mat4 (column-major) ──────────────────────────────────────────────────────
export const m4 = {
  create() {
    const m = new Float32Array(16);
    m[0] = m[5] = m[10] = m[15] = 1;
    return m;
  },
  identity(m) {
    m.fill(0);
    m[0] = m[5] = m[10] = m[15] = 1;
    return m;
  },
  copy(out, a) {
    out.set(a);
    return out;
  },
  multiply(out, a, b) {
    const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
    const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
    const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
    const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];
    for (let i = 0; i < 4; i++) {
      const b0 = b[i * 4];
      const b1 = b[i * 4 + 1];
      const b2 = b[i * 4 + 2];
      const b3 = b[i * 4 + 3];
      out[i * 4] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
      out[i * 4 + 1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
      out[i * 4 + 2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
      out[i * 4 + 3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
    }
    return out;
  },
  perspective(out, fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2);
    out.fill(0);
    out[0] = f / aspect;
    out[5] = f;
    out[10] = (far + near) / (near - far);
    out[11] = -1;
    out[14] = (2 * far * near) / (near - far);
    return out;
  },
  lookAt(out, eye, center, up) {
    let zx = eye[0] - center[0];
    let zy = eye[1] - center[1];
    let zz = eye[2] - center[2];
    let l = Math.hypot(zx, zy, zz) || 1;
    zx /= l;
    zy /= l;
    zz /= l;
    let xx = up[1] * zz - up[2] * zy;
    let xy = up[2] * zx - up[0] * zz;
    let xz = up[0] * zy - up[1] * zx;
    l = Math.hypot(xx, xy, xz) || 1;
    xx /= l;
    xy /= l;
    xz /= l;
    const yx = zy * xz - zz * xy;
    const yy = zz * xx - zx * xz;
    const yz = zx * xy - zy * xx;
    out[0] = xx;
    out[1] = yx;
    out[2] = zx;
    out[3] = 0;
    out[4] = xy;
    out[5] = yy;
    out[6] = zy;
    out[7] = 0;
    out[8] = xz;
    out[9] = yz;
    out[10] = zz;
    out[11] = 0;
    out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
    out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
    out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
    out[15] = 1;
    return out;
  },
  invert(out, a) {
    const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
    const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
    const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
    const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];
    const b00 = a00 * a11 - a01 * a10;
    const b01 = a00 * a12 - a02 * a10;
    const b02 = a00 * a13 - a03 * a10;
    const b03 = a01 * a12 - a02 * a11;
    const b04 = a01 * a13 - a03 * a11;
    const b05 = a02 * a13 - a03 * a12;
    const b06 = a20 * a31 - a21 * a30;
    const b07 = a20 * a32 - a22 * a30;
    const b08 = a20 * a33 - a23 * a30;
    const b09 = a21 * a32 - a22 * a31;
    const b10 = a21 * a33 - a23 * a31;
    const b11 = a22 * a33 - a23 * a32;
    let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    if (!det) return null;
    det = 1 / det;
    out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
    out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
    out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
    out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
    out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
    out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
    out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
    out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
    out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
    out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
    out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
    out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
    out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
    out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
    out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
    out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
    return out;
  },
  /** Model matrix from an orthonormal basis (x, y, z axes) and a position. */
  fromBasis(out, x, y, z, p) {
    out[0] = x[0];
    out[1] = x[1];
    out[2] = x[2];
    out[3] = 0;
    out[4] = y[0];
    out[5] = y[1];
    out[6] = y[2];
    out[7] = 0;
    out[8] = z[0];
    out[9] = z[1];
    out[10] = z[2];
    out[11] = 0;
    out[12] = p[0];
    out[13] = p[1];
    out[14] = p[2];
    out[15] = 1;
    return out;
  },
  /** Translate × rotateY × scale into `out`. */
  trs(out, x, y, z, yaw, sx, sy, sz) {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    out[0] = c * sx;
    out[1] = 0;
    out[2] = -s * sx;
    out[3] = 0;
    out[4] = 0;
    out[5] = sy;
    out[6] = 0;
    out[7] = 0;
    out[8] = s * sz;
    out[9] = 0;
    out[10] = c * sz;
    out[11] = 0;
    out[12] = x;
    out[13] = y;
    out[14] = z;
    out[15] = 1;
    return out;
  },
  transformPoint(out, m, p) {
    const x = p[0];
    const y = p[1];
    const z = p[2];
    out[0] = m[0] * x + m[4] * y + m[8] * z + m[12];
    out[1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    out[2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    return out;
  },
};

// ── frustum (6 planes from a view-projection matrix) ─────────────────────────
export class Frustum {
  constructor() {
    this.p = new Float32Array(24);
  }
  set(m) {
    const p = this.p;
    const set = (i, a, b, c, d) => {
      const l = Math.hypot(a, b, c) || 1;
      p[i * 4] = a / l;
      p[i * 4 + 1] = b / l;
      p[i * 4 + 2] = c / l;
      p[i * 4 + 3] = d / l;
    };
    set(0, m[3] + m[0], m[7] + m[4], m[11] + m[8], m[15] + m[12]);
    set(1, m[3] - m[0], m[7] - m[4], m[11] - m[8], m[15] - m[12]);
    set(2, m[3] + m[1], m[7] + m[5], m[11] + m[9], m[15] + m[13]);
    set(3, m[3] - m[1], m[7] - m[5], m[11] - m[9], m[15] - m[13]);
    set(4, m[3] + m[2], m[7] + m[6], m[11] + m[10], m[15] + m[14]);
    set(5, m[3] - m[2], m[7] - m[6], m[11] - m[10], m[15] - m[14]);
    return this;
  }
  /** Axis-aligned box test: true when the box may be visible. */
  box(x0, y0, z0, x1, y1, z1) {
    const p = this.p;
    for (let i = 0; i < 6; i++) {
      const a = p[i * 4];
      const b = p[i * 4 + 1];
      const c = p[i * 4 + 2];
      const d = p[i * 4 + 3];
      const px = a > 0 ? x1 : x0;
      const py = b > 0 ? y1 : y0;
      const pz = c > 0 ? z1 : z0;
      if (a * px + b * py + c * pz + d < 0) return false;
    }
    return true;
  }
  sphere(x, y, z, r) {
    const p = this.p;
    for (let i = 0; i < 6; i++) if (p[i * 4] * x + p[i * 4 + 1] * y + p[i * 4 + 2] * z + p[i * 4 + 3] < -r) return false;
    return true;
  }
}

// ── shader preprocessor + programs ───────────────────────────────────────────
const includes = new Map();
export function registerShaderChunk(name, src) {
  includes.set(name, src);
}
function preprocess(src) {
  return src.replace(/^[ \t]*\/\/#include\s+([\w./-]+)\s*$/gm, (_, name) => {
    const chunk = includes.get(name);
    if (chunk === undefined) throw new Error(`Unknown shader chunk "${name}"`);
    return chunk;
  });
}

function compileStage(gl, type, src, name) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    const numbered = src
      .split('\n')
      .map((l, i) => `${String(i + 1).padStart(3)}: ${l}`)
      .join('\n');
    throw new Error(`Shader compile failed (${name})\n${log}\n${numbered}`);
  }
  return sh;
}

export class Program {
  constructor(gl, name, vsSrc, fsSrc) {
    this.gl = gl;
    this.name = name;
    const vs = compileStage(gl, gl.VERTEX_SHADER, preprocess(vsSrc), `${name}.vert`);
    const fs = compileStage(gl, gl.FRAGMENT_SHADER, preprocess(fsSrc), `${name}.frag`);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(`Program link failed (${name}): ${gl.getProgramInfoLog(prog)}`);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    this.prog = prog;
    this.u = {};
    const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(prog, i);
      const nm = info.name.replace(/\[0\]$/, '');
      this.u[nm] = gl.getUniformLocation(prog, info.name);
    }
  }
  use() {
    this.gl.useProgram(this.prog);
    return this;
  }
  /** Set uniforms from a plain object; unknown names are ignored, arrays are vec/float arrays. */
  set(values) {
    const gl = this.gl;
    for (const key in values) {
      const loc = this.u[key];
      if (!loc) continue;
      const v = values[key];
      if (typeof v === 'number') gl.uniform1f(loc, v);
      else if (typeof v === 'boolean') gl.uniform1i(loc, v ? 1 : 0);
      else if (v instanceof Int32Array) gl.uniform1iv(loc, v);
      else if (v.length === 2) gl.uniform2fv(loc, v);
      else if (v.length === 3) gl.uniform3fv(loc, v);
      else if (v.length === 4) gl.uniform4fv(loc, v);
      else if (v.length === 16) gl.uniformMatrix4fv(loc, false, v);
    }
    return this;
  }
  setInt(name, value) {
    const loc = this.u[name];
    if (loc) this.gl.uniform1i(loc, value);
    return this;
  }
}

// ── meshes ───────────────────────────────────────────────────────────────────
export class GpuMesh {
  constructor(gl) {
    this.gl = gl;
    this.vao = gl.createVertexArray();
    this.buffers = [];
    this.count = 0;
    this.indexCount = 0;
    this.indexType = gl.UNSIGNED_SHORT;
    this.instances = 0;
    this.instanceBuffer = null;
    this.instanceStride = 0;
  }
  static from(gl, data, usage) {
    const m = new GpuMesh(gl);
    m.upload(data, usage);
    return m;
  }
  /** data: { pos, normal?, color?, uv?, index?, inst? (Float32Array of instance records), instStride? } */
  upload(data, usage = this.gl.STATIC_DRAW) {
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    const attr = (loc, arr, size, type, normalized, Type) => {
      if (!arr) return;
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, arr, usage);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, type, normalized, 0, 0);
      this.buffers.push(buf);
    };
    this.count = data.pos.length / 3;
    attr(ATTR.pos, data.pos, 3, gl.FLOAT, false);
    attr(ATTR.normal, data.normal, data.normal ? data.normal.length / this.count : 3, gl.BYTE, true);
    attr(ATTR.color, data.color, 4, gl.UNSIGNED_BYTE, true);
    attr(ATTR.uv, data.uv, 2, gl.FLOAT, false);
    if (data.sharedIndex) {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, data.sharedIndex.buf);
      this.indexCount = data.sharedIndex.count;
      this.indexType = data.sharedIndex.type;
    } else if (data.index) {
      const ibo = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data.index, usage);
      this.buffers.push(ibo);
      this.indexCount = data.index.length;
      this.indexType = data.index instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
    }
    if (data.inst) this.setInstances(data.inst, data.instStride ?? 20, usage);
    gl.bindVertexArray(null);
    return this;
  }
  /** Instance records: mat4 (16 floats) + tint vec4 — 20 floats per instance. */
  setInstances(arr, stride = 20, usage = this.gl.STATIC_DRAW) {
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    if (!this.instanceBuffer) {
      this.instanceBuffer = gl.createBuffer();
      this.buffers.push(this.instanceBuffer);
    }
    // the buffer has to be bound before the pointers are set: vertexAttribPointer captures the
    // currently bound ARRAY_BUFFER, so pointing first would leave the attributes on a stale buffer
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, arr, usage);
    for (let c = 0; c < 4; c++) {
      gl.enableVertexAttribArray(ATTR.inst + c);
      gl.vertexAttribPointer(ATTR.inst + c, 4, gl.FLOAT, false, stride * 4, c * 16);
      gl.vertexAttribDivisor(ATTR.inst + c, 1);
    }
    gl.enableVertexAttribArray(ATTR.tint);
    gl.vertexAttribPointer(ATTR.tint, 4, gl.FLOAT, false, stride * 4, 64);
    gl.vertexAttribDivisor(ATTR.tint, 1);
    this.instances = arr.length / stride;
    this.instanceStride = stride;
    gl.bindVertexArray(null);
    return this;
  }
  draw(mode, first = 0, count) {
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    const n = count ?? (this.indexCount || this.count);
    const inst = this.instances > 0 ? Math.min(this.instances, count === undefined ? this.instances : count) : 0;
    if (this.indexCount) {
      if (inst) gl.drawElementsInstanced(mode, n, this.indexType, first * (this.indexType === gl.UNSIGNED_INT ? 4 : 2), inst);
      else gl.drawElements(mode, n, this.indexType, first * (this.indexType === gl.UNSIGNED_INT ? 4 : 2));
    } else if (inst) gl.drawArraysInstanced(mode, first, n, inst);
    else gl.drawArrays(mode, first, n);
  }
  dispose() {
    const gl = this.gl;
    for (const b of this.buffers) gl.deleteBuffer(b);
    gl.deleteVertexArray(this.vao);
    this.buffers.length = 0;
  }
}

export function createTexture(gl, source, opts = {}) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, opts.flipY ? 1 : 0);
  gl.texImage2D(gl.TEXTURE_2D, 0, opts.srgb ? gl.SRGB8_ALPHA8 : gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
  if (opts.mipmaps !== false) gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, opts.mipmaps !== false ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, opts.repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, opts.repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
  return tex;
}

/** Growable geometry accumulator (positions, normals, colours, uvs, indices). */
export class MeshBuilder {
  constructor() {
    this.pos = [];
    this.nrm = [];
    this.col = [];
    this.uv = [];
    this.idx = [];
    this.n = 0;
  }
  get vertexCount() {
    return this.n;
  }
  get triangleCount() {
    return this.idx.length / 3;
  }
  vert(x, y, z, nx, ny, nz, r, g, b, a = 0, u = 0, v = 0) {
    this.pos.push(x, y, z);
    this.nrm.push(nx, ny, nz);
    this.col.push(r, g, b, a);
    this.uv.push(u, v);
    return this.n++;
  }
  tri(a, b, c) {
    this.idx.push(a, b, c);
  }
  quad(a, b, c, d) {
    this.idx.push(a, b, c, a, c, d);
  }
  /** Flat quad from four corners (counter-clockwise when seen from the normal side). */
  face(p0, p1, p2, p3, color, emissive = 0, uv = null) {
    const ux = p1[0] - p0[0];
    const uy = p1[1] - p0[1];
    const uz = p1[2] - p0[2];
    const vx = p3[0] - p0[0];
    const vy = p3[1] - p0[1];
    const vz = p3[2] - p0[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    const [r, g, b] = color;
    const a = this.vert(p0[0], p0[1], p0[2], nx, ny, nz, r, g, b, emissive, uv ? uv[0] : 0, uv ? uv[1] : 0);
    this.vert(p1[0], p1[1], p1[2], nx, ny, nz, r, g, b, emissive, uv ? uv[2] : 1, uv ? uv[3] : 0);
    this.vert(p2[0], p2[1], p2[2], nx, ny, nz, r, g, b, emissive, uv ? uv[4] : 1, uv ? uv[5] : 1);
    this.vert(p3[0], p3[1], p3[2], nx, ny, nz, r, g, b, emissive, uv ? uv[6] : 0, uv ? uv[7] : 1);
    this.quad(a, a + 1, a + 2, a + 3);
  }
  /**
   * Axis-aligned box in a local frame. `o` origin, `ax`/`ay`/`az` unit axes, half sizes.
   * color = [r,g,b] (0-255); faces: bitmask to skip faces (1 = −x, 2 = +x, 4 = −y, 8 = +y, 16 = −z, 32 = +z).
   */
  box(o, ax, ay, az, hx, hy, hz, color, emissive = 0, skip = 0) {
    const P = (sx, sy, sz) => [o[0] + ax[0] * hx * sx + ay[0] * hy * sy + az[0] * hz * sz, o[1] + ax[1] * hx * sx + ay[1] * hy * sy + az[1] * hz * sz, o[2] + ax[2] * hx * sx + ay[2] * hy * sy + az[2] * hz * sz];
    const c = color;
    if (!(skip & 1)) this.face(P(-1, -1, -1), P(-1, -1, 1), P(-1, 1, 1), P(-1, 1, -1), c, emissive);
    if (!(skip & 2)) this.face(P(1, -1, 1), P(1, -1, -1), P(1, 1, -1), P(1, 1, 1), c, emissive);
    if (!(skip & 4)) this.face(P(-1, -1, -1), P(1, -1, -1), P(1, -1, 1), P(-1, -1, 1), c, emissive);
    if (!(skip & 8)) this.face(P(-1, 1, 1), P(1, 1, 1), P(1, 1, -1), P(-1, 1, -1), c, emissive);
    if (!(skip & 16)) this.face(P(1, -1, -1), P(-1, -1, -1), P(-1, 1, -1), P(1, 1, -1), c, emissive);
    if (!(skip & 32)) this.face(P(-1, -1, 1), P(1, -1, 1), P(1, 1, 1), P(-1, 1, 1), c, emissive);
  }
  /** Simple box by centre + size (world axes). */
  cube(cx, cy, cz, sx, sy, sz, color, emissive = 0, skip = 0) {
    this.box([cx, cy, cz], [1, 0, 0], [0, 1, 0], [0, 0, 1], sx / 2, sy / 2, sz / 2, color, emissive, skip);
  }
  /**
   * Cylinder along an axis from point a to b.
   * color fn(t, ring) may return [r,g,b] or [r,g,b,emissive] per ring.
   */
  cylinder(a, b, radius, seg, color, caps = true, radiusB = radius) {
    const ax = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len = Math.hypot(ax[0], ax[1], ax[2]) || 1;
    ax[0] /= len;
    ax[1] /= len;
    ax[2] /= len;
    const ref = Math.abs(ax[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const u = v3.normalize([0, 0, 0], v3.cross([0, 0, 0], ref, ax));
    const w = v3.cross([0, 0, 0], ax, u);
    const base = this.n;
    for (let ring = 0; ring < 2; ring++) {
      const p = ring ? b : a;
      const r = ring ? radiusB : radius;
      const c = typeof color === 'function' ? color(ring, 0) : color;
      for (let i = 0; i <= seg; i++) {
        const t = (i / seg) * Math.PI * 2;
        const cs = Math.cos(t);
        const sn = Math.sin(t);
        const nx = u[0] * cs + w[0] * sn;
        const ny = u[1] * cs + w[1] * sn;
        const nz = u[2] * cs + w[2] * sn;
        this.vert(p[0] + nx * r, p[1] + ny * r, p[2] + nz * r, nx, ny, nz, c[0], c[1], c[2], c[3] ?? 0);
      }
    }
    for (let i = 0; i < seg; i++) {
      const p0 = base + i;
      const p1 = base + i + 1;
      const q0 = base + seg + 1 + i;
      const q1 = base + seg + 2 + i;
      this.quad(p0, p1, q1, q0);
    }
    if (caps) {
      for (let ring = 0; ring < 2; ring++) {
        const p = ring ? b : a;
        const r = ring ? radiusB : radius;
        const s = ring ? 1 : -1;
        const c = typeof color === 'function' ? color(ring, 1) : color;
        const centre = this.vert(p[0], p[1], p[2], ax[0] * s, ax[1] * s, ax[2] * s, c[0], c[1], c[2], c[3] ?? 0);
        const first = this.n;
        for (let i = 0; i <= seg; i++) {
          const t = (i / seg) * Math.PI * 2;
          const cs = Math.cos(t);
          const sn = Math.sin(t);
          this.vert(p[0] + (u[0] * cs + w[0] * sn) * r, p[1] + (u[1] * cs + w[1] * sn) * r, p[2] + (u[2] * cs + w[2] * sn) * r, ax[0] * s, ax[1] * s, ax[2] * s, c[0], c[1], c[2], c[3] ?? 0);
        }
        for (let i = 0; i < seg; i++) {
          if (ring) this.tri(centre, first + i, first + i + 1);
          else this.tri(centre, first + i + 1, first + i);
        }
      }
    }
  }
  /**
   * Loft a closed tube through cross-sections. sections: [{ z, pts: [[x,y],…] }] with equal point
   * counts; smooth normals; colorFn(sectionIndex, pointIndex, x, y) → [r,g,b,a].
   */
  loft(sections, colorFn, capStart = true, capEnd = true) {
    const m = sections[0].pts.length;
    const base = this.n;
    for (let s = 0; s < sections.length; s++) {
      const sec = sections[s];
      const prev = sections[Math.max(0, s - 1)];
      const next = sections[Math.min(sections.length - 1, s + 1)];
      for (let i = 0; i < m; i++) {
        const p = sec.pts[i];
        const a = prev.pts[i];
        const b = next.pts[i];
        // tangent along the loft and around the section
        let tx = b[0] - a[0];
        let ty = b[1] - a[1];
        let tz = b[2] - a[2];
        const q0 = sec.pts[(i + m - 1) % m];
        const q1 = sec.pts[(i + 1) % m];
        let sx = q1[0] - q0[0];
        let sy = q1[1] - q0[1];
        let nx = sy * tz;
        let ny = -sx * tz;
        let nz = sx * ty - sy * tx;
        const l = Math.hypot(nx, ny, nz) || 1;
        nx /= l;
        ny /= l;
        nz /= l;
        const c = colorFn(s, i, p[0], p[1]);
        this.vert(p[0], p[1], p[2], nx, ny, nz, c[0], c[1], c[2], c[3] ?? 0);
      }
    }
    for (let s = 0; s < sections.length - 1; s++) {
      for (let i = 0; i < m; i++) {
        const j = (i + 1) % m;
        const a = base + s * m + i;
        const b = base + s * m + j;
        const c = base + (s + 1) * m + j;
        const d = base + (s + 1) * m + i;
        this.quad(a, b, c, d);
      }
    }
    const cap = (s, flip) => {
      const sec = sections[s];
      const c = colorFn(s, -1, 0, sec.pts[0][1]);
      const centre = this.vert(sec.pts[0][0], sec.pts[0][1], sec.pts[0][2], 0, 0, flip ? -1 : 1, c[0], c[1], c[2], c[3] ?? 0);
      const first = this.n;
      for (let i = 0; i < m; i++) {
        const p = sec.pts[i];
        this.vert(p[0], p[1], p[2], 0, 0, flip ? -1 : 1, c[0], c[1], c[2], c[3] ?? 0);
      }
      for (let i = 0; i < m; i++) {
        const j = (i + 1) % m;
        if (flip) this.tri(centre, first + j, first + i);
        else this.tri(centre, first + i, first + j);
      }
    };
    if (capStart) cap(0, true);
    if (capEnd) cap(sections.length - 1, false);
  }
  /** Append another builder, optionally transformed by a mat4. */
  append(other, mat = null) {
    const base = this.n;
    const p = [0, 0, 0];
    for (let i = 0; i < other.n; i++) {
      p[0] = other.pos[i * 3];
      p[1] = other.pos[i * 3 + 1];
      p[2] = other.pos[i * 3 + 2];
      let nx = other.nrm[i * 3];
      let ny = other.nrm[i * 3 + 1];
      let nz = other.nrm[i * 3 + 2];
      if (mat) {
        const x = p[0];
        const y = p[1];
        const z = p[2];
        p[0] = mat[0] * x + mat[4] * y + mat[8] * z + mat[12];
        p[1] = mat[1] * x + mat[5] * y + mat[9] * z + mat[13];
        p[2] = mat[2] * x + mat[6] * y + mat[10] * z + mat[14];
        const ax = nx;
        const ay = ny;
        const az = nz;
        nx = mat[0] * ax + mat[4] * ay + mat[8] * az;
        ny = mat[1] * ax + mat[5] * ay + mat[9] * az;
        nz = mat[2] * ax + mat[6] * ay + mat[10] * az;
      }
      this.pos.push(p[0], p[1], p[2]);
      this.nrm.push(nx, ny, nz);
      this.col.push(other.col[i * 4], other.col[i * 4 + 1], other.col[i * 4 + 2], other.col[i * 4 + 3]);
      this.uv.push(other.uv[i * 2], other.uv[i * 2 + 1]);
    }
    for (let i = 0; i < other.idx.length; i++) this.idx.push(other.idx[i] + base);
    this.n += other.n;
  }
  bounds() {
    const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < this.pos.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        if (this.pos[i + k] < b[k]) b[k] = this.pos[i + k];
        if (this.pos[i + k] > b[k + 3]) b[k + 3] = this.pos[i + k];
      }
    }
    return b;
  }
  toData() {
    const n = this.n;
    const normal = new Int8Array(n * 4);
    for (let i = 0; i < n; i++) {
      normal[i * 4] = Math.max(-127, Math.min(127, Math.round(this.nrm[i * 3] * 127)));
      normal[i * 4 + 1] = Math.max(-127, Math.min(127, Math.round(this.nrm[i * 3 + 1] * 127)));
      normal[i * 4 + 2] = Math.max(-127, Math.min(127, Math.round(this.nrm[i * 3 + 2] * 127)));
    }
    return {
      pos: new Float32Array(this.pos),
      normal,
      color: new Uint8Array(this.col),
      uv: new Float32Array(this.uv),
      index: n > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx),
    };
  }
}
