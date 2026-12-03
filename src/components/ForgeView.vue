<script setup>
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { useGame } from '../composables/useGame.js';
import { useVault } from '../composables/useVault.js';
import { qrToSvg } from '../engines/routeBuilderReplayEngine.js';
import { defaultConsist } from '../engines/railRollingStock.js';
import Icon from './Icon.vue';

const game = useGame();
const { saveRoute } = useVault();
const pairs = computed(() => game.network?.forgePairs ?? []);
const pairId = ref(pairs.value[0]?.id ?? 'harbor');
const name = ref('');
const viaduct = ref(true);
const halt = ref(true);
const trainKind = ref('alpen');
const waypoints = ref([]);
const preview = ref(null);
const error = ref('');
const code = ref('');
const qr = ref('');
const copied = ref(false);
const saved = ref(false);
const canvas = ref(null);
const mapEl = ref(null);
let base = null;
let view = null;
let ro = null;
let drag = null;
let raf = 0;

const pair = computed(() => pairs.value.find((p) => p.id === pairId.value) ?? pairs.value[0]);
const spec = computed(() => ({
  name: name.value.trim() || `${pair.value?.label.split(' — ')[0] ?? 'Forge'} Loop`,
  pair: pairId.value,
  side: pair.value?.side ?? 1,
  waypoints: waypoints.value.map((w) => ({ x: Math.round(w.x), z: Math.round(w.z) })),
  viaduct: viaduct.value,
  tunnel: false,
  station: halt.value,
  trainKind: trainKind.value,
  consist: defaultConsist(trainKind.value),
}));
const stats = computed(() => {
  const p = preview.value;
  if (!p) return null;
  return [
    ['Length', `${(p.length / 1000).toFixed(2)} km`],
    ['Max grade', `${p.maxGrade.toFixed(1)} %`],
    ['Min radius', `${Math.round(p.minRadius)} m`],
    ['Line speed', `${Math.round(p.minLimit)} km/h`],
    ['Viaduct', `${Math.round(p.viaduct)} m`],
    ['Tunnel', `${Math.round(p.tunnel)} m`],
  ];
});

// ── geometry of the junction pair ──
function chord() {
  const n0 = game.network.nodes[pair.value.start].pos;
  const n1 = game.network.nodes[pair.value.end].pos;
  const cx = n1[0] - n0[0];
  const cz = n1[2] - n0[2];
  const cl = Math.hypot(cx, cz) || 1;
  return { n0, n1, cx, cz, cl, nx: (cz / cl) * pair.value.side, nz: (-cx / cl) * pair.value.side };
}
function clampPoint(x, z) {
  const c = chord();
  const along = (x - c.n0[0]) * (c.cx / c.cl) + (z - c.n0[2]) * (c.cz / c.cl);
  const lat = (x - c.n0[0]) * c.nx + (z - c.n0[2]) * c.nz;
  const a = Math.min(c.cl - 150, Math.max(150, along));
  const l = Math.min(2600, Math.max(60, lat));
  return { x: c.n0[0] + (c.cx / c.cl) * a + c.nx * l, z: c.n0[2] + (c.cz / c.cl) * a + c.nz * l };
}
function autoRoute() {
  const c = chord();
  const lat = Math.min(1500, Math.max(500, c.cl * 0.3));
  waypoints.value = [0.3, 0.7].map((u) => clampPoint(c.n0[0] + c.cx * u + c.nx * lat * (u < 0.5 ? 0.8 : 1), c.n0[2] + c.cz * u + c.nz * lat * (u < 0.5 ? 0.8 : 1)));
}

// ── map ──
function toScreen(x, z, out = [0, 0]) {
  const c = canvas.value;
  out[0] = ((x - view.cx) / view.span) * c.width + c.width / 2;
  out[1] = ((z - view.cz) / view.span) * c.height + c.height / 2;
  return out;
}
function toWorld(px, py) {
  const c = canvas.value;
  return [(px / c.width - 0.5) * view.span + view.cx, (py / c.height - 0.5) * view.span + view.cz];
}
function buildBase() {
  const c = canvas.value;
  if (!c || !c.width) return;
  const ch = chord();
  view = { cx: (ch.n0[0] + ch.n1[0]) / 2 + ch.nx * 1250, cz: (ch.n0[2] + ch.n1[2]) / 2 + ch.nz * 1250, span: Math.max(ch.cl * 1.25, 5200) };
  const W = 150;
  const H = Math.max(60, Math.round((W * c.height) / c.width));
  base = document.createElement('canvas');
  base.width = W;
  base.height = H;
  const g = base.getContext('2d');
  const img = g.createImageData(W, H);
  const t = game.terrain;
  const surf = {};
  const nrm = {};
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const [x, z] = toWorld(((i + 0.5) / W) * c.width, ((j + 0.5) / H) * c.height);
      const h = t.height(x, z);
      const o = (j * W + i) * 4;
      if (h < 0.4) {
        img.data[o] = 28;
        img.data[o + 1] = 74;
        img.data[o + 2] = 110;
      } else {
        t.normal(x, z, nrm, 50);
        t.surface(x, z, h, nrm.y, surf);
        const shade = 0.72 + 0.28 * Math.min(1, Math.max(0, nrm.y));
        img.data[o] = Math.min(255, surf.r * 255 * shade * 1.15);
        img.data[o + 1] = Math.min(255, surf.g * 255 * shade * 1.15);
        img.data[o + 2] = Math.min(255, surf.b * 255 * shade * 1.15);
      }
      img.data[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  draw();
}
function draw() {
  const c = canvas.value;
  if (!c || !view) return;
  const g = c.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.imageSmoothingEnabled = true;
  if (base) g.drawImage(base, 0, 0, c.width, c.height);
  else {
    g.fillStyle = '#0a0f18';
    g.fillRect(0, 0, c.width, c.height);
  }
  const dpr = c.width / (c.clientWidth || 1);
  const p = [0, 0];
  g.lineJoin = 'round';
  g.lineCap = 'round';
  for (const e of game.network.edgeList) {
    g.beginPath();
    for (let i = 0; i < e.n; i += 3) {
      toScreen(e.x[i], e.z[i], p);
      if (i) g.lineTo(p[0], p[1]);
      else g.moveTo(p[0], p[1]);
    }
    g.lineWidth = (e.kind === 'main' ? 3 : 1.6) * dpr;
    g.strokeStyle = e.kind === 'main' ? 'rgba(241,245,249,0.95)' : 'rgba(148,163,184,0.85)';
    g.stroke();
  }
  // junction chord + junction dots
  const ch = chord();
  const a = toScreen(ch.n0[0], ch.n0[2], [0, 0]);
  const b = toScreen(ch.n1[0], ch.n1[2], [0, 0]);
  g.setLineDash([6 * dpr, 6 * dpr]);
  g.lineWidth = 1.2 * dpr;
  g.strokeStyle = 'rgba(255,180,84,0.7)';
  g.beginPath();
  g.moveTo(a[0], a[1]);
  g.lineTo(b[0], b[1]);
  g.stroke();
  g.setLineDash([]);
  for (const q of [a, b]) {
    g.fillStyle = '#ffb454';
    g.beginPath();
    g.arc(q[0], q[1], 6 * dpr, 0, Math.PI * 2);
    g.fill();
  }
  g.font = `600 ${11 * dpr}px system-ui, sans-serif`;
  g.textBaseline = 'middle';
  for (const st of game.network.stations) {
    const e = game.network.edges[st.edge];
    let i = 0;
    while (i < e.n - 1 && e.cum[i] < st.s) i++;
    toScreen(e.x[i], e.z[i], p);
    g.fillStyle = 'rgba(255,255,255,0.9)';
    g.fillText(st.name, p[0] + 8 * dpr, p[1] - 10 * dpr);
  }
  // preview
  const pv = preview.value?.edge;
  if (pv) {
    g.beginPath();
    for (let i = 0; i < pv.n; i += 2) {
      toScreen(pv.x[i], pv.z[i], p);
      if (i) g.lineTo(p[0], p[1]);
      else g.moveTo(p[0], p[1]);
    }
    g.lineWidth = 4 * dpr;
    g.strokeStyle = '#22b8ff';
    g.stroke();
  }
  waypoints.value.forEach((w, i) => {
    toScreen(w.x, w.z, p);
    g.fillStyle = '#0b0f17';
    g.strokeStyle = '#22b8ff';
    g.lineWidth = 2.5 * dpr;
    g.beginPath();
    g.arc(p[0], p[1], 9 * dpr, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.fillStyle = '#e8eef8';
    g.textAlign = 'center';
    g.fillText(String(i + 1), p[0], p[1] + 0.5 * dpr);
    g.textAlign = 'start';
  });
}
function resize() {
  const el = mapEl.value;
  const c = canvas.value;
  if (!el || !c) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(50, Math.round(el.clientWidth * dpr));
  const h = Math.max(50, Math.round(el.clientHeight * dpr));
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
    buildBase();
  }
}
function schedule() {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(() => {
    if (!waypoints.value.length) {
      preview.value = null;
      error.value = 'Add at least one waypoint to shape the line.';
      draw();
      return;
    }
    try {
      preview.value = game.forgePreview(spec.value);
      error.value = '';
    } catch (e) {
      preview.value = null;
      error.value = String(e?.message || e);
    }
    draw();
  });
}

function local(e) {
  const r = canvas.value.getBoundingClientRect();
  const c = canvas.value;
  return [((e.clientX - r.left) / r.width) * c.width, ((e.clientY - r.top) / r.height) * c.height];
}
function hit(px, py) {
  const p = [0, 0];
  for (let i = waypoints.value.length - 1; i >= 0; i--) {
    toScreen(waypoints.value[i].x, waypoints.value[i].z, p);
    if (Math.hypot(p[0] - px, p[1] - py) < 18 * (canvas.value.width / canvas.value.clientWidth)) return i;
  }
  return -1;
}
function onDown(e) {
  if (e.button === 2) return;
  const [px, py] = local(e);
  let i = hit(px, py);
  if (i < 0) {
    if (waypoints.value.length >= 6) return;
    const [x, z] = toWorld(px, py);
    waypoints.value.push(clampPoint(x, z));
    i = waypoints.value.length - 1;
  }
  drag = { i, id: e.pointerId };
  canvas.value.setPointerCapture?.(e.pointerId);
  schedule();
}
function onMove(e) {
  if (!drag || e.pointerId !== drag.id) return;
  const [px, py] = local(e);
  const [x, z] = toWorld(px, py);
  waypoints.value[drag.i] = clampPoint(x, z);
  schedule();
}
function onUp(e) {
  if (drag && e.pointerId === drag.id) drag = null;
}
function removeAt(e) {
  const [px, py] = local(e);
  const i = hit(px, py);
  if (i >= 0) {
    waypoints.value.splice(i, 1);
    schedule();
  }
}

function setPair(id) {
  pairId.value = id;
  name.value = `${pairs.value.find((p) => p.id === id)?.label.split(' — ')[0] ?? 'Forge'} Loop`;
  autoRoute();
  buildBase();
  schedule();
}
function loadDraft(d) {
  if (!d || !pairs.value.some((p) => p.id === d.pair)) return false;
  pairId.value = d.pair;
  name.value = d.name ?? '';
  viaduct.value = d.viaduct !== false;
  halt.value = !!d.station;
  trainKind.value = game.TRAINS[d.trainKind] ? d.trainKind : 'alpen';
  waypoints.value = (d.waypoints ?? []).slice(0, 6).map((w) => ({ x: w.x, z: w.z }));
  buildBase();
  schedule();
  refreshCode();
  return true;
}
function refreshCode() {
  try {
    code.value = game.encodeRoute(spec.value);
    qr.value = qrToSvg(code.value).svg;
  } catch (e) {
    code.value = '';
    qr.value = '';
    error.value = String(e?.message || e);
  }
}
async function copy() {
  refreshCode();
  try {
    await navigator.clipboard.writeText(code.value);
    copied.value = true;
    setTimeout(() => (copied.value = false), 1800);
  } catch {
    copied.value = false;
  }
}
function save() {
  refreshCode();
  if (!code.value) return;
  saveRoute(spec.value, code.value, { pair: pairId.value, length: preview.value?.length ?? 0 });
  saved.value = true;
  setTimeout(() => (saved.value = false), 1800);
}
function drive() {
  try {
    game.startForge(spec.value);
  } catch (e) {
    error.value = String(e?.message || e);
  }
}

onMounted(() => {
  resize();
  ro = new ResizeObserver(resize);
  ro.observe(mapEl.value);
  if (!loadDraft(game.state.forgeDraft)) setPair(pairId.value);
  game.state.forgeDraft = null;
  refreshCode();
});
onBeforeUnmount(() => {
  ro?.disconnect();
  cancelAnimationFrame(raf);
});
watch([name, viaduct, halt, trainKind], () => {
  schedule();
  refreshCode();
});
</script>

<template>
  <div class="overlay">
    <div class="sheet">
      <header>
        <div class="title"><Icon name="branch" /> Rail-Forge — build a custom line</div>
        <button class="btn small" @click="game.closeOverlay()">Close</button>
      </header>
      <div class="body scroll">
        <div class="forge">
          <div ref="mapEl" class="map">
            <canvas
              ref="canvas"
              @pointerdown="onDown"
              @pointermove="onMove"
              @pointerup="onUp"
              @pointercancel="onUp"
              @dblclick="removeAt"
              @contextmenu.prevent="removeAt"
            />
            <div class="hint">Click to add a waypoint (max 6) · drag to move · double-click to remove</div>
          </div>
          <div class="stack scroll">
            <div class="field">
              <label>Junction pair</label>
              <div class="row wrap">
                <button v-for="p in pairs" :key="p.id" class="chip" :class="{ on: p.id === pairId }" @click="setPair(p.id)">{{ p.label }}</button>
              </div>
            </div>
            <div class="field">
              <label>Route name</label>
              <input v-model="name" class="input" maxlength="24" />
            </div>
            <div class="row wrap">
              <label class="row"><input v-model="viaduct" type="checkbox" /> Viaduct (7.5 m clearance)</label>
              <label class="row"><input v-model="halt" type="checkbox" /> Mid-route halt</label>
            </div>
            <div class="field">
              <label>Train for the first run</label>
              <div class="row wrap">
                <button v-for="t in Object.values(game.TRAINS)" :key="t.id" class="chip" :class="{ on: trainKind === t.id }" @click="trainKind = t.id">{{ t.name }}</button>
              </div>
            </div>
            <div class="row wrap">
              <button class="btn small" @click="autoRoute()">Auto layout</button>
              <button class="btn small" @click="waypoints = []">Clear</button>
              <span class="dim" style="font-size: 0.8rem">{{ waypoints.length }}/6 waypoints</span>
            </div>
            <div v-if="stats" class="stats">
              <div v-for="[k, v] in stats" :key="k" class="stat"><small>{{ k }}</small><b>{{ v }}</b></div>
            </div>
            <div v-if="preview && preview.maxGrade > 4.5" class="badge warn">
              <Icon name="warning" /> {{ preview.maxGrade.toFixed(1) }} % is too steep for freight — use a lighter train or a flatter layout
            </div>
            <div v-if="preview && preview.minRadius < 220" class="badge warn"><Icon name="warning" /> tight {{ Math.round(preview.minRadius) }} m curve — keep the speed down</div>
            <div v-if="error" class="badge bad">{{ error }}</div>
            <div class="row wrap">
              <button class="btn primary grow" :disabled="!!error" @click="drive()">Drive this route</button>
              <button class="btn" @click="save()"><template v-if="saved"><Icon name="check" /> Saved</template><template v-else>Save</template></button>
            </div>
            <div class="field">
              <label>Share code</label>
              <div class="row">
                <code class="grow">{{ code }}</code>
                <button class="btn small" @click="copy()">{{ copied ? 'Copied' : 'Copy' }}</button>
              </div>
              <div class="row" style="margin-top: 8px">
                <div v-if="qr" class="qr" v-html="qr" />
                <p class="dim" style="font-size: 0.8rem">
                  The code carries the name, junction pair, waypoints (quantised to 10 m), options and consist. Anyone can paste it into the Vault to drive the same line.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
