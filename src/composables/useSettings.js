import { reactive, watch } from 'vue';
import { storage } from '../services/storage.js';

const DEFAULTS = {
  quality: 'medium', // low | medium | high
  units: 'kmh', // kmh | mph
  master: 0.8,
  engine: 0.8,
  ambience: 0.7,
  ui: 0.6,
  muted: false,
  invertLook: false,
  showFps: false,
  minimap: true,
  touch: 'auto', // auto | on | off
  camera: 'chase',
  hints: true,
};

const settings = reactive({ ...DEFAULTS, ...storage.get('settings', {}) });
watch(
  settings,
  (v) => {
    storage.set('settings', { ...v });
  },
  { deep: true },
);

export function useSettings() {
  return {
    settings,
    DEFAULTS,
    reset() {
      Object.assign(settings, DEFAULTS);
    },
  };
}
