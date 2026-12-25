import * as THREE from 'three';
import earcut from 'earcut';
import type { TrackInfo } from '../tracks';
import type { CityData } from '../types';
import { patchDaylight, sunUniforms } from './atmosphere';
import { buildCityMeshes } from './cityMesh';
import { buildLandmarks } from './landmarks';
import type { Place } from './place';
import { buildProps } from './props';
import { buildStreet } from './street';
import { buildVegetation } from './vegetation';

/**
 * Paved ground plane covering the city land bounds EXCEPT the real water polygons,
 * preventing any gap underneath buildings/parks while leaving bay water unobstructed.
 */
function buildLandBaseMesh(data: CityData): THREE.Mesh {
  const { minX, maxX, minZ, maxZ } = data.bounds;
  const pad = 4600; // runs out into the haze, so the land never shows an edge
  const outer = [
    minX - pad, minZ - pad,
    maxX + pad, minZ - pad,
    maxX + pad, maxZ + pad,
    minX - pad, maxZ + pad,
  ];
  const coords: number[] = [...outer];
  const holeIndices: number[] = [];

  for (const w of data.water) {
    if (w.outer.length < 6) continue;
    holeIndices.push(coords.length / 2);
    for (let i = 0; i < w.outer.length; i += 2) {
      coords.push(w.outer[i], w.outer[i + 1]);
    }
  }

  const tris = earcut(coords, holeIndices.length > 0 ? holeIndices : undefined, 2);
  const pos = new Float32Array((coords.length / 2) * 3);
  const norm = new Float32Array((coords.length / 2) * 3);
  for (let i = 0; i < coords.length / 2; i++) {
    pos[i * 3] = coords[i * 2];
    pos[i * 3 + 1] = -0.09;
    pos[i * 3 + 2] = coords[i * 2 + 1];
    norm[i * 3 + 1] = 1;
  }

  const idx: number[] = [];
  for (let i = 0; i < tris.length; i += 3) {
    const a = tris[i];
    const b = tris[i + 1];
    const c = tris[i + 2];
    const ax = coords[a * 2];
    const az = coords[a * 2 + 1];
    const bx = coords[b * 2];
    const bz = coords[b * 2 + 1];
    const cx = coords[c * 2];
    const cz = coords[c * 2 + 1];
    const crossY = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    if (crossY >= 0) idx.push(a, b, c);
    else idx.push(a, c, b);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setIndex(idx);
  geo.computeBoundingSphere();

  const mat = new THREE.MeshStandardMaterial({ color: 0x8f887c, roughness: 0.92 });
  patchDaylight(mat, (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
      float gA = texture2D(uNoise, vDayPos.xz * 0.0065).a;
      float gB = texture2D(uNoise, vDayPos.xz * 0.12).b;
      vec2 pave = vDayPos.xz / 1.8;
      vec2 pw = fwidth(pave);
      vec2 joint = smoothstep(vec2(0.48) - pw, vec2(0.495), abs(fract(pave) - 0.5)) * (1.0 - smoothstep(0.2, 0.6, max(pw.x, pw.y)));
      diffuseColor.rgb *= 0.72 + 0.40 * gB;
      diffuseColor.rgb *= 1.0 - 0.22 * max(joint.x, joint.y);
      // Banded paving: darker strips every few metres, the odd slab replaced
      vec2 bandAt = abs(fract(vDayPos.xz / 10.8) - 0.5);
      vec2 bw = fwidth(vDayPos.xz / 10.8);
      vec2 bands = smoothstep(vec2(0.42) - bw, vec2(0.42) + bw, bandAt) * (1.0 - smoothstep(0.1, 0.4, max(bw.x, bw.y)));
      diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.66, 0.60, 0.56), max(bands.x, bands.y) * 0.8);
      diffuseColor.rgb *= 0.93 + 0.14 * fract(sin(dot(floor(pave + 0.5), vec2(12.99, 78.23))) * 43758.5);
      vec3 lawn = mix(vec3(0.075, 0.135, 0.030), vec3(0.15, 0.185, 0.055), texture2D(uNoise, vDayPos.xz * 0.03).b);
      lawn *= 0.6 + 0.8 * texture2D(uNoise, vDayPos.xz * 0.4).g;
      diffuseColor.rgb = mix(diffuseColor.rgb, lawn, smoothstep(0.46, 0.47, gA));
      // Beyond the mapped square: tree cover and plots
      float away = smoothstep(-40.0, 70.0, max(max(${minX.toFixed(1)} - vDayPos.x, vDayPos.x - ${maxX.toFixed(1)}), max(${minZ.toFixed(1)} - vDayPos.z, vDayPos.z - ${maxZ.toFixed(1)})));
      vec3 far = mix(vec3(0.055, 0.095, 0.030), vec3(0.23, 0.22, 0.19), smoothstep(0.45, 0.62, texture2D(uNoise, vDayPos.xz * 0.0045).b));
      diffuseColor.rgb = mix(diffuseColor.rgb, far, away);`,
    );
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'landBaseSlab';
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  return mesh;
}

/** Everything around the road on the flat city tracks. */
export function buildCity(data: CityData, leafAtlas: THREE.Texture, track: TrackInfo): Place {
  sunUniforms.uClouds.value.z = 0.38; // the shade of towers already breaks up the light here
  const meshes = buildCityMeshes(data);
  const landBase = buildLandBaseMesh(data);
  const landmarks = buildLandmarks(data.landmarks);
  const props = buildProps(data);
  const street = buildStreet(data, meshes.fronts, props.lamps, track.banner);
  const vegetation = buildVegetation(data, leafAtlas, street.keepOut, track.palms);
  const group = new THREE.Group();
  group.name = 'city';
  group.add(meshes.group, landBase, vegetation.group, landmarks.group, props.group, street.group);

  // Flat ground at y <= 0 would block the mirrored camera's view up at the skyline
  const flat = ['parks', 'routeCurbsAndDecks'].flatMap((name) => meshes.group.getObjectByName(name) ?? []);
  return {
    group,
    notReflected: [...flat, landBase, street.group],
    posts: [...vegetation.trunks, ...props.lamps, ...vegetation.shrubs.map((s) => ({ ...s, low: true }))],
    chunkCount: meshes.chunkCount,
    update: (time, camera, fine) => {
      vegetation.update(time, camera.position, fine);
      street.update(camera.position);
      landmarks.update(time);
    },
    dispose: () => {
      for (const part of [meshes, landmarks, props, vegetation, street]) part.dispose();
      landBase.geometry.dispose();
      (landBase.material as THREE.Material).dispose();
    },
  };
}
