#version 300 es
precision highp float;
//#include common
in vec3 vWorld;
out vec4 frag;
uniform float uWave;
void main() {
  vec3 toCam = uCamPos - vWorld;
  float dist = length(toCam);
  vec3 V = toCam / max(dist, 1e-3);
  vec2 p = vWorld.xz;
  float n1 = vnoise(p * 0.055 + vec2(uTime * 0.33, uTime * 0.21));
  float n2 = vnoise(p * 0.21 - vec2(uTime * 0.52, -uTime * 0.31));
  float n3 = vnoise(p * 0.011 + vec2(uTime * 0.05, 0.0));
  float amp = uWave * (1.0 - smoothstep(2500.0, 9000.0, dist) * 0.8);
  vec3 N = normalize(vec3(((n1 - 0.5) * 0.3 + (n2 - 0.5) * 0.16) * amp, 1.0, ((n2 - 0.5) * 0.3 - (n1 - 0.5) * 0.16) * amp));
  float fres = 0.03 + 0.97 * pow(1.0 - max(dot(V, N), 0.0), 5.0);
  vec3 R = reflect(-V, N);
  R.y = abs(R.y);
  float sd = max(dot(R, uSunDir), 0.0);
  vec3 refl = skyBase(R) + uSunColor * (pow(sd, 180.0) * 2.2 + pow(sd, 12.0) * 0.08);
  float la = dot(uAmbSky, vec3(0.3, 0.5, 0.2));
  float ls = dot(uSunColor, vec3(0.3, 0.5, 0.2));
  vec3 deep = vec3(0.016, 0.085, 0.14) * (la * 2.2 + ls * 0.2) * (0.8 + 0.4 * n3);
  vec3 col = mix(deep, refl, clamp(fres + 0.1, 0.0, 1.0));
  col = applyFog(col, vWorld);
  float alpha = mix(0.8, 0.985, clamp(fres + smoothstep(200.0, 2200.0, dist), 0.0, 1.0));
  frag = vec4(tonemap(col), alpha);
}
