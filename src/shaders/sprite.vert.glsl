#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 iCenter; // xyz, size
layout(location = 2) in vec4 iAxisX; // xyz, alpha
layout(location = 3) in vec4 iAxisY; // xyz, shade
layout(location = 4) in vec4 iColor;
uniform mat4 uViewProj;
uniform vec3 uCamPos;
uniform float uFogDensity;
out float vFog;
out vec2 vUv;
out vec4 vColor;
out float vShade;
out float vAlpha;
void main() {
  vec3 w = iCenter.xyz + iAxisX.xyz * (aCorner.x * iCenter.w) + iAxisY.xyz * (aCorner.y * iCenter.w);
  vUv = aCorner;
  vColor = iColor;
  vShade = iAxisY.w;
  vAlpha = iAxisX.w;
  vFog = 1.0 - exp(-pow(length(w - uCamPos) * uFogDensity, 1.25));
  gl_Position = uViewProj * vec4(w, 1.0);
}
