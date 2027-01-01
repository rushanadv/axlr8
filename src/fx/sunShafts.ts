import * as THREE from 'three';
import { BlendFunction, Effect, EffectAttribute } from 'postprocessing';
import { SUN_DIR, SUN_INTENSITY, sunUniforms } from '../world/atmosphere';

const SHAFTS = /* glsl */ `
  uniform vec3 uSun;   // where the sun stands on the screen, and how strongly the light shows
  uniform vec3 uTint;
  uniform float uAspect;
  void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
    if (uSun.z < 0.004) { outputColor = inputColor; return; }
    // Walk toward the sun and count how much open sky lies on the way
    vec2 way = (uSun.xy - uv) * 0.82;
    float turn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float open = 0.0;
    for (int i = 0; i < 12; i++) {
      float k = (float(i) + turn) / 12.0;
      vec2 p = uv + way * k;
      if (abs(p.x - 0.5) > 0.5 || abs(p.y - 0.5) > 0.5) { open += 0.45; continue; }
      open += step(0.99999, readDepth(p)) * (1.0 - 0.35 * k);
    }
    vec2 d = (uv - uSun.xy) * vec2(uAspect, 1.0);
    float near = exp(-dot(d, d) * 1.7);
    // Haze gathers with distance: nothing lies in front of the car. Open sky has its own glow already
    float ground = mix(1.0 - exp(getViewZ(depth) * 0.022), 0.18, step(0.99999, depth));
    outputColor = vec4(inputColor.rgb + uTint * (open / 12.0 * near * uSun.z * ground), inputColor.a);
  }
`;

/** Beams of sunlight in the haze between trees and houses. Reads only the depth, so it shares the grading pass. */
export class SunShafts extends Effect {
  private readonly at = new THREE.Vector3();
  private readonly way = new THREE.Vector3();

  constructor(private readonly view: THREE.PerspectiveCamera) {
    super('SunShafts', SHAFTS, {
      blendFunction: BlendFunction.NORMAL,
      attributes: EffectAttribute.DEPTH,
      uniforms: new Map<string, THREE.Uniform>([
        ['uSun', new THREE.Uniform(new THREE.Vector3())],
        ['uTint', new THREE.Uniform(new THREE.Vector3())],
        ['uAspect', new THREE.Uniform(1)],
      ]),
    });
  }

  /** `strength` is 0 indoors and in tunnels. */
  track(strength: number): void {
    const { view, at, way } = this;
    view.getWorldDirection(way);
    const facing = way.dot(SUN_DIR);
    at.copy(view.position).addScaledVector(SUN_DIR, 1000).project(view);
    const sun = this.uniforms.get('uSun')!.value as THREE.Vector3;
    sun.set(at.x * 0.5 + 0.5, at.y * 0.5 + 0.5, strength * THREE.MathUtils.smoothstep(facing, 0.35, 0.8));
    this.uniforms.get('uAspect')!.value = view.aspect;
    (this.uniforms.get('uTint')!.value as THREE.Vector3).copy(sunUniforms.uSunColor.value).multiplyScalar(0.62 / SUN_INTENSITY);
  }
}
