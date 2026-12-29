import * as THREE from 'three';
import { BlendFunction, Effect, EffectAttribute } from 'postprocessing';
import { LOT, type Lot } from '../game/lot';
import { SUN_DIR, sunUniforms } from '../world/atmosphere';

const BEAMS = /* glsl */ `
  uniform mat4 uBack;        // from the screen to the world
  uniform vec3 uEye;
  uniform vec4 uPlace;       // where the car park stands, and which way it faces
  uniform vec2 uRoof;        // height of its deck and its ceiling
  uniform float uOn;
  uniform vec3 uSunWay;
  uniform highp sampler2DShadow uShade;
  uniform mat4 uShadeAt;

  void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
    if (uOn < 0.01) { outputColor = inputColor; return; }
    vec4 far = uBack * vec4(vec3(uv, depth) * 2.0 - 1.0, 1.0);
    vec3 ray = far.xyz / far.w - uEye;
    float len = length(ray);
    ray /= len;
    float reach = min(len, 30.0);
    float turn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float lit = 0.0;
    const int STEPS = 22;
    for (int i = 0; i < STEPS; i++) {
      vec3 p = uEye + ray * reach * (float(i) + turn) / float(STEPS);
      vec2 d = p.xz - uPlace.xy;
      float u = dot(d, uPlace.zw);
      float v = d.x * uPlace.w - d.y * uPlace.z;
      // Dust hangs under the roof only
      if (p.y > uRoof.y || p.y < uRoof.x || v > ${LOT.far.toFixed(1)} || v < ${LOT.near.toFixed(1)} || u < ${LOT.from.toFixed(1)} || u > ${LOT.to.toFixed(1)}) continue;
      vec3 k = (uShadeAt * vec4(p, 1.0)).xyz;
      if (any(lessThan(k, vec3(0.01))) || any(greaterThan(k, vec3(0.99)))) continue;
      lit += texture(uShade, k);
    }
    float toward = max(dot(ray, uSunWay), 0.0);
    float glow = lit / float(STEPS) * reach * (0.0045 + 0.046 * toward * toward * toward) * uOn;
    outputColor = vec4(inputColor.rgb + vec3(1.0, 0.76, 0.48) * glow, inputColor.a);
  }
`;

/** The low sun made visible in the dust of the car park: read from the sharp shadow map, so every slat throws a beam. */
export class RoofBeams extends Effect {
  private readonly at: Lot;

  constructor(private readonly view: THREE.PerspectiveCamera, lot: Lot) {
    super('RoofBeams', BEAMS, {
      blendFunction: BlendFunction.NORMAL,
      attributes: EffectAttribute.DEPTH,
      uniforms: new Map<string, THREE.Uniform>([
        ['uBack', new THREE.Uniform(new THREE.Matrix4())],
        ['uEye', new THREE.Uniform(new THREE.Vector3())],
        ['uPlace', new THREE.Uniform(new THREE.Vector4(lot.x, lot.z, lot.fx, lot.fz))],
        ['uRoof', new THREE.Uniform(new THREE.Vector2(lot.y + LOT.high, lot.y + LOT.high + LOT.clear))],
        ['uOn', new THREE.Uniform(0)],
        ['uSunWay', new THREE.Uniform(SUN_DIR)],
        ['uShade', new THREE.Uniform(null)],
        ['uShadeAt', new THREE.Uniform(sunUniforms.uNearShadowMat.value)],
      ]),
    });
    this.at = lot;
  }

  override update(): void {
    const { view, uniforms, at } = this;
    const p = view.position;
    const near = at.contains(p.x, p.z) && p.y < at.y + LOT.high + LOT.clear;
    const on = uniforms.get('uOn')!;
    on.value += ((near ? 1 : 0) - (on.value as number)) * 0.12;
    if ((on.value as number) < 0.01) return;
    uniforms.get('uShade')!.value = sunUniforms.uNearShadow.value;
    (uniforms.get('uEye')!.value as THREE.Vector3).copy(p);
    (uniforms.get('uBack')!.value as THREE.Matrix4).multiplyMatrices(view.matrixWorld, view.projectionMatrixInverse);
  }
}
