#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec4 aColor;
uniform mat4 uViewProj;
uniform vec3 uTileOrigin;
out vec3 vWorld;
out vec3 vNormal;
out vec4 vColor;
void main() {
  vec3 w = aPos + uTileOrigin;
  vWorld = w;
  vNormal = aNormal;
  vColor = aColor;
  gl_Position = uViewProj * vec4(w, 1.0);
}
