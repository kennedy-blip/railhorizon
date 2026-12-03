<script setup>
import { useGame } from '../composables/useGame.js';
import { useSettings } from '../composables/useSettings.js';
import Icon from './Icon.vue';

const game = useGame();
const { settings, DEFAULTS, reset } = useSettings();
</script>

<template>
  <div class="overlay">
    <div class="sheet" style="width: min(680px, 100%)">
      <header>
        <div class="title"><Icon name="gear" /> Settings</div>
        <button class="btn small" @click="game.closeOverlay()">Close</button>
      </header>
      <div class="body scroll stack">
        <div class="row wrap">
          <div class="field grow">
            <label>Graphics quality</label>
            <div class="row wrap">
              <button v-for="q in ['low', 'medium', 'high']" :key="q" class="chip" :class="{ on: settings.quality === q }" @click="settings.quality = q">{{ q }}</button>
            </div>
            <small class="dim">Applies after the next restart of the app.</small>
          </div>
          <div class="field grow">
            <label>Speed units</label>
            <div class="row wrap">
              <button v-for="u in ['kmh', 'mph']" :key="u" class="chip" :class="{ on: settings.units === u }" @click="settings.units = u">{{ u === 'kmh' ? 'km/h' : 'mph' }}</button>
            </div>
          </div>
          <div class="field grow">
            <label>Touch controls</label>
            <div class="row wrap">
              <button v-for="t in ['auto', 'on', 'off']" :key="t" class="chip" :class="{ on: settings.touch === t }" @click="settings.touch = t">{{ t }}</button>
            </div>
          </div>
        </div>

        <div class="row wrap">
          <div class="field grow">
            <label>Master volume — {{ Math.round(settings.master * 100) }} %</label>
            <input v-model.number="settings.master" type="range" min="0" max="1" step="0.05" />
          </div>
          <div class="field grow">
            <label>Engine — {{ Math.round(settings.engine * 100) }} %</label>
            <input v-model.number="settings.engine" type="range" min="0" max="1" step="0.05" />
          </div>
        </div>
        <div class="row wrap">
          <div class="field grow">
            <label>Ambience — {{ Math.round(settings.ambience * 100) }} %</label>
            <input v-model.number="settings.ambience" type="range" min="0" max="1" step="0.05" />
          </div>
          <div class="field grow">
            <label>Interface — {{ Math.round(settings.ui * 100) }} %</label>
            <input v-model.number="settings.ui" type="range" min="0" max="1" step="0.05" />
          </div>
        </div>

        <div class="row wrap" style="gap: 18px">
          <label class="row"><input v-model="settings.muted" type="checkbox" /> Mute all</label>
          <label class="row"><input v-model="settings.invertLook" type="checkbox" /> Invert vertical look</label>
          <label class="row"><input v-model="settings.showFps" type="checkbox" /> Show frame rate</label>
          <label class="row"><input v-model="settings.minimap" type="checkbox" /> Minimap</label>
          <label class="row"><input v-model="settings.hints" type="checkbox" /> Key hints</label>
        </div>

        <div class="field">
          <label>Default camera</label>
          <div class="row wrap">
            <button v-for="c in game.CAMERA_MODES" :key="c.id" class="chip" :class="{ on: settings.camera === c.id }" @click="settings.camera = c.id">{{ c.label }}</button>
          </div>
        </div>

        <div class="divider" />
        <div class="row">
          <button class="btn" @click="game.toggleFullscreen()">Toggle fullscreen</button>
          <span class="grow" />
          <button class="btn danger" @click="reset()">Restore defaults</button>
        </div>
        <p class="dim" style="font-size: 0.8rem">Defaults: {{ Object.entries(DEFAULTS).map(([k, v]) => `${k}=${v}`).join(' · ') }}</p>
      </div>
    </div>
  </div>
</template>
