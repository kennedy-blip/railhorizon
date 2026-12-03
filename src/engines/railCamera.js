/**
 * railCamera.js
 * RAIL-HORIZON: TRANSCONTINENTAL — Pure ES2024 (no TypeScript)
 *
 * Camera rig: chase, cab, lineside, aerial and cinema views that follow the player's
 * train. Produces an eye / target pair for the renderer and the HUD's camera label.
 */
import { edgeFrame } from './routeBuilderReplayEngine.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export const CAMERA_MODES = [
  { id: 'chase', label: 'Chase', hint: 'Over the roof' },
  { id: 'cab', label: 'Cab', hint: 'Driver’s eye' },
  { id: 'walk', label: 'Walk', hint: 'Aisle & platform (WASD)' },
  { id: 'lineside', label: 'Lineside', hint: 'Trackside pan' },
  { id: 'aerial', label: 'Aerial', hint: 'Helicopter' },
  { id: 'cinema', label: 'Cinema', hint: 'Slow orbit' },
];

/** Driver's eye in vehicle-local metres: x = left, y = above rail, z = forward of the centre. */
const CAB = {
  bulletCab: { x: 0, y: 2.6, z: 5.9, clip: true },
  locoDiesel: { x: 0.55, y: 3.4, z: 7.3, clip: true },
  locoElectric: { x: 0, y: 3.2, z: 7.6, clip: true },
  steam: { x: 1.16, y: 3.2, z: -4.6, clip: false },
};

const B = {};
const B2 = {};
const FR = {};
const Q = {};

/** Orthonormal basis of vehicle `i` from the simulation pose (x y z, forward xyz, roll). */
export function vehicleBasis(pose, i, out = {}) {
  const o = i * 7;
  const fx = pose[o + 3];
  const fy = pose[o + 4];
  const fz = pose[o + 5];
  let ux = -fx * fy;
  let uy = 1 - fy * fy;
  let uz = -fz * fy;
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul;
  uy /= ul;
  uz /= ul;
  const rx = fy * uz - fz * uy;
  const ry = fz * ux - fx * uz;
  const rz = fx * uy - fy * ux;
  const c = Math.cos(pose[o + 6]);
  const s = Math.sin(pose[o + 6]);
  out.px = pose[o];
  out.py = pose[o + 1];
  out.pz = pose[o + 2];
  out.fx = fx;
  out.fy = fy;
  out.fz = fz;
  out.ux = ux * c - rx * s;
  out.uy = uy * c - ry * s;
  out.uz = uz * c - rz * s;
  out.lx = -(rx * c + ux * s);
  out.ly = -(ry * c + uy * s);
  out.lz = -(rz * c + uz * s);
  return out;
}

/** Track frame `dist` metres ahead of the head, following the live switch positions. */
function frameAhead(network, path, dist, out) {
  let e = path.edges[path.i];
  let s = path.s + dist;
  for (let guard = 0; guard < 40; guard++) {
    if (s <= e.length) return edgeFrame(e, Math.max(0, s), out);
    s -= e.length;
    e = network.nodes[e.to].outs[network.nodes[e.to].switchOut];
  }
  return edgeFrame(e, e.length, out);
}

export class CameraRig {
  constructor(terrain) {
    this.terrain = terrain;
    this.mode = 'chase';
    this.yaw = 0;
    this.pitch = 0.3;
    this.dist = 24;
    this.tYaw = 0;
    this.tPitch = 0.3;
    this.tDist = 24;
    this.eye = [0, 60, 0];
    this.target = [0, 60, 10];
    this.up = [0, 1, 0];
    this.fov = 58;
    this.near = 1.5;
    this.far = 16000;
    this.indoor = 0;
    this.clip = Infinity;
    this.side = 1;
    this.line = null;
    // walking camera state
    this.walkPos = 0;   // metres along the train from the head (0 = cab, increasing backward)
    this.walkSide = 0;  // -1 left aisle seat, 0 centre aisle, +1 right
    this.walkYaw = 0;
    this.walkPitch = 0;
    this.walkInside = true;
    this.ticketCooldown = 0;
    this.walkTarget = null; // {x,y,z} when stepping off onto a platform
  }

  get label() {
    return CAMERA_MODES.find((m) => m.id === this.mode)?.label ?? this.mode;
  }

  setMode(id) {
    if (!CAMERA_MODES.some((m) => m.id === id)) return;
    this.mode = id;
    if (id === 'chase') {
      this.tYaw = 0;
      this.tPitch = 0.3;
      this.tDist = 24;
    } else if (id === 'cab') {
      this.tYaw = 0;
      this.tPitch = 0;
    } else if (id === 'walk') {
      this.walkInside = true;
      this.walkPos = 0;
      this.walkSide = 0;
      this.walkYaw = 0;
      this.walkPitch = 0;
    } else if (id === 'aerial') {
      this.tYaw = 0.55;
      this.tPitch = 0.72;
      this.tDist = 120;
    } else if (id === 'cinema') {
      this.tPitch = 0.15;
      this.tDist = 62;
    } else if (id === 'lineside') {
      this.line = null;
    }
  }

  next() {
    const i = CAMERA_MODES.findIndex((m) => m.id === this.mode);
    this.setMode(CAMERA_MODES[(i + 1) % CAMERA_MODES.length].id);
    return this.mode;
  }

  /** Mouse / touch look. */
  look(dx, dy) {
    if (this.mode === 'cab') {
      this.tYaw = clamp(this.tYaw + dx * 0.0035, -1.45, 1.45);
      this.tPitch = clamp(this.tPitch - dy * 0.0035, -0.45, 0.55);
    } else if (this.mode === 'walk') {
      this.walkYaw = clamp(this.walkYaw + dx * 0.003, -3.0, 3.0);
      this.walkPitch = clamp(this.walkPitch - dy * 0.003, -1.0, 1.0);
    } else if (this.mode === 'lineside') {
      this.tYaw = clamp(this.tYaw + dx * 0.0035, -0.9, 0.9);
    } else {
      this.tYaw += dx * 0.004;
      this.tPitch = clamp(this.tPitch + dy * 0.004, -0.08, 1.35);
    }
  }

  zoom(delta) {
    if (this.mode === 'cab' || this.mode === 'lineside') return;
    this.tDist = clamp(this.tDist * Math.exp(delta * 0.0012), 7, 420);
  }

  /** Forget smoothing and placements (after a respawn or a teleport). */
  snap() {
    this.yaw = this.tYaw;
    this.pitch = this.tPitch;
    this.dist = this.tDist;
    this.line = null;
  }

  update(dt, tr, network) {
    if (!tr) return;
    const k = 1 - Math.exp(-dt * 9);
    this.yaw += (this.tYaw - this.yaw) * k;
    this.pitch += (this.tPitch - this.pitch) * k;
    this.dist += (this.tDist - this.dist) * k;
    const b = vehicleBasis(tr.pose, 0, B);
    const speed = Math.abs(tr.phys.speed);
    const tunnel = !!tr.head.tunnel;
    const hl = Math.hypot(b.fx, b.fz) || 1;
    const nx = b.fx / hl;
    const nz = b.fz / hl;
    const lx = nz;
    const lz = -nx;
    let ex = b.px;
    let ey = b.py + 8;
    let ez = b.pz;
    let tx = b.px;
    let ty = b.py + 2;
    let tz = b.pz;
    let ux = 0;
    let uy = 1;
    let uz = 0;
    let fov = 58;
    let near = 1.5;
    let roof = false;
    this.clip = Infinity;
    const eye = this.eye;
    const target = this.target;
    const up = this.up;

    if (this.mode === 'cab') {
      const cab = CAB[tr.vehicles[0].shape] ?? CAB.locoElectric;
      ex = b.px + b.fx * cab.z + b.ux * cab.y + b.lx * cab.x;
      ey = b.py + b.fy * cab.z + b.uy * cab.y + b.ly * cab.x;
      ez = b.pz + b.fz * cab.z + b.uz * cab.y + b.lz * cab.x;
      const cy = Math.cos(this.yaw);
      const sy = Math.sin(this.yaw);
      const cp = Math.cos(this.pitch);
      const sp = Math.sin(this.pitch);
      const dx = b.fx * cy + b.lx * sy;
      const dy = b.fy * cy + b.ly * sy;
      const dz = b.fz * cy + b.lz * sy;
      tx = ex + (dx * cp + b.ux * sp) * 60;
      ty = ey + (dy * cp + b.uy * sp) * 60;
      tz = ez + (dz * cp + b.uz * sp) * 60;
      ux = b.ux;
      uy = b.uy;
      uz = b.uz;
      fov = 64 + Math.min(10, speed * 0.1);
      near = 0.3;
      this.clip = cab.clip ? cab.z - 0.25 : Infinity;
    } else if (this.mode === 'walk') {
      // walk inside the train aisle: position the camera along the train,
      // facing forward/backward through the cars
      const nCars = tr.vehicles.length;
      const totalLen = tr.consist.length;
      // clamp walkPos to the train length
      if (this.walkPos < 0) this.walkPos = 0;
      if (this.walkPos > totalLen) this.walkPos = totalLen;
      // interpolate the pose along the train: sample between vehicle centres
      // use the head basis plus the car length offset along the forward axis
      let lenSoFar = 0;
      let bx = b.px, by = b.py, bz = b.pz;
      let bfx = b.fx, bfy = b.fy, bfz = b.fz;
      let bux = b.ux, buy = b.uy, buz = b.uz;
      let blx = b.lx, bly = b.ly, blz = b.lz;
      for (let i = 0; i < nCars; i++) {
        const v = tr.vehicles[i];
        const half = v.length / 2;
        const carStart = lenSoFar;
        const carEnd = lenSoFar + v.length;
        if (this.walkPos >= carStart && this.walkPos <= carEnd) {
          const t = (this.walkPos - carStart) / v.length;
          const ob = vehicleBasis(tr.pose, i, B2);
          bx = ob.px; by = ob.py; bz = ob.pz;
          bfx = ob.fx; bfy = ob.fy; bfz = ob.fz;
          bux = ob.ux; buy = ob.uy; buz = ob.uz;
          blx = ob.lx; bly = ob.ly; blz = ob.lz;
          // offset from car centre toward walkPos
          const along = (t - 0.5) * v.length;
          bx += bfx * along; by += bfy * along; bz += bfz * along;
          // side offset (aisle seats)
          bx += blx * this.walkSide * 0.9; by += bly * this.walkSide * 0.9; bz += blz * this.walkSide * 0.9;
          break;
        }
        lenSoFar = carEnd;
      }
      // eye height ~1.6 m above rail
      const eyeY = by + 1.6;
      // facing direction: yaw rotates around up, pitch tilts
      const cy = Math.cos(this.walkYaw);
      const sy = Math.sin(this.walkYaw);
      const cp = Math.cos(this.walkPitch);
      const sp = Math.sin(this.walkPitch);
      const dx = bfx * cy + blx * sy;
      const dy = bfy * cy + bly * sy;
      const dz = bfz * cy + blz * sy;
      ex = bx; ey = eyeY; ez = bz;
      tx = bx + (dx * cp + bux * sp) * 40;
      ty = eyeY + (dy * cp + buy * sp) * 40;
      tz = bz + (dz * cp + buz * sp) * 40;
      ux = bux; uy = buy; uz = buz;
      fov = 62;
      near = 0.25;
      this.clip = Infinity;
      // walking is indoor (inside the coaches)
      this.indoor = this.walkInside ? 1 : 0;
    } else if (this.mode === 'lineside' && !tunnel) {
      let L = this.line;
      if (L) {
        const along = (b.px - L.ex) * nx + (b.pz - L.ez) * nz;
        const d = Math.hypot(b.px - L.x, b.pz - L.z);
        if (along < -60 || d > 560 || d < 4) L = null;
      }
      if (!L) {
        const f = frameAhead(network, tr.path, 240 + speed * 5, FR);
        const lat = 9.5 * this.side;
        this.side = -this.side;
        L = { x: f.x + f.rx * lat, y: f.y + 2.1, z: f.z + f.rz * lat, ex: f.x, ez: f.z };
        const q = this.terrain.trackQuery(L.x, L.z, Q);
        if (q.hit && q.tunnel) roof = true;
        else {
          const h = this.terrain.height(L.x, L.z);
          L.y = Math.max(L.y, h + 1.5);
        }
        this.line = L;
      }
      if (!roof) {
        ex = L.x;
        ey = L.y;
        ez = L.z;
        const d = Math.hypot(b.px - ex, b.py - ey, b.pz - ez);
        tx = b.px + b.ux * 1.6;
        ty = b.py + b.uy * 1.6;
        tz = b.pz + b.uz * 1.6;
        fov = clamp(62 - d * 0.07, 16, 62);
        near = 0.6;
      }
    }

    if (this.mode === 'chase' || roof) {
      const c = Math.cos(this.yaw);
      const s = Math.sin(this.yaw);
      const dx = nx * c + lx * s;
      const dz = nz * c + lz * s;
      const dist = this.dist * (1 + speed / 110);
      if (tunnel || roof) {
        ex = b.px - b.fx * 15 + b.ux * 5.3;
        ey = b.py - b.fy * 15 + b.uy * 5.3;
        ez = b.pz - b.fz * 15 + b.uz * 5.3;
        tx = b.px + b.fx * 40;
        ty = b.py + b.fy * 40 + 1.5;
        tz = b.pz + b.fz * 40;
        fov = 66;
        near = 0.5;
      } else {
        const fx = b.px + b.ux * 3;
        const fy = b.py + b.uy * 3;
        const fz = b.pz + b.uz * 3;
        const cp = Math.cos(this.pitch);
        ex = fx - dx * dist * cp;
        ey = fy + dist * Math.sin(this.pitch);
        ez = fz - dz * dist * cp;
        tx = fx + nx * 8;
        ty = fy - 0.4;
        tz = fz + nz * 8;
        fov = 58 + Math.min(8, speed * 0.08);
      }
    } else if (this.mode === 'aerial' || this.mode === 'cinema') {
      if (this.mode === 'cinema') this.tYaw += dt * 0.11;
      const m = vehicleBasis(tr.pose, tr.vehicles.length >> 1, B2);
      const c = Math.cos(this.yaw);
      const s = Math.sin(this.yaw);
      const dx = nx * c + lx * s;
      const dz = nz * c + lz * s;
      const dist = this.dist * (this.mode === 'aerial' ? 1 + speed / 70 : 1);
      const fx = m.px + m.ux * 2;
      const fy = m.py + m.uy * 2;
      const fz = m.pz + m.uz * 2;
      const cp = Math.cos(this.pitch);
      ex = fx - dx * dist * cp;
      ey = fy + dist * Math.sin(this.pitch);
      ez = fz - dz * dist * cp;
      tx = fx;
      ty = fy;
      tz = fz;
      fov = this.mode === 'aerial' ? 50 : 44;
    }

    // keep exterior cameras out of the ground and the sea
    if (this.mode !== 'cab' && !tunnel && !roof) {
      const h = this.terrain.height(ex, ez);
      if (ey < h + 1.3) ey = h + 1.3;
      if (ey < 1.2) ey = 1.2;
    }
    eye[0] = ex;
    eye[1] = ey;
    eye[2] = ez;
    target[0] = tx;
    target[1] = ty;
    target[2] = tz;
    up[0] = ux;
    up[1] = uy;
    up[2] = uz;
    this.fov = fov;
    this.near = near;
    const d = Math.hypot(ex - b.px, ey - b.py, ez - b.pz);
    this.indoor = tunnel && d < 70 ? 1 : 0;
  }
}
