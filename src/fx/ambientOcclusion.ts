import * as THREE from 'three';
import { BlendFunction, Effect, EffectAttribute } from 'postprocessing';

const TAPS = 11;

const QUAD = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 1.0, 1.0); }
`;

/** Shade gathered from the depth buffer (after McGuire's scalable ambient obscurance). Writes shade and distance. */
const GATHER = /* glsl */ `
  uniform sampler2D tDepth;
  uniform vec4 uLens;   // tan of half the view, across and up; near and far
  uniform vec2 uTexel;
  uniform vec2 uFull;
  uniform float uScale; // pixels that one metre covers at one metre away
  varying vec2 vUv;
  const float REACH = 1.5;
  float far(vec2 uv) {
    float d = texture2D(tDepth, uv).r;
    return uLens.z * uLens.w / (uLens.w - d * (uLens.w - uLens.z));
  }
  // Half-size pixels fall exactly between depth texels, so step onto one: its depth and its place must agree
  vec3 at(vec2 uv) { uv = (floor(uv * uFull) + 0.5) / uFull; float z = far(uv); return vec3((uv * 2.0 - 1.0) * uLens.xy * z, -z); }
  void main() {
    vec3 p = at(vUv);
    float z = -p.z;
    if (z > 90.0) { gl_FragColor = vec4(1.0, z, 0.0, 1.0); return; }
    vec2 ex = vec2(uTexel.x, 0.0), ey = vec2(0.0, uTexel.y);
    vec3 r = at(vUv + ex) - p, l = p - at(vUv - ex), u = at(vUv + ey) - p, d = p - at(vUv - ey);
    vec3 n = normalize(cross(abs(r.z) < abs(l.z) ? r : l, abs(u.z) < abs(d.z) ? u : d));
    // A repeating 4 by 4 pattern, which the blur after this averages away exactly
    vec2 cell = mod(floor(gl_FragCoord.xy), 4.0);
    float turn = mod(cell.x * 5.0 + cell.y * 7.0 + cell.x * cell.y * 3.0, 16.0) / 16.0;
    float disc = min(REACH * uScale / z, 70.0);
    float sum = 0.0;
    for (int i = 0; i < ${TAPS}; i++) {
      float a = (float(i) + turn) / ${TAPS}.0;
      float w = a * 6.2831853 * 3.0 + turn * 6.2831853;
      vec3 v = at(vUv + vec2(cos(w), sin(w)) * a * disc * uTexel) - p;
      float vv = dot(v, v);
      float f = max(REACH * REACH - vv, 0.0);
      sum += f * f * f * max((dot(v, n) - 0.015 - 0.002 * z) / (vv + 0.02), 0.0);
    }
    float shade = max(0.3, 1.0 - sum * 2.6 / (pow(REACH, 6.0) * ${TAPS}.0));
    gl_FragColor = vec4(mix(shade, 1.0, smoothstep(45.0, 90.0, z)), z, 0.0, 1.0);
  }
`;

const BLUR = /* glsl */ `
  uniform sampler2D tShade;
  uniform vec2 uTexel;
  varying vec2 vUv;
  void main() {
    float z = texture2D(tShade, vUv).g;
    float sum = 0.0, total = 0.0;
    for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) {
      vec2 s = texture2D(tShade, vUv + (vec2(float(x), float(y)) - 1.5) * uTexel).rg;
      float w = max(0.001, 1.0 - abs(s.g - z) * 6.0 / (1.0 + z * 0.35));
      sum += s.r * w; total += w;
    }
    gl_FragColor = vec4(sum / total, z, 0.0, 1.0);
  }
`;

const APPLY = /* glsl */ `
  uniform sampler2D tShade;
  void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
    float shade = texture2D(tShade, uv).r;
    // Sunlit surfaces lose less: this stands in for blocked skylight, not for a shadow
    float lum = dot(inputColor.rgb, vec3(0.2126, 0.7152, 0.0722));
    outputColor = vec4(inputColor.rgb * mix(shade, 1.0, 0.55 * smoothstep(0.5, 2.5, lum)), inputColor.a);
  }
`;

/** Soft shade where surfaces meet: under the car, along kerbs and walls, inside hedges. Worked out at half size. */
export class AmbientOcclusion extends Effect {
  private readonly rough = AmbientOcclusion.target();
  private readonly smooth = AmbientOcclusion.target();
  private readonly gather = new THREE.ShaderMaterial({
    vertexShader: QUAD,
    fragmentShader: GATHER,
    uniforms: { tDepth: { value: null }, uLens: { value: new THREE.Vector4() }, uTexel: { value: new THREE.Vector2() }, uFull: { value: new THREE.Vector2() }, uScale: { value: 1 } },
    depthTest: false,
    depthWrite: false,
  });
  private readonly blur = new THREE.ShaderMaterial({
    vertexShader: QUAD,
    fragmentShader: BLUR,
    uniforms: { tShade: { value: this.rough.texture }, uTexel: this.gather.uniforms.uTexel },
    depthTest: false,
    depthWrite: false,
  });
  private readonly quad = new THREE.Mesh(new THREE.BufferGeometry(), this.gather);
  private readonly stage = new THREE.Scene();
  private readonly eye = new THREE.Camera();

  constructor(private readonly view: THREE.PerspectiveCamera) {
    super('AmbientOcclusion', APPLY, {
      blendFunction: BlendFunction.NORMAL,
      attributes: EffectAttribute.DEPTH,
      uniforms: new Map([['tShade', new THREE.Uniform<THREE.Texture | null>(null)]]),
    });
    this.uniforms.get('tShade')!.value = this.smooth.texture;
    this.quad.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.quad.frustumCulled = false;
    this.stage.add(this.quad);
  }

  private static target(): THREE.WebGLRenderTarget {
    return new THREE.WebGLRenderTarget(1, 1, { format: THREE.RGFormat, type: THREE.HalfFloatType, depthBuffer: false });
  }

  override setDepthTexture(texture: THREE.Texture): void {
    this.gather.uniforms.tDepth.value = texture;
  }

  override setSize(width: number, height: number): void {
    const w = Math.max(1, Math.round(width / 2));
    const h = Math.max(1, Math.round(height / 2));
    this.rough.setSize(w, h);
    this.smooth.setSize(w, h);
    this.gather.uniforms.uTexel.value.set(1 / w, 1 / h);
    this.gather.uniforms.uFull.value.set(width, height);
  }

  override update(renderer: THREE.WebGLRenderer): void {
    const { view, gather } = this;
    const up = Math.tan(THREE.MathUtils.degToRad(view.fov / 2)) / view.zoom;
    gather.uniforms.uLens.value.set(up * view.aspect, up, view.near, view.far);
    gather.uniforms.uScale.value = this.rough.height / (2 * up);
    for (const [mat, to] of [[gather, this.rough], [this.blur, this.smooth]] as const) {
      this.quad.material = mat;
      renderer.setRenderTarget(to);
      renderer.render(this.stage, this.eye);
    }
  }

  override dispose(): void {
    super.dispose();
    this.rough.dispose();
    this.smooth.dispose();
    this.gather.dispose();
    this.blur.dispose();
    this.quad.geometry.dispose();
  }
}
