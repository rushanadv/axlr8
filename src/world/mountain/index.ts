import * as THREE from 'three';
import type { CityData } from '../../types';
import { sunUniforms } from '../atmosphere';
import type { Place } from '../place';
import { Ground } from './ground';
import { buildForest } from './forest';
import { FallingLeaves } from './leaves';
import { buildStructures } from './structures';
import { buildLand } from './terrain';
import { buildVillage } from './village';

/** A mountain road and everything around it. */
export function buildMountain(data: CityData, leafAtlas: THREE.Texture, renderer: THREE.WebGLRenderer): Place {
  const ground = new Ground(data);
  const group = new THREE.Group();
  group.name = 'mountain';
  const land = buildLand(data, ground);
  const village = buildVillage(data, ground);
  const forest = buildForest(data, ground, leafAtlas, renderer);
  const structures = buildStructures(data, ground);
  const leaves = new FallingLeaves();
  group.add(land.group, forest.group, structures.group, village.group, leaves.mesh);

  // Clear mountain air above, morning mist lying on the lake and in the valleys
  sunUniforms.uHaze.value.set(0.0000900, 0.00016, 80);

  const cover = sunUniforms.uCover.value;
  for (const o of data.mountain!.structures) {
    if (o.kind === 'tunnel') [cover.x, cover.y] = [o.from, o.to];
    if (o.kind === 'shed') [cover.z, cover.w] = [o.from, o.to];
  }
  const ease = (d: number, from: number, to: number) => THREE.MathUtils.smoothstep(d, from, to);
  const box = new THREE.Box3();
  for (const p of ground.circuit) box.expandByPoint(new THREE.Vector3(p.x, p.y, p.z));

  // The lake in strips from west to east, which follow its shore more closely than one box would
  const strips = new Map<number, THREE.Box3>();
  for (const w of data.water) {
    for (let i = 0; i < w.outer.length; i += 2) {
      const p = new THREE.Vector3(w.outer[i], data.waterY, w.outer[i + 1]);
      const strip = Math.floor(p.x / 300);
      for (const s of [strip - 1, strip, strip + 1]) strips.set(s, (strips.get(s) ?? new THREE.Box3()).expandByPoint(p));
    }
  }
  const lake = [...strips.values()];
  const view = new THREE.Frustum();
  const seen = new THREE.Matrix4();

  return {
    group,
    notReflected: [forest.models, village.group, structures.group],
    showsWater: (camera) => {
      view.setFromProjectionMatrix(seen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      return lake.some((strip) => view.intersectsBox(strip));
    },
    posts: [...forest.trunks, ...village.posts],
    chunkCount: land.group.children.length,
    update: (time, camera, fine) => {
      forest.update(time, camera, fine);
      leaves.update(time, camera, fine);
    },
    dispose: () => {
      land.dispose();
      forest.dispose();
      structures.dispose();
      village.dispose();
      leaves.dispose();
    },
    ground: (x, z) => ground.height(x, z),
    walls: structures.walls,
    shelter: (s) => {
      const inside = Math.min(s - cover.x, cover.y - s);
      const under = Math.min(s - cover.z, cover.w - s);
      return (1 - 0.72 * ease(inside, -3, 14)) * (1 - 0.5 * ease(under, -2, 4));
    },
    shadowArea: { center: box.getCenter(new THREE.Vector3()), across: 880, up: 520 },
    viewDistance: 10500,
  };
}
