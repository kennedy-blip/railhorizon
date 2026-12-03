<script setup>
import { onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { useGame } from '../composables/useGame.js';

const props = defineProps({
  size: { type: Number, default: 190 },
  follow: { type: Boolean, default: false },
});
const game = useGame();
const cv = ref(null);
let base = null;
let bounds = null;
let timer = 0;
const S = 480;

function toPx(x, z, out) {
  const span = Math.max(bounds.x1 - bounds.x0, bounds.z1 - bounds.z0);
  out[0] = ((x - (bounds.x0 + bounds.x1) / 2) / span) * S + S / 2;
  out[1] = ((z - (bounds.z0 + bounds.z1) / 2) / span) * S + S / 2;
  return out;
}

function build() {
  const net = game.network;
  if (!net) return;
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (const e of net.edgeList) {
    for (let i = 0; i < e.n; i += 8) {
      x0 = Math.min(x0, e.x[i]);
      x1 = Math.max(x1, e.x[i]);
      z0 = Math.min(z0, e.z[i]);
      z1 = Math.max(z1, e.z[i]);
    }
  }
  bounds = { x0: x0 - 500, x1: x1 + 500, z0: z0 - 500, z1: z1 + 500 };
  base = document.createElement('canvas');
  base.width = S;
  base.height = S;
  const g = base.getContext('2d');
  const p = [0, 0];
  g.lineCap = 'round';
  g.lineJoin = 'round';
  for (const pass of [0, 1]) {
    for (const e of net.edgeList) {
      const main = e.kind === 'main';
      if ((pass === 0) !== main) continue;
      g.beginPath();
      for (let i = 0; i < e.n; i += 3) {
        toPx(e.x[i], e.z[i], p);
        if (i) g.lineTo(p[0], p[1]);
        else g.moveTo(p[0], p[1]);
      }
      g.lineWidth = main ? 4.2 : 2.2;
      g.strokeStyle = main ? 'rgba(226,232,240,0.92)' : 'rgba(148,163,184,0.75)';
      g.stroke();
    }
  }
  g.font = '600 15px system-ui, sans-serif';
  g.textBaseline = 'middle';
  for (const st of net.stations) {
    const e = net.edges[st.edge];
    let i = 0;
    while (i < e.n - 1 && e.cum[i] < st.s) i++;
    toPx(e.x[i], e.z[i], p);
    g.fillStyle = '#ffb454';
    g.beginPath();
    g.arc(p[0], p[1], 5.5, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = 'rgba(255,255,255,0.86)';
    g.fillText(st.name, p[0] + 9, p[1]);
  }
}

function draw() {
  const c = cv.value;
  const sim = game.sim;
  if (!c || !sim || !base) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const px = Math.round(props.size * dpr);
  if (c.width !== px) {
    c.width = px;
    c.height = px;
  }
  const g = c.getContext('2d');
  const p = [0, 0];
  g.setTransform(px / S, 0, 0, px / S, 0, 0);
  g.clearRect(0, 0, S, S);
  g.drawImage(base, 0, 0);
  const pl = sim.player;
  if (pl?.stop && pl.stop.dist < 6000) {
    const e = sim.network.edges[pl.stop.edge];
    let i = 0;
    while (i < e.n - 1 && e.cum[i] < pl.stop.s) i++;
    toPx(e.x[i], e.z[i], p);
    g.strokeStyle = '#34d399';
    g.lineWidth = 3;
    g.beginPath();
    g.arc(p[0], p[1], 11, 0, Math.PI * 2);
    g.stroke();
  }
  for (const tr of sim.trains) {
    if (tr === pl) continue;
    toPx(tr.pose[0], tr.pose[2], p);
    g.fillStyle = 'rgba(148,163,184,0.95)';
    g.beginPath();
    g.arc(p[0], p[1], 5, 0, Math.PI * 2);
    g.fill();
  }
  if (pl) {
    toPx(pl.pose[0], pl.pose[2], p);
    const a = Math.atan2(pl.pose[5], pl.pose[3]);
    g.save();
    g.translate(p[0], p[1]);
    g.rotate(a);
    g.fillStyle = '#22b8ff';
    g.strokeStyle = '#06121d';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(13, 0);
    g.lineTo(-8, 8);
    g.lineTo(-4, 0);
    g.lineTo(-8, -8);
    g.closePath();
    g.fill();
    g.stroke();
    g.restore();
  }
}

onMounted(() => {
  build();
  draw();
  timer = setInterval(draw, 110);
});
onBeforeUnmount(() => clearInterval(timer));
watch(
  () => game.state.mode,
  () => {
    build();
    draw();
  },
);
</script>

<template>
  <canvas ref="cv" class="minimap" :style="{ width: `${size}px`, height: `${size}px` }" />
</template>
