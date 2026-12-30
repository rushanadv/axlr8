import type { CityBuilding, CityData } from '../../types';
import { Ground, claimSights } from './ground';
import { house } from './houses';
import { landPieces } from './landShape';
import { scatter } from './scatter';
import { Solids } from './solids';

/** Works out one square of the map at a time, away from the thread that draws. */
export interface TileJob {
  id: number;
  x0: number;
  z0: number;
  size: number;
}
export interface TileParts {
  id: number;
  land: Array<{ pos: Float32Array; nor: Float32Array; road: Float32Array; idx: Uint32Array }>;
  trees: Float32Array;
  low: Float32Array;
  /** By blocks, so that those out of view can be left out. */
  houses: Array<{ pos: Float32Array; nor: Float32Array; info: Float32Array }>;
}

/** Side of a block of houses (m). */
const BLOCK = 240;

let ground: Ground;
let buildings: CityBuilding[] = [];
const reply = self as unknown as { postMessage: (m: TileParts, transfer: Transferable[]) => void };

self.onmessage = (e: MessageEvent<CityData | TileJob>) => {
  if ('route' in e.data) {
    ground = new Ground(e.data);
    for (const c of ground.poleLine().flat()) ground.claimed.push({ x: c.x, z: c.z, r: 3.2 });
    claimSights(ground);
    buildings = e.data.buildings;
    return;
  }
  const { id, x0, z0, size } = e.data;
  const land = landPieces(ground, x0, z0, size).map((p) => ({ pos: Float32Array.from(p.pos), nor: Float32Array.from(p.nor), road: Float32Array.from(p.road), idx: Uint32Array.from(p.idx) }));
  const near = buildings.filter((b) => b.bbox[2] > x0 - 4 && b.bbox[0] < x0 + size + 4 && b.bbox[3] > z0 - 4 && b.bbox[1] < z0 + size + 4);
  const { trees, low } = scatter(ground, near, { x0, z0, size });
  const blocks = new Map<number, Solids>();
  for (const b of near) {
    // A house belongs to the square its corner is in
    if (b.bbox[0] < x0 || b.bbox[0] >= x0 + size || b.bbox[1] < z0 || b.bbox[1] >= z0 + size) continue;
    const key = Math.floor((b.bbox[0] - x0) / BLOCK) * 100 + Math.floor((b.bbox[1] - z0) / BLOCK);
    house(b, ground, blocks.get(key) ?? blocks.set(key, new Solids()).get(key)!);
  }
  const houses = [...blocks.values()].filter((s) => !s.empty).map((s) => ({ pos: new Float32Array(s.pos), nor: new Float32Array(s.nor), info: new Float32Array(s.info) }));
  const all = [trees, low, ...land.flatMap((p) => [p.pos, p.nor, p.road, p.idx]), ...houses.flatMap((h) => [h.pos, h.nor, h.info])];
  reply.postMessage({ id, land, trees, low, houses }, all.map((a) => a.buffer as ArrayBuffer));
};
