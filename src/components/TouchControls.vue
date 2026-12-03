<script setup>
import { ref, onBeforeUnmount } from 'vue';
import { useGame } from '../composables/useGame.js';

const game = useGame();
const thr = ref(0);
const brk = ref(0);
const sand = ref(false);
const horn = ref(false);
const active = ref(null);

function bind(kind) {
  return {
    onPointerdown: (e) => {
      active.value = { kind, id: e.pointerId };
      e.currentTarget.setPointerCapture?.(e.pointerId);
      move(e);
    },
    onPointermove: (e) => {
      if (active.value?.kind === kind && active.value.id === e.pointerId) move(e);
    },
    onPointerup: (e) => {
      if (active.value?.id === e.pointerId) active.value = null;
    },
    onPointercancel: () => {
      active.value = null;
    },
  };
}
function move(e) {
  const r = e.currentTarget.getBoundingClientRect();
  const v = Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height));
  if (active.value.kind === 'throttle') {
    thr.value = v;
    game.setTouch({ throttle: v });
  } else {
    brk.value = v;
    game.setTouch({ brake: v });
  }
}
function toggleSand() {
  sand.value = !sand.value;
  game.setTouch({ sand: sand.value });
}
function setHorn(on) {
  horn.value = on;
  game.setTouch({ horn: on });
}
function emergency() {
  window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }));
  window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space' }));
}
function press(code) {
  window.dispatchEvent(new KeyboardEvent('keydown', { code }));
  window.dispatchEvent(new KeyboardEvent('keyup', { code }));
}
onBeforeUnmount(() => game.setTouch({ throttle: null, brake: null, sand: false, horn: false }));
</script>

<template>
  <div class="touch">
    <div class="pad left" v-bind="bind('throttle')"><i :style="{ height: `${thr * 100}%` }" /><span>Power</span></div>
    <div class="pad right brake" v-bind="bind('brake')"><i :style="{ height: `${brk * 100}%` }" /><span>Brake</span></div>
    <div class="pads">
      <button class="btn" :class="{ active: horn }" @pointerdown="setHorn(true)" @pointerup="setHorn(false)" @pointerleave="setHorn(false)">Horn</button>
      <button class="btn" :class="{ active: sand }" @click="toggleSand">Sand</button>
      <button class="btn danger" @click="emergency">Stop</button>
      <button class="btn" @click="press('KeyQ')">Switch</button>
      <button class="btn" @click="press('KeyT')">Doors</button>
      <button class="btn" @click="press('KeyC')">Cam</button>
    </div>
  </div>
</template>
