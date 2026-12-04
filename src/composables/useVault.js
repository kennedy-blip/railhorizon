import { reactive } from 'vue';
import { storage } from '../services/storage.js';
import { cloud } from '../services/supabaseClient.js';

const MAX_REPLAYS = 4;
const MAX_ROUTES = 24;

function f32ToB64(a) {
  const u8 = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64ToF32(s) {
  const bin = atob(s);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return new Float32Array(u8.buffer);
}

function blank() {
  return {
    v: 2,
    profile: { cash: 0, km: 0, energyKwh: 0, xp: 0, level: 1, since: new Date().toISOString() },
    unlocks: {
      trains: ['shinkansen', 'alpen', 'vista', 'aero', 'zephyr', 'titan'],
      weather: ['sunset', 'noon'],
      routes: [],
    },
    missions: {},
    routes: [],
    replays: [],
    achievements: {},
    log: [],
    updatedAt: new Date().toISOString(),
  };
}

function normalize(raw) {
  const v = blank();
  if (raw && typeof raw === 'object') {
    Object.assign(v.profile, raw.profile ?? {});
    v.missions = raw.missions && typeof raw.missions === 'object' ? raw.missions : {};
    v.routes = Array.isArray(raw.routes) ? raw.routes : [];
    v.replays = Array.isArray(raw.replays) ? raw.replays : [];
    v.log = Array.isArray(raw.log) ? raw.log.slice(-40) : [];
    v.updatedAt = raw.updatedAt ?? v.updatedAt;
  }
  return v;
}

const vault = reactive(normalize(storage.get('vault', null)));
const cloudState = reactive({ status: 'idle', message: '', lastSync: storage.get('cloudLast', null) });
let saveTimer = 0;

function touch() {
  vault.updatedAt = new Date().toISOString();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 250);
}

function save() {
  clearTimeout(saveTimer);
  const ok = storage.set('vault', JSON.parse(JSON.stringify(vault)));
  if (!ok) log('Storage is full — delete a replay or route to free space');
  return ok;
}

function log(text) {
  vault.log.push({ t: new Date().toISOString(), text });
  if (vault.log.length > 40) vault.log.splice(0, vault.log.length - 40);
}

const replayKey = (id) => `replay:${id}`;
const uid = (p) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

export function useVault() {
  return {
    vault,
    cloudState,
    save,

    addCash(n) {
      if (n > 0) vault.profile.cash += Math.round(n);
      touch();
    },
    addKm(km, kwh = 0) {
      vault.profile.km += km;
      vault.profile.energyKwh += kwh;
      touch();
    },
    addXp(xp) {
      if (xp <= 0) return;
      vault.profile.xp += Math.round(xp);
      const prev = vault.profile.level;
      vault.profile.level = 1 + Math.floor(vault.profile.xp / 500);
      if (vault.profile.level > prev) {
        log(`Career level ${vault.profile.level} reached`);
      }
      touch();
    },
    isUnlocked(kind, id) {
      const list = vault.unlocks[kind];
      if (!list) return false;
      return list.includes(id);
    },
    unlock(kind, id) {
      const list = vault.unlocks[kind];
      if (!list || list.includes(id)) return false;
      list.push(id);
      log(`Unlocked ${kind}: ${id}`);
      touch();
      return true;
    },
    achievementUnlocked(id) {
      return !!vault.achievements[id];
    },
    unlockAchievement(id, text) {
      if (vault.achievements[id]) return false;
      vault.achievements[id] = { at: new Date().toISOString(), text };
      log(`Achievement: ${text}`);
      touch();
      return true;
    },

    /** Record a mission result; returns { best, newBest, first }. */
    recordMission(r) {
      const m = (vault.missions[r.id] ??= { done: 0, failed: 0, best: null, bestReward: 0, last: null });
      const first = r.ok && m.done === 0;
      let newBest = false;
      if (r.ok) {
        m.done++;
        if (m.best == null || r.time < m.best) {
          m.best = Math.round(r.time * 10) / 10;
          newBest = true;
        }
        if (r.reward > m.bestReward) m.bestReward = r.reward;
        vault.profile.cash += r.reward;
      } else m.failed++;
      m.last = new Date().toISOString();
      log(`${r.ok ? 'Completed' : 'Failed'} ${r.title}${r.ok ? ` in ${Math.round(r.time)} s (+${r.reward} ¤)` : ` — ${r.reason}`}`);
      touch();
      return { first, newBest, best: m.best };
    },

    saveRoute(spec, code, meta = {}) {
      const rec = { id: uid('route'), name: spec.name, code, pair: meta.pair ?? spec.pair ?? '', length: meta.length ?? 0, spec: JSON.parse(JSON.stringify(spec)), at: new Date().toISOString() };
      vault.routes.unshift(rec);
      if (vault.routes.length > MAX_ROUTES) vault.routes.length = MAX_ROUTES;
      log(`Saved route “${spec.name}”`);
      touch();
      return rec;
    },
    deleteRoute(id) {
      vault.routes = vault.routes.filter((r) => r.id !== id);
      touch();
    },

    /** replay: exported ReplayRecorder clip; meta: { weather } */
    saveReplay(replay, meta = {}) {
      const id = uid('rp');
      const data = {
        v: 1,
        name: replay.name,
        kind: replay.kind,
        consist: replay.consist,
        carCount: replay.carCount,
        count: replay.count,
        duration: replay.duration,
        weather: meta.weather ?? 'sunset',
        createdAt: replay.createdAt,
        times: f32ToB64(replay.times),
        speeds: f32ToB64(replay.speeds),
        cars: f32ToB64(replay.cars),
      };
      const ok = storage.set(replayKey(id), data);
      if (!ok) {
        // drop the oldest replay and try once more
        const oldest = vault.replays.pop();
        if (oldest) storage.remove(replayKey(oldest.id));
        if (!storage.set(replayKey(id), data)) throw new Error('Not enough storage space for this replay');
      }
      const rec = {
        id,
        name: replay.name,
        kind: replay.kind,
        consist: replay.consist,
        carCount: replay.carCount,
        count: replay.count,
        duration: replay.duration,
        weather: data.weather,
        at: replay.createdAt,
        bytes: data.cars.length + data.times.length + data.speeds.length,
      };
      vault.replays.unshift(rec);
      while (vault.replays.length > MAX_REPLAYS) storage.remove(replayKey(vault.replays.pop().id));
      log(`Saved replay “${replay.name}” (${Math.round(replay.duration)} s)`);
      touch();
      return rec;
    },
    loadReplay(id) {
      const d = storage.get(replayKey(id), null);
      if (!d) return null;
      return {
        ...d,
        times: b64ToF32(d.times),
        speeds: b64ToF32(d.speeds),
        cars: b64ToF32(d.cars),
      };
    },
    deleteReplay(id) {
      storage.remove(replayKey(id));
      vault.replays = vault.replays.filter((r) => r.id !== id);
      touch();
    },

    exportJson() {
      const replays = {};
      for (const r of vault.replays) replays[r.id] = storage.get(replayKey(r.id), null);
      return JSON.stringify({ app: 'rail-horizon', v: 1, exportedAt: new Date().toISOString(), vault: JSON.parse(JSON.stringify(vault)), replays }, null, 1);
    },
    importJson(text) {
      const data = JSON.parse(text);
      if (!data || data.app !== 'rail-horizon' || !data.vault) throw new Error('Not a RAIL-HORIZON vault export');
      for (const r of vault.replays) storage.remove(replayKey(r.id));
      const next = normalize(data.vault);
      for (const [id, d] of Object.entries(data.replays ?? {})) if (d) storage.set(replayKey(id), d);
      Object.assign(vault, next);
      save();
      log('Imported a vault backup');
    },
    reset() {
      for (const r of vault.replays) storage.remove(replayKey(r.id));
      Object.assign(vault, blank());
      save();
    },

    // ── optional cloud mirror ──
    async syncUp() {
      cloudState.status = 'syncing';
      try {
        await cloud.push(JSON.parse(JSON.stringify(vault)));
        cloudState.status = 'ok';
        cloudState.message = 'Uploaded to the cloud';
        cloudState.lastSync = new Date().toISOString();
        storage.set('cloudLast', cloudState.lastSync);
      } catch (e) {
        cloudState.status = 'error';
        cloudState.message = String(e?.message || e);
      }
      return cloudState.status === 'ok';
    },
    async syncDown() {
      cloudState.status = 'syncing';
      try {
        const row = await cloud.pull();
        if (!row?.payload) {
          cloudState.status = 'ok';
          cloudState.message = 'No cloud backup for this device yet';
          return false;
        }
        const remote = normalize(row.payload);
        const remoteHasReplay = (id) => !!storage.get(replayKey(id), null);
        const merged = normalize(JSON.parse(JSON.stringify(vault)));
        merged.profile.cash = Math.max(merged.profile.cash, remote.profile.cash);
        merged.profile.km = Math.max(merged.profile.km, remote.profile.km);
        merged.profile.energyKwh = Math.max(merged.profile.energyKwh, remote.profile.energyKwh);
        for (const [id, m] of Object.entries(remote.missions)) {
          const local = merged.missions[id];
          if (!local) merged.missions[id] = m;
          else {
            local.done = Math.max(local.done, m.done);
            local.failed = Math.max(local.failed, m.failed);
            local.best = local.best == null ? m.best : m.best == null ? local.best : Math.min(local.best, m.best);
            local.bestReward = Math.max(local.bestReward, m.bestReward);
          }
        }
        const seen = new Set(merged.routes.map((r) => r.code));
        for (const r of remote.routes) if (!seen.has(r.code)) merged.routes.push(r);
        const have = new Set(merged.replays.map((r) => r.id));
        for (const r of remote.replays) if (!have.has(r.id) && remoteHasReplay(r.id)) merged.replays.push(r);
        Object.assign(vault, merged);
        save();
        cloudState.status = 'ok';
        cloudState.message = 'Merged the cloud backup';
        cloudState.lastSync = new Date().toISOString();
        storage.set('cloudLast', cloudState.lastSync);
        return true;
      } catch (e) {
        cloudState.status = 'error';
        cloudState.message = String(e?.message || e);
        return false;
      }
    },
  };
}
