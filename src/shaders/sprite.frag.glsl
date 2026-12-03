#version 300 es
precision highp float;
//#include common
in vec2 vUv;
in vec4 vColor;
in float vShade;
in float vAlpha;
in float vFog;
out vec4 frag;
uniform float uSoft;
uniform float uSolid; // 1 = alpha blended · 0 = additive (premultiplied output)
void main() {
  float d = length(vUv * 2.0);
  float a = smoothstep(1.0, uSoft, d) * vAlpha * vColor.a;
  if (a < 0.004) discard;
  vec3 col = vColor.rgb * (mix(uAmbGround, uAmbSky, 0.7) + uSunColor * vShade);
  col = mix(col, uFogColor, vFog);
  a *= 1.0 - vFog * 0.85;
  frag = vec4(tonemap(col) * a, a * uSolid);
}
