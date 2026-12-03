#version 300 es
precision highp float;
in float vAlpha;
out vec4 frag;
uniform vec4 uColor;
uniform float uRound;
void main() {
  float a = vAlpha * uColor.a;
  if (uRound > 0.5) {
    float d = length(gl_PointCoord * 2.0 - 1.0);
    a *= smoothstep(1.0, 0.35, d);
  }
  frag = vec4(uColor.rgb, a);
}
