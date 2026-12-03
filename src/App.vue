<script setup>
import { useGame } from './composables/useGame.js';
import GameCanvas from './components/GameCanvas.vue';
import MenuView from './components/MenuView.vue';
import HudView from './components/HudView.vue';
import MissionView from './components/MissionView.vue';
import ForgeView from './components/ForgeView.vue';
import VaultView from './components/VaultView.vue';
import SettingsView from './components/SettingsView.vue';
import ResultsView from './components/ResultsView.vue';
import ReplayView from './components/ReplayView.vue';

const game = useGame();
const s = game.state;
</script>

<template>
  <div class="app">
    <GameCanvas />

    <div v-if="s.error" class="boot">
      <div class="box">
        <h1>RAIL-<span>HORIZON</span></h1>
        <p style="margin-top: 14px; color: var(--red)">{{ s.error }}</p>
        <p class="dim" style="margin-top: 10px">RAIL-HORIZON needs a browser with WebGL 2 (current Chrome, Edge, Firefox or Safari).</p>
        <button class="btn" style="margin-top: 16px" @click="location.reload()">Reload</button>
      </div>
    </div>
    <div v-else-if="!s.ready" class="boot">
      <div class="box">
        <h1>RAIL-<span>HORIZON</span></h1>
        <div class="bar"><i :style="{ width: `${Math.round(s.progress * 100)}%` }" /></div>
        <p class="dim">{{ s.loading }}</p>
      </div>
    </div>

    <template v-else>
      <MenuView v-if="s.screen === 'menu'" />
      <HudView v-else-if="s.screen === 'drive' || s.screen === 'results'" />
      <ReplayView v-else-if="s.screen === 'replay'" />
      <ResultsView v-if="s.screen === 'results'" />

      <MissionView v-if="s.overlay === 'missions'" />
      <ForgeView v-else-if="s.overlay === 'forge'" />
      <VaultView v-else-if="s.overlay === 'vault'" />
      <SettingsView v-else-if="s.overlay === 'settings'" />
    </template>
  </div>
</template>
