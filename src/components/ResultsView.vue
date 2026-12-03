<script setup>
import { computed } from 'vue';
import { useGame } from '../composables/useGame.js';
import Icon, { emojiIcon } from './Icon.vue';

const game = useGame();
const r = computed(() => game.state.result);
const time = (t) => `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}`;
const money = (v) => `${Math.round(v ?? 0).toLocaleString('en-US')} ¤`;
</script>

<template>
  <div v-if="r" class="modal">
    <div class="panel box stack results">
      <div class="eyebrow"><Icon :name="emojiIcon(r.icon)" /> {{ r.title }}</div>
      <h2 :style="{ color: r.ok ? 'var(--green)' : 'var(--red)' }">{{ r.ok ? 'Mission complete' : 'Mission failed' }}</h2>
      <p v-if="r.reason" class="dim">{{ r.reason }}</p>
      <div class="stats">
        <div class="stat"><small>Time</small><b>{{ time(r.time) }} / {{ time(r.limit) }}</b></div>
        <div class="stat"><small>Comfort</small><b>{{ Math.round(r.comfort) }} %</b></div>
        <div class="stat"><small>Punctuality</small><b>{{ Math.round(r.punctuality) }} %</b></div>
        <div class="stat"><small>Reward</small><b>{{ money(r.reward) }}</b></div>
        <div class="stat"><small>Top speed</small><b>{{ Math.round(r.maxSpeed) }} km/h</b></div>
        <div class="stat"><small>Distance</small><b>{{ r.km.toFixed(2) }} km</b></div>
        <div class="stat"><small>Energy</small><b>{{ Math.round(r.energy) }} kWh</b></div>
        <div class="stat"><small>Regen</small><b>{{ Math.round(r.regen) }} kWh</b></div>
        <div class="stat"><small>SPAD / overspeed</small><b>{{ r.spad }} / {{ r.overspeed }}</b></div>
        <div class="stat"><small>Peak coupler</small><b>{{ Math.round(r.maxCoupler) }} kN</b></div>
      </div>
      <div class="row wrap">
        <span v-if="r.newBest" class="badge ok">New best time</span>
        <span v-else-if="r.best != null" class="badge">Best {{ time(r.best) }}</span>
        <span v-if="r.first" class="badge ok">First completion</span>
      </div>
      <div class="row wrap">
        <button class="btn primary grow" @click="game.restart()">Try again</button>
        <button class="btn grow" @click="game.saveReplay()">Save replay</button>
        <button class="btn grow" @click="game.leave()">Back to menu</button>
      </div>
    </div>
  </div>
</template>
