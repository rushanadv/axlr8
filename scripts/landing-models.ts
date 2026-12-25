/**
 * Cuts the scale models on the landing page out of the game's maps:
 * the lap, and the buildings, water, parks, streets and trees near it.
 * Lengths are whole half metres, which keeps each file small.
 *
 *   npm run landing-models
 */
import fs from 'node:fs';
import { ShapeUtils, Vector2 } from 'three';
import { HeightField } from '../src/game/heightField';
import { TRACKS } from '../src/tracks';
import type { CityData, FlatRing } from '../src/types';

const REACH = 330;
const half = (v: number) => Math.round(v * 2);
const pairs = (r: FlatRing) => Array.from({ length: r.length / 2 }, (_, i) => new Vector2(r[i * 2], r[i * 2 + 1]));

function triangulate(outer: FlatRing, holes: FlatRing[] = []) {
  const rings = [outer, ...holes].map(pairs).filter((r) => r.length > 2);
  const faces = ShapeUtils.triangulateShape(rings[0], rings.slice(1)).flat();
  return { rings, faces };
}

for (const track of TRACKS) {
  const data = JSON.parse(fs.readFileSync(`public/${track.file}`, 'utf8')) as CityData;
  const route = data.route;
  const away = (x: number, z: number) => Math.sqrt(route.reduce((m, p) => Math.min(m, (p.x - x) ** 2 + (p.z - z) ** 2), Infinity));
  const near = (r: FlatRing, reach: number) => {
    for (let i = 0; i < r.length; i += 2) if (away(r[i], r[i + 1]) < reach) return true;
    return false;
  };
  const area = (polygons: CityData['water']) => {
    const points: number[] = [];
    const faces: number[] = [];
    for (const w of polygons) {
      if (w.outer.length < 6 || !near(w.outer, 700)) continue;
      const t = triangulate(w.outer, w.holes);
      const first = points.length / 2;
      for (const v of t.rings.flat()) points.push(half(v.x), half(v.y));
      faces.push(...t.faces.map((f) => f + first));
    }
    return { points, faces };
  };

  const buildings = data.buildings
    .filter((b) => b.outer.length >= 6 && near(b.outer, b.height > 60 ? 620 : REACH))
    .map((b) => {
      const t = triangulate(b.outer, b.holes);
      return { h: half(b.height), ...(b.minHeight > 0 ? { m: half(b.minHeight) } : {}), r: t.rings.map((r) => r.flatMap((v) => [half(v.x), half(v.y)])), f: t.faces };
    });

  // Hills, cut flat under the road so that it lies on them
  let ground;
  if (data.mountain) {
    const field = new HeightField(data.mountain.near);
    const cell = 16;
    const xs = route.map((p) => p.x);
    const zs = route.map((p) => p.z);
    const x0 = Math.max(data.mountain.near.x0, Math.min(...xs) - 620);
    const z0 = Math.max(data.mountain.near.z0, Math.min(...zs) - 620);
    const g = data.mountain.near;
    const cols = Math.floor((Math.min(g.x0 + (g.cols - 1) * g.cell, Math.max(...xs) + 620) - x0) / cell);
    const rows = Math.floor((Math.min(g.z0 + (g.rows - 1) * g.cell, Math.max(...zs) + 620) - z0) / cell);
    const h: number[] = [];
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const [x, z] = [x0 + i * cell, z0 + j * cell];
        let d = Infinity;
        let road = 0;
        for (const p of route) {
          const q = Math.hypot(p.x - x, p.z - z) - p.halfWidth;
          if (q < d) [d, road] = [q, p.y!];
        }
        const k = Math.min(1, Math.max(0, (d - 13) / 30));
        h.push(half(road - 1.5 + (field.at(x, z) - road + 1.5) * k * k * (3 - 2 * k)));
      }
    }
    ground = { x0, z0, cell, cols, rows, h };
    const off = route.map((p) => p.y! - field.at(p.x, p.z));
    console.log(`  road against ground ${Math.min(...off).toFixed(1)} to ${Math.max(...off).toFixed(1)} m, water ${data.waterY}`);
  }

  const model = {
    route: route.flatMap((p) => [half(p.x), half(p.z), half(p.y ?? 0), half(p.halfWidth)]),
    buildings,
    water: area(data.water),
    waterY: data.mountain ? half(data.waterY) : 0,
    parks: area(data.parks),
    roads: data.roads.filter((r) => !r.isRoute && !r.elevated && r.width >= 5 && near(r.points, REACH)).map((r) => [half(r.width), ...r.points.map(half)]),
    trees: data.details.trees.map(half),
    landmarks: data.landmarks,
    ...(ground ? { ground } : {}),
  };
  const file = `public/landing/${track.id}.json`;
  fs.writeFileSync(file, JSON.stringify(model));
  console.log(`${file} ${(fs.statSync(file).size / 1024).toFixed(0)} KB, ${buildings.length} buildings, ${model.roads.length} streets, ${model.trees.length / 2} trees`);
}
