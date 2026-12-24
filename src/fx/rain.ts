import * as THREE from 'three';
import type { QualityTier } from '../types';
import type { PlanarReflection } from './planarReflection';

export interface RainSystem {
  group: THREE.Group;
  setQuality: (tier: QualityTier) => void;
  update: (
    time: number,
    dt: number,
    cameraPos: THREE.Vector3,
    velocity?: THREE.Vector3,
    speedFactor?: number,
  ) => void;
  dispose: () => void;
}

const BOX_SIZE = new THREE.Vector3(68, 34, 68);
const SPLASH_BOX = 48;
const BASE_FALL_SPEED = 24.0;
const WIND_X = 1.6;
const WIND_Z = -0.9;

const RAIN_VERT = /* glsl */ `
  attribute vec3 aSeedPos; // normalized [0, 1) inside wrapping volume
  attribute vec4 aParams;  // x: extra fall speed (m/s), y: length, z: width, w: phase/tint

  uniform vec3 uBoxSize;
  uniform vec3 uCamPos;
  uniform vec3 uDropOffset;
  uniform float uTime;
  uniform vec3 uStreakVec; // world-space velocity vector of rain relative to car
  uniform float uSpeedFactor;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vTint;

  void main() {
    vUv = uv;
    vTint = aParams.w;

    // Wrap per-instance seed seamlessly around camera (uDropOffset wraps by exact box multiples).
    vec3 raw = aSeedPos * uBoxSize + uDropOffset + vec3(0.0, -uTime * aParams.x, 0.0) - uCamPos + uBoxSize * 0.5;
    vec3 wrapped = mod(raw, uBoxSize);
    vec3 center = wrapped - uBoxSize * 0.5 + uCamPos;

    // Axis-aligned cylindrical billboard around the slanted rain streak direction.
    vec3 streakDir = normalize(uStreakVec);
    vec3 toCam = cameraPosition - center;
    float camDist = length(toCam);
    vec3 viewDir = toCam / max(camDist, 1e-4);

    vec3 side = cross(viewDir, streakDir);
    float sideLen = length(side);
    if (sideLen < 1e-4) {
      side = cross(vec3(0.0, 0.0, 1.0), streakDir);
      sideLen = max(length(side), 1e-4);
    }
    side /= sideLen;

    float streakLen = aParams.y * (1.0 + uSpeedFactor * 1.45);
    float streakW = aParams.z * (1.0 + uSpeedFactor * 0.15);

    vec3 worldPos = center
      + side * (position.x * streakW)
      + streakDir * (position.y * streakLen);

    // Fade gently near box boundaries and very close to the lens so no quad ever pops.
    vec3 edgeNorm = abs(wrapped / uBoxSize - 0.5) * 2.0;
    float boxFade = 1.0 - smoothstep(0.76, 1.0, max(max(edgeNorm.x, edgeNorm.z), edgeNorm.y));
    float nearFade = smoothstep(1.8, 5.2, camDist);
    float farFade = 1.0 - smoothstep(26.0, 44.0, camDist);
    float groundFade = smoothstep(-0.3, 0.8, center.y);

    vAlpha = boxFade * nearFade * farFade * groundFade * (0.65 + 0.35 * aParams.w);

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const RAIN_FRAG = /* glsl */ `
  varying vec2 vUv;
  varying float vAlpha;
  varying float vTint;

  void main() {
    // Razor-thin core with soft leading-edge tip taper (vUv.y = 0 tail, 1 leading head).
    float across = 1.0 - abs(vUv.x * 2.0 - 1.0);
    float core = pow(max(across, 0.0), 1.8);
    float along = smoothstep(0.0, 0.72, vUv.y) * (1.0 - smoothstep(0.88, 1.0, vUv.y));
    float alpha = core * along * vAlpha * 0.34;
    if (alpha < 0.005) discard;

    // Cool cyan-ice rain streaks; ~10% softly catch subtle magenta city bounce.
    vec3 baseCol = mix(vec3(0.55, 0.88, 1.0), vec3(0.92, 0.98, 1.0), vUv.y);
    float magMix = smoothstep(0.88, 0.98, vTint) * 0.45;
    vec3 col = mix(baseCol, vec3(0.95, 0.62, 1.0), magMix);

    gl_FragColor = vec4(col * 0.92, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const SPLASH_VERT = /* glsl */ `
  attribute vec3 aSeed; // x, z normalized [0, 1), y: phase

  uniform float uTime;
  uniform float uBox;
  uniform vec3 uCamPos;

  varying vec2 vUv;
  varying float vLife;
  varying float vAlpha;

  void main() {
    vUv = uv;
    float life = fract(uTime * (1.4 + aSeed.y * 0.9) + aSeed.y * 7.13);
    vLife = life;

    vec2 rawXZ = aSeed.xz * uBox - uCamPos.xz + uBox * 0.5;
    vec2 wrapped = mod(rawXZ, uBox);
    vec2 centerXZ = wrapped - uBox * 0.5 + uCamPos.xz;

    float radius = 0.08 + life * 0.36;
    vec3 worldPos = vec3(
      centerXZ.x + position.x * radius,
      0.045,
      centerXZ.y + position.z * radius
    );

    float dist = length(centerXZ - uCamPos.xz);
    vAlpha = (1.0 - smoothstep(14.0, 26.0, dist)) * smoothstep(2.0, 4.5, dist) * (1.0 - life);
    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const SPLASH_FRAG = /* glsl */ `
  varying vec2 vUv;
  varying float vLife;
  varying float vAlpha;

  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    float ring = exp(-pow((r - 0.72) * 9.0, 2.0));
    float alpha = ring * vAlpha * 0.28;
    if (alpha < 0.006) discard;
    vec3 col = mix(vec3(0.45, 0.90, 1.0), vec3(0.82, 0.52, 1.0), vLife * 0.35);
    gl_FragColor = vec4(col, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function seededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function buildRainSystem(maxDrops = 2200, reflection?: PlanarReflection): RainSystem {
  const group = new THREE.Group();
  group.name = 'RainSystem';

  const rand = seededRandom(881038);
  const highDropCount = Math.max(100, maxDrops);
  const lowDropCount = Math.min(highDropCount, Math.max(200, Math.round(maxDrops * 0.3)));

  // Instanced rain streaks (1 draw call).
  const baseQuad = new THREE.PlaneGeometry(1, 1);
  const streakGeo = new THREE.InstancedBufferGeometry();
  streakGeo.index = baseQuad.index;
  streakGeo.setAttribute('position', baseQuad.getAttribute('position'));
  streakGeo.setAttribute('uv', baseQuad.getAttribute('uv'));
  baseQuad.dispose();

  const seedPos = new Float32Array(highDropCount * 3);
  const params = new Float32Array(highDropCount * 4);
  for (let i = 0; i < highDropCount; i++) {
    seedPos[i * 3 + 0] = rand();
    seedPos[i * 3 + 1] = rand();
    seedPos[i * 3 + 2] = rand();

    params[i * 4 + 0] = (rand() - 0.35) * 9.0; // extra vertical speed variation (m/s)
    params[i * 4 + 1] = 0.85 + rand() * 1.15; // base length (m)
    params[i * 4 + 2] = 0.018 + rand() * 0.018; // ribbon width (m)
    params[i * 4 + 3] = rand(); // brightness / subtle magenta bounce seed
  }
  streakGeo.setAttribute('aSeedPos', new THREE.InstancedBufferAttribute(seedPos, 3));
  streakGeo.setAttribute('aParams', new THREE.InstancedBufferAttribute(params, 4));
  streakGeo.instanceCount = highDropCount;

  const streakMat = new THREE.ShaderMaterial({
    name: 'RainStreaksMaterial',
    uniforms: {
      uBoxSize: { value: BOX_SIZE.clone() },
      uCamPos: { value: new THREE.Vector3() },
      uDropOffset: { value: new THREE.Vector3() },
      uTime: { value: 0 },
      uStreakVec: { value: new THREE.Vector3(WIND_X, -BASE_FALL_SPEED, WIND_Z) },
      uSpeedFactor: { value: 0 },
    },
    vertexShader: RAIN_VERT,
    fragmentShader: RAIN_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });

  const streakMesh = new THREE.Mesh(streakGeo, streakMat);
  streakMesh.name = 'RainStreaks';
  streakMesh.frustumCulled = false;
  streakMesh.renderOrder = 10;
  group.add(streakMesh);

  // Instanced ground splash rings (1 draw call).
  const highSplashes = 160;
  const lowSplashes = 50;
  const splashBase = new THREE.PlaneGeometry(1, 1);
  splashBase.rotateX(-Math.PI / 2);

  const splashGeo = new THREE.InstancedBufferGeometry();
  splashGeo.index = splashBase.index;
  splashGeo.setAttribute('position', splashBase.getAttribute('position'));
  splashGeo.setAttribute('uv', splashBase.getAttribute('uv'));
  splashBase.dispose();

  const splashSeeds = new Float32Array(highSplashes * 3);
  for (let i = 0; i < highSplashes; i++) {
    splashSeeds[i * 3 + 0] = rand();
    splashSeeds[i * 3 + 1] = rand();
    splashSeeds[i * 3 + 2] = rand();
  }
  splashGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(splashSeeds, 3));
  splashGeo.instanceCount = highSplashes;

  const splashMat = new THREE.ShaderMaterial({
    name: 'RainSplashRingsMaterial',
    uniforms: {
      uTime: { value: 0 },
      uBox: { value: SPLASH_BOX },
      uCamPos: { value: new THREE.Vector3() },
    },
    vertexShader: SPLASH_VERT,
    fragmentShader: SPLASH_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const splashMesh = new THREE.Mesh(splashGeo, splashMat);
  splashMesh.name = 'RainSplashRings';
  splashMesh.frustumCulled = false;
  splashMesh.renderOrder = 6;
  group.add(splashMesh);

  if (reflection) {
    reflection.addHidden(group);
  }

  const dropOffset = streakMat.uniforms.uDropOffset.value as THREE.Vector3;
  const streakVec = streakMat.uniforms.uStreakVec.value as THREE.Vector3;

  const setQuality = (tier: QualityTier) => {
    const isHigh = tier === 'high';
    streakGeo.instanceCount = isHigh ? highDropCount : lowDropCount;
    splashGeo.instanceCount = isHigh ? highSplashes : lowSplashes;
  };

  const update = (
    time: number,
    dt: number,
    cameraPos: THREE.Vector3,
    velocity?: THREE.Vector3,
    speedFactor = 0,
  ) => {
    const safeDt = Math.min(Math.max(dt, 0), 0.1);
    const vx = velocity ? velocity.x : 0;
    const vz = velocity ? velocity.z : 0;

    // Rain falls down + light wind, and drifts opposite to car motion for realistic slant at 230 km/h.
    const driftX = WIND_X - vx * 0.42;
    const driftY = -BASE_FALL_SPEED;
    const driftZ = WIND_Z - vz * 0.42;

    dropOffset.x = (((dropOffset.x + driftX * safeDt) % BOX_SIZE.x) + BOX_SIZE.x) % BOX_SIZE.x;
    dropOffset.y = (((dropOffset.y + driftY * safeDt) % BOX_SIZE.y) + BOX_SIZE.y) % BOX_SIZE.y;
    dropOffset.z = (((dropOffset.z + driftZ * safeDt) % BOX_SIZE.z) + BOX_SIZE.z) % BOX_SIZE.z;

    streakVec.set(driftX, driftY, driftZ);
    (streakMat.uniforms.uCamPos.value as THREE.Vector3).copy(cameraPos);
    streakMat.uniforms.uTime.value = time;
    streakMat.uniforms.uSpeedFactor.value = Math.min(Math.max(speedFactor, 0), 1.4);

    splashMat.uniforms.uTime.value = time;
    (splashMat.uniforms.uCamPos.value as THREE.Vector3).copy(cameraPos);
  };

  const dispose = () => {
    if (reflection) {
      reflection.removeHidden(group);
    }
    streakGeo.dispose();
    streakMat.dispose();
    splashGeo.dispose();
    splashMat.dispose();
  };

  return { group, setQuality, update, dispose };
}
