<script setup>
import { computed } from 'vue';
import { useGame } from '../composables/useGame.js';
import { useVault } from '../composables/useVault.js';
import { useSettings } from '../composables/useSettings.js';
import Icon, { emojiIcon } from './Icon.vue';
import { APK_URL, RELEASES_URL, VERSION, isAndroidApp } from '../version.js';

const game = useGame();
const { vault } = useVault();
const { settings } = useSettings();
const s = game.state;
const setup = s.setup;
const rule = computed(() => game.CONSIST_RULES[setup.trainId]);
const cars = computed(() => (game.TRAINS[setup.trainId]?.kind === 'emu' ? setup.consist.length : setup.consist.filter((v) => !game.LOCO_IDS.includes(v)).length));
const locos = computed(() => setup.consist.filter((v) => v === 'titan').length);
const summary = computed(() => game.consistSummary());
const stations = computed(() => game.stations());
const done = computed(() => game.MISSIONS.filter((m) => vault.missions[m.id]?.done).length);
const money = (v) => `${Math.round(v).toLocaleString('en-US')} ¤`;
const weatherList = computed(() => Object.values(game.WEATHER_PRESETS));
const inApp = isAndroidApp();
const customTime = computed({
  get: () => setup.time != null,
  set: (v) => {
    setup.time = v ? game.WEATHER_PRESETS[setup.weather].time : null;
  },
});
const timeLabel = computed(() => {
  const t = setup.time ?? game.WEATHER_PRESETS[setup.weather].time;
  return `${String(Math.floor(t)).padStart(2, '0')}:${String(Math.floor((t % 1) * 60)).padStart(2, '0')}`;
});
function go(name) {
  game.openOverlay(name);
}
function pickWeather(id) {
  setup.weather = id;
  setup.time = null;
}
</script>

<template>
  <div class="menu">
    <div class="brand">
      <div>
        <h1>RAIL-HORIZON <span>TRANSCONTINENTAL</span></h1>
        <p class="dim" style="margin-top: 8px">48 km of mainline, five stations, four trains — drive it, dispatch it, build on it.</p>
      </div>
      <div class="stats">
        <div class="stat"><small>Cash</small><b>{{ money(vault.profile.cash) }}</b></div>
        <div class="stat"><small>Distance</small><b>{{ vault.profile.km.toFixed(1) }} km</b></div>
        <div class="stat"><small>Career</small><b>L{{ vault.profile.level }}</b></div>
        <div class="stat"><small>Missions</small><b>{{ done }}/{{ game.MISSIONS.length }}</b></div>
      </div>
      <nav class="nav">
        <button class="btn primary" @click="game.startFreeRoam()"><Icon name="play" /> Start driving</button>
        <button class="btn" @click="go('missions')"><span class="ico"><Icon name="target" /></span> Dispatch missions</button>
        <button class="btn" @click="go('forge')"><span class="ico"><Icon name="branch" /></span> Rail-Forge route builder</button>
        <button class="btn" @click="go('vault')"><span class="ico"><Icon name="vault" /></span> Vault — routes, replays, records</button>
        <button class="btn" @click="go('settings')"><span class="ico"><Icon name="gear" /></span> Settings</button>
        <a v-if="!inApp" class="btn download" :href="APK_URL" download="rail-horizon.apk" rel="noopener">
          <span class="ico"><Icon name="download" /></span> Download Android app
          <small class="dim">v{{ VERSION }} · APK</small>
        </a>
        <a v-else class="btn ghost" :href="RELEASES_URL" rel="noopener"><span class="ico"><Icon name="phone" /></span> Android app v{{ VERSION }}</a>
      </nav>
      <p class="dim" style="font-size: 0.78rem; margin-top: auto">WebGL2 · {{ s.gl }} · v{{ VERSION }}</p>
    </div>

    <div class="setup">
      <div class="panel">
        <div class="row between" style="padding: 12px 16px; border-bottom: 1px solid var(--line)">
          <div class="title">Free-roam set-up</div>
          <span class="badge">{{ settings.quality }} quality</span>
        </div>
        <div class="body scroll stack">
          <div class="field">
            <label>Train</label>
            <div class="cards">
              <button v-for="t in Object.values(game.TRAINS)" :key="t.id" class="card" :class="{ on: setup.trainId === t.id }" @click="game.setTrain(t.id)">
                <b><span class="swatch" :style="{ background: t.color }" />{{ t.name }}</b>
                <small>{{ t.blurb }}</small>
              </button>
            </div>
          </div>

          <div class="field">
            <label>{{ rule.label }} — {{ cars }}</label>
            <input type="range" :min="rule.min" :max="rule.max" :value="cars" @input="game.setConsistCount($event.target.value)" />
            <div class="stats" style="margin-top: 6px">
              <div class="stat"><small>Length</small><b>{{ summary.length.toFixed(0) }} m</b></div>
              <div class="stat"><small>Mass</small><b>{{ summary.massT.toFixed(0) }} t</b></div>
              <div class="stat"><small>Power</small><b>{{ (summary.powerKw / 1000).toFixed(1) }} MW</b></div>
              <div class="stat"><small>Start effort</small><b>{{ summary.tractiveKn.toFixed(0) }} kN</b></div>
              <div class="stat"><small>{{ summary.seats ? 'Seats' : 'Cargo' }}</small><b>{{ summary.seats || `${summary.cargoT} t` }}</b></div>
            </div>
            <template v-if="setup.trainId === 'titan'">
              <div class="row wrap" style="margin-top: 8px">
                <span class="dim" style="font-size: 0.8rem">Locomotives</span>
                <button v-for="n in 3" :key="n" class="chip" :class="{ on: locos === n }" @click="game.setLocos(n)">{{ n }}× Titan</button>
              </div>
              <div class="row wrap" style="margin-top: 6px">
                <span class="dim" style="font-size: 0.8rem">Wagons</span>
                <button v-for="id in game.FREIGHT_CARS" :key="id" class="chip" :class="{ on: setup.consist.includes(id) }" @click="game.toggleFreightCar(id)">
                  {{ game.VEHICLES[id].name }}
                </button>
              </div>
            </template>
            <div v-for="p in summary.problems" :key="p" class="badge warn" style="margin-top: 6px">{{ p }}</div>
          </div>

          <div class="field">
            <label>Weather &amp; time of day</label>
            <div class="cards">
              <button v-for="w in weatherList" :key="w.id" class="card" :class="{ on: setup.weather === w.id }" @click="pickWeather(w.id)">
                <b><Icon :name="emojiIcon(w.icon)" /> {{ w.label }}</b>
                <small>{{ w.blurb }}</small>
              </button>
            </div>
            <div class="row" style="margin-top: 8px">
              <label class="row" style="font-size: 0.85rem"><input v-model="customTime" type="checkbox" /> custom time</label>
              <input v-if="customTime" v-model.number="setup.time" type="range" min="0" max="23.95" step="0.05" />
              <span class="num">{{ timeLabel }}</span>
            </div>
          </div>

          <div class="row wrap">
            <div class="field grow">
              <label>Start at</label>
              <select v-model="setup.station" class="input">
                <option v-for="st in stations" :key="st.id" :value="st.id">{{ st.name }}</option>
              </select>
            </div>
            <label class="row" style="align-self: flex-end; padding-bottom: 0.55em"><input v-model="setup.ai" type="checkbox" /> AI traffic</label>
            <button class="btn primary" style="align-self: flex-end" @click="game.startFreeRoam()">Drive</button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
