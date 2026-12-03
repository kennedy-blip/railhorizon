<script setup>
import { onMounted, onBeforeUnmount, ref } from 'vue';
import { useGame } from '../composables/useGame.js';

const game = useGame();
const canvas = ref(null);
let ro = null;
let drag = null;

function onDown(e) {
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
  canvas.value.setPointerCapture?.(e.pointerId);
}
function onMove(e) {
  if (!drag || e.pointerId !== drag.id) return;
  game.look(e.clientX - drag.x, e.clientY - drag.y);
  drag.x = e.clientX;
  drag.y = e.clientY;
}
function onUp(e) {
  if (drag && e.pointerId === drag.id) drag = null;
}
function onWheel(e) {
  game.zoom(e.deltaY);
}
function onResize() {
  game.resize();
}
function onLost() {
  game.state.error = 'The graphics context was lost. Reload the page to continue.';
}

onMounted(() => {
  game.boot(canvas.value);
  game.resize();
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => game.resize());
    ro.observe(canvas.value);
  }
  window.addEventListener('resize', onResize);
});
onBeforeUnmount(() => {
  ro?.disconnect();
  window.removeEventListener('resize', onResize);
});
</script>

<template>
  <canvas
    ref="canvas"
    class="game-canvas"
    tabindex="-1"
    @pointerdown="onDown"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onUp"
    @wheel.passive="onWheel"
    @webglcontextlost.prevent="onLost"
    @contextmenu.prevent
  />
</template>
