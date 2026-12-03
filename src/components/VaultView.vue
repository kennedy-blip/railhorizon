<script setup>
import { computed, ref } from 'vue';
import { useGame } from '../composables/useGame.js';
import { useVault } from '../composables/useVault.js';
import { useSettings } from '../composables/useSettings.js';
import { cloud, CLOUD_TABLE_SQL } from '../services/supabaseClient.js';
import Icon from './Icon.vue';

const game = useGame();
const { vault, cloudState, saveRoute, deleteRoute, deleteReplay, loadReplay, exportJson, importJson, reset, syncUp, syncDown } = useVault();
const { settings } = useSettings();
const tab = ref('routes');
const importText = ref('');
const message = ref('');
const confirmReset = ref(false);
const cloudUrl = ref(cloud.config.url);
const cloudKey = ref(cloud.config.key);
const cloudReady = ref(cloud.config.configured);
const syncCode = ref('');
const fileInput = ref(null);

const money = (v) => `${Math.round(v ?? 0).toLocaleString('en-US')} ¤`;
const time = (t) => (t == null ? '—' : `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}`);
const routes = computed(() => [...vault.routes].sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? ''))));
const replays = computed(() => [...vault.replays].sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? ''))));
const missions = computed(() => game.MISSIONS.map((m) => ({ m, rec: vault.missions[m.id] })));
const totalEnergy = computed(() => vault.profile.energyKwh ?? 0);

function say(t) {
  message.value = t;
  setTimeout(() => (message.value = ''), 2600);
}
function openForge(r) {
  game.openForge(r.spec);
}
async function copy(code) {
  try {
    await navigator.clipboard.writeText(code);
    say('Route code copied');
  } catch {
    say('Copy failed — select the code and copy manually');
  }
}
function importRoute() {
  try {
    const spec = game.decodeRoute(syncCode.value);
    if (!game.network.forgePairs.some((p) => p.id === spec.pair)) throw new Error('This code was made for another junction pair');
    saveRoute(spec, syncCode.value.trim(), { pair: spec.pair });
    syncCode.value = '';
    say('Route imported');
  } catch (e) {
    say(String(e?.message || e));
  }
}
function exportAll() {
  const blob = new Blob([exportJson()], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `rail-horizon-vault-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function importAll(e) {
  const f = e.target.files?.[0];
  if (!f) return;
  try {
    importJson(await f.text());
    say('Vault imported');
  } catch (err) {
    say(String(err?.message || err));
  }
  e.target.value = '';
}
function downloadReplay(r) {
  const data = loadReplay(r.id);
  if (!data) return say('Replay data missing');
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${r.id}.replay.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function play(r) {
  if (!game.startReplay(r.id)) say('This replay could not be loaded');
}
function saveCloud() {
  try {
    cloud.save(cloudUrl.value, cloudKey.value);
    cloudUrl.value = cloud.config.url;
    cloudKey.value = cloud.config.key;
    cloudReady.value = cloud.config.configured;
    say(cloudReady.value ? 'Cloud settings saved' : 'Cloud settings cleared');
  } catch (e) {
    say(String(e?.message || e));
  }
}
async function sync(up) {
  const ok = up ? await syncUp() : await syncDown();
  say(cloudState.message || (ok ? 'Sync complete' : 'Nothing to sync'));
}
function resetAll() {
  reset();
  confirmReset.value = false;
  say('Vault cleared');
}
</script>

<template>
  <div class="overlay">
    <div class="sheet">
      <header>
        <div class="title"><Icon name="vault" /> Vault</div>
        <div class="tabs">
          <button class="chip" :class="{ on: tab === 'routes' }" @click="tab = 'routes'">Routes</button>
          <button class="chip" :class="{ on: tab === 'replays' }" @click="tab = 'replays'">Replays</button>
          <button class="chip" :class="{ on: tab === 'records' }" @click="tab = 'records'">Records</button>
          <button class="chip" :class="{ on: tab === 'cloud' }" @click="tab = 'cloud'">Sync</button>
        </div>
        <button class="btn small" @click="game.closeOverlay()">Close</button>
      </header>
      <div class="body scroll">
        <div class="stats" style="margin-bottom: 14px">
          <div class="stat"><small>Cash</small><b>{{ money(vault.profile.cash) }}</b></div>
          <div class="stat"><small>Distance</small><b>{{ vault.profile.km.toFixed(1) }} km</b></div>
          <div class="stat"><small>Energy</small><b>{{ Math.round(totalEnergy).toLocaleString('en-US') }} kWh</b></div>
          <div class="stat"><small>Routes</small><b>{{ routes.length }}/24</b></div>
          <div class="stat"><small>Replays</small><b>{{ replays.length }}/4</b></div>
        </div>
        <div v-if="message" class="badge ok" style="margin-bottom: 10px">{{ message }}</div>

        <div v-if="tab === 'routes'" class="stack">
          <div class="field">
            <label>Import a share code</label>
            <div class="row">
              <input v-model="syncCode" class="input" placeholder="RAIL-ROUTE://v1:…" @keyup.enter="importRoute" />
              <button class="btn" :disabled="!syncCode.trim()" @click="importRoute">Import</button>
            </div>
          </div>
          <table v-if="routes.length" class="data">
            <thead>
              <tr><th>Name</th><th>Pair</th><th>Length</th><th>Saved</th><th></th></tr>
            </thead>
            <tbody>
              <tr v-for="r in routes" :key="r.id">
                <td><b>{{ r.name }}</b></td>
                <td>{{ r.pair ?? r.spec?.pair ?? '—' }}</td>
                <td class="num">{{ r.length ? `${(r.length / 1000).toFixed(2)} km` : '—' }}</td>
                <td class="dim">{{ r.at ? new Date(r.at).toLocaleDateString() : '—' }}</td>
                <td>
                  <div class="row" style="justify-content: flex-end">
                    <button class="btn small" @click="copy(r.code)">Copy code</button>
                    <button class="btn small" @click="openForge(r)">Open in Forge</button>
                    <button class="btn small danger" @click="deleteRoute(r.id)">Delete</button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
          <p v-else class="dim">No saved routes yet. Build one in Rail-Forge and press Save.</p>
        </div>

        <div v-else-if="tab === 'replays'" class="stack">
          <table v-if="replays.length" class="data">
            <thead>
              <tr><th>Name</th><th>Duration</th><th>Cars</th><th>Saved</th><th></th></tr>
            </thead>
            <tbody>
              <tr v-for="r in replays" :key="r.id">
                <td><b>{{ r.name }}</b></td>
                <td class="num">{{ Math.round(r.duration) }} s</td>
                <td class="num">{{ r.carCount }}</td>
                <td class="dim">{{ r.at ? new Date(r.at).toLocaleString() : '—' }}</td>
                <td>
                  <div class="row" style="justify-content: flex-end">
                    <button class="btn small primary" @click="play(r)">Watch</button>
                    <button class="btn small" @click="downloadReplay(r)">Export</button>
                    <button class="btn small danger" @click="deleteReplay(r.id)">Delete</button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
          <p v-else class="dim">No replays yet. While driving press <kbd>V</kbd> to keep the last 20 seconds.</p>
        </div>

        <div v-else-if="tab === 'records'" class="stack">
          <table class="data">
            <thead>
              <tr><th>Mission</th><th>Status</th><th>Best time</th><th>Best reward</th><th>Attempts</th></tr>
            </thead>
            <tbody>
              <tr v-for="{ m, rec } in missions" :key="m.id">
                <td>{{ m.icon }} {{ m.title }}</td>
                <td><span v-if="rec?.done" class="badge ok">done</span><span v-else class="badge">open</span></td>
                <td class="num">{{ time(rec?.best) }}</td>
                <td class="num">{{ rec?.bestReward != null ? money(rec.bestReward) : '—' }}</td>
                <td class="num">{{ (rec?.done ?? 0) + (rec?.failed ?? 0) }}</td>
              </tr>
            </tbody>
          </table>
          <div class="divider" />
          <div class="row wrap">
            <button class="btn" @click="exportAll">Export vault (JSON)</button>
            <button class="btn" @click="fileInput?.click()">Import vault…</button>
            <input ref="fileInput" type="file" accept="application/json" style="display: none" @change="importAll" />
            <span class="grow" />
            <button v-if="!confirmReset" class="btn danger" @click="confirmReset = true">Clear vault…</button>
            <template v-else>
              <span class="badge bad">Erase cash, records, routes and replays?</span>
              <button class="btn danger" @click="resetAll">Yes, erase</button>
              <button class="btn" @click="confirmReset = false">Cancel</button>
            </template>
          </div>
        </div>

        <div v-else class="stack" style="max-width: 640px">
          <p class="dim">
            Optional: keep a copy of your vault in a Supabase project. Paste the project URL and the public anon key, then create the table once with the SQL below.
          </p>
          <div class="field"><label>Supabase project URL</label><input v-model="cloudUrl" class="input" placeholder="https://xyzcompany.supabase.co" /></div>
          <div class="field"><label>Anon key</label><input v-model="cloudKey" class="input" type="password" placeholder="eyJ…" /></div>
          <div class="row wrap">
            <button class="btn" @click="saveCloud">Save connection</button>
            <button class="btn" :disabled="!cloudReady" @click="sync(true)">Upload</button>
            <button class="btn" :disabled="!cloudReady" @click="sync(false)">Download</button>
            <span v-if="cloudState.status === 'syncing'" class="badge">syncing…</span>
            <span v-else-if="cloudState.lastSync" class="badge ok">last sync {{ new Date(cloudState.lastSync).toLocaleTimeString() }}</span>
            <span v-if="cloudState.status === 'error'" class="badge bad">{{ cloudState.message }}</span>
            <span v-else-if="cloudState.message" class="badge">{{ cloudState.message }}</span>
          </div>
          <div class="field">
            <label>Table setup (run once in the Supabase SQL editor)</label>
            <code style="white-space: pre-wrap">{{ CLOUD_TABLE_SQL }}</code>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
