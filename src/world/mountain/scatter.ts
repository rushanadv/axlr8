import * as THREE from 'three';
import type { CityBuilding } from '../../types';
import { PLANT, makeRand } from '../rand';
import { Ground, SHELF } from './ground';

/** Numbers for each tree and plant in the lists below. */
export const TREE = 11; // x, y, z, kind, turn, width, height, red, green, blue, close enough to the road for a model
export const LOW = 6; // x, y, z, kind, size, turn

export interface Area {
  x0: number;
  z0: number;
  size: number;
}

const noise = (() => {
  const size = 64;
  const table = Float32Array.from({ length: size * size }, makeRand(9917));
  const s = (t: number) => t * t * (3 - 2 * t);
  return (x: number, z: number, scale: number) => {
    const u = x / scale + 1000;
    const v = z / scale + 1000;
    const [i, j] = [Math.floor(u), Math.floor(v)];
    const [a, b] = [s(u - i), s(v - j)];
    const at = (p: number, q: number) => table[(q % size) * size + (p % size)];
    return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
  };
})();

const tints = (list: number[], k: number) => list.map((c) => new THREE.Color(c).multiplyScalar(k));
const GREENS = tints([0x8fa062, 0x9fae66, 0xb4b468, 0x7f9560, 0xa6a25c], 3.4);
const CEDARS = tints([0x6c8558, 0x5f7a52, 0x788a56, 0x86905a], 3.1);
const AUTUMN = tints([0xe0672a, 0xe88e30, 0xd24526, 0xeab43c, 0xc97a32], 3.6);

/** Trees further from the road than this are never seen closer than their card. */
const MODEL_REACH = 170;

export function scatter(ground: Ground, buildings: CityBuilding[], { x0, z0, size }: Area): { trees: Float32Array; low: Float32Array } {
  const rand = makeRand((Math.round(x0) * 73856093) ^ (Math.round(z0) * 19349663) ^ 24061);
  // One byte per 2 m square: houses, side roads and poles keep plants out
  const cols = Math.ceil(size / 2);
  const taken = new Uint8Array(cols * cols);
  const claim = (ax: number, az: number, bx: number, bz: number) => {
    const from = Math.max(0, Math.floor((ax - x0) / 2));
    const to = Math.min(cols, Math.floor((bx - x0) / 2) + 1);
    if (to <= from) return;
    for (let j = Math.max(0, Math.floor((az - z0) / 2)); j <= Math.min(cols - 1, Math.floor((bz - z0) / 2)); j++) taken.fill(1, j * cols + from, j * cols + to);
  };
  for (const b of buildings) claim(b.bbox[0] - 3.5, b.bbox[1] - 3.5, b.bbox[2] + 3.5, b.bbox[3] + 3.5);
  for (const s of ground.claimed) claim(s.x - s.r, s.z - s.r, s.x + s.r, s.z + s.r);
  for (const r of ground.sideRoads) {
    r.x.forEach((x, i) => {
      if (x > x0 - 9 && x < x0 + size + 9 && r.z[i] > z0 - 9 && r.z[i] < z0 + size + 9) claim(x - r.half - 2.4, r.z[i] - r.half - 2.4, x + r.half + 2.4, r.z[i] + r.half + 2.4);
    });
  }
  const free = (x: number, z: number) => x >= x0 && z >= z0 && x < x0 + size && z < z0 + size && !taken[Math.floor((z - z0) / 2) * cols + Math.floor((x - x0) / 2)];

  const trees: number[] = [];
  const PITCH = 6.2;
  for (let gz = z0; gz < z0 + size; gz += PITCH) {
    for (let gx = x0; gx < x0 + size; gx += PITCH) {
      const x = gx + rand() * PITCH * 0.9;
      const z = gz + rand() * PITCH * 0.9;
      if (!free(x, z)) continue;
      const r = ground.road(x, z);
      const out = r ? r.d - r.half : 99;
      const s = r?.s ?? 0;
      const side = r?.side ?? 1;
      const roadY = r?.y ?? 0;
      const tunnel = r ? ground.toTunnel(s) : Infinity;
      const buried = tunnel === 0;
      if (!buried && out < SHELF + 2.2) continue;
      if (!buried && out < 22 && tunnel < 13) continue; // tunnel mouths
      const y = ground.surface(x, z);
      if (y < -1.4 && ground.inLake(x, z)) continue; // the lake and its beach
      const wood = noise(x, z, 64) * 0.65 + noise(x, z, 23) * 0.35;
      const town = ground.town(x, z);
      // Meadows, gardens in town, and an open shore: the lake and the mountain are what you came to see
      let open = wood < 0.33 || rand() < town * 1.6 ? 1 : 0;
      if (out < 30 && roadY - y > 2.0 && noise(s, 7, 90) > 0.42) open = 1;
      const shore = !buried && out < 62 && ground.lakeside(s, side);
      if (shore) open = 1;
      if (open) {
        // A single tree now and then frames the view
        if (rand() < (shore ? 0.018 : town > 0.15 ? 0.06 : 0.03)) open = 0;
        else continue;
      }
      if (rand() < 0.12) continue;
      // Cedars were planted in stands; everything else seeded itself
      const planted = noise(x + 400, z, 110) > 0.54 && town < 0.2 && !shore;
      let kind: number;
      const pick = rand();
      if (planted) kind = pick < 0.8 ? 0 : pick < 0.93 ? 1 : 3;
      else kind = pick < 0.10 ? 1 : pick < 0.45 ? 2 : pick < 0.76 ? 3 : 4;
      if (shore || (out < SHELF + 5 && kind !== 4 && rand() < 0.35)) kind = 4; // small trees at the edge of the wood
      // Nothing tall where the road looks at the mountain
      const room = ground.viewCeiling(x, z) - y;
      if (room < 5) continue;
      if (room < (kind < 2 ? 24 : 15)) kind = 4;
      const autumn = kind >= 2 && rand() < (shore ? 0.9 : kind === 4 ? 0.62 : 0.26) * (0.5 + noise(x, z, 45));
      const list = autumn ? AUTUMN : kind < 2 ? CEDARS : GREENS;
      const tint = list[Math.floor(rand() * list.length)];
      const light = 0.82 + rand() * 0.36;
      const wide = (kind < 2 ? 0.8 : 0.72) + rand() * 0.45;
      let close = r !== null;
      // Between 96 m and the reach of the models only a coarse check is needed
      for (let a = 0; a < 8 && !close; a++) close = ground.road(x + Math.cos(a * 0.785) * (MODEL_REACH - 96), z + Math.sin(a * 0.785) * (MODEL_REACH - 96)) !== null;
      trees.push(x, y - 0.15, z, kind, rand() * 6.28, wide, wide * (0.9 + rand() * 0.25), tint.r * light, tint.g * light, tint.b * light, close ? 1 : 0);
    }
  }

  // Undergrowth along the verge
  const low: number[] = [];
  for (const p of ground.circuit) {
    if (p.x < x0 - 60 || p.z < z0 - 60 || p.x > x0 + size + 60 || p.z > z0 + size + 60 || p.bridge) continue;
    for (const side of [-1, 1]) {
      const shore = ground.lakeside(p.s, side);
      for (let k = 0; k < 24; k++) {
        const out = SHELF + 0.35 + rand() * rand() * (k > 18 ? 34 : k > 6 ? 11 : 22) + (k > 18 ? 1.6 : 0);
        const d = side * (p.halfWidth + out);
        const x = p.x - p.tz * d + p.tx * rand() * 2.7;
        const z = p.z + p.tx * d + p.tz * rand() * 2.7;
        if (!free(x, z)) continue;
        const r = ground.road(x, z);
        if (!r || r.d < r.half + SHELF + 0.25 || r.deck > 0.1) continue;
        const tunnel = ground.toTunnel(r.s);
        if (tunnel > 0 && tunnel < 5) continue;
        const y = ground.surface(x, z);
        if (y < -1.7 && ground.inLake(x, z)) continue;
        const meadow = shore || noise(x, z, 64) * 0.65 + noise(x, z, 23) * 0.35 < 0.42 || noise(p.s, 7, 90) > 0.42;
        if (k > 18) {
          // Thickets fill the edge of the wood; open slopes keep their view
          if (meadow || rand() < 0.35 || ground.town(x, z) > 0.3) continue;
          low.push(x, y - 0.1, z, PLANT.thicket, 0.7 + rand() * 0.85, rand() * 6.28);
          continue;
        }
        const pick = rand();
        const kind = k > 6 ? (pick < 0.86 ? PLANT.grass : pick < 0.95 ? PLANT.flowers : PLANT.fern) : pick < (meadow ? 0.6 : 0.1) ? PLANT.pampas : rand() < 0.55 ? PLANT.bamboo : PLANT.fern;
        low.push(x, y - 0.05, z, kind, 0.75 + rand() * 0.6, rand() * 6.28);
      }
    }
  }
  return { trees: new Float32Array(trees), low: new Float32Array(low) };
}
