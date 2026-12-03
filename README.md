# RAIL-HORIZON: TRANSCONTINENTAL

A 3D rail simulation that runs in the browser and as an Android app. Drive a Shinkansen set, a
heavy freight consist or a steam express over a 48 km procedural mainline with five stations, a
gorge branch, AI traffic and signals; take on six dispatch missions; build your own routes in
Rail-Forge; record and replay runs; keep everything in a local vault with optional cloud sync.

Vue 3 + Vite, a WebGL2 renderer written for this project (no 3D engine), plain JavaScript.

| | |
|---|---|
| Web app | <https://rail-horizon.vercel.app> |
| Android app (APK) | [rail-horizon.apk](https://rail-horizon.vercel.app/rail-horizon.apk) — one tap, no store |
| Releases | <https://github.com/kennedy-blip/railhorizon/releases> |

The main menu has a **Download Android app** button that starts the APK download. The same link is
available as a short URL: `/download` on the web app. The signed APK is published next to the web
app (`public/rail-horizon.apk`, served as `/rail-horizon.apk`).

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # production build in dist/
npm run preview    # serve the build on http://localhost:4173
```

The game needs WebGL2 (OpenGL ES 3.0 on mobile). Keyboard, touch and gamepad are supported.

| Key | Action | Key | Action |
|---|---|---|---|
| `W` / `↑` | more power | `A` / `←` | release brakes |
| `D` / `→` | more brake | `S` / `↓` | reduce power / reverser |
| `Space` | emergency brake | `Q` / `E` | throw the switch at the next junction |
| `C` | camera | `H` | horn |
| `X` | sand | `T` | doors |
| `O` | autopilot | `P` | pause |

## What is in it

- **Trains** — Shinkansen-X9 (320 km/h), Titan SD90-AC with freight wagons, Alpen-4449, Vista 4-6-2
  steam. Adhesion (Davis resistance, railhead μ by weather, slip and slide), brake pipe and
  cylinder pressure, coupler slack and run-in/run-out forces.
- **Network** — 48 km loop, 23 edges, 12 nodes, stations, sidings, signals, line speeds from
  curvature and cant, a 620 m gorge bridge.
- **Missions** — six timed runs with their own rules (comfort, coupler load, sanding, runaway on the
  gorge branch, a five-leg transcontinental dash).
- **Rail-Forge** — draw a route between two throats, pin waypoints, and the solver lays out
  clothoid curves and a grade-limited profile, bores tunnels and raises viaducts, then reshapes the
  terrain around the new line. Save it to the vault or share it as a route code / QR.
- **Replay** — every run is recorded (position, speed and brake state per car) and can be played
  back from any camera.
- **Vault** — routes, replays, records and cash, stored in the browser. Export/import as JSON, or
  sync to a Supabase table (Vault → Sync; needs a project URL and anon key).

## Checks

```bash
npm test               # engine invariants (33 checks) + mission feasibility (6 scripted drives)
npm run test:engines   # network geometry, physics, forge solver, route codes, replay
npm run test:missions  # a scripted driver completes all six missions within their limits
npm run test:renderer  # headless WebGL2 smoke test, 9 frames (needs Chrome: --chrome <path>)
```

`scripts/verify-renderer.mjs` expects a Chrome/Chromium binary; pass `--chrome /path/to/chrome`
(and `--swiftshader` when there is no GPU) and `--shots <dir>` to keep the frames.

## Android app

The APK is a small WebView shell (`android/src/com/railhorizon/app/MainActivity.java`) around the
production web build. The build is served to the WebView from a private `https` origin, so the game
runs in a secure context with WebGL2, Web Audio and local storage. No Android Studio or Gradle is
needed:

```bash
npm run apk            # → dist/android/rail-horizon-<version>.apk
```

`scripts/bundle-apk.mjs` runs `vite build`, then `aapt2`, a Java compiler, `d8`, an alignment step
and `apksigner`. It uses an Android SDK when `ANDROID_HOME` is set and otherwise fetches the tools
into `.android-tools/` on first use (aapt2 and the platform stubs from npm, a Java runtime from
PyPI when no JDK is installed). The release is signed with `android/keystore/railhorizon-release.jks`,
created on the first build; the key and its password file are git-ignored — back them up, because
every update has to be signed with the same key. The signed build is also written to
`public/rail-horizon.apk`; commit it so the deployed site serves the same APK the menu links to.

Requirements: Android 8.0 (API 26) or newer, OpenGL ES 3.0. To install from the browser, allow
"install unknown apps" for the browser when Android asks.

The version lives in `src/version.js` and drives the menu label, the APK `versionName` /
`versionCode` and the download link. Icons are generated from `android/icon/*.svg` with
`npm run icons` (needs `npm i --no-save @resvg/resvg-js`).

## Deploy

`vercel.json` holds the Vercel settings (Vite, `npm run build`, output `dist/`, the `/download`
rewrite). Connect the repository to Vercel, or run `npx vercel --prod`.

## Layout

```
index.html, src/main.js, src/App.vue   entry point and screen switch
src/composables/                       game shell, settings, vault
src/components/                        HUD, menus, forge, vault, replay, touch controls
src/engines/                           simulation, network, terrain, renderer, missions, forge solver
src/shaders/                           GLSL ES 3.00 sources
src/services/                          storage, audio, Supabase client
android/                               Android shell, manifest, resources, icons
scripts/                               verifiers, APK bundler, icon generator
```

The `@capacitor/*` packages are kept as dependencies but the APK is not built with Capacitor.
