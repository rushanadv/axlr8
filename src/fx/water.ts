import * as THREE from 'three';
import earcut from 'earcut';
import { DAYLIGHT_GLSL, sunUniforms } from '../world/atmosphere';
import type { CityData, CityPolygon, QualityTier } from '../types';
import type { PlanarReflection } from './planarReflection';

export interface BayWaterSystem {
  group: THREE.Group;
  setQuality: (tier: QualityTier) => void;
  update: (time: number) => void;
  dispose: () => void;
}

const BAY_WATER_VERT = /* glsl */ `
  varying vec3 vWorldPos;

  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const BAY_WATER_FRAG = /* glsl */ `
  ${DAYLIGHT_GLSL}
  uniform sampler2D uReflMap;
  uniform mat4 uReflMatrix;
  uniform float uReflPlaneY;
  uniform float uUsePlanar;
  uniform float uTime;

  varying vec3 vWorldPos;

  vec2 ripple(vec2 p, vec2 drift) {
    const float e = 0.012;
    p += drift * uTime;
    float h = texture2D(uNoise, p).g;
    return vec2(texture2D(uNoise, p + vec2(e, 0.0)).g - h, texture2D(uNoise, p + vec2(0.0, e)).g - h) / e;
  }

  void main() {
    vec3 toCam = cameraPosition - vWorldPos;
    float dist = length(toCam);
    vec3 v = toCam / dist;
    vec2 p = vWorldPos.xz;

    vec2 g = ripple(p * 0.011, vec2(0.0040, 0.0022)) * 0.013;
    g += ripple(p * 0.043, vec2(-0.0090, 0.0060)) * 0.010;
    g += ripple(p * 0.17, vec2(0.0190, -0.0140)) * 0.007 * (1.0 - smoothstep(60.0, 320.0, dist));
    // Cat's-paws: gusts roughen some water and leave glassy lanes between
    float gust = smoothstep(0.36, 0.66, texture2D(uNoise, p * 0.0021 + uTime * 0.0007).a);
    g *= mix(0.35, 1.25, gust);
    vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
    vec3 flatN = normalize(mix(n, vec3(0.0, 1.0, 0.0), smoothstep(250.0, 1200.0, dist) * 0.6));

    float ndv = max(dot(flatN, v), 0.0);
    float fres = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
    float vis = sunVisibility(vWorldPos, vec3(0.0, 1.0, 0.0));

    // Green-brown estuary body colour with sun scattering through the crests
    vec3 body = mix(vec3(0.020, 0.062, 0.066), vec3(0.045, 0.115, 0.100), gust * 0.5 + 0.25);
    body *= 0.45 + 0.75 * vis;

    vec3 r = reflect(-v, flatN);
    r.y = abs(r.y);
    vec3 refl = skyWithClouds(r);
    if (uUsePlanar > 0.5) {
      float t = clamp((cameraPosition.y - uReflPlaneY) / max(toCam.y, 0.25), 0.0, 1.5);
      vec3 onPlane = cameraPosition - toCam * t;
      onPlane.y = uReflPlaneY;
      vec4 clip = uReflMatrix * vec4(onPlane, 1.0);
      if (clip.w > 0.05) {
        vec2 uv = clip.xy / clip.w + flatN.xz * vec2(0.35, 0.55);
        float smear = 0.006 + 0.020 * gust;
        vec3 acc = vec3(0.0);
        for (int i = 0; i < 6; i++) {
          acc += min(texture2D(uReflMap, clamp(uv + vec2(0.0, (float(i) - 2.5) * smear * 0.5), 0.002, 0.998)).rgb, vec3(4.0));
        }
        refl = acc / 6.0;
      }
    }
    vec3 col = mix(body, refl, fres);

    // Sun glitter path
    vec3 h = normalize(uSunDir + v);
    float spec = pow(max(dot(n, h), 0.0), 420.0) * 4.0 + pow(max(dot(n, h), 0.0), 60.0) * 0.18;
    col += uSunColor * spec * vis;

    gl_FragColor = vec4(min(aerial(col, vWorldPos), vec3(20.0)), 1.0);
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
      ...sunUniforms,
      uReflMap: { value: null },
      uReflMatrix: { value: reflection.reflectionMatrix },
      uReflPlaneY: { value: reflection.planeY },
      uUsePlanar: { value: reflection.enabled ? 1.0 : 0.0 },
      uTime: { value: 0 },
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

  const setQuality = (tier: QualityTier) => {
    material.uniforms.uUsePlanar.value = tier === 'high' && reflection.enabled ? 1 : 0;
  };

  const update = (time: number) => {
    material.uniforms.uTime.value = time;
    material.uniforms.uUsePlanar.value = reflection.enabled ? 1 : 0;
    material.uniforms.uReflPlaneY.value = reflection.planeY;
  };

  const dispose = () => {
    if (waterMesh) {
      reflection.removeHidden(waterMesh);
    }
    waterGeo?.dispose();
    material.dispose();
  };

  return { group, setQuality, update, dispose };
}
