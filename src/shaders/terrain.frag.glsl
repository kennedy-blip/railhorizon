#version 300 es
precision highp float;
//#include common
in vec3 vWorld;
in vec3 vNormal;
in vec4 vColor;
out vec4 frag;
void main() {
  vec3 N = normalize(vNormal);
  vec3 albedo = pow(vColor.rgb, vec3(2.2)); // terrain surface colours are authored in sRGB
  float dist = length(uCamPos - vWorld);
  float detail = vnoise(vWorld.xz * 0.31) * 0.55 + vnoise(vWorld.xz * 0.043) * 0.45;
  float fade = 1.0 - smoothstep(150.0, 1400.0, dist);
  albedo *= 1.0 + (detail - 0.5) * (0.18 + 0.34 * fade);
  albedo *= mix(1.0, 0.66, uWet * (1.0 - vColor.a));
  // height-based tint: rock at high elevation, snow on alpine peaks
  float h = vWorld.y;
  float rock = smoothstep(120.0, 180.0, h);
  float snow = smoothstep(160.0, 220.0, h) * (1.0 - rock * 0.5);
  vec3 rockCol = vec3(0.55, 0.42, 0.35);
  vec3 snowCol = vec3(0.92, 0.95, 1.0);
  albedo = mix(albedo, rockCol, rock * 0.6);
  albedo = mix(albedo, snowCol, snow * 0.8);
  float ndl = max(dot(N, uSunDir), 0.0);
  vec3 amb = mix(uAmbGround, uAmbSky, N.y * 0.5 + 0.5);
  vec3 col = albedo * (amb + uSunColor * ndl);
  vec3 V = normalize(uCamPos - vWorld);
  col += vColor.a * uSunColor * pow(max(dot(reflect(-uSunDir, N), V), 0.0), 28.0) * 0.35;
  // contact shadow in crevices
  float ao = 1.0 - 0.25 * pow(1.0 - N.y, 2.0);
  col *= ao;
  col = applyFogH(col, vWorld, 0.0);
  frag = vec4(tonemap(col), 1.0);
}
