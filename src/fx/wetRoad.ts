import * as THREE from 'three';
import type { CityData, CityRoad, QualityTier, RoutePoint } from '../types';
import type { PlanarReflection } from './planarReflection';

export interface WetRoadSystem {
  group: THREE.Group;
  material: THREE.ShaderMaterial;
  setQuality: (tier: QualityTier) => void;
  setFog: (color: THREE.ColorRepresentation, density: number) => void;
  update: (
    time: number,
    resolution: THREE.Vector2,
    cameraPos: THREE.Vector3,
    carPos?: THREE.Vector3,
    carYaw?: number,
    boost?: number,
  ) => void;
  dispose: () => void;
}

const DEFAULT_FOG_COLOR = 0x150b32;
const DEFAULT_FOG_DENSITY = 0.00125;

const WET_ROAD_VERT = /* glsl */ `
  attribute vec4 aRoadMeta; // x: isRoute (1/0), y: halfWidth (m), z: curvature (rad/m), w: isBridge (1/0)

  uniform mat4 uReflMatrix;

  varying vec3 vWorldPos;
  varying vec2 vRoadUv;     // x: -1..1 across width, y: arc length s (m)
  varying vec4 vRoadMeta;
  varying vec4 vReflCoord;

  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    vRoadUv = uv;
    vRoadMeta = aRoadMeta;
    vReflCoord = uReflMatrix * worldPos;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const WET_ROAD_FRAG = /* glsl */ `
  uniform sampler2D uReflMap;
  uniform float uUsePlanar;
  uniform float uHighQuality;
  uniform float uTime;
  uniform float uRouteLength;
  uniform vec2 uResolution;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform vec3 uCarPos;
  uniform float uCarYaw;
  uniform float uBoost;

  varying vec3 vWorldPos;
  varying vec2 vRoadUv;
  varying vec4 vRoadMeta;
  varying vec4 vReflCoord;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  vec2 hash22(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.xx + p3.yz) * p3.zy);
  }

  float valueNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash12(i);
    float b = hash12(i + vec2(1.0, 0.0));
    float c = hash12(i + vec2(0.0, 1.0));
    float d = hash12(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float fbm2(vec2 p) {
    float v = valueNoise(p) * 0.62;
    v += valueNoise(p * 2.13 + vec2(17.1, -9.4)) * 0.38;
    return v;
  }

  // Analytical expanding raindrop ripples blended organically so they read wet rather than geometric.
  vec2 rippleLayer(vec2 worldXZ, float cellScale, float speed, float timeOffset) {
    vec2 p = worldXZ / cellScale;
    vec2 cell = floor(p);
    vec2 f = fract(p) - 0.5;
    vec2 rnd = hash22(cell + timeOffset * 3.17);
    // Skip ~35% of cells per cycle for natural irregular rainfall spacing.
    if (rnd.x > 0.65) return vec2(0.0);
    vec2 center = (rnd - 0.5) * 0.58;
    float t = fract(uTime * speed + rnd.y * 1.9 + timeOffset);
    vec2 d = f - center;
    float jitter = (valueNoise(worldXZ * 3.7 + timeOffset) - 0.5) * 0.035;
    float dist = length(d) + 1e-4 + jitter;
    float radius = t * 0.38;
    float ring = dist - radius;
    float env = exp(-ring * ring * 78.0) * (1.0 - t) * (1.0 - t) * smoothstep(0.0, 0.14, t);
    float slope = -sin(ring * 24.0) * env * 0.58;
    return (d / (length(d) + 1e-4)) * slope;
  }

  // Anti-aliased line helper taking a precomputed derivative width so it stays safe inside branches.
  float aaBand(float coord, float center, float halfW, float fw) {
    float d = abs(coord - center);
    return 1.0 - smoothstep(halfW - fw, halfW + fw, d);
  }

  // Procedural night skyline reflection used when planar reflection is disabled (Low tier).
  vec3 fakeSkylineReflection(vec3 reflDir, vec2 worldXZ) {
    float h = clamp(reflDir.y, 0.0, 1.0);
    float az = atan(reflDir.x, -reflDir.z);

    vec3 horizon = vec3(0.045, 0.022, 0.11);
    vec3 mid = vec3(0.015, 0.025, 0.075);
    vec3 zenith = vec3(0.004, 0.006, 0.018);
    vec3 sky = mix(horizon, mid, smoothstep(0.0, 0.25, h));
    sky = mix(sky, zenith, smoothstep(0.25, 0.85, h));

    float band = pow(max(0.0, 1.0 - abs(h - 0.06) * 8.0), 2.5);
    float colA = pow(0.5 + 0.5 * sin(az * 13.0 + 0.6), 10.0);
    float colB = pow(0.5 + 0.5 * sin(az * 23.0 - 1.9), 14.0);
    float colC = pow(0.5 + 0.5 * sin(az * 7.0 + 2.4), 6.0);

    vec3 cyan = vec3(0.03, 0.72, 0.95);
    vec3 magenta = vec3(0.88, 0.08, 0.68);
    vec3 violet = vec3(0.22, 0.05, 0.48);

    float roadGlow = 0.035 * (0.5 + 0.5 * sin(worldXZ.x * 0.035 + worldXZ.y * 0.028));
    return sky + band * (colA * cyan * 0.65 + colB * magenta * 0.52 + colC * violet * 0.55) + violet * roadGlow;
  }

  void main() {
    float isRoute = vRoadMeta.x;
    float halfW = max(vRoadMeta.y, 2.0);
    float curvature = vRoadMeta.z;
    float uAbs = abs(vRoadUv.x);
    float s = vRoadUv.y;
    float uFw = max(fwidth(uAbs) * 0.75, 0.002);
    float sFw = max(fwidth(s) * 0.75, 0.015);

    float distToCam = length(cameraPosition - vWorldPos);
    vec3 viewDir = normalize(cameraPosition - vWorldPos);

    // Multi-scale asphalt grain (faded gently with distance to prevent aliasing).
    float grainFade = 1.0 - smoothstep(35.0, 180.0, distToCam);
    float coarseGrain = valueNoise(vWorldPos.xz * 0.45);
    float fineGrain = valueNoise(vWorldPos.xz * 4.8);
    float microGrain = valueNoise(vWorldPos.xz * 19.0);
    float grain = mix(0.5, coarseGrain * 0.45 + fineGrain * 0.35 + microGrain * 0.2, 0.65 + 0.35 * grainFade);

    // Dark night wet asphalt base (~85% frame stays deep dark).
    vec3 asphaltBase = mix(vec3(0.009, 0.011, 0.022), vec3(0.022, 0.026, 0.044), grain);
    // Secondary roads stay quieter so the main racing route pops clearly.
    asphaltBase *= mix(0.72, 1.0, isRoute);

    // Tire wear tracks along dual racing lanes on the main route.
    float laneDist = abs(uAbs - 0.45);
    float tireWear = isRoute * (1.0 - smoothstep(0.10, 0.28, abs(laneDist - 0.14))) * 0.75;
    float tireRut = isRoute * smoothstep(0.18, 0.03, abs(uAbs - 0.34)) * 0.45
                  + isRoute * smoothstep(0.18, 0.03, abs(uAbs - 0.64)) * 0.45;
    asphaltBase *= (1.0 - 0.28 * max(tireWear, tireRut));

    // Realistic rain-soaked tarmac: matte coarse aggregate vs mirror puddles with dark wet meniscus rim.
    float puddleNoise = fbm2(vWorldPos.xz * 0.046 + vec2(3.1, -7.4));
    float puddleBias = tireRut * 0.18 + smoothstep(0.65, 0.94, uAbs) * 0.14;
    float pRaw = puddleNoise + puddleBias;
    float puddle = smoothstep(0.50, 0.65, pRaw);
    float meniscus = smoothstep(0.42, 0.50, pRaw) * (1.0 - puddle);
    float roughness = mix(0.42, 0.02, puddle);
    asphaltBase *= 1.0 - meniscus * 0.42; // dark wet rim wrapping each puddle

    // Soft organic rain ripples inside puddles (faded smoothly with distance).
    float rippleFade = (1.0 - smoothstep(18.0, 95.0, distToCam)) * mix(0.06, 0.82, puddle);
    vec2 ripGrad = vec2(0.0);
    if (rippleFade > 0.02) {
      ripGrad += rippleLayer(vWorldPos.xz, 1.35, 0.82, 0.0);
      if (uHighQuality > 0.5) {
        ripGrad += rippleLayer(vWorldPos.xz + vec2(0.57, 0.71), 1.92, 0.68, 2.13) * 0.62;
      }
      ripGrad *= 0.42 + 0.58 * valueNoise(vWorldPos.xz * 0.65 + uTime * 0.08);
    }

    // Micro asphalt sparkle & directional reflection blur.
    vec2 microSlope = vec2(fineGrain - 0.5, microGrain - 0.5) * (1.0 - puddle) * 0.088 * grainFade;
    vec3 N = normalize(vec3(
      ripGrad.x * 0.068 * rippleFade + microSlope.x,
      1.0,
      ripGrad.y * 0.068 * rippleFade + microSlope.y
    ));

    // Road markings drawn analytically in shader for zero extra draw calls & crisp AA.
    vec3 markingColor = vec3(0.0);
    float markingMask = 0.0;
    float markingEmissive = 0.0;

    if (isRoute > 0.5) {
      // Crisp realistic weathered lane edges + restrained racing guide accent
      float innerLine = aaBand(uAbs, 0.875, 0.013, uFw);
      float outerLine = aaBand(uAbs, 0.922, 0.009, uFw);

      vec3 cyanLine = vec3(0.08, 0.72, 0.96);
      vec3 amberLine = vec3(1.0, 0.56, 0.08);

      markingColor = mix(markingColor, cyanLine * 0.56, innerLine);
      markingMask = max(markingMask, innerLine * 0.90);
      markingEmissive = max(markingEmissive, innerLine * 0.42);

      // Show amber shoulder line on low-curvature stretches; replace with apex curbs in tight turns.
      float cornerFactor = smoothstep(0.0095, 0.016, abs(curvature));
      float amberVisible = outerLine * (1.0 - cornerFactor);
      markingColor = mix(markingColor, amberLine * 0.55, amberVisible);
      markingMask = max(markingMask, amberVisible * 0.85);
      markingEmissive = max(markingEmissive, amberVisible * 0.35);

      // High-curvature corner curbing: alternating dark charcoal / magenta / slate-cyan blocks.
      float curbZone = smoothstep(0.925, 0.945, uAbs);
      if (cornerFactor > 0.01 && curbZone > 0.01) {
        float stripe = step(0.5, fract(s / 3.2));
        float apexGlow = 0.75 + 0.25 * sin(uTime * 3.5 + s * 0.3);
        vec3 curbA = vec3(0.95, 0.12, 0.76) * apexGlow;
        vec3 curbB = vec3(0.14, 0.17, 0.26);
        vec3 curbCol = mix(curbB, curbA, stripe);
        float cMask = curbZone * cornerFactor;
        markingColor = mix(markingColor, curbCol * 0.85, cMask);
        markingMask = max(markingMask, cMask * 0.92);
        markingEmissive = max(markingEmissive, cMask * stripe * 0.68);
      }

      // Realistic thin weathered dashed centerline guiding fast sightlines
      float centerLine = aaBand(uAbs, 0.0, 0.064 / halfW, uFw);
      float dashPeriod = fract(s / 14.0);
      float dashMask = smoothstep(0.0, 0.025, dashPeriod) * (1.0 - smoothstep(0.32, 0.35, dashPeriod));
      float centerDash = centerLine * dashMask;
      markingColor = mix(markingColor, vec3(0.38, 0.44, 0.52), centerDash);
      markingMask = max(markingMask, centerDash * 0.42);

      // Repeating overhead streetlamp specular pools gleaming softly on wet asphalt every 36 m
      float lampPhase = abs(fract(s / 36.0) - 0.5) * 36.0;
      float lampPoolL = exp(-((lampPhase * lampPhase) * 0.022 + (uAbs - 0.72) * (uAbs - 0.72) * 3.8));
      float lampAlt = step(0.5, fract(floor(s / 36.0) * 0.5));
      vec3 lampTint = mix(vec3(0.95, 0.74, 0.46), vec3(0.58, 0.82, 1.0), lampAlt);
      asphaltBase += lampTint * lampPoolL * (0.075 + 0.12 * puddle);

      // Start/finish checkered racing strip across s near 0 / routeLength.
      float sWrap = min(s, max(0.0, uRouteLength - s));
      if (sWrap < 3.6 && uAbs < 0.88) {
        float gridX = floor((vRoadUv.x + 1.0) * 8.0);
        float gridS = floor(sWrap / 1.2);
        float checker = mod(gridX + gridS, 2.0);
        float sfFade = 1.0 - smoothstep(3.2, 3.6, sWrap);
        vec3 sfCol = mix(vec3(0.015, 0.018, 0.03), vec3(0.62, 0.72, 0.82), checker);
        float lineGlow = aaBand(sWrap, 0.12, 0.12, sFw);
        sfCol = mix(sfCol, vec3(0.18, 1.15, 1.35), lineGlow);
        markingColor = mix(markingColor, sfCol, sfFade);
        markingMask = max(markingMask, sfFade * 0.92);
        markingEmissive = max(markingEmissive, lineGlow * 1.15);
      }
    } else {
      // Muted faint centerline on secondary roads for urban realism without distracting from track.
      float secLine = aaBand(uAbs, 0.0, 0.08 / halfW, uFw);
      float secDash = step(0.55, fract(s / 10.0));
      markingColor = vec3(0.14, 0.17, 0.24);
      markingMask = secLine * secDash * 0.32;
    }

    // Subtle grit breaks up paint inside puddles.
    float wornMarking = markingMask * mix(0.88, 0.62, puddle);
    vec3 albedo = mix(asphaltBase, markingColor, wornMarking);

    // Subtle ambient + cool-violet sky bounce so damp road reads dark rather than pure zero black.
    vec3 color = albedo * (0.48 + 0.18 * (1.0 - puddle)) + markingColor * markingEmissive * 0.55;

    // Planar reflection sampling with 5-tap vertical anisotropic smear on damp gravel tarmac.
    vec3 reflDir = reflect(-viewDir, N);
    float ndotv = clamp(dot(N, viewDir), 0.0, 1.0);
    float fresnel = mix(0.08, 0.94, pow(max(1.0 - ndotv, 0.0), 2.5));
    float reflStrength = fresnel * mix(0.66, 1.0, puddle);

    vec3 reflColor;
    if (uUsePlanar > 0.5 && vReflCoord.w > 0.05) {
      vec2 baseUv = vReflCoord.xy / vReflCoord.w;
      vec2 distOffset = N.xz * mix(0.026, 0.007, puddle);
      vec2 uv0 = clamp(baseUv + distOffset, vec2(0.002), vec2(0.998));

      if (uHighQuality > 0.5) {
        // Jittered vertical smear: rough tarmac stretches lights into long streaks, puddles stay mirror-sharp.
        float streakY = mix(0.085, 0.003, puddle);
        float streakX = mix(0.0035, 0.0005, puddle);
        float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
        vec3 acc = vec3(0.0);
        float wSum = 0.0;
        for (int i = 0; i < 10; i++) {
          float t = (float(i) + 0.5 + jit * 0.7) / 5.0 - 1.0;
          float w = exp(-t * t * 2.2);
          vec2 o = vec2(streakX * sin(float(i) * 2.4), streakY * t);
          acc += texture(uReflMap, clamp(uv0 + o, vec2(0.002), vec2(0.998))).rgb * w;
          wSum += w;
        }
        reflColor = acc / wSum;
      } else {
        reflColor = texture(uReflMap, uv0).rgb;
      }

      reflColor *= mix(1.15, 1.2, puddle);
    } else {
      reflColor = fakeSkylineReflection(reflDir, vWorldPos.xz) * mix(0.75, 1.15, puddle);
    }

    // Subtle raindrop ripple glint blended softly into dark puddles.
    float ringSpec = length(ripGrad) * rippleFade;
    vec3 rippleTint = mix(vec3(0.08, 0.55, 0.85), vec3(0.65, 0.16, 0.65), 0.5 + 0.5 * sin(vWorldPos.x * 0.05 + vWorldPos.z * 0.04));
    color += rippleTint * ringSpec * 0.075 * (0.25 + fresnel * 0.75);

    // Subtle physical bounce from the player car: cyan underglow & twin headlight wet sheen.
    vec2 toFrag = vWorldPos.xz - uCarPos.xz;
    float carDistSq = dot(toFrag, toFrag);
    if (carDistSq < 1800.0) {
      vec2 fwd = vec2(-sin(uCarYaw), -cos(uCarYaw));
      vec2 right = vec2(cos(uCarYaw), -sin(uCarYaw));
      float localF = dot(toFrag, fwd);
      float localR = dot(toFrag, right);

      // Grounded dark contact AO shadow directly under the chassis & tyres
      float aoF = localF / 2.45;
      float aoR = localR / 1.24;
      float shadowMask = exp(-(aoF * aoF * 1.45 + aoR * aoR * 1.95));
      color *= 1.0 - shadowMask * 0.82;

      // Cyan underglow ellipse leaking softly outside chassis perimeter.
      float under = exp(-(localF * localF * 0.16 + localR * localR * 0.44)) * (1.0 - shadowMask * 0.55);
      vec3 underCol = mix(vec3(0.04, 0.72, 1.0), vec3(0.32, 0.96, 1.0), uBoost * 0.6);
      color += underCol * under * (0.14 + 0.18 * puddle + 0.14 * uBoost);

      // Twin headlight cone sheen stretching forward ahead of nose (-Z local).
      if (localF > 1.2 && localF < 38.0) {
        float beamSpread = 0.85 + localF * 0.20;
        float lb = (localR + 0.68) / beamSpread;
        float rb = (localR - 0.68) / beamSpread;
        float leftBeam = exp(-(lb * lb));
        float rightBeam = exp(-(rb * rb));
        float falloff = smoothstep(1.2, 3.0, localF) * exp(-localF * 0.075);
        float beam = (leftBeam + rightBeam) * falloff;
        vec3 headTint = vec3(0.45, 0.72, 0.92);
        color += headTint * beam * (0.14 + 0.18 * roughness + 0.12 * grain);
      }

      // Faint magenta-red taillight pool behind the wedge coupe.
      if (localF < -1.5 && localF > -14.0) {
        float tailSpread = 1.1 + (-localF) * 0.16;
        float tb = localR / tailSpread;
        float tail = exp(-(tb * tb)) * smoothstep(-1.5, -2.5, localF) * exp(localF * 0.28);
        color += vec3(0.95, 0.08, 0.36) * tail * (0.12 + 0.22 * puddle);
      }
    }

    // Clamp extreme HDR spikes in reflection so road reflects crisp neon without blinding the driver.
    vec3 clampedRefl = reflColor / (1.0 + reflColor * 0.22);
    color = mix(color, color * (1.0 - 0.45 * puddle) + clampedRefl * 0.92, reflStrength);

    // Distance exponential fog matching sky/city violet haze.
    float fogD = distToCam * uFogDensity;
    float fogFactor = 1.0 - exp(-(fogD * fogD));
    color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));
    // Guard against any NaN/Inf corrupting HalfFloatType mipmap bloom.
    color = clamp(color, vec3(0.0), vec3(6.0));

    gl_FragColor = vec4(color, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** Build a smooth closed ribbon BufferGeometry from the racing route centerline. */
function buildRouteGeometry(route: RoutePoint[], routeLength: number, y: number): THREE.BufferGeometry {
  const n = route.length;
  const positions = new Float32Array((n + 1) * 2 * 3);
  const normals = new Float32Array((n + 1) * 2 * 3);
  const uvs = new Float32Array((n + 1) * 2 * 2);
  const meta = new Float32Array((n + 1) * 2 * 4);
  const indices = new Uint32Array(n * 6);

  for (let i = 0; i <= n; i++) {
    const pt = route[i % n];
    const s = i === n ? routeLength : pt.s;
    const hw = Math.max(pt.halfWidth, 8.0);

    // Right vector matching src/types.ts: forward (tx, tz) -> right (-tz, tx).
    const rx = -pt.tz;
    const rz = pt.tx;

    const lx = pt.x - rx * hw;
    const lz = pt.z - rz * hw;
    const rxp = pt.x + rx * hw;
    const rzp = pt.z + rz * hw;

    const vBase = i * 2;
    const pIdx = vBase * 3;
    positions[pIdx + 0] = lx;
    positions[pIdx + 1] = y;
    positions[pIdx + 2] = lz;
    positions[pIdx + 3] = rxp;
    positions[pIdx + 4] = y;
    positions[pIdx + 5] = rzp;

    normals[pIdx + 0] = 0;
    normals[pIdx + 1] = 1;
    normals[pIdx + 2] = 0;
    normals[pIdx + 3] = 0;
    normals[pIdx + 4] = 1;
    normals[pIdx + 5] = 0;

    const uvIdx = vBase * 2;
    uvs[uvIdx + 0] = -1;
    uvs[uvIdx + 1] = s;
    uvs[uvIdx + 2] = 1;
    uvs[uvIdx + 3] = s;

    const mIdx = vBase * 4;
    const isBridge = pt.bridge ? 1 : 0;
    meta[mIdx + 0] = 1;
    meta[mIdx + 1] = hw;
    meta[mIdx + 2] = pt.curvature;
    meta[mIdx + 3] = isBridge;
    meta[mIdx + 4] = 1;
    meta[mIdx + 5] = hw;
    meta[mIdx + 6] = pt.curvature;
    meta[mIdx + 7] = isBridge;

    if (i < n) {
      const l0 = vBase;
      const r0 = vBase + 1;
      const l1 = vBase + 2;
      const r1 = vBase + 3;
      const iIdx = i * 6;
      // CCW winding facing +Y: (right) x (forward) = +Y.
      indices[iIdx + 0] = l0;
      indices[iIdx + 1] = r0;
      indices[iIdx + 2] = r1;
      indices[iIdx + 3] = l0;
      indices[iIdx + 4] = r1;
      indices[iIdx + 5] = l1;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('aRoadMeta', new THREE.BufferAttribute(meta, 4));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  return geo;
}

/** Build a merged dark bridge underside fascia strictly along pt.bridge === true spans. */
function buildBridgeSkirtGeometry(route: RoutePoint[], topY: number, bottomY: number): THREE.BufferGeometry | null {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const n = route.length;

  const pushQuad = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number,
    nx: number, ny: number, nz: number,
  ) => {
    const base = positions.length / 3;
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz);
    for (let k = 0; k < 4; k++) normals.push(nx, ny, nz);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  for (let i = 0; i < n; i++) {
    const p0 = route[i];
    const p1 = route[(i + 1) % n];
    if (!p0.bridge && !p1.bridge) continue;

    const hw0 = Math.max(p0.halfWidth, 8.0) + 0.3;
    const hw1 = Math.max(p1.halfWidth, 8.0) + 0.3;
    const r0x = -p0.tz;
    const r0z = p0.tx;
    const r1x = -p1.tz;
    const r1z = p1.tx;

    const l0x = p0.x - r0x * hw0;
    const l0z = p0.z - r0z * hw0;
    const r0px = p0.x + r0x * hw0;
    const r0pz = p0.z + r0z * hw0;

    const l1x = p1.x - r1x * hw1;
    const l1z = p1.z - r1z * hw1;
    const r1px = p1.x + r1x * hw1;
    const r1pz = p1.z + r1z * hw1;

    // Left outer face (normal points -right)
    pushQuad(
      l0x, bottomY, l0z,
      l1x, bottomY, l1z,
      l1x, topY, l1z,
      l0x, topY, l0z,
      -r0x, 0, -r0z,
    );
    // Right outer face (normal points +right)
    pushQuad(
      r1px, bottomY, r1pz,
      r0px, bottomY, r0pz,
      r0px, topY, r0pz,
      r1px, topY, r1pz,
      r0x, 0, r0z,
    );
    // Underside face (normal points -Y)
    pushQuad(
      r0px, bottomY, r0pz,
      r1px, bottomY, r1pz,
      l1x, bottomY, l1z,
      l0x, bottomY, l0z,
      0, -1, 0,
    );
  }

  if (positions.length === 0) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/** Merge all secondary drivable (non-route, non-elevated) road polylines into one draw call. */
function buildSecondaryRoadsGeometry(roads: CityRoad[], y: number): THREE.BufferGeometry | null {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const meta: number[] = [];
  const indices: number[] = [];

  for (const road of roads) {
    const pts = road.points;
    const count = Math.floor(pts.length / 2);
    if (count < 2) continue;

    const hw = Math.max(road.width * 0.5, 2.2);
    const isBridge = road.bridge ? 1 : 0;
    const baseVertex = positions.length / 3;
    let s = 0;

    // Precompute normalized segment tangents.
    const segTx: number[] = [];
    const segTz: number[] = [];
    const segLen: number[] = [];
    for (let i = 0; i < count - 1; i++) {
      const dx = pts[(i + 1) * 2] - pts[i * 2];
      const dz = pts[(i + 1) * 2 + 1] - pts[i * 2 + 1];
      const len = Math.hypot(dx, dz);
      segLen.push(len);
      if (len > 1e-4) {
        segTx.push(dx / len);
        segTz.push(dz / len);
      } else {
        segTx.push(i > 0 ? segTx[i - 1] : 0);
        segTz.push(i > 0 ? segTz[i - 1] : -1);
      }
    }

    for (let i = 0; i < count; i++) {
      const x = pts[i * 2];
      const z = pts[i * 2 + 1];
      if (i > 0) s += segLen[i - 1];

      let rx: number;
      let rz: number;
      let miter = 1.0;

      if (i === 0) {
        rx = -segTz[0];
        rz = segTx[0];
      } else if (i === count - 1) {
        rx = -segTz[count - 2];
        rz = segTx[count - 2];
      } else {
        const txA = segTx[i - 1];
        const tzA = segTz[i - 1];
        const txB = segTx[i];
        const tzB = segTz[i];
        let bx = txA + txB;
        let bz = tzA + tzB;
        const bLen = Math.hypot(bx, bz);
        if (bLen < 1e-4) {
          rx = -tzA;
          rz = txA;
        } else {
          bx /= bLen;
          bz /= bLen;
          rx = -bz;
          rz = bx;
          const prevRx = -tzA;
          const prevRz = txA;
          const denom = Math.abs(rx * prevRx + rz * prevRz);
          miter = denom > 0.35 ? Math.min(1.65, 1.0 / denom) : 1.65;
        }
      }

      const off = hw * miter;
      positions.push(x - rx * off, y, z - rz * off);
      positions.push(x + rx * off, y, z + rz * off);
      normals.push(0, 1, 0, 0, 1, 0);
      uvs.push(-1, s, 1, s);
      meta.push(0, hw, 0, isBridge, 0, hw, 0, isBridge);

      if (i < count - 1 && segLen[i] > 1e-3) {
        const l0 = baseVertex + i * 2;
        const r0 = l0 + 1;
        const l1 = l0 + 2;
        const r1 = l0 + 3;
        indices.push(l0, r0, r1, l0, r1, l1);
      }
    }
  }

  if (positions.length === 0) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aRoadMeta', new THREE.Float32BufferAttribute(meta, 4));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

export function buildWetRoadSystem(
  data: CityData,
  reflection: PlanarReflection,
): WetRoadSystem {
  const group = new THREE.Group();
  group.name = 'WetRoadSystem';

  const sharedUniforms: Record<string, THREE.IUniform> = {
    uReflMap: { value: null },
    uReflMatrix: { value: reflection.reflectionMatrix },
    uUsePlanar: { value: reflection.enabled ? 1.0 : 0.0 },
    uHighQuality: { value: 1.0 },
    uTime: { value: 0 },
    uRouteLength: { value: Math.max(data.routeLength, 1) },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uFogColor: { value: new THREE.Color(DEFAULT_FOG_COLOR) },
    uFogDensity: { value: DEFAULT_FOG_DENSITY },
    uCarPos: { value: new THREE.Vector3(0, -100, 0) },
    uCarYaw: { value: 0 },
    uBoost: { value: 0 },
  };

  const material = new THREE.ShaderMaterial({
    name: 'WetRoadShaderMaterial',
    uniforms: sharedUniforms,
    vertexShader: WET_ROAD_VERT,
    fragmentShader: WET_ROAD_FRAG,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const routeMaterial = material;
  // Construct separately instead of material.clone() and assign uReflMap after construction
  // so UniformsUtils.cloneUniforms never tries to clone a WebGLRenderTarget texture.
  const secondaryMat = new THREE.ShaderMaterial({
    name: 'SecondaryWetRoadShaderMaterial',
    uniforms: { uReflMap: { value: null } },
    vertexShader: WET_ROAD_VERT,
    fragmentShader: WET_ROAD_FRAG,
    polygonOffset: true,
    polygonOffsetFactor: -0.5,
    polygonOffsetUnits: -0.5,
  });
  material.uniforms = sharedUniforms;
  secondaryMat.uniforms = sharedUniforms;
  sharedUniforms.uReflMap.value = reflection.texture;

  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [material, secondaryMat];
  const hiddenRefs: THREE.Object3D[] = [];

  if (data.route.length >= 3) {
    const routeGeo = buildRouteGeometry(data.route, data.routeLength, 0.035);
    geos.push(routeGeo);
    const routeMesh = new THREE.Mesh(routeGeo, routeMaterial);
    routeMesh.name = 'MainRouteWetAsphalt';
    routeMesh.matrixAutoUpdate = false;
    routeMesh.updateMatrix();
    routeMesh.renderOrder = 2;
    group.add(routeMesh);
    hiddenRefs.push(routeMesh);

    const skirtGeo = buildBridgeSkirtGeometry(data.route, 0.03, -0.45);
    if (skirtGeo) {
      geos.push(skirtGeo);
      const skirtMat = new THREE.MeshStandardMaterial({
        color: 0x0b0e18,
        roughness: 0.85,
        metalness: 0.25,
      });
      mats.push(skirtMat);
      const skirtMesh = new THREE.Mesh(skirtGeo, skirtMat);
      skirtMesh.name = 'BridgeDeckSkirts';
      skirtMesh.matrixAutoUpdate = false;
      skirtMesh.updateMatrix();
      group.add(skirtMesh);
    }
  }

  const secondaryRoads = data.roads.filter((r) => r.drivable && !r.isRoute && !r.elevated);
  const secondaryGeo = buildSecondaryRoadsGeometry(secondaryRoads, 0.015);
  if (secondaryGeo) {
    geos.push(secondaryGeo);
    const secMesh = new THREE.Mesh(secondaryGeo, secondaryMat);
    secMesh.name = 'SecondaryWetRoads';
    secMesh.matrixAutoUpdate = false;
    secMesh.updateMatrix();
    secMesh.renderOrder = 1;
    group.add(secMesh);
    hiddenRefs.push(secMesh);
  }

  // Hide flat road surfaces during the planar reflection pass so nothing below y = 0 blocks mirror camera.
  reflection.addHidden(...hiddenRefs);

  let isHighQuality = true;

  const setQuality = (tier: QualityTier) => {
    isHighQuality = tier === 'high';
    material.uniforms.uHighQuality.value = isHighQuality ? 1.0 : 0.0;
    material.uniforms.uUsePlanar.value = isHighQuality && reflection.enabled ? 1.0 : 0.0;
  };

  const setFog = (color: THREE.ColorRepresentation, density: number) => {
    (material.uniforms.uFogColor.value as THREE.Color).set(color);
    material.uniforms.uFogDensity.value = density;
  };

  const update = (
    time: number,
    resolution: THREE.Vector2,
    _cameraPos: THREE.Vector3,
    carPos?: THREE.Vector3,
    carYaw?: number,
    boost?: number,
  ) => {
    const u = material.uniforms;
    u.uTime.value = time;
    u.uResolution.value.copy(resolution);
    u.uUsePlanar.value = isHighQuality && reflection.enabled ? 1.0 : 0.0;
    if (carPos) {
      (u.uCarPos.value as THREE.Vector3).copy(carPos);
    }
    if (carYaw !== undefined) {
      u.uCarYaw.value = carYaw;
    }
    if (boost !== undefined) {
      u.uBoost.value = boost;
    }
  };

  const dispose = () => {
    reflection.removeHidden(...hiddenRefs);
    for (const g of geos) g.dispose();
    for (const m of mats) m.dispose();
  };

  return { group, material, setQuality, setFog, update, dispose };
}
