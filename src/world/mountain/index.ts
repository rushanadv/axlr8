import * as THREE from 'three';
import { LOT } from '../../game/lot';
import type { CityData } from '../../types';
import { sunUniforms } from '../atmosphere';
import type { Place } from '../place';
import { buildCarPark } from './carPark';
import { Ground } from './ground';
import { buildForest } from './forest';
import { FallingLeaves } from './leaves';
import { buildRoadside } from './roadside';
import { buildSights } from './sights';
import { buildStructures } from './structures';
import { buildLand, groundMaterial } from './terrain';
import { Tiles } from './tiles';

/** A mountain road and everything around it. */
export function buildMountain(data: CityData, leafAtlas: THREE.Texture, renderer: THREE.WebGLRenderer): Place {
  const ground = new Ground(data);
  const group = new THREE.Group();
  group.name = 'mountain';
  const earth = groundMaterial();
  const forest = buildForest(leafAtlas, renderer);
  const tiles = new Tiles(data, ground, forest, earth);
  const land = buildLand(data, ground, earth, tiles.mapped);
  const roadside = buildRoadside(ground);
  const structures = buildStructures(data, ground);
  const sights = buildSights(data, ground);
  const carPark = buildCarPark(ground);
  const leaves = new FallingLeaves();
  group.add(land.group, tiles.group, forest.group, structures.group, roadside.group, sights.group, carPark.group, leaves.mesh);

  // Autumn haze: thin on the slopes, lying thicker over the lake
  sunUniforms.uHaze.value.set(0.00026, 0.00034, 110);
  // Morning mist off the water. The game can stop drawing where it has closed
  const MIST = 0.006;
  const mist = sunUniforms.uMist.value.set(MIST, data.waterY, 21, 0);

  const cover = sunUniforms.uCover.value;
  const tunnels = data.mountain!.structures.flatMap((o) => (o.kind === 'tunnel' ? [[o.from, o.to] as const] : []));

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
    notReflected: [forest.models, roadside.group],
    showsWater: (camera) => {
      view.setFromProjectionMatrix(seen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      return lake.some((strip) => view.intersectsBox(strip));
    },
    carPark,
    posts: roadside.posts,
    ready: () => tiles.ready,
    changes: () => tiles.changes,
    fill: (at, fine) => tiles.fill(at.x, at.z, fine),
    update: (time, camera, fine, along) => {
      // The two tunnels closest to the car are the ones that can be seen into
      const away = (t: readonly [number, number]) => {
        const d = Math.max(0, t[0] - along, along - t[1]);
        return Math.min(d, data.routeLength - d);
      };
      const [a, b] = [...tunnels].sort((p, q) => away(p) - away(q));
      cover.set(a?.[0] ?? -9, a?.[1] ?? -9, b?.[0] ?? -9, b?.[1] ?? -9);
      // None of it gets into the tunnels
      const inside = Math.max(...tunnels.map(([from, to]) => Math.min(along - from, to - along)));
      mist.x = MIST * (1 - 0.94 * THREE.MathUtils.smoothstep(inside, -10, 40));
      mist.w = time * 0.0011;
      tiles.update(camera.position.x, camera.position.z, fine);
      forest.update(time, camera, fine);
      roadside.update(camera.position);
      leaves.update(time, camera, fine && !(ground.lot.contains(camera.position.x, camera.position.z) && ground.lot.u(camera.position.x, camera.position.z) < LOT.to));
    },
    dispose: () => {
      tiles.dispose();
      land.dispose();
      forest.dispose();
      structures.dispose();
      roadside.dispose();
      sights.dispose();
      carPark.dispose();
      leaves.dispose();
      earth.dispose();
    },
    ground: (x, z) => ground.height(x, z),
    walls: structures.walls,
    shelter: (s) => 1 - 0.72 * THREE.MathUtils.smoothstep(Math.max(...tunnels.map(([from, to]) => Math.min(s - from, to - s))), -3, 14),
    viewDistance: 8000,
  };
}
