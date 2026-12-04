<script setup>
import { computed } from 'vue';
import { useGame } from '../composables/useGame.js';
import { useSettings } from '../composables/useSettings.js';
import MiniMap from './MiniMap.vue';
import TouchControls from './TouchControls.vue';
import Icon, { emojiIcon } from './Icon.vue';

const game = useGame();
const { settings } = useSettings();
const s = game.state;
const h = computed(() => s.hud);
const mph = computed(() => settings.units === 'mph');
const k = computed(() => (mph.value ? 0.621371 : 1));
const unit = computed(() => (mph.value ? 'mph' : 'km/h'));

const speed = computed(() => Math.round(Math.abs(h.value.speed ?? 0) * k.value));
const limit = computed(() => Math.round((h.value.limit ?? 0) * k.value));
const notch = computed(() => h.value.notch ?? 0);
const dynBrake = computed(() => Math.round((h.value.dynamicBrake ?? 0) * 100));
const indBrake = computed(() => Math.round((h.value.independentBrake ?? 0) * 100));
const dynKn = computed(() => Math.round(h.value.dynamicKn ?? 0));
const indKn = computed(() => Math.round(h.value.independentKn ?? 0));
const over = computed(() => (h.value.speed ?? 0) > (h.value.limit ?? 0) + 3);
const limitAhead = computed(() => {
  const a = h.value.limitAhead;
  return a && a.dist > 0 && a.limit < (h.value.limit ?? 0) ? { limit: Math.round(a.limit * k.value), dist: a.dist } : null;
});
const signalText = computed(() => {
  const sg = h.value.signal;
  if (!sg || !sg.id) return 'No signal ahead';
  return `${sg.aspect.toUpperCase()} · ${fmtDist(sg.dist)}`;
});
const stopText = computed(() => {
  const st = h.value.stop;
  if (!st) return null;
  return { name: st.name, dist: fmtDist(st.dist), due: h.value.due };
});
const dueText = computed(() => {
  const d = h.value.due;
  if (d == null) return '';
  return d >= 0 ? `due in ${fmtTime(d)}` : `${fmtTime(-d)} late`;
});

function fmtDist(m) {
  if (m == null || !Number.isFinite(m)) return '—';
  const a = Math.abs(m);
  if (a < 1000) return `${Math.round(a)} m`;
  return `${((a / 1000) * (mph.value ? 0.621371 : 1)).toFixed(1)} ${mph.value ? 'mi' : 'km'}`;
}
function fmtTime(sec) {
  const t = Math.max(0, Math.round(sec));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}
const money = (v) => `${Math.round(v ?? 0).toLocaleString('en-US')} ¤`;
const pct = (v) => `${Math.round(v ?? 0)} %`;
const clock = computed(() => {
  const t = h.value.clock ?? 12;
  return `${String(Math.floor(t)).padStart(2, '0')}:${String(Math.floor((t % 1) * 60)).padStart(2, '0')}`;
});
const showTouch = computed(() => settings.touch === 'on' || (settings.touch === 'auto' && typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches));
const pips = computed(() => {
  const v = h.value;
  return [
    { id: 'tc', label: 'TC', cls: v.tc ? 'on' : '' },
    { id: 'slip', label: 'SLIP', cls: v.slipping ? 'bad' : '' },
    { id: 'slide', label: 'SLIDE', cls: v.sliding ? 'bad' : '' },
    { id: 'sand', label: v.sand < 0.995 ? `SAND ${Math.round(v.sand * 100)}%` : 'SAND', cls: v.sanding ? 'on' : '' },
    { id: 'doors', label: 'DOORS', cls: v.doors > 0.02 ? 'on' : '' },
    { id: 'emg', label: 'EMERGENCY', cls: v.emergency ? 'bad' : '' },
    { id: 'auto', label: 'AUTOPILOT', cls: v.autopilot ? 'ok' : '' },
    { id: 'lights', label: 'LIGHTS', cls: v.lights ? 'on' : '' },
    { id: 'rev', label: 'REVERSE', cls: v.reverser < 0 ? 'on' : '' },
    { id: 'tunnel', label: 'TUNNEL', cls: v.tunnel ? 'on' : '' },
  ].filter((p) => p.cls || ['tc', 'sand', 'lights'].includes(p.id));
});
</script>

<template>
  <div class="hud">
    <!-- top left: objective + next stop -->
    <div class="tl">
      <div v-if="h.mission" class="panel">
        <div class="eyebrow"><Icon :name="emojiIcon(h.mission.icon)" /> {{ h.mission.title }} · leg {{ h.mission.leg }}/{{ h.mission.legs }}</div>
        <div class="objective">{{ h.mission.objective }}</div>
        <div class="kv">
          <span>Time <b>{{ fmtTime(h.mission.elapsed) }}</b> / {{ fmtTime(h.mission.limit) }}</span>
          <span>Left <b>{{ fmtTime(h.mission.limit - h.mission.elapsed) }}</b></span>
        </div>
      </div>
      <div v-if="h.forge" class="panel">
        <div class="eyebrow">Rail-Forge route</div>
        <div class="objective">{{ h.forge }}</div>
      </div>
      <div v-if="stopText" class="panel">
        <div class="eyebrow">Next stop</div>
        <div class="objective">{{ stopText.name }}</div>
        <div class="kv">
          <span>Distance <b>{{ stopText.dist }}</b></span>
          <span v-if="h.atStation">Dwell <b>{{ Math.ceil(h.dwell ?? 0) }} s</b></span>
          <span v-else-if="stopText.due != null"><b>{{ dueText }}</b></span>
        </div>
      </div>
    </div>

    <!-- top centre: signal + limit -->
    <div class="tc">
      <div class="panel signal">
        <span class="lamp" :class="h.signal?.aspect" />
        <span class="num">{{ signalText }}</span>
      </div>
      <div class="row">
        <div class="limit" :class="{ soon: limitAhead }" :title="`Line speed ${limit} ${unit}`">{{ limit }}</div>
        <div v-if="limitAhead" class="panel num row" style="padding: 5px 10px"><Icon name="arrow" /> {{ limitAhead.limit }} in {{ fmtDist(limitAhead.dist) }}</div>
      </div>
    </div>

    <!-- top right: score + environment -->
    <div class="tr">
      <div class="panel">
        <div class="kv">
          <span>Cash <b>{{ money(h.cash) }}</b></span>
          <span>Comfort <b>{{ pct(h.comfort) }}</b></span>
          <span>Punctuality <b>{{ pct(h.punctuality) }}</b></span>
        </div>
        <div class="kv" style="margin-top: 4px">
          <span>{{ h.train }}</span>
          <span>{{ h.camera }}</span>
          <span>{{ h.biome }}</span>
          <span>{{ h.weather }} · {{ clock }}</span>
          <span v-if="settings.showFps">{{ Math.round(h.fps ?? 0) }} fps</span>
        </div>
      </div>
      <div class="corner-btns">
        <button class="btn" title="Next camera (C)" @click="game.nextCamera()"><Icon name="camera" /></button>
        <button class="btn" title="Mute (M)" @click="settings.muted = !settings.muted"><Icon :name="settings.muted ? 'mute' : 'sound'" /></button>
        <button class="btn" title="Pause (P)" @click="game.togglePause()"><Icon name="pause" /></button>
      </div>
    </div>

    <!-- event feed -->
    <div class="feed">
      <div v-for="f in s.feed" :key="f.id" class="toast" :class="f.type">{{ f.text }}</div>
    </div>

    <!-- bottom left: junction + key hints -->
    <div class="bl">
      <div v-if="h.switch" class="panel switch">
        <div class="eyebrow">Next junction · {{ fmtDist(h.switch.dist) }} <span v-if="h.switch.locked">· locked</span></div>
        <div class="row wrap" style="margin-top: 4px">
          <b>{{ h.switch.name }}</b>
        </div>
        <div class="opts">
          <span v-for="(l, i) in h.switch.labels" :key="i" class="chip" :class="{ on: i === h.switch.index }">{{ l }}</span>
          <span class="dim" style="align-self: center; font-size: 0.78rem">press <kbd>Q</kbd> / <kbd>E</kbd></span>
        </div>
      </div>
      <div v-if="settings.hints && !showTouch" class="panel dim" style="font-size: 0.76rem">
        <kbd>W</kbd>/<kbd>S</kbd> power · <kbd>A</kbd>/<kbd>D</kbd> brake · <kbd>Space</kbd> emergency · <kbd>Q</kbd> switch ·
        <kbd>C</kbd> camera · <kbd>H</kbd> horn · <kbd>X</kbd> sand · <kbd>T</kbd> doors · <kbd>O</kbd> autopilot · <kbd>P</kbd> pause
      </div>
    </div>

    <!-- bottom centre: driving desk -->
    <div class="bc">
      <div class="panel dash">
        <div class="lever thr">
          <div class="track"><i :style="{ height: `${Math.round((h.throttle ?? 0) * 100)}%` }" /></div>
          <span>Notch {{ h.notch }}</span>
        </div>
        <div class="speedo" :class="{ over }">
          <div class="v">{{ speed }}</div>
          <div class="u">{{ unit }}</div>
          <div class="gauges">
            <span>Notch <b>{{ notch }}</b></span>
            <span>DynB <b>{{ dynBrake }}%</b></span>
            <span>IndB <b>{{ indBrake }}%</b></span>
            <span>BP <b>{{ Math.round(h.bp ?? 0) }}</b> PSI</span>
            <span>BC <b>{{ Math.round(h.bc ?? 0) }}</b></span>
            <span>Grade <b>{{ (h.grade ?? 0) >= 0 ? '+' : '' }}{{ (h.grade ?? 0).toFixed(1) }}%</b></span>
            <span>μ <b>{{ (h.mu ?? 0).toFixed(2) }}</b></span>
          </div>
          <div class="gauges">
            <span>Tractive <b>{{ Math.round(h.tractive ?? 0) }}</b> kN</span>
            <span v-if="dynKn > 0">Dyn <b>{{ dynKn }}</b> kN</span>
            <span v-if="indKn > 0">Ind <b>{{ indKn }}</b> kN</span>
            <span>Brake <b>{{ Math.round(h.brakeKn ?? 0) }}</b> kN</span>
            <span>Power <b>{{ Math.round((h.power ?? 0) / 100) / 10 }}</b> MW</span>
          </div>
          <div class="pips">
            <span v-for="p in pips" :key="p.id" class="pip" :class="p.cls">{{ p.label }}</span>
          </div>
        </div>
        <div class="lever brk">
          <div class="track"><i :style="{ height: `${Math.round((h.brake ?? 0) * 100)}%` }" /></div>
          <span>Brake {{ Math.round((h.brake ?? 0) * 100) }}</span>
        </div>
      </div>
    </div>

    <!-- bottom right: map -->
    <div class="br">
      <MiniMap v-if="settings.minimap && !showTouch" :size="190" />
    </div>

    <TouchControls v-if="showTouch && !s.paused && s.screen === 'drive'" />

    <!-- pause -->
    <div v-if="s.paused" class="modal">
      <div class="panel box stack">
        <div class="row between">
          <div class="title">Paused</div>
          <span class="badge">{{ h.train }}</span>
        </div>
        <div class="keys">
          <span><kbd>W</kbd> <kbd>S</kbd></span><span>Power up / down</span>
          <span><kbd>A</kbd> <kbd>D</kbd></span><span>Brake release / apply</span>
          <span><kbd>Space</kbd></span><span>Emergency brake</span>
          <span><kbd>Q</kbd> <kbd>E</kbd></span><span>Throw the next junction</span>
          <span><kbd>R</kbd></span><span>Reverser (at a stand)</span>
          <span><kbd>X</kbd> <kbd>H</kbd></span><span>Sand · horn</span>
          <span><kbd>T</kbd> <kbd>L</kbd></span><span>Doors · lights</span>
          <span><kbd>C</kbd> <kbd>1</kbd>–<kbd>5</kbd></span><span>Camera · drag to look, wheel to zoom</span>
          <span><kbd>O</kbd> <kbd>N</kbd> <kbd>V</kbd></span><span>Autopilot · map · save replay</span>
          <span><kbd>M</kbd> <kbd>F</kbd> <kbd>P</kbd></span><span>Mute · fullscreen · pause</span>
        </div>
        <div class="row wrap">
          <button class="btn primary grow" @click="game.togglePause(false)">Resume</button>
          <button class="btn" @click="game.restart()">Restart</button>
        </div>
        <div class="row wrap">
          <button class="btn grow" @click="game.saveReplay()">Save replay</button>
          <button class="btn grow" @click="game.openOverlay('settings')">Settings</button>
          <button class="btn danger grow" @click="game.leave()">Exit to menu</button>
        </div>
      </div>
    </div>
  </div>
</template>
