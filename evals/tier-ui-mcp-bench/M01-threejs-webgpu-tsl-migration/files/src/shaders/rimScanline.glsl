// Legacy WebGL GLSL fragment shader to port to Three.js r187 WebGPU TSL (three/tsl)
uniform float uTime;
uniform vec3 uRimColor;
uniform float uRimPower;
uniform float uScanSpeed;

varying vec3 vNormalView;
varying vec3 vViewPosition;
varying vec3 vWorldPosition;

void main() {
  vec3 N = normalize(vNormalView);
  vec3 V = normalize(vViewPosition);
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), uRimPower);
  float scan = smoothstep(0.65, 1.0, sin(vWorldPosition.y * 14.0 - uTime * uScanSpeed) * 0.5 + 0.5);
  vec3 emissive = uRimColor * (fresnel * 1.4 + scan * fresnel * 0.9);
  gl_FragColor = vec4(emissive, 1.0);
}
