/** Slow air is blue, undisturbed air white, fast air yellow. Shared by the smoke, the car's skin and the key. */
export const AIR_RAMP = /* glsl */ `
  vec3 airRamp(float t) {
    vec3 cold = mix(vec3(0.02, 0.10, 0.62), vec3(0.10, 0.42, 0.95), clamp(t + 1.0, 0.0, 1.0) * 1.2);
    vec3 warm = mix(vec3(1.0, 0.62, 0.05), vec3(0.95, 0.22, 0.01), clamp(t - 0.55, 0.0, 1.0) * 1.6);
    return mix(vec3(0.80, 0.84, 0.88), t < 0.0 ? cold : warm, smoothstep(0.04, 0.55, abs(t)));
  }
`;
