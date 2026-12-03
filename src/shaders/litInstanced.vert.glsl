#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec4 aColor;
layout(location = 3) in vec2 aUv;
layout(location = 4) in mat4 aInst;
layout(location = 8) in vec4 aTint;
uniform mat4 uViewProj;
out vec3 vWorld;
out vec3 vNormal;
out vec3 vLocal;
out vec3 vSize;
out vec4 vColor;
out vec2 vUv;
out float vSeed;
void main() {
  vSeed = aTint.a;
  vec4 w = aInst * vec4(aPos, 1.0);
  vec3 size = vec3(length(aInst[0].xyz), length(aInst[1].xyz), length(aInst[2].xyz));
  vWorld = w.xyz;
  vNormal = normalize(mat3(aInst) * (aNormal / (size * size)));
  vLocal = aPos * size;
  vSize = size;
  vColor = vec4(aColor.rgb * pow(aTint.rgb, vec3(0.4545)), aColor.a); // instance tints are linear
  vUv = aUv;
  gl_Position = uViewProj * w;
}
