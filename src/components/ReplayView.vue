<script setup>
import { useGame } from '../composables/useGame.js';
import Icon from './Icon.vue';

const game = useGame();
const rp = game.state.replay;
const fmt = (t) => {
  const s = Math.max(0, t);
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}.${Math.floor((s % 1) * 10)}`;
};
</script>

<template>
  <div class="panel replay-bar">
    <span class="badge">REPLAY</span>
    <span class="name" :title="rp.name">{{ rp.name }}</span>
    <button class="btn small" :title="rp.playing ? 'Pause' : 'Play'" @click="game.replayControl({ playing: !rp.playing })"><Icon :name="rp.playing ? 'pause' : 'play'" /></button>
    <input
      class="grow"
      type="range"
      min="0"
      :max="Math.max(0.1, rp.duration)"
      step="0.05"
      :value="rp.t"
      @input="game.replayControl({ t: Number($event.target.value) })"
    />
    <span class="num nowrap" style="font-size: 0.82rem">{{ fmt(rp.t) }} / {{ fmt(rp.duration) }}</span>
    <button v-for="r in [0.25, 0.5, 1, 2]" :key="r" class="btn small" :class="{ active: rp.rate === r }" @click="game.replayControl({ rate: r })">{{ r }}×</button>
    <button class="btn small" title="Next camera" @click="game.nextCamera()"><Icon name="camera" /></button>
    <button class="btn small danger" @click="game.leave()">Close</button>
  </div>
</template>
