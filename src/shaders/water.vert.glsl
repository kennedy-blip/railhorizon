#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
uniform mat4 uViewProj;
uniform vec3 uCamPos;
out vec3 vWorld;
void main() {
  vec3 w = vec3(aPos.x + uCamPos.x, 0.0, aPos.z + uCamPos.z);
  vWorld = w;
  gl_Position = uViewProj * vec4(w, 1.0);
}
