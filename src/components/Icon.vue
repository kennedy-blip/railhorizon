<script>
import { h } from 'vue';

const S = (d) => ['path', { d }];
const C = (cx, cy, r) => ['circle', { cx, cy, r }];
const R = (x, y, width, height, rx) => ['rect', { x, y, width, height, rx }];

/** 24×24 line icons (own paths). `fill: true` icons are solid. */
export const ICONS = {
  dot: { els: [C(12, 12, 4)] },
  play: { fill: true, els: [S('M8 5v14l11-7z')] },
  pause: { els: [S('M8 5v14M16 5v14')], stroke: 3 },
  check: { els: [S('m5 12 5 5 9-10')] },
  close: { els: [S('M6 6l12 12M18 6 6 18')] },
  target: { els: [C(12, 12, 9), C(12, 12, 4), S('M12 1v4M12 19v4M1 12h4M19 12h4')] },
  branch: { els: [S('M6 3v18M18 3v4c0 6-12 4-12 11'), C(18, 3, 1.6), C(6, 21, 1.6)] },
  vault: { els: [R(3, 4, 18, 5, 1), S('M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4')] },
  gear: { els: [C(12, 12, 3.2), S('M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1')] },
  camera: { els: [R(3, 6, 12, 12, 2), S('m15 10 6-3v10l-6-3z')] },
  sound: { els: [S('M4 9v6h4l5 4V5L8 9z'), S('M16 9a4 4 0 0 1 0 6')] },
  mute: { els: [S('M4 9v6h4l5 4V5L8 9z'), S('m17 9 4 6M21 9l-4 6')] },
  star: { fill: true, els: [S('M12 2.6l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.5l-5.9 3.1 1.2-6.5L2.5 9.5l6.6-.9z')] },
  arrow: { els: [S('M12 4v16M6 14l6 6 6-6')] },
  sunset: { els: [S('M3 18h18M7 18a5 5 0 0 1 10 0M12 5v3M5 10l2 2M19 10l-2 2')] },
  rain: { els: [S('M7 15a4 4 0 0 1 .5-8 5.5 5.5 0 0 1 10.6 1.5A3.3 3.3 0 0 1 17 15z'), S('M8 18l-1 3M12 18l-1 3M16 18l-1 3')] },
  snow: { els: [S('M12 2v20M3.3 7l17.4 10M3.3 17 20.7 7M12 6l-2-2M12 6l2-2M12 18l-2 2M12 18l2 2')] },
  fog: { els: [S('M3 8h13M7 12h14M3 16h11M17 16h4')] },
  noon: { els: [C(12, 12, 4), S('M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1')] },
  train: { els: [R(5, 3, 14, 13, 3), S('M5 11h14M9 16l-2 4M15 16l2 4'), C(9, 13.5, 1), C(15, 13.5, 1)] },
  mountain: { els: [S('M3 20 10 6l4 7 2-3 5 10z')] },
  steam: { els: [S('M3 8h10a3 3 0 1 0-3-3M3 12h15a3 3 0 1 1-3 3M3 16h7')] },
  warning: { els: [S('M12 3 2 20h20zM12 10v5M12 17.4v.2')] },
  globe: { els: [C(12, 12, 9), S('M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18')] },
  download: { els: [S('M12 3v12M7 10l5 5 5-5M5 20h14')] },
  phone: { els: [R(7, 2.5, 10, 19, 2.2), S('M11 18.5h2')] },
};

/** Emoji used in the engine data → icon name. */
export const EMOJI_ICON = {
  '🌅': 'sunset',
  '🌧️': 'rain',
  '❄️': 'snow',
  '🌫️': 'fog',
  '☀️': 'noon',
  '🚂': 'train',
  '🏔️': 'mountain',
  '💨': 'steam',
  '⚠️': 'warning',
  '🌐': 'globe',
  '🎯': 'target',
  '🛠️': 'branch',
  '🗄️': 'vault',
  '⚙️': 'gear',
  '🎥': 'camera',
  '🔊': 'sound',
  '🔇': 'mute',
  '⏸': 'pause',
  '▶': 'play',
  '✔': 'check',
};

export const emojiIcon = (e) => EMOJI_ICON[e] ?? 'dot';

export default {
  name: 'Icon',
  props: {
    name: { type: String, required: true },
    size: { type: [Number, String], default: '1em' },
    stroke: { type: [Number, String], default: 0 },
  },
  setup(props) {
    return () => {
      const def = ICONS[props.name] ?? ICONS.dot;
      return h(
        'svg',
        {
          class: 'ico',
          viewBox: '0 0 24 24',
          width: props.size,
          height: props.size,
          fill: def.fill ? 'currentColor' : 'none',
          stroke: def.fill ? 'none' : 'currentColor',
          'stroke-width': props.stroke || def.stroke || 1.8,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
          'aria-hidden': 'true',
        },
        def.els.map(([tag, attrs]) => h(tag, attrs)),
      );
    };
  },
};
</script>
