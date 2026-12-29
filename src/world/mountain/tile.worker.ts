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
  houses: { pos: Float32Array; nor: Float32Array; info: Float32Array } | null;
}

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
  const solids = new Solids();
  for (const b of near) {
    // A house belongs to the square its corner is in
    if (b.bbox[0] >= x0 && b.bbox[0] < x0 + size && b.bbox[1] >= z0 && b.bbox[1] < z0 + size) house(b, ground, solids);
  }
  const houses = solids.empty ? null : { pos: new Float32Array(solids.pos), nor: new Float32Array(solids.nor), info: new Float32Array(solids.info) };
  const all = [trees, low, ...land.flatMap((p) => [p.pos, p.nor, p.road, p.idx]), ...(houses ? [houses.pos, houses.nor, houses.info] : [])];
  reply.postMessage({ id, land, trees, low, houses }, all.map((a) => a.buffer as ArrayBuffer));
};
