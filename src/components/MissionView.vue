<script setup>
import { computed, ref } from 'vue';
import { useGame } from '../composables/useGame.js';
import { useVault } from '../composables/useVault.js';
import Icon, { emojiIcon } from './Icon.vue';

const game = useGame();
const { vault } = useVault();
const selected = ref(game.MISSIONS[0].id);
const m = computed(() => game.MISSIONS.find((x) => x.id === selected.value));
const rec = computed(() => vault.missions[selected.value]);
const stars = [1, 2, 3, 4];
const time = (t) => (t == null ? '—' : `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}`);
</script>

<template>
  <div class="overlay">
    <div class="sheet">
      <header>
        <div class="title"><Icon name="target" /> Dispatch missions</div>
        <button class="btn small" @click="game.closeOverlay()">Close</button>
      </header>
      <div class="body scroll">
        <div class="split">
          <div class="list scroll">
            <button v-for="x in game.MISSIONS" :key="x.id" class="card" :class="{ on: x.id === selected }" @click="selected = x.id">
              <b><Icon :name="emojiIcon(x.icon)" /> {{ x.title }}</b>
              <small><span class="stars"><Icon v-for="n in stars" :key="n" name="star" :class="{ off: n > x.difficulty }" /></span> {{ game.TRAINS[x.train].name }}</small>
              <small v-if="vault.missions[x.id]?.done" style="color: var(--green)"><Icon name="check" /> best {{ time(vault.missions[x.id].best) }}</small>
            </button>
          </div>
          <div class="stack">
            <div>
              <div class="eyebrow">{{ m.role }} · <span class="stars"><Icon v-for="n in stars" :key="n" name="star" :class="{ off: n > m.difficulty }" /></span></div>
              <h2 style="font-size: 1.5rem; margin-top: 2px"><Icon :name="emojiIcon(m.icon)" /> {{ m.title }}</h2>
            </div>
            <p>{{ m.brief }}</p>
            <ul style="margin: 0; padding-left: 1.2em">
              <li v-for="g in m.goals" :key="g">{{ g }}</li>
            </ul>
            <div class="stats">
              <div class="stat"><small>Train</small><b>{{ game.TRAINS[m.train].name }}</b></div>
              <div class="stat"><small>Weather</small><b>{{ game.WEATHER_PRESETS[m.weather].label }}</b></div>
              <div class="stat"><small>Time limit</small><b>{{ time(m.timeLimit) }}</b></div>
              <div class="stat"><small>Reward</small><b>{{ m.reward.toLocaleString('en-US') }} ¤</b></div>
            </div>
            <div class="row wrap">
              <span v-if="rec?.done" class="badge ok">Completed {{ rec.done }}×</span>
              <span v-if="rec?.best != null" class="badge">Best {{ time(rec.best) }}</span>
              <span v-if="rec?.failed" class="badge bad">{{ rec.failed }} failed attempt(s)</span>
            </div>
            <div class="row">
              <button class="btn primary grow" @click="game.startMission(m.id)">Start mission</button>
            </div>
            <p class="dim" style="font-size: 0.82rem">
              The mission ends as soon as a goal is broken (time, comfort, speed, coupler force or a SPAD). The autopilot is disabled in missions.
            </p>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
