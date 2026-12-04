/**
 * useGame.js — the game shell: boots the engines, owns the frame loop, input, camera,
 * missions, Rail-Forge routes, replays, HUD snapshots and audio.
 * A module-level singleton: every component sees the same state.
 */
import { reactive } from 'vue';
import { buildRailNetwork, attachForgeEdge } from '../engines/railNetworkModel.js';
import { createTerrain } from '../engines/railWorldTerrain.js';
import { createSimulation } from '../engines/railSimulation.js';
import { createMissionRuntime, MISSIONS, missionById } from '../engines/railMissions.js';
import { RailRenderer } from '../engines/railRenderer.js';
import { CameraRig, CAMERA_MODES } from '../engines/railCamera.js';
import { TRAINS, VEHICLES, FREIGHT_CARS, CONSIST_RULES, LOCO_IDS, defaultConsist, buildConsist, validateConsist } from '../engines/railRollingStock.js';
import { WEATHER_PRESETS, ReplayRecorder, sampleReplay, buildForgeRoute, encodeRouteCode, decodeRouteCode, projectOnEdge, edgeFrame } from '../engines/routeBuilderReplayEngine.js';
import { audio } from '../services/audioEngine.js';
import { useSettings } from './useSettings.js';
import { useVault } from './useVault.js';

const STEP = 1 / 60;
const NOTCH_COUNT = 8;
const { settings } = useSettings();
const vault = useVault();

const keys = new Set();
const seen = new WeakSet();
const touch = { throttle: null, brake: null, sand: false, horn: false };
const pad = { prev: [], horn: false, sand: false };

const state = reactive({
  ready: false,
  loading: 'Starting up…',
  progress: 0,
  error: '',
  gl: '',
  screen: 'boot', // boot | menu | drive | missions | forge | vault | settings | results | replay
  overlay: null, // sub-screen opened from the menu or the pause menu
  paused: false,
  mode: 'demo', // demo | freeroam | mission | forge | replay
  hud: {},
  feed: [],
  result: null,
  forgeSpec: null,
  replay: { t: 0, duration: 0, playing: true, rate: 1, name: '' },
  setup: {
    trainId: 'shinkansen',
    consist: defaultConsist('shinkansen'),
    weather: 'sunset',
    time: null,
    station: 'harbor',
    ai: true,
  },
});

// non-reactive engine singletons
let network = null;
let terrain = null;
let sim = null;
let renderer = null;
let rig = null;
let mission = null;
let recorder = null;
let canvas = null;
let demo = null;
let forge = null;
let replay = null;
let raf = 0;
let last = 0;
let acc = 0;
let clock = 0;
let hudT = 0;
let fps = 60;
let frames = 0;
let fpsT = 0;
let feedId = 0;
let bankedBonus = 0;

const tick = () => new Promise((r) => setTimeout(r, 20));
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function loading(text, progress) {
  state.loading = text;
  state.progress = progress;
}

function pushFeed(type, text) {
  state.feed.unshift({ id: ++feedId, type, text, at: performance.now() });
  if (state.feed.length > 6) state.feed.length = 6;
}

function cue(ev) {
  switch (ev.type) {
    case 'arrival':
      audio.chime();
      break;
    case 'spad':
      audio.alarm();
      break;
    case 'overspeed':
    case 'warn':
      audio.warn();
      break;
    case 'switch':
      audio.clunk();
      break;
    case 'announce':
      audio.announce();
      break;
    case 'cargo-delivered':
      audio.chime();
      break;
    case 'ticket-check':
      audio.blip();
      break;
    case 'mission-done':
      audio.fanfare();
      break;
    case 'mission-fail':
      audio.fail();
      break;
    case 'mission':
    case 'info':
      audio.blip();
      break;
    default:
      break;
  }
}

function drainEvents() {
  for (const ev of sim.events) {
    if (seen.has(ev)) continue;
    seen.add(ev);
    pushFeed(ev.type, ev.text);
    cue(ev);
  }
}

function resetSession() {
  bankedBonus = 0;
  sim.cash = 25000;
  sim.comfort = 100;
  sim.punctuality = 100;
  sim.stats = { km: 0, energyKwh: 0, regenKwh: 0, spad: 0, overspeed: 0, maxSpeed: 0, slipTime: 0 };
}

function applyWeather(id, time) {
  sim.setWeather(id, time == null ? {} : { time });
}

function startDemo() {
  sim.clearTrains();
  applyWeather(state.setup.weather, state.setup.time);
  demo = sim.spawn({ id: 'demo', trainId: 'alpen', name: 'Alpen-4449 Regional', edge: 'main_0', s: 1500, ai: { dwell: 12 } });
  sim.player = null;
  state.mode = 'demo';
  rig.setMode('cinema');
  rig.snap();
  if (recorder) recorder.stop();
}

function enterDrive(mode) {
  const p = sim.player;
  state.mode = mode;
  state.screen = 'drive';
  state.overlay = null;
  state.paused = false;
  state.result = null;
  state.feed.length = 0;
  rig.setMode(settings.camera);
  rig.snap();
  recorder.start(p.trainId, p.consist.ids);
  renderer.prepare(p.pose[0], p.pose[2]);
  keys.clear();
  audio.unlock();
  snapshot();
}

/** World-space box around a Rail-Forge line, padded by the width of the terrain it reshapes. */
function edgeBounds(edge, pad = 160) {
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (let i = 0; i < edge.n; i++) {
    if (edge.x[i] < x0) x0 = edge.x[i];
    if (edge.x[i] > x1) x1 = edge.x[i];
    if (edge.z[i] < z0) z0 = edge.z[i];
    if (edge.z[i] > z1) z1 = edge.z[i];
  }
  return [x0 - pad, z0 - pad, x1 + pad, z1 + pad];
}

function leaveForge() {
  if (!forge) return;
  const box = edgeBounds(forge.edge);
  terrain.removeEdge(forge.edge);
  forge.attach.detach();
  forge = null;
  renderer.rebuildWorld(box);
}

function thinReplay(clip, seconds, hz) {
  const frames = Math.min(clip.count, Math.max(2, Math.round(seconds * hz)));
  const start = clip.count - frames;
  const n = clip.carCount * 7;
  const times = new Float32Array(frames);
  const speeds = new Float32Array(frames);
  const cars = new Float32Array(frames * n);
  for (let i = 0; i < frames; i++) {
    const src = start + Math.round((i * (clip.count - 1 - start)) / (frames - 1));
    times[i] = clip.times[src];
    speeds[i] = clip.speeds[src];
    cars.set(clip.cars.subarray(src * n, (src + 1) * n), i * n);
  }
  return { ...clip, count: frames, hz, times, speeds, cars, duration: times[frames - 1] - times[0] };
}

// ── frame loop ───────────────────────────────────────────────────────────────
function frame(now) {
  raf = requestAnimationFrame(frame);
  const dt = Math.min(0.25, Math.max(0, (now - last) / 1000)); // slow frames still advance game time 1:1 down to 4 fps
  last = now;
  if (!state.ready) return;
  frames++;
  fpsT += dt;
  if (fpsT >= 0.5) {
    fps = frames / fpsT;
    frames = 0;
    fpsT = 0;
  }
  const p = sim.player;
  const driving = state.screen === 'drive' || state.screen === 'results';
  if (!state.paused) {
    clock += dt;
    if (state.mode === 'replay') updateReplay(dt);
    else {
      if (driving && p) applyControls(dt);
      acc += dt;
      let n = 0;
      while (acc >= STEP && n < 15) {
        sim.step(STEP);
        if (state.mode === 'mission') mission.update(STEP);
        acc -= STEP;
        n++;
      }
      if (n === 15) acc = 0;
      if (driving && p) {
        recorder.record(sim.time, p.pose, p.phys.speed);
        drainEvents();
        if (state.mode === 'mission' && !state.result) checkMissionEnd();
      }
    }
    rig.update(dt, state.mode === 'replay' ? replay.train : p ?? demo, network);
  }
  renderer.frame(rig, sim, clock, state.paused ? 0 : dt);
  updateAudio(dt);
  hudT += dt;
  if (hudT > 0.08) {
    hudT = 0;
    snapshot();
  }
}

function updateAudio(dt) {
  const live = state.screen === 'drive' || state.screen === 'results' || state.screen === 'replay';
  const tr = state.mode === 'replay' ? replay?.train : sim.player;
  const env = sim.env;
  audio.setVolumes({ master: settings.master, engine: settings.engine, ambience: settings.ambience, ui: settings.ui });
  audio.setMuted(settings.muted);
  audio.update(dt, {
    active: live && !state.paused && !!tr,
    kind: tr ? (tr.vehicles[0].sound ?? 'emu') : 'emu',
    speed: tr ? tr.phys.speed : 0,
    throttle: tr ? tr.phys.throttle : 0,
    dynamicBrake: tr ? tr.controls.dynamicBrake : 0,
    powerKw: tr ? tr.phys.powerKw ?? 0 : 0,
    brakeKn: tr ? tr.phys.brakeKn ?? 0 : 0,
    slipping: tr ? !!tr.phys.slipping : false,
    sliding: tr ? !!tr.phys.sliding : false,
    rain: env.rain,
    wind: env.wind,
    tunnel: tr ? !!tr.head.tunnel : false,
    indoor: rig.indoor,
    horn: tr ? !!tr.controls.horn : false,
  });
}

function snapshot() {
  const now = performance.now();
  if (state.feed.length && now - state.feed[state.feed.length - 1].at > 7000) state.feed = state.feed.filter((f) => now - f.at <= 7000);
  const h = state.hud;
  const p = sim.player;
  h.fps = fps;
  h.camera = rig.label;
  h.weather = WEATHER_PRESETS[sim.weatherId]?.label ?? sim.weatherId;
  h.clock = sim.env.time;
  if (!p || state.mode === 'replay') return;
  const ph = p.phys;
  h.train = p.name;
  h.kind = p.info.kind;
  h.speed = p.speedKmh;
  h.limit = p.limitKmh;
  h.limitAhead = p.limitAhead ? { limit: p.limitAhead.limit, dist: p.limitAhead.dist } : null;
  h.throttle = ph.throttle;          // derived from notch inside physics
  h.notch = p.controls.notch;
  h.brake = p.controls.brake;
  h.independentBrake = p.controls.independentBrake;
  h.dynamicBrake = p.controls.dynamicBrake;
  h.dynamicKn = ph.dynamicKn;
  h.independentKn = ph.independentKn;
  h.emergency = p.controls.emergency;
  h.reverser = p.controls.reverser;
  h.bp = ph.bp[0];
  h.bpTail = ph.bpTail;
  h.bc = ph.bcHead;
  h.signal = { aspect: p.signal.aspect, dist: p.signal.dist, id: p.signal.id };
  h.stop = p.stop ? { name: p.stop.name, dist: p.stop.dist, station: p.stop.station } : null;
  h.atStation = p.atStation;
  h.doors = p.doors;
  h.dwell = p.dwell;
  h.due = p.schedule ? p.schedule.due - sim.time : null;
  h.cash = sim.cash;
  h.comfort = p.comfort;
  h.punctuality = sim.punctuality;
  const sw = sim.switchInfo;
  h.switch = sw.node ? { name: sw.node.name, dist: sw.dist, labels: sw.labels.slice(), index: sw.index, locked: sw.locked } : null;
  h.slip = ph.maxSlip;
  h.slipping = ph.slipping;
  h.sliding = ph.sliding;
  h.sand = ph.sand;
  h.sandUsed = ph.sandUsed;
  h.sanding = p.controls.sanding;
  h.mu = ph.mu;
  h.coupler = ph.maxCouplerKn;
  h.accel = ph.accel;
  h.jerk = ph.jerk;
  h.latAcc = ph.latAcc;
  h.power = ph.powerKw;
  h.tractive = ph.tractiveKn;
  h.brakeKn = ph.brakeKn;
  h.grade = (p.head.grade ?? 0) * 100;
  h.energy = ph.energyKwh;
  h.regen = ph.regenKwh;
  h.km = sim.stats.km;
  h.x = p.pose[0];
  h.z = p.pose[2];
  h.biome = sim.biomeName(p.pose[0], p.pose[2]);
  h.autopilot = !!p.ai;
  h.lights = p.controls.lights;
  h.horn = p.controls.horn;
  h.tc = p.controls.tc;
  h.tunnel = !!p.head.tunnel;
  h.elapsed = sim.time;
  h.forge = forge ? forge.edge.name : '';
  // cargo manifest for freight consists
  if (p.cargoManifest && p.cargoManifest.length) {
    h.cargo = {
      total: p.cargoT,
      delivered: p.cargoDelivered,
      pending: p.cargoManifest.filter((it) => !it.delivered).map((it) => ({ type: it.type, amount: it.amount, destination: it.destination })),
    };
  } else {
    h.cargo = null;
  }
  const a = mission.active;
  h.mission =
    state.mode === 'mission' && a
      ? { title: a.def.title, icon: a.def.icon, objective: mission.objective(), elapsed: a.elapsed, limit: a.def.timeLimit, leg: Math.min(a.legIndex + 1, a.legs.length), legs: a.legs.length, status: a.status }
      : null;
}

// ── input ────────────────────────────────────────────────────────────────────
function applyControls(dt) {
  const p = sim.player;
  if (!p || p.ai) return;
  const c = p.controls;
  pollGamepad(dt, c);
  const up = keys.has('KeyW') || keys.has('ArrowUp');
  const down = keys.has('KeyS') || keys.has('ArrowDown');
  const apply = keys.has('KeyD') || keys.has('ArrowRight');
  const release = keys.has('KeyA') || keys.has('ArrowLeft');
  // notch-based throttle: W/S step one notch at a time (edge-triggered in onKeyDown)
  if (touch.throttle != null) c.notch = Math.round(touch.throttle * NOTCH_COUNT);
  // train brake handle: D/A ramp continuously (0–1)
  if (touch.brake != null) c.brake = touch.brake;
  else if (apply) c.brake = Math.min(1, c.brake + 0.85 * dt);
  else if (release) c.brake = Math.max(0, c.brake - 1.1 * dt);
  c.sanding = keys.has('KeyX') || touch.sand || pad.sand;
  c.horn = keys.has('KeyH') || touch.horn || pad.horn;
  if (c.emergency) { c.notch = 0; c.throttle = 0; }

  // walking camera controls (only when in walk mode)
  if (rig.mode === 'walk') {
    const walkSpeed = 4; // m/s along the train
    if (keys.has('KeyW') || keys.has('ArrowUp')) rig.walkPos += walkSpeed * dt;
    if (keys.has('KeyS') || keys.has('ArrowDown')) rig.walkPos -= walkSpeed * dt;
    if (keys.has('KeyD') || keys.has('ArrowRight')) rig.walkSide = Math.min(1, rig.walkSide + 2 * dt);
    if (keys.has('KeyA') || keys.has('ArrowLeft')) rig.walkSide = Math.max(-1, rig.walkSide - 2 * dt);
    // ticket check: E key or click
    if (keys.has('KeyE') && rig.ticketCooldown <= 0) {
      doTicketCheck(rig);
      rig.ticketCooldown = 2.0;
    }
    // decay cooldown
    if (rig.ticketCooldown > 0) rig.ticketCooldown -= dt;
  }
}

function doTicketCheck(rig) {
  const p = sim.player;
  if (!p) return;
  // which coach are we in? walkPos / consist length → car index
  let lenSoFar = 0;
  let carIdx = 0;
  for (let i = 0; i < p.vehicles.length; i++) {
    const v = p.vehicles[i];
    if (rig.walkPos >= lenSoFar && rig.walkPos < lenSoFar + v.length) {
      carIdx = i;
      break;
    }
    lenSoFar += v.length;
  }
  // only coaches carry passengers (not locos / cabs / freight)
  const v = p.vehicles[carIdx];
  const kind = v.kind ?? '';
  if (kind === 'coach' || kind === 'emu') {
    const bonus = 25 + Math.floor(Math.random() * 50);
    sim.cash += bonus;
    sim.emit('ticket-check', `Ticket checked in coach ${carIdx + 1}: +${bonus} ¤`, {});
    audio.chime();
  } else {
    sim.emit('ticket-check', 'No passengers here — this is not a coach.', {});
    audio.blip();
  }
}

function pollGamepad(dt, c) {
  let g = null;
  try {
    g = [...(navigator.getGamepads?.() ?? [])].find((x) => x && x.connected) ?? null;
  } catch {
    g = null;
  }
  if (!g) {
    pad.horn = false;
    return;
  }
  const y = g.axes[1] ?? 0;
  if (y < -0.2) c.throttle = Math.min(1, c.throttle + 0.8 * dt);
  else if (y > 0.2) c.throttle = Math.max(0, c.throttle - 1.1 * dt);
  const rt = g.buttons[7]?.value ?? 0;
  const lt = g.buttons[6]?.value ?? 0;
  if (rt > 0.1) c.brake = Math.min(1, c.brake + rt * dt);
  else if (lt > 0.1) c.brake = Math.max(0, c.brake - lt * dt);
  const edge = (i, fn) => {
    const down = !!g.buttons[i]?.pressed;
    if (down && !pad.prev[i]) fn();
    pad.prev[i] = down;
  };
  pad.horn = !!g.buttons[0]?.pressed;
  edge(1, () => toggleEmergency());
  edge(2, () => (pad.sand = !pad.sand));
  edge(3, () => toggleDoors());
  edge(4, () => sim.toggleSwitch(-1));
  edge(5, () => sim.toggleSwitch(1));
  edge(8, () => nextCamera());
  edge(9, () => togglePause());
  const ry = g.axes[3] ?? 0;
  const rx = g.axes[2] ?? 0;
  if (Math.abs(rx) > 0.15 || Math.abs(ry) > 0.15) rig.look(rx * 600 * dt, ry * 400 * dt * (settings.invertLook ? -1 : 1));
}

function toggleEmergency() {
  const p = sim.player;
  if (!p || p.ai) return;
  p.controls.emergency = !p.controls.emergency;
  if (p.controls.emergency) {
    p.controls.throttle = 0;
    p.controls.brake = 1;
    audio.alarm();
    pushFeed('warn', 'EMERGENCY BRAKE — release with Space, then recharge the pipe with A');
  } else pushFeed('info', 'Emergency brake released — move the brake handle to 0 to recharge');
}

function toggleDoors() {
  const p = sim.player;
  if (!p || Math.abs(p.phys.speed) > 0.3) {
    pushFeed('warn', 'Doors can only be operated at a stand');
    return;
  }
  p.doorTarget = p.doorTarget > 0 ? 0 : 1;
  audio.door();
}

function nextCamera() {
  rig.next();
  settings.camera = rig.mode;
  pushFeed('info', `Camera — ${rig.label}`);
}

function togglePause(force) {
  if (state.screen !== 'drive') return;
  state.paused = force ?? !state.paused;
  if (!state.paused) {
    state.overlay = null;
    keys.clear();
  }
}

function onKeyDown(e) {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
  if (e.code === 'Escape') {
    if (state.overlay) state.overlay = null;
    else if (state.screen === 'drive') togglePause();
    return;
  }
  if (e.code === 'KeyP' && state.screen === 'drive' && !e.repeat) {
    togglePause();
    return;
  }
  if (e.code === 'KeyM') {
    settings.muted = !settings.muted;
    return;
  }
  if (e.code === 'KeyF' && !e.ctrlKey && !e.metaKey) {
    toggleFullscreen();
    return;
  }
  if (state.screen !== 'drive' || state.paused) return;
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  keys.add(e.code);
  const p = sim.player;
  if (!p) return;
  switch (e.code) {
    case 'Space':
      toggleEmergency();
      break;
    case 'KeyW':
      // throttle notch up
      if (!p.controls.emergency) {
        p.controls.notch = Math.min(NOTCH_COUNT, p.controls.notch + 1);
        p.controls.emergency = false;
        audio.clunk();
        pushFeed('info', `Notch ${p.controls.notch}`);
      }
      break;
    case 'KeyS':
      // throttle notch down
      p.controls.notch = Math.max(0, p.controls.notch - 1);
      audio.clunk();
      pushFeed('info', `Notch ${p.controls.notch}`);
      break;
    case 'KeyR':
      if (Math.abs(p.phys.speed) < 0.5) {
        p.controls.reverser = -p.controls.reverser;
        audio.clunk();
        pushFeed('info', `Reverser — ${p.controls.reverser > 0 ? 'FORWARD' : 'REVERSE'}`);
      } else pushFeed('warn', 'Stop before changing direction');
      break;
    case 'KeyT':
      toggleDoors();
      break;
    case 'KeyL':
      p.controls.lights = !p.controls.lights;
      break;
    case 'KeyQ':
      sim.toggleSwitch(1);
      break;
    case 'KeyE':
      sim.toggleSwitch(-1);
      break;
    case 'KeyC':
      nextCamera();
      break;
    case 'KeyO':
      api.setAutopilot(!p.ai);
      break;
    case 'KeyN':
      settings.minimap = !settings.minimap;
      break;
    case 'KeyV':
      saveReplay();
      break;
    case 'KeyBracketRight':
      // dynamic brake up
      if (p.vehicles.some((v) => v.dynamicBrake)) {
        p.controls.dynamicBrake = Math.min(1, p.controls.dynamicBrake + 0.125);
        p.controls.notch = 0;
        audio.clunk();
        pushFeed('info', `Dynamic brake ${Math.round(p.controls.dynamicBrake * 100)}%`);
      } else pushFeed('warn', 'No dynamic brake on this consist');
      break;
    case 'KeyBracketLeft':
      // dynamic brake down
      p.controls.dynamicBrake = Math.max(0, p.controls.dynamicBrake - 0.125);
      audio.clunk();
      pushFeed('info', `Dynamic brake ${Math.round(p.controls.dynamicBrake * 100)}%`);
      break;
    case 'Backslash':
      // independent brake (loco only) — step up/down
      p.controls.independentBrake = p.controls.independentBrake > 0 ? 0 : 1;
      audio.clunk();
      pushFeed('info', `Independent brake ${p.controls.independentBrake ? 'APPLIED' : 'RELEASED'}`);
      break;
    default:
      if (/^Digit[1-5]$/.test(e.code)) {
        rig.setMode(CAMERA_MODES[Number(e.code.slice(5)) - 1].id);
        settings.camera = rig.mode;
      }
  }
}

function onKeyUp(e) {
  keys.delete(e.code);
}

function onBlur() {
  keys.clear();
}

function toggleFullscreen() {
  const d = document;
  if (d.fullscreenElement) d.exitFullscreen?.();
  else d.documentElement.requestFullscreen?.().catch(() => {});
}

function checkMissionEnd() {
  const a = mission.active;
  if (!a || (a.status !== 'done' && a.status !== 'failed')) return;
  const p = sim.player;
  const ok = a.status === 'done';
  const reward = ok ? Math.round(a.def.reward * (sim.punctuality / 100) * (p.comfort / 100)) : 0;
  const result = {
    ok,
    id: a.id,
    title: a.def.title,
    icon: a.def.icon,
    reason: a.reason,
    time: a.elapsed,
    limit: a.def.timeLimit,
    reward,
    comfort: p.comfort,
    punctuality: sim.punctuality,
    maxSpeed: a.maxSpeed,
    maxCoupler: a.maxCoupler,
    km: sim.stats.km,
    energy: p.phys.energyKwh,
    regen: p.phys.regenKwh,
    spad: sim.stats.spad - a.spad0,
    overspeed: sim.stats.overspeed,
    goals: a.def.goals,
  };
  const rec = vault.recordMission(result); // banks the reward in the vault
  bankedBonus = ok ? reward : 0; // the runtime already added the same bonus to sim.cash
  // career progression
  if (ok) {
    const xp = 150 * a.def.difficulty;
    vault.addXp(xp);
    result.xp = xp;
    result.level = vault.vault.profile.level;
    // unlock the next train when its first mission is done
    const nextTrain = { 'golden-express': 'alpen', 'titan-heavy-haul': 'vista', 'alpine-panorama': 'aero', 'coastal-steam': 'zephyr', 'gorge-runaway': 'titan', 'transcontinental-dash': null, 'cargo-desert': null, 'shunting-yard': null }[a.id];
    if (nextTrain && !vault.isUnlocked('trains', nextTrain)) vault.unlock('trains', nextTrain);
    // unlock weather variants
    if (a.def.weather === 'fog' && !vault.isUnlocked('weather', 'fog')) vault.unlock('weather', 'fog');
    if (a.def.weather === 'midnightRain' && !vault.isUnlocked('weather', 'midnightRain')) vault.unlock('weather', 'midnightRain');
    // achievements
    if (rec.first) vault.unlockAchievement(`first-${a.id}`, `First completion: ${a.def.title}`);
    if (rec.newBest) vault.unlockAchievement(`best-${a.id}`, `New best time: ${a.def.title}`);
    const done = Object.values(vault.vault.missions).filter((m) => m.done > 0).length;
    if (done >= MISSIONS.length) vault.unlockAchievement('all-missions', 'All missions completed');
    if (vault.vault.profile.level >= 5) vault.unlockAchievement('veteran', 'Career level 5');
  }
  result.best = rec.best;
  result.newBest = rec.newBest;
  result.first = rec.first;
  state.result = result;
  state.screen = 'results';
  p.controls.throttle = 0;
  p.controls.brake = 0.7;
}

// ── public API ───────────────────────────────────────────────────────────────
const api = {
  state,
  MISSIONS,
  TRAINS,
  VEHICLES,
  FREIGHT_CARS,
  CONSIST_RULES,
  LOCO_IDS,
  WEATHER_PRESETS,
  CAMERA_MODES,
  get network() {
    return network;
  },
  get terrain() {
    return terrain;
  },
  get sim() {
    return sim;
  },
  get renderer() {
    return renderer;
  },
  get rig() {
    return rig;
  },
  get mission() {
    return mission;
  },
  get forge() {
    return forge;
  },
  get audio() {
    return audio;
  },

  async boot(canvasEl) {
    if (canvas) return;
    canvas = canvasEl;
    try {
      loading('Surveying the 48 km mainline…', 0.1);
      await tick();
      network = buildRailNetwork();
      loading('Raising mountains and cutting valleys…', 0.3);
      await tick();
      terrain = createTerrain(network);
      loading('Signalling and dispatch…', 0.5);
      await tick();
      sim = createSimulation(network);
      mission = createMissionRuntime(sim);
      loading('Laying track, catenary and city blocks…', 0.65);
      await tick();
      renderer = new RailRenderer(canvas, { network, terrain, quality: settings.quality });
      rig = new CameraRig(terrain);
      recorder = new ReplayRecorder(60, 60);
      state.gl = renderer.info;
      loading('Generating terrain around Neon Harbor…', 0.85);
      await tick();
      startDemo();
      renderer.prepare(demo.pose[0], demo.pose[2]);
      api.resize();
      state.ready = true;
      state.screen = 'menu';
      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('keyup', onKeyUp);
      window.addEventListener('blur', onBlur);
      last = performance.now();
      raf = requestAnimationFrame(frame);
    } catch (e) {
      console.error(e);
      state.error = String(e?.message || e);
    }
  },

  resize() {
    if (!renderer || !canvas) return;
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    renderer.resize(w, h, window.devicePixelRatio || 1);
  },

  look(dx, dy) {
    if (state.paused) return;
    rig?.look(dx, settings.invertLook ? -dy : dy);
  },
  zoom(delta) {
    if (state.paused) return;
    rig?.zoom(delta);
  },
  setTouch(v) {
    Object.assign(touch, v);
  },
  nextCamera,
  togglePause,
  toggleFullscreen,
  openOverlay(name) {
    state.overlay = name;
  },
  /** Open Rail-Forge with a saved spec pre-loaded. */
  openForge(spec) {
    state.forgeDraft = JSON.parse(JSON.stringify(spec));
    state.overlay = 'forge';
  },
  closeOverlay() {
    state.overlay = null;
  },

  /** Free roam with the current set-up. */
  startFreeRoam() {
    const s = state.setup;
    leaveForge();
    resetSession();
    const info = sim.stopInfo(s.station) ?? sim.stopInfo('harbor');
    sim.resetWorld({ trainId: s.trainId, consist: s.consist, weather: s.weather, ai: s.ai, edge: info.edge, s: info.s });
    applyWeather(s.weather, s.time);
    enterDrive('freeroam');
    pushFeed('info', `${sim.player.name} · ${WEATHER_PRESETS[sim.weatherId]?.label ?? ''}`);
  },

  startMission(id) {
    if (!missionById(id)) return false;
    leaveForge();
    resetSession();
    mission.start(id);
    enterDrive('mission');
    return true;
  },

  restart() {
    if (state.mode === 'mission') api.startMission(mission.active?.id);
    else if (state.mode === 'forge') api.startForge(forge?.spec ?? state.forgeSpec);
    else if (state.mode === 'freeroam') api.startFreeRoam();
  },

  /** Build a Rail-Forge edge from `spec`, wire it into the network and start on the approach to it. */
  startForge(spec) {
    leaveForge();
    resetSession();
    const edge = buildForgeRoute(network, spec, (x, z) => terrain.height(x, z));
    const attach = attachForgeEdge(network, edge);
    forge = { edge, attach, spec: JSON.parse(JSON.stringify(spec)) };
    state.forgeSpec = forge.spec;
    terrain.addEdge(edge); // cuttings, embankments and tunnel cover for the new line
    renderer.rebuildWorld(edgeBounds(edge));
    const n0 = network.nodes[edge.from];
    const eIn = n0.ins[0];
    const trainId = TRAINS[spec.trainKind] ? spec.trainKind : 'alpen';
    const consist = spec.consist?.length ? spec.consist : defaultConsist(trainId);
    sim.resetWorld({ trainId, consist, weather: state.setup.weather, ai: false, edge: eIn.id, s: Math.max(40, eIn.length - 420) });
    applyWeather(state.setup.weather, state.setup.time);
    n0.switchOut = attach.outIndex;
    sim.step(STEP);
    enterDrive('forge');
    pushFeed('info', `${n0.name} is set for ${edge.name} — ${Math.round(edge.length)} m of new line`);
    return edge;
  },

  setAutopilot(on) {
    const p = sim.player;
    if (!p || state.mode === 'mission' || state.mode === 'replay') {
      pushFeed('warn', 'Autopilot is not available here');
      return;
    }
    p.ai = on ? { dwell: 0, stopDwell: 14 } : null;
    if (!on) p.controls.throttle = 0;
    pushFeed('info', on ? 'Autopilot engaged — it drives to the next stop and obeys signals' : 'Autopilot off — you have the controls');
  },

  /** Save the last 20 s as a 30 Hz replay clip in the vault. */
  saveReplay() {
    const p = sim.player;
    if (!p || state.mode === 'replay') return null;
    const clip = recorder.export(`${p.name} · ${WEATHER_PRESETS[sim.weatherId]?.label ?? sim.weatherId}`);
    if (!clip || clip.count < 30) {
      pushFeed('warn', 'Drive a little longer before saving a replay');
      return null;
    }
    try {
      const rec = vault.saveReplay(thinReplay(clip, 20, 30), { weather: sim.weatherId });
      pushFeed('info', `Replay saved — ${rec.name} (${Math.round(rec.duration)} s)`);
      return rec;
    } catch (e) {
      pushFeed('warn', String(e?.message || e));
      return null;
    }
  },

  startReplay(id) {
    const data = vault.loadReplay(id);
    if (!data) return false;
    leaveForge();
    sim.clearTrains();
    applyWeather(data.weather ?? 'sunset', null);
    const vehicles = data.consist.map((v) => VEHICLES[v]).filter(Boolean);
    if (!vehicles.length) return false;
    const train = {
      id: 'replay',
      trainId: data.kind,
      name: data.name,
      info: TRAINS[data.kind] ?? TRAINS.alpen,
      vehicles,
      consist: { ids: data.consist, seats: 0, cargoT: 0 },
      pose: new Float32Array(vehicles.length * 7),
      phys: { speed: 0, slipping: false, sliding: false, maxCouplerKn: 0, powerKw: 0, brakeKn: 0, energyKwh: 0 },
      controls: { throttle: 0, sanding: false, lights: true, horn: false, notch: 0, independentBrake: 0, dynamicBrake: 0 },
      head: {},
      path: null,
      isPlayer: true,
      ai: null,
    };
    sim.trains.push(train);
    sim.player = train;
    replay = { data, train, t: 0, playing: true, rate: 1, pathT: 0 };
    state.replay = { t: 0, duration: data.duration, playing: true, rate: 1, name: data.name };
    state.mode = 'replay';
    state.screen = 'replay';
    state.overlay = null;
    state.paused = false;
    rig.setMode('cinema');
    rig.snap();
    updateReplay(0);
    renderer.prepare(train.pose[0], train.pose[2]);
    audio.unlock();
    return true;
  },
  replayControl(v) {
    if (!replay) return;
    if (v.playing !== undefined) replay.playing = v.playing;
    if (v.rate !== undefined) replay.rate = v.rate;
    if (v.t !== undefined) replay.t = clamp(v.t, 0, replay.data.duration);
    state.replay.playing = replay.playing;
    state.replay.rate = replay.rate;
  },

  /** Bank the session, drop any Rail-Forge edge and return to the menu backdrop. */
  leave() {
    const p = sim.player;
    if (p && state.mode !== 'replay') {
      const delta = sim.cash - 25000 - bankedBonus;
      if (delta > 0) vault.addCash(delta);
      vault.addKm(sim.stats.km, p.phys.energyKwh ?? 0);
    }
    if (state.mode === 'mission') mission.abort();
    replay = null;
    leaveForge();
    state.paused = false;
    state.result = null;
    state.overlay = null;
    startDemo();
    state.screen = 'menu';
    snapshot();
  },

  // ── set-up helpers used by the menu ──
  setTrain(trainId) {
    state.setup.trainId = trainId;
    state.setup.consist = defaultConsist(trainId);
  },
  setConsistCount(n) {
    const id = state.setup.trainId;
    const rule = CONSIST_RULES[id];
    const cur = state.setup.consist;
    n = clamp(Math.round(n), rule.min, rule.max);
    if (id === 'titan') {
      const locos = cur.filter((v) => v === 'titan').length;
      const pattern = ['tanker', 'hopper', 'boxcar', 'intermodal', 'gondola'];
      let cars = cur.filter((v) => v !== 'titan');
      while (cars.length < n) cars.push(pattern[cars.length % pattern.length]);
      cars = cars.slice(0, n);
      state.setup.consist = rule.build(n, { locos, cars });
    } else state.setup.consist = rule.build(n);
  },
  setLocos(n) {
    const cars = state.setup.consist.filter((id) => id !== 'titan');
    state.setup.consist = CONSIST_RULES.titan.build(cars.length, { locos: clamp(Math.round(n), 1, 3), cars });
  },
  toggleFreightCar(id) {
    const cars = state.setup.consist.filter((v) => v !== 'titan');
    const i = cars.indexOf(id);
    if (i >= 0) cars.splice(i, 1);
    else if (cars.length < CONSIST_RULES.titan.max) cars.push(id);
    const locos = state.setup.consist.filter((v) => v === 'titan').length;
    state.setup.consist = CONSIST_RULES.titan.build(cars.length, { locos, cars });
  },
  consistSummary() {
    const c = buildConsist(state.setup.consist);
    return { ...c, problems: validateConsist(state.setup.trainId, state.setup.consist) };
  },
  stations() {
    return network.stations.map((s) => ({ id: s.id, name: s.name }));
  },

  // ── Rail-Forge helpers ──
  forgePreview(spec) {
    const edge = buildForgeRoute(network, spec, (x, z) => terrain.height(x, z));
    let maxGrade = 0;
    let minLimit = Infinity;
    let minRadius = Infinity;
    for (let i = 0; i < edge.n; i++) {
      maxGrade = Math.max(maxGrade, Math.abs(edge.grade[i]));
      minLimit = Math.min(minLimit, edge.limit[i]);
      const k = Math.abs(edge.curv[i]);
      if (k > 1e-6) minRadius = Math.min(minRadius, 1 / k);
    }
    const ground = (x, z) => terrain.height(x, z);
    let viaduct = 0;
    let tunnel = 0;
    for (let i = 0; i < edge.n; i++) {
      if (edge.tunnel[i]) tunnel++;
      else if (edge.y[i] - 1 - ground(edge.x[i], edge.z[i]) > 0.7) viaduct++;
    }
    return { edge, length: edge.length, maxGrade: maxGrade * 100, minLimit, minRadius, viaduct: (viaduct / edge.n) * edge.length, tunnel: (tunnel / edge.n) * edge.length };
  },
  encodeRoute(spec) {
    const consist = (spec.consist ?? []).map((v) => (typeof v === 'string' ? VEHICLES[v] : v)).filter(Boolean);
    return encodeRouteCode({ ...spec, consist });
  },
  decodeRoute(code) {
    const d = decodeRouteCode(code);
    const all = Object.values(VEHICLES);
    return { ...d, consist: [...d.consistCodes].map((c) => all.find((v) => v.code === c)?.id).filter(Boolean) };
  },
};

function nearestPath(x, z, head) {
  let best = null;
  for (const id of network.mainIds) {
    const e = network.edges[id];
    const p = projectOnEdge(e, x, z);
    if (!best || p.dist < best.dist) best = { dist: p.dist, s: p.s, e };
  }
  edgeFrame(best.e, best.s, head);
  return { edges: [best.e], i: 0, s: best.s };
}

function updateReplay(dt) {
  const r = replay;
  if (!r) return;
  if (r.playing) {
    r.t += dt * r.rate;
    if (r.t > r.data.duration) r.t = 0;
  }
  const out = sampleReplay(r.data, r.t);
  r.train.pose.set(out.poses);
  r.train.phys.speed = out.speed;
  r.train.controls.throttle = out.speed > 0.5 ? 0.5 : 0;
  r.pathT -= dt;
  if (r.pathT <= 0) {
    r.pathT = 0.4;
    r.train.path = nearestPath(out.poses[0], out.poses[2], r.train.head);
  }
  state.replay.t = r.t;
  state.replay.duration = r.data.duration;
}

export function useGame() {
  return api;
}

if (typeof window !== 'undefined') window.__railhorizon = api;
