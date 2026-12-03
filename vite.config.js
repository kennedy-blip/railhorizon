import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { fileURLToPath, URL } from 'node:url';

// RAIL-HORIZON: TRANSCONTINENTAL — Vite 6 configuration
export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: { host: '0.0.0.0', port: 5173, allowedHosts: true },
  preview: { host: '0.0.0.0', port: 4173, allowedHosts: true },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1600,
    rollupOptions: {
      output: {
        manualChunks: {
          engines: ['./src/engines/railNetworkModel.js', './src/engines/railWorldTerrain.js', './src/engines/routeBuilderReplayEngine.js'],
        },
      },
    },
  },
});
