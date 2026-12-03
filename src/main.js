import { createApp } from 'vue';
import App from './App.vue';
import { APK_URL } from './version.js';
import './styles/main.css';

// /download (or ?download=apk) is the one-tap link for the Android build: it starts the download at once.
const path = window.location.pathname.replace(/\/+$/, '');
if (path === '/download' || new URLSearchParams(window.location.search).get('download') === 'apk') {
  window.location.replace(APK_URL);
} else {
  createApp(App).mount('#app');
}
