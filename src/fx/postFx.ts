import * as THREE from 'three';
import {
  BlendFunction,
  BloomEffect,
  BrightnessContrastEffect,
  ChromaticAberrationEffect,
  Effect,
  EffectAttribute,
  EffectComposer,
  EffectPass,
  HueSaturationEffect,
  NoiseEffect,
  RenderPass,
  SMAAEffect,
  SMAAPreset,
  ToneMappingEffect,
  ToneMappingMode,
  VignetteEffect,
} from 'postprocessing';
import type { QualityTier } from '../types';
import { AmbientOcclusion } from './ambientOcclusion';
import { RoofBeams } from './roofBeams';
import { SunShafts } from './sunShafts';
import type { Lot } from '../game/lot';

export interface PostFxSystem {
  composer: EffectComposer;
  bloom: BloomEffect;
  chromaticAberration: ChromaticAberrationEffect;
  vignette: VignetteEffect;
  toneMapping: ToneMappingEffect;
  render: (dt?: number) => void;
  resize: (width: number, height: number) => void;
  setQuality: (tier: QualityTier) => void;
  /**
   * @param speedT Normalized speed where ~0.565 = 130 km/h and 1.0 = 230 km/h.
   */
  setSpeedFactor: (speedT: number) => void;
  setReducedMotion: (reduced: boolean) => void;
  /** How open the sky is around the camera: 0 in a tunnel, 1 outside. */
  setDaylight: (open: number) => void;
  /** Draws another scene through the same camera. Motion blur belongs to driving only. */
  setScene: (scene: THREE.Scene, driving: boolean) => void;
  dispose: () => void;
}

const MOTION_BLUR = /* glsl */ `
  uniform mat4 uToPrev;
  uniform float uStrength;
  void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
    vec4 clip = vec4(vec3(uv, depth) * 2.0 - 1.0, 1.0);
    vec4 prev = uToPrev * clip;
    vec2 vel = (uv - (prev.xy / prev.w * 0.5 + 0.5)) * uStrength;
    // The car travels with the camera, so everything as close as it stays sharp
    vel *= smoothstep(8.5, 15.0, -getViewZ(depth));
    float len = length(vel);
    vel *= min(1.0, 0.035 / max(len, 1e-5));
    if (len < 0.0006) { outputColor = inputColor; return; }
    float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
    vec4 acc = inputColor;
    float total = 1.0;
    for (int i = 0; i < 7; i++) {
      vec2 p = uv + vel * ((float(i) + 0.5 + jit) / 7.0 - 0.5);
      float w = smoothstep(7.0, 12.0, -getViewZ(readDepth(p)));
      acc += texture2D(inputBuffer, p) * w;
      total += w;
    }
    outputColor = acc / total;
  }
`;

/** Camera motion blur rebuilt from depth: the background streaks while the car stays crisp. */
class CameraMotionBlur extends Effect {
  private readonly prevViewProj = new THREE.Matrix4();
  private readonly viewProj = new THREE.Matrix4();
  private primed = false;

  constructor() {
    super('CameraMotionBlur', MOTION_BLUR, {
      attributes: EffectAttribute.DEPTH | EffectAttribute.CONVOLUTION,
      uniforms: new Map<string, THREE.Uniform>([
        ['uToPrev', new THREE.Uniform(new THREE.Matrix4())],
        ['uStrength', new THREE.Uniform(0)],
      ]),
    });
  }

  track(camera: THREE.Camera, dt: number): void {
    this.viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (!this.primed) this.prevViewProj.copy(this.viewProj);
    this.primed = true;
    const toPrev = this.uniforms.get('uToPrev')!.value as THREE.Matrix4;
    toPrev.copy(this.viewProj).invert().premultiply(this.prevViewProj);
    // Constant 1/100 s-ish shutter whatever the frame rate
    this.uniforms.get('uStrength')!.value = Math.min(1, 0.0105 / Math.max(dt, 0.001));
    this.prevViewProj.copy(this.viewProj);
  }
}

export function createPostFx(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  quality: QualityTier = 'high',
  reducedMotion = false,
  lot: Lot,
): PostFxSystem {
  let currentQuality: QualityTier = quality;
  let isReducedMotion = reducedMotion;
  let isDriving = true;

  // Use multisampling: 0 to avoid the WebGL2 HalfFloat MSAA resolve NaN bug with mipmapBlur on Metal/ANGLE GPUs.
  const composer = new EffectComposer(renderer, {
    frameBufferType: THREE.HalfFloatType,
    multisampling: 0,
  });

  const renderPass = new RenderPass(scene, camera);

  // Gentle lens bloom on sun glints and brake lights only.
  const bloom = new BloomEffect({
    mipmapBlur: true,
    luminanceThreshold: 1.6,
    luminanceSmoothing: 0.6,
    intensity: quality === 'high' ? 0.34 : 0.26,
    radius: 0.68,
    levels: quality === 'high' ? 7 : 5,
  });

  // Post-process SMAA gives crisp edges on buildings, Flyer spokes & road lines with zero MSAA NaN risk.
  const smaa = new SMAAEffect({ preset: SMAAPreset.HIGH });

  // A trace of grain hides banding in the sky gradient.
  const grain = new NoiseEffect({ blendFunction: BlendFunction.SOFT_LIGHT });
  grain.blendMode.opacity.value = 0.04;

  // Chromatic aberration is a CONVOLUTION effect in postprocessing, so it lives in its own EffectPass
  // and is disabled completely whenever offset is (0, 0) for zero GPU cost.
  const chromaticAberration = new ChromaticAberrationEffect({
    offset: new THREE.Vector2(0, 0),
    radialModulation: true,
    modulationOffset: 0.28,
  });

  const toneMapping = new ToneMappingEffect({
    mode: ToneMappingMode.ACES_FILMIC,
  });

  const brightnessContrast = new BrightnessContrastEffect({
    brightness: 0.0,
    contrast: 0.05,
  });

  const hueSaturation = new HueSaturationEffect({
    hue: 0,
    saturation: 0.08,
  });

  const vignette = new VignetteEffect({
    offset: 0.3,
    darkness: 0.34,
  });

  const motionBlur = new CameraMotionBlur();
  const motionPass = new EffectPass(camera, motionBlur);
  motionPass.enabled = quality === 'high' && !reducedMotion;
  const smaaPass = new EffectPass(camera, smaa);
  smaaPass.enabled = quality === 'high';
  const chromaticPass = new EffectPass(camera, chromaticAberration);
  chromaticPass.enabled = false;
  // Everything that works on one pixel at a time shares a single full-screen pass
  const grade = [
    bloom,
    toneMapping,
    brightnessContrast,
    hueSaturation,
    grain,
    vignette,
  ];
  const shafts = new SunShafts(camera);
  let daylight = 1;
  const gradePass = new EffectPass(camera, new AmbientOcclusion(camera), shafts, new RoofBeams(camera, lot), ...grade);
  const gradePassLow = new EffectPass(camera, ...grade);

  composer.addPass(renderPass);
  composer.addPass(motionPass);
  composer.addPass(chromaticPass);
  composer.addPass(gradePass);
  composer.addPass(gradePassLow);
  composer.addPass(smaaPass);

  // The composer only lets the last-added pass (SMAA) draw to screen. When SMAA is off,
  // the grade pass must present the frame instead, otherwise Low quality renders black.
  const syncOutputPass = () => {
    gradePass.enabled = smaaPass.enabled;
    gradePassLow.enabled = !smaaPass.enabled;
    gradePass.renderToScreen = false;
    gradePassLow.renderToScreen = true;
    smaaPass.renderToScreen = smaaPass.enabled;
  };
  syncOutputPass();

  let currentOffsetX = 0;

  const setQuality = (tier: QualityTier) => {
    currentQuality = tier;
    bloom.intensity = tier === 'high' ? 0.34 : 0.26;
    bloom.mipmapBlurPass.levels = tier === 'high' ? 7 : 5;
    smaaPass.enabled = tier === 'high';
    motionPass.enabled = tier === 'high' && !isReducedMotion && isDriving;
    syncOutputPass();
    composer.multisampling = 0;
    if (tier === 'low') {
      currentOffsetX = 0;
      chromaticAberration.offset.set(0, 0);
      chromaticPass.enabled = false;
    }
  };

  const setReducedMotion = (reduced: boolean) => {
    isReducedMotion = reduced;
    motionPass.enabled = currentQuality === 'high' && !reduced && isDriving;
    if (reduced) {
      currentOffsetX = 0;
      chromaticAberration.offset.set(0, 0);
      chromaticPass.enabled = false;
    }
  };

  const setSpeedFactor = (speedT: number) => {
    if (isReducedMotion || currentQuality === 'low') {
      if (chromaticPass.enabled) {
        currentOffsetX = 0;
        chromaticAberration.offset.set(0, 0);
        chromaticPass.enabled = false;
      }
      return;
    }

    // Ramp radial chromatic split ONLY above ~130 km/h (speedT ~ 0.565).
    const t = Math.min(Math.max((speedT - 0.56) / 0.44, 0), 1.25);
    const target = t * t * 0.0006;
    currentOffsetX += (target - currentOffsetX) * 0.16;

    if (currentOffsetX < 0.00005) {
      currentOffsetX = 0;
      chromaticAberration.offset.set(0, 0);
      chromaticPass.enabled = false;
    } else {
      chromaticAberration.offset.set(currentOffsetX, currentOffsetX * 0.62);
      chromaticPass.enabled = true;
    }
  };

  const resize = (width: number, height: number) => {
    composer.setSize(Math.max(1, width), Math.max(1, height));
  };

  const render = (dt?: number) => {
    motionBlur.track(camera, dt ?? 1 / 60);
    shafts.track(isDriving ? daylight : 0);
    composer.render(dt);
  };

  const setScene = (next: THREE.Scene, driving: boolean) => {
    renderPass.mainScene = next;
    isDriving = driving;
    motionPass.enabled = currentQuality === 'high' && !isReducedMotion && driving;
  };

  const dispose = () => {
    composer.dispose();
  };

  return {
    composer,
    bloom,
    chromaticAberration,
    vignette,
    toneMapping,
    render,
    resize,
    setQuality,
    setSpeedFactor,
    setReducedMotion,
    setDaylight: (open) => {
      daylight = open;
    },
    setScene,
    dispose,
  };
}
