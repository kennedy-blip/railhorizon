#version 300 es
precision highp float;
//#include common
in vec2 vNdc;
out vec4 frag;
uniform mat4 uInvViewProj;
uniform float uStars;
void main() {
  vec4 p = uInvViewProj * vec4(vNdc, 1.0, 1.0);
  vec3 dir = normalize(p.xyz / p.w - uCamPos);
  vec3 col = skyBase(dir);
  // sun disc + glow + haze
  col += uSunColor * sunGlow(dir, uSunDir);
  // horizon glow band
  float hg = smoothstep(0.0, 0.15, dir.y) * (1.0 - smoothstep(0.15, 0.5, dir.y));
  col += uHorizon * 0.45 * hg;
  // zenith brightening at night
  if (uNight > 0.01) {
    col *= mix(1.0, 0.18, uNight);
  }
  if (uStars > 0.01 && dir.y > 0.0) {
    vec2 g = floor(dir.xz / (dir.y + 0.35) * 220.0);
    float h = hash12(g);
    col += vec3(0.85, 0.9, 1.0) * step(0.997, h) * uStars * smoothstep(0.02, 0.3, dir.y) * (0.5 + 0.5 * fract(h * 731.0));
  }
  if (dir.y > 0.0) {
    float sd = max(dot(dir, uSunDir), 0.0);
    vec2 uv = dir.xz / (dir.y + 0.13) * 1.3 + uTime * vec2(0.0035, 0.0012);
    float d = fbm2(uv);
    float cov = smoothstep(0.92 - uCloud * 0.62, 1.12 - uCloud * 0.5, d + 0.22);
    vec3 lit = uHorizon * 0.75 + uSunColor * 0.22;
    vec3 shade = uAmbSky * 1.25 + uAmbGround * 0.5;
    float sd = max(dot(dir, uSunDir), 0.0);
    vec3 cc = mix(shade, lit, clamp(0.35 + 0.65 * pow(sd, 2.0), 0.0, 1.0));
    col = mix(col, cc, cov * smoothstep(0.0, 0.2, dir.y) * 0.88);
  }
  frag = vec4(tonemap(col), 1.0);
}
