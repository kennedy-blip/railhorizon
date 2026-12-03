#version 300 es
precision highp float;
layout(location = 0) in vec3 aSeed;
layout(location = 1) in float aEnd;
uniform mat4 uViewProj;
uniform vec3 uCamPos;
uniform vec3 uBox;
uniform vec3 uVelocity;
uniform float uTime;
uniform float uStretch;
uniform float uSize;
out float vAlpha;
void main() {
  float speed = 0.8 + 0.4 * fract(aSeed.x * 91.7 + aSeed.z * 13.3);
  vec3 p = aSeed * uBox + uVelocity * uTime * speed;
  p = mod(p - uCamPos + uBox * 0.5, uBox) - uBox * 0.5 + uCamPos;
  float d = length(p - uCamPos);
  p -= normalize(uVelocity) * aEnd * uStretch * speed;
  vAlpha = (1.0 - aEnd) * smoothstep(uBox.x * 0.5, uBox.x * 0.32, d);
  gl_Position = uViewProj * vec4(p, 1.0);
  gl_PointSize = clamp(uSize / max(d, 1.0), 1.0, 9.0);
}
