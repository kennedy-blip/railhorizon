// ── shared uniforms + helpers (included by every shader) ─────────────────────
uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbSky;
uniform vec3 uAmbGround;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uTime;
uniform float uNight;
uniform float uExposure;
uniform float uWet;
uniform float uCloud;
uniform vec2 uFarFade;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float hash13(vec3 p) {
  vec3 p3 = fract(vec3(p.xyz) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y + p3.z) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash12(i);
  float b = hash12(i + vec2(1.0, 0.0));
  float c = hash12(i + vec2(0.0, 1.0));
  float d = hash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm2(vec2 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    s += a * vnoise(p);
    p = p * 2.03 + vec2(17.3, -9.1);
    a *= 0.5;
  }
  return s;
}
float fbm3(vec3 p) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < 5; i++) {
    s += a * hash13(p);
    p = p * 2.1 + vec3(17.3, -9.1, 5.2);
    a *= 0.5;
  }
  return s;
}
vec3 skyBase(vec3 dir) {
  float t = clamp(dir.y, 0.0, 1.0);
  vec3 c = mix(uHorizon, uZenith, pow(t, 0.45));
  return mix(c, uFogColor, smoothstep(0.02, -0.22, dir.y));
}
/** Sun disc with glow and haze. Returns additional sky radiance. */
float sunGlow(vec3 dir, vec3 sunDir) {
  float sd = max(dot(dir, sunDir), 0.0);
  float disc = smoothstep(0.9994, 0.9998, sd) * 8.0;
  float glow = pow(sd, 120.0) * 1.6 + pow(sd, 18.0) * 0.4;
  float haze = pow(sd, 6.0) * 0.25;
  return vec3(disc + glow + haze);
}
/** Directional sun light with slight softening. */
vec3 sunLight(vec3 normal, vec3 viewDir, float gloss) {
  float ndl = max(dot(normal, uSunDir), 0.0);
  vec3 H = normalize(uSunDir + viewDir);
  float spec = pow(max(dot(normal, H), 0.0), 64.0 * (1.0 + gloss * 2.0));
  float rim = pow(1.0 - max(dot(normal, viewDir), 0.0), 3.0) * 0.4;
  return uSunColor * (ndl + spec * gloss * 1.4 + rim);
}
vec3 applyFog(vec3 col, vec3 world) {
  vec3 d = world - uCamPos;
  float dist = length(d);
  float f = 1.0 - exp(-pow(dist * uFogDensity, 1.25));
  f = max(f, smoothstep(uFarFade.x, uFarFade.y, dist));
  return mix(col, skyBase(d / max(dist, 1e-3)), clamp(f, 0.0, 1.0));
}
/** Height-aware fog: denser near the ground, clearer above. */
vec3 applyFogH(vec3 col, vec3 world, float groundHeight) {
  vec3 d = world - uCamPos;
  float dist = length(d);
  float relH = world.y - groundHeight;
  float hFog = exp(-relH * 0.003);
  float f = (1.0 - exp(-pow(dist * uFogDensity * hFog, 1.25)));
  f = max(f, smoothstep(uFarFade.x, uFarFade.y, dist));
  return mix(col, skyBase(d / max(dist, 1e-3)), clamp(f, 0.0, 1.0));
}
vec3 tonemap(vec3 c) {
  c *= uExposure;
  c = (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14);
  return pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2));
}
