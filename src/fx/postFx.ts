import * as THREE from 'three';
import {
  BlendFunction,
  BloomEffect,
  BrightnessContrastEffect,
  ChromaticAberrationEffect,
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
   * @param boosting True while boost flame is firing.
   */
  setSpeedFactor: (speedT: number, boosting?: boolean) => void;
  setReducedMotion: (reduced: boolean) => void;
  dispose: () => void;
}

export function createPostFx(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  quality: QualityTier = 'high',
  reducedMotion = false,
): PostFxSystem {
  let currentQuality: QualityTier = quality;
  let isReducedMotion = reducedMotion;

  // Use multisampling: 0 to avoid the WebGL2 HalfFloat MSAA resolve NaN bug with mipmapBlur on Metal/ANGLE GPUs.
  const composer = new EffectComposer(renderer, {
    frameBufferType: THREE.HalfFloatType,
    multisampling: 0,
  });

  const renderPass = new RenderPass(scene, camera);

  // Tight selective anamorphic-feel bloom strictly on bright lights, windows & taillights.
  const bloom = new BloomEffect({
    mipmapBlur: true,
    luminanceThreshold: 0.95,
    luminanceSmoothing: 0.24,
    intensity: quality === 'high' ? 0.72 : 0.5,
    radius: 0.68,
    levels: quality === 'high' ? 7 : 5,
  });

  // Post-process SMAA gives crisp edges on buildings, Flyer spokes & road lines with zero MSAA NaN risk.
  const smaa = new SMAAEffect({ preset: SMAAPreset.HIGH });

  // Subtle high-ISO cinema grain keeps dark gradients rich & photographic.
  const grain = new NoiseEffect({ blendFunction: BlendFunction.SOFT_LIGHT });
  grain.blendMode.opacity.value = 0.065;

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
    brightness: -0.015,
    contrast: 0.06,
  });

  const hueSaturation = new HueSaturationEffect({
    hue: 0,
    saturation: 0.05,
  });

  const vignette = new VignetteEffect({
    offset: 0.34,
    darkness: 0.48,
  });

  const bloomPass = new EffectPass(camera, bloom);
  const smaaPass = new EffectPass(camera, smaa);
  smaaPass.enabled = quality === 'high';
  const chromaticPass = new EffectPass(camera, chromaticAberration);
  chromaticPass.enabled = false;
  const gradePass = new EffectPass(
    camera,
    toneMapping,
    brightnessContrast,
    hueSaturation,
    grain,
    vignette,
  );

  composer.addPass(renderPass);
  composer.addPass(bloomPass);
  composer.addPass(chromaticPass);
  composer.addPass(gradePass);
  composer.addPass(smaaPass);

  // The composer only lets the last-added pass (SMAA) draw to screen. When SMAA is off,
  // the grade pass must present the frame instead, otherwise Low quality renders black.
  const syncOutputPass = () => {
    gradePass.renderToScreen = !smaaPass.enabled;
    smaaPass.renderToScreen = smaaPass.enabled;
  };
  syncOutputPass();

  let currentOffsetX = 0;

  const setQuality = (tier: QualityTier) => {
    currentQuality = tier;
    bloom.intensity = tier === 'high' ? 0.72 : 0.5;
    bloom.mipmapBlurPass.levels = tier === 'high' ? 7 : 5;
    smaaPass.enabled = tier === 'high';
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
    if (reduced) {
      currentOffsetX = 0;
      chromaticAberration.offset.set(0, 0);
      chromaticPass.enabled = false;
    }
  };

  const setSpeedFactor = (speedT: number, boosting = false) => {
    if (isReducedMotion || currentQuality === 'low') {
      if (chromaticPass.enabled) {
        currentOffsetX = 0;
        chromaticAberration.offset.set(0, 0);
        chromaticPass.enabled = false;
      }
      return;
    }

    // Ramp radial chromatic split ONLY above ~130 km/h (speedT ~ 0.565) or during boost.
    const t = Math.min(Math.max((speedT - 0.56) / 0.44, 0), 1.25);
    const target = t * t * 0.002 + (boosting ? 0.0014 : 0);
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
    composer.render(dt);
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
    dispose,
  };
}
