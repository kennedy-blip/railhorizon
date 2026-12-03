#version 300 es
precision highp float;
//#include common
in vec3 vWorld;
in vec3 vNormal;
in vec3 vLocal;
in vec3 vSize;
in vec4 vColor;
in vec2 vUv;
in float vSeed;
out vec4 frag;
uniform int uMode; // 0 generic · 1 train paint · 2 building · 3 track · 4 sign
uniform vec3 uPaintBody;
uniform vec3 uPaintStripe;
uniform vec3 uPaintRoof;
uniform vec3 uPaintUnder;
uniform vec4 uPaintBands; // window y0, y1, stripe y0, y1
uniform vec3 uPaintDims; // roof y, under y, half width
uniform vec2 uPaintWinZ; // window band z range
uniform float uLight; // per-draw light multiplier (tunnel)
uniform float uClipZ; // > 0: discard vehicle geometry ahead of the driver's eye
uniform sampler2D uTex;

void main() {
  if (uClipZ > 0.0 && vLocal.z > uClipZ) discard;
  vec3 N = normalize(vNormal);
  vec3 V = normalize(uCamPos - vWorld);
  float dist = length(uCamPos - vWorld);
  vec3 base = pow(vColor.rgb, vec3(2.2));
  // vertex alpha: 0–0.5 emissive · 0.5–0.6 livery flag · 0.6–1 tunnel-interior flag
  float emissive = vColor.a < 0.5 ? vColor.a * 2.0 : 0.0;
  float gloss = 0.0;
  float paint = step(0.5, vColor.a);
  float tunnel = step(0.6, vColor.a);
  float dark = uMode == 0 ? tunnel : 0.0;

  if (uMode == 1 && paint > 0.5) {
    float y = vLocal.y;
    vec3 c = uPaintBody;
    if (y > uPaintDims.x) {
      c = uPaintRoof;
    } else if (y > uPaintBands.x && y < uPaintBands.y && abs(vLocal.x) > uPaintDims.z * 0.86 && vLocal.z > uPaintWinZ.x && vLocal.z < uPaintWinZ.y) {
      float seg = fract(vLocal.z / 1.92 + 0.5);
      float glass = step(0.13, seg) * step(seg, 0.87);
      vec3 glassCol = mix(vec3(0.012, 0.02, 0.035), uAmbSky * 0.9, 0.35);
      c = mix(c * 0.9, glassCol, glass);
      gloss = 0.55 * glass;
      emissive = glass * (0.05 + 0.5 * uNight) * step(0.35, hash12(floor(vec2(vLocal.z / 1.92 + 0.5, 3.0))));
    }
    if (y > uPaintBands.z && y < uPaintBands.w) c = uPaintStripe;
    if (y < uPaintDims.y) c = uPaintUnder;
    base = c;
    gloss = max(gloss, 0.12);
  } else if (uMode == 2) {
    float side = 1.0 - step(0.5, abs(N.y));
    vec3 tint = base;
    base = tint * 0.42;
    if (side > 0.5) {
      float h = abs(N.x) > abs(N.z) ? vLocal.z : vLocal.x;
      vec2 cell = vec2((h + 500.0) / 3.3, (vLocal.y + vSize.y * 0.5) / 3.5);
      vec2 f = fract(cell);
      float win = step(0.16, f.x) * step(f.x, 0.84) * step(0.22, f.y) * step(f.y, 0.8);
      float r = hash12(floor(cell) + vSeed * 97.0);
      float lit = step(1.0 - (0.06 + 0.55 * uNight), r);
      vec3 glow = mix(vec3(1.0, 0.72, 0.36), vec3(0.55, 0.82, 1.0), step(0.7, fract(r * 13.7)));
      float near = 1.0 - smoothstep(900.0, 3200.0, dist);
      base = mix(base, vec3(0.02, 0.035, 0.05), win * (0.55 + 0.45 * near));
      emissive = win * lit * (0.25 + 1.3 * uNight);
      base = mix(base, glow, win * lit);
      gloss = win * 0.5 * near;
    }
  } else if (uMode == 3) {
    float metal = step(0.3, vColor.a) * (1.0 - tunnel);
    float fade = (1.0 - smoothstep(70.0, 260.0, dist)) * (1.0 - tunnel);
    if (metal < 0.5 && abs(vUv.y) < 1.32) {
      float sl = step(0.4, fract(vUv.x / 0.62));
      base = mix(base, vec3(0.16, 0.15, 0.14), sl * fade * 0.9);
      base *= 1.0 - 0.22 * (1.0 - fade) * step(0.5, fract(vUv.x / 2.5));
    }
    gloss = metal * 0.9;
    base *= mix(1.0, 0.5, tunnel);
    base = mix(base, base * 0.55, uWet * (1.0 - metal));
    emissive = 0.0;
  } else if (uMode == 4) {
    vec4 t = texture(uTex, vUv);
    base = t.rgb * vColor.rgb;
    emissive = 0.75;
  }

  float ndl = max(dot(N, uSunDir), 0.0);
  vec3 amb = mix(uAmbGround, uAmbSky, N.y * 0.5 + 0.5);
  float light = mix(1.0, 0.16, dark) * uLight;
  vec3 col = base * (amb + uSunColor * ndl) * light;
  vec3 H = normalize(uSunDir + V);
  col += uSunColor * pow(max(dot(N, H), 0.0), 48.0) * gloss;
  col += uAmbSky * pow(1.0 - max(dot(N, V), 0.0), 3.0) * gloss * 0.6;
  col += base * emissive * (0.7 + 1.5 * uNight);
  col = applyFog(col, vWorld);
  frag = vec4(tonemap(col), 1.0);
}
