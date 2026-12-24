import * as THREE from 'three';
import earcut from 'earcut';
import type { CityData, CityPolygon, QualityTier } from '../types';
import type { PlanarReflection } from './planarReflection';

export interface BayWaterSystem {
  group: THREE.Group;
  material: THREE.ShaderMaterial;
  setQuality: (tier: QualityTier) => void;
  setFog: (color: THREE.ColorRepresentation, density: number) => void;
  update: (time: number, resolution: THREE.Vector2, cameraPos: THREE.Vector3) => void;
  dispose: () => void;
}

const DEFAULT_FOG_COLOR = 0x0b061d;
const DEFAULT_FOG_DENSITY = 0.00125;

const BAY_WATER_VERT = /* glsl */ `
  varying vec3 vWorldPos;

  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const BAY_WATER_FRAG = /* glsl */ `
  uniform sampler2D uReflMap;
  uniform mat4 uReflMatrix;
  uniform float uReflPlaneY;
  uniform float uUsePlanar;
  uniform float uHighQuality;
  uniform float uTime;
  uniform vec2 uResolution;
  uniform vec3 uFogColor;
  uniform float uFogDensity;

  varying vec3 vWorldPos;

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

  // Smooth scrolling capillary wave height & analytical XZ gradient.
  vec2 waveGrad(vec2 p, float t) {
    vec2 g = vec2(0.0);

    vec2 d1 = vec2(0.86, 0.51);
    float p1 = dot(p, d1) * 0.24 + t * 0.92;
    g += d1 * cos(p1) * 0.060;

    vec2 d2 = vec2(-0.54, 0.84);
    float p2 = dot(p, d2) * 0.43 - t * 1.18;
    g += d2 * cos(p2) * 0.044;

    vec2 d3 = vec2(0.29, -0.96);
    float p3 = dot(p, d3) * 0.82 + t * 1.65;
    g += d3 * cos(p3) * 0.030;

    vec2 d4 = vec2(-0.92, -0.39);
    float p4 = dot(p, d4) * 1.37 - t * 2.10;
    g += d4 * cos(p4) * 0.020;

    return g;
  }

  vec2 bayRipple(vec2 worldXZ, float cellScale, float speed, float offset) {
    vec2 p = worldXZ / cellScale;
    vec2 cell = floor(p);
    vec2 f = fract(p) - 0.5;
    vec2 rnd = hash22(cell + offset * 4.13);
    float t = fract(uTime * speed + rnd.x * 2.3 + offset);
    vec2 d = f - (rnd - 0.5) * 0.5;
    float dist = length(d) + 1e-4;
    float ring = dist - t * 0.43;
    float env = exp(-ring * ring * 130.0) * (1.0 - t) * smoothstep(0.0, 0.1, t);
    return (d / dist) * (-sin(ring * 36.0) * env);
  }

  vec3 fakeBaySkyline(vec3 reflDir, vec2 worldXZ, vec2 waveN) {
    float h = clamp(reflDir.y, 0.0, 1.0);
    float az = atan(reflDir.x, -reflDir.z);

    vec3 deep = vec3(0.004, 0.009, 0.026);
    vec3 mid = vec3(0.015, 0.024, 0.068);
    vec3 glowBase = vec3(0.055, 0.024, 0.13);
    vec3 sky = mix(glowBase, mid, smoothstep(0.0, 0.24, h));
    sky = mix(sky, deep, smoothstep(0.24, 0.78, h));

    float pillarA = pow(0.5 + 0.5 * sin(az * 15.0 + waveN.x * 3.5), 14.0);
    float pillarB = pow(0.5 + 0.5 * sin(az * 27.0 - 1.4 + waveN.x * 4.0), 18.0);
    float pillarC = pow(0.5 + 0.5 * sin(az * 9.0 + 2.1 + waveN.y * 2.0), 10.0);

    vec3 cyan = vec3(0.05, 0.85, 1.0);
    vec3 magenta = vec3(0.98, 0.14, 0.76);
    vec3 amber = vec3(1.0, 0.62, 0.12);

    float verticalShimmer = 0.65 + 0.35 * sin(worldXZ.x * 0.18 + worldXZ.y * 0.22 + uTime * 2.2);
    vec3 pillars = (pillarA * cyan * 0.65 + pillarB * magenta * 0.55 + pillarC * amber * 0.30) * (1.0 - smoothstep(0.05, 0.52, h)) * verticalShimmer;
    return sky + pillars;
  }

  void main() {
    float distToCam = length(cameraPosition - vWorldPos);
    vec3 viewDir = normalize(cameraPosition - vWorldPos);

    // Gently fade high-frequency capillary ripples into the horizon to prevent sparkling noise.
    float detailFade = 1.0 - smoothstep(65.0, 520.0, distToCam);
    vec2 wGrad = waveGrad(vWorldPos.xz, uTime) * (0.28 + 0.72 * detailFade);

    float ripFade = 1.0 - smoothstep(25.0, 145.0, distToCam);
    vec2 rGrad = vec2(0.0);
    if (ripFade > 0.02) {
      rGrad += bayRipple(vWorldPos.xz, 1.85, 0.72, 0.0) * 0.08 * ripFade;
      if (uHighQuality > 0.5) {
        rGrad += bayRipple(vWorldPos.xz + vec2(0.7, 0.9), 2.9, 0.56, 1.7) * 0.06 * ripFade;
      }
    }

    vec3 N = normalize(vec3(wGrad.x + rGrad.x, 1.0, wGrad.y + rGrad.y));
    float ndotv = max(dot(N, viewDir), 0.0);
    float fresnel = mix(0.16, 0.95, pow(1.0 - ndotv, 3.2));

    // Obsidian-indigo water body with faint teal wave-crest subsurface tint.
    float crest = clamp((wGrad.x * wGrad.x + wGrad.y * wGrad.y) * 45.0, 0.0, 1.0);
    vec3 baseWater = mix(vec3(0.004, 0.008, 0.024), vec3(0.012, 0.048, 0.075), crest * 0.45);

    vec3 reflDir = reflect(-viewDir, N);
    vec3 reflColor;

    if (uUsePlanar > 0.5) {
      // Intersect the view ray with the y = uReflPlaneY mirror plane so skyline reflections
      // from the shared road pass line up tightly on bay water at y = -2.2.
      float denom = max(cameraPosition.y - vWorldPos.y, 0.25);
      float s = clamp((cameraPosition.y - uReflPlaneY) / denom, 0.0, 1.5);
      vec3 equivWorld = cameraPosition + (vWorldPos - cameraPosition) * s;
      equivWorld.y = uReflPlaneY;

      vec4 reflClip = uReflMatrix * vec4(equivWorld, 1.0);
      if (reflClip.w > 0.05) {
        vec2 baseUv = reflClip.xy / reflClip.w;
        vec2 waveDist = N.xz * vec2(0.042, 0.026);
        vec2 uv0 = clamp(baseUv + waveDist, vec2(0.002), vec2(0.998));

        if (uHighQuality > 0.5) {
          // 5-tap vertical neon light-pillar smear across rippling Marina Bay water.
          float spreadY = 0.026 * (0.45 + 0.55 * (1.0 - ndotv));
          float spreadX = 0.003;
          vec3 c0 = texture(uReflMap, uv0).rgb;
          vec3 c1 = texture(uReflMap, clamp(uv0 + vec2(spreadX, spreadY * 0.55), vec2(0.002), vec2(0.998))).rgb;
          vec3 c2 = texture(uReflMap, clamp(uv0 + vec2(-spreadX, -spreadY * 0.55), vec2(0.002), vec2(0.998))).rgb;
          vec3 c3 = texture(uReflMap, clamp(uv0 + vec2(0.0, spreadY * 1.15), vec2(0.002), vec2(0.998))).rgb;
          vec3 c4 = texture(uReflMap, clamp(uv0 + vec2(0.0, -spreadY * 1.15), vec2(0.002), vec2(0.998))).rgb;
          reflColor = c0 * 0.34 + (c1 + c2) * 0.21 + (c3 + c4) * 0.12;
        } else {
          reflColor = texture(uReflMap, uv0).rgb;
        }
      } else {
        reflColor = fakeBaySkyline(reflDir, vWorldPos.xz, N.xz);
      }
    } else {
      reflColor = fakeBaySkyline(reflDir, vWorldPos.xz, N.xz);
    }

    // Subtle cyan/magenta shimmering sheen at grazing angles across ripples.
    vec3 shimmerTint = mix(
      vec3(0.04, 0.72, 0.95),
      vec3(0.85, 0.14, 0.74),
      0.5 + 0.5 * sin(vWorldPos.x * 0.012 + vWorldPos.z * 0.009 + uTime * 0.25)
    );
    float shimmer = pow(max(0.0, 1.0 - ndotv), 4.0) * (0.04 + 0.10 * crest);

    // Keep HDR reflections crisp while softly rolling off peaks.
    vec3 reflSoft = reflColor / (1.0 + reflColor * 0.18);
    vec3 color = mix(baseWater, reflSoft * 0.96, fresnel) + shimmerTint * shimmer;

    // Subtle raindrop ring sparkle on bay surface.
    color += vec3(0.28, 0.78, 0.98) * length(rGrad) * 0.45 * ripFade;

    float fogD = distToCam * uFogDensity;
    float fogFactor = 1.0 - exp(-(fogD * fogD));
    color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));
    color = clamp(color, vec3(0.0), vec3(6.0));

    gl_FragColor = vec4(color, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function triangulateWaterPolygons(polygons: CityPolygon[], waterY: number): THREE.BufferGeometry | null {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  for (const poly of polygons) {
    if (!poly.outer || poly.outer.length < 6) continue;

    const coords: number[] = [];
    const holes: number[] = [];

    for (let i = 0; i < poly.outer.length; i++) {
      coords.push(poly.outer[i]);
    }
    if (poly.holes) {
      for (const hole of poly.holes) {
        if (hole.length < 6) continue;
        holes.push(coords.length / 2);
        for (let i = 0; i < hole.length; i++) {
          coords.push(hole[i]);
        }
      }
    }

    const tris = earcut(coords, holes.length > 0 ? holes : undefined, 2);
    if (tris.length < 3) continue;

    const baseVertex = positions.length / 3;
    const vertCount = coords.length / 2;
    for (let i = 0; i < vertCount; i++) {
      positions.push(coords[i * 2], waterY, coords[i * 2 + 1]);
      normals.push(0, 1, 0);
    }

    // Ensure every triangle is CCW facing +Y (right-handed +X east, +Y up, +Z south).
    for (let i = 0; i < tris.length; i += 3) {
      const i0 = tris[i];
      const i1 = tris[i + 1];
      const i2 = tris[i + 2];
      const x0 = coords[i0 * 2];
      const z0 = coords[i0 * 2 + 1];
      const x1 = coords[i1 * 2];
      const z1 = coords[i1 * 2 + 1];
      const x2 = coords[i2 * 2];
      const z2 = coords[i2 * 2 + 1];
      const crossY = (z1 - z0) * (x2 - x0) - (x1 - x0) * (z2 - z0);
      if (crossY >= 0) {
        indices.push(baseVertex + i0, baseVertex + i1, baseVertex + i2);
      } else {
        indices.push(baseVertex + i0, baseVertex + i2, baseVertex + i1);
      }
    }
  }

  if (positions.length === 0) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

export function buildBayWater(
  data: CityData,
  reflection: PlanarReflection,
): BayWaterSystem {
  const group = new THREE.Group();
  group.name = 'BayWaterSystem';

  const material = new THREE.ShaderMaterial({
    name: 'BayWaterShaderMaterial',
    uniforms: {
      uReflMap: { value: null },
      uReflMatrix: { value: reflection.reflectionMatrix },
      uReflPlaneY: { value: reflection.planeY },
      uUsePlanar: { value: reflection.enabled ? 1.0 : 0.0 },
      uHighQuality: { value: 1.0 },
      uTime: { value: 0 },
      uResolution: { value: new THREE.Vector2(1280, 720) },
      uFogColor: { value: new THREE.Color(DEFAULT_FOG_COLOR) },
      uFogDensity: { value: DEFAULT_FOG_DENSITY },
    },
    vertexShader: BAY_WATER_VERT,
    fragmentShader: BAY_WATER_FRAG,
  });
  // Assign render target texture after construction to avoid cloneUniforms warning.
  material.uniforms.uReflMap.value = reflection.texture;

  const waterGeo = triangulateWaterPolygons(data.water, data.waterY);
  let waterMesh: THREE.Mesh | null = null;
  if (waterGeo) {
    waterMesh = new THREE.Mesh(waterGeo, material);
    waterMesh.name = 'MarinaBayWater';
    waterMesh.matrixAutoUpdate = false;
    waterMesh.updateMatrix();
    waterMesh.renderOrder = 0;
    group.add(waterMesh);
    reflection.addHidden(waterMesh);
  }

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

  const update = (time: number, resolution: THREE.Vector2, _cameraPos: THREE.Vector3) => {
    material.uniforms.uTime.value = time;
    material.uniforms.uResolution.value.copy(resolution);
    material.uniforms.uUsePlanar.value = isHighQuality && reflection.enabled ? 1.0 : 0.0;
    material.uniforms.uReflPlaneY.value = reflection.planeY;
  };

  const dispose = () => {
    if (waterMesh) {
      reflection.removeHidden(waterMesh);
    }
    waterGeo?.dispose();
    material.dispose();
  };

  return { group, material, setQuality, setFog, update, dispose };
}
