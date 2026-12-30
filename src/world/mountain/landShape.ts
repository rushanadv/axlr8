import type { Ground } from './ground';

const BLOCK = 80;
const FINE = 2.5;
const COARSE = 10;
/** Fine ground reaches this far from the road. */
const FINE_REACH = 74;

/** A sheet of ground as plain numbers, which a worker can hand over. */
export interface Piece {
  pos: ArrayLike<number>;
  nor: ArrayLike<number>;
  road: ArrayLike<number>;
  idx: ArrayLike<number>;
}

/** What the ground is dressed as: metres from the road's edge, cut short in town where there is no forest floor. */
export const dressing = (ground: Ground) => (x: number, z: number) => {
  const r = ground.road(x, z);
  const town = ground.town(x, z);
  return Math.min(r ? r.d - r.half : 90, 90 - 87 * Math.min(1, town * 3));
};

/** The ground of one square in blocks, fine along the road. */
export function landPieces(ground: Ground, x0: number, z0: number, size: number): Piece[] {
  const height = (x: number, z: number) => ground.height(x, z);
  const near = dressing(ground);
  const out: Piece[] = [];
  const HALF = 240;
  for (let qz = 0; qz < size; qz += HALF) {
    for (let qx = 0; qx < size; qx += HALF) {
      const joined = { pos: [] as number[], nor: [] as number[], road: [] as number[], idx: [] as number[] };
      for (let z = 0; z < HALF; z += BLOCK) {
        for (let x = 0; x < HALF; x += BLOCK) {
          const [bx, bz] = [x0 + qx + x, z0 + qz + z];
          let fine = false;
          let wet = true;
          for (let j = 0; j <= 4; j++) {
            for (let i = 0; i <= 4; i++) {
              const r = ground.road(bx + (i * BLOCK) / 4, bz + (j * BLOCK) / 4);
              if (r && r.d < FINE_REACH + r.half) fine = true;
              const [px, pz] = [bx + (i * BLOCK) / 4, bz + (j * BLOCK) / 4];
              if (!ground.inLake(px, pz) || ground.height(px, pz) > -6) wet = false;
            }
          }
          if (wet) continue; // open water: the bed is never seen
          const p = patch(bx, bz, BLOCK, fine ? FINE : COARSE, height, 4, near, (x, z, low, high) => ground.inBore(x, z, low, high));
          const base = joined.pos.length / 3;
          for (let i = 0; i < p.pos.length; i++) joined.pos.push(p.pos[i]), joined.nor.push(p.nor[i]);
          for (let i = 0; i < p.road.length; i++) joined.road.push(p.road[i]);
          for (let i = 0; i < p.idx.length; i++) joined.idx.push(p.idx[i] + base);
        }
      }
      if (joined.idx.length) out.push(joined);
    }
  }
  return out;
}

/** One square of ground with its edges folded down, so that squares of different detail never show a gap. */
export function patch(x0: number, z0: number, size: number, cell: number, height: (x: number, z: number) => number, skirt: number, near: (x: number, z: number) => number, bore?: (x: number, z: number, low: number, high: number) => boolean): Piece {
  const n = Math.round(size / cell);
  const w = n + 3;
  const h = new Float32Array(w * w);
  for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) h[j * w + i] = height(x0 + (i - 1) * cell, z0 + (j - 1) * cell);
  const pos: number[] = [];
  const nor: number[] = [];
  const road: number[] = [];
  const idx: number[] = [];
  const row = n + 3;
  for (let j = 0; j < row; j++) {
    for (let i = 0; i < row; i++) {
      const ci = Math.max(1, Math.min(n + 1, i));
      const cj = Math.max(1, Math.min(n + 1, j));
      const fold = ci !== i || cj !== j;
      const x = x0 + (ci - 1) * cell;
      const z = z0 + (cj - 1) * cell;
      pos.push(x, h[cj * w + ci] - (fold ? skirt : 0), z);
      const dx = (h[cj * w + ci - 1] - h[cj * w + ci + 1]) / (2 * cell);
      const dz = (h[(cj - 1) * w + ci] - h[(cj + 1) * w + ci]) / (2 * cell);
      const l = Math.hypot(dx, 1, dz);
      nor.push(dx / l, 1 / l, dz / l);
      road.push(near(x, z));
      if (i < row - 1 && j < row - 1) {
        const a = j * row + i;
        const corners = [h[cj * w + ci], h[(cj + 1) * w + ci], h[cj * w + ci + 1], h[(cj + 1) * w + ci + 1]];
        if (bore?.(x + cell / 2, z + cell / 2, Math.min(...corners), Math.max(...corners))) continue;
        idx.push(a, a + row, a + row + 1, a, a + row + 1, a + 1);
      }
    }
  }
  return { pos, nor, road, idx };
}
