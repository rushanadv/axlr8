import type { CityData } from '../types';

/** What a tyre is standing on. */
export const ROAD = 0;
export const KERB = 1;
export const PAVING = 2;
export const GRASS = 3;

export interface SurfaceGrip {
  grip: number;
  /** Extra rolling resistance (m/s^2). */
  drag: number;
  /** Height of the bumps (m) and how tightly they are spaced (1/m). */
  bump: number;
  pitch: number;
}

export const SURFACES: readonly SurfaceGrip[] = [
  { grip: 1, drag: 0, bump: 0.0035, pitch: 0.55 },
  { grip: 0.95, drag: 0.1, bump: 0.016, pitch: 2.6 },
  { grip: 0.92, drag: 0.15, bump: 0.007, pitch: 1.4 },
  { grip: 0.6, drag: 1.9, bump: 0.026, pitch: 0.9 },
];

/** One byte per square metre of the map: cheap enough to ask about all four wheels at every physics step. */
export class SurfaceMap {
  private readonly cells: Uint8Array;
  private readonly w: number;
  private readonly h: number;
  private readonly x0: number;
  private readonly z0: number;

  constructor(data: CityData) {
    const b = data.bounds;
    this.x0 = Math.floor(b.minX);
    this.z0 = Math.floor(b.minZ);
    this.w = Math.ceil(b.maxX) - this.x0;
    this.h = Math.ceil(b.maxZ) - this.z0;
    this.cells = new Uint8Array(this.w * this.h).fill(PAVING);

    for (const park of data.parks) this.fill(park.outer, GRASS);
    for (const road of data.roads) {
      if (!road.drivable || road.elevated) continue;
      const p = road.points;
      for (let i = 0; i + 3 < p.length; i += 2) this.stamp(p[i], p[i + 1], p[i + 2], p[i + 3], road.width / 2, ROAD);
    }
    const r = data.route;
    for (const [pad, kind] of [[1.1, KERB], [0.1, ROAD]] as const) {
      for (let i = 0; i < r.length; i++) {
        const a = r[i];
        const c = r[(i + 1) % r.length];
        this.stamp(a.x, a.z, c.x, c.z, Math.max(a.halfWidth, c.halfWidth) + pad, kind);
      }
    }
  }

  at(x: number, z: number): number {
    const i = Math.floor(x) - this.x0;
    const j = Math.floor(z) - this.z0;
    return i < 0 || j < 0 || i >= this.w || j >= this.h ? PAVING : this.cells[j * this.w + i];
  }

  private stamp(ax: number, az: number, bx: number, bz: number, half: number, kind: number): void {
    const dx = bx - ax;
    const dz = bz - az;
    const len2 = dx * dx + dz * dz || 1;
    const i0 = Math.max(0, Math.floor(Math.min(ax, bx) - half) - this.x0);
    const i1 = Math.min(this.w - 1, Math.ceil(Math.max(ax, bx) + half) - this.x0);
    const j0 = Math.max(0, Math.floor(Math.min(az, bz) - half) - this.z0);
    const j1 = Math.min(this.h - 1, Math.ceil(Math.max(az, bz) + half) - this.z0);
    for (let j = j0; j <= j1; j++) {
      const z = j + this.z0 + 0.5;
      for (let i = i0; i <= i1; i++) {
        const x = i + this.x0 + 0.5;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2));
        const ex = x - ax - dx * t;
        const ez = z - az - dz * t;
        if (ex * ex + ez * ez <= half * half) this.cells[j * this.w + i] = kind;
      }
    }
  }

  private fill(ring: number[], kind: number): void {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 1; i < ring.length; i += 2) {
      lo = Math.min(lo, ring[i]);
      hi = Math.max(hi, ring[i]);
    }
    const n = ring.length / 2;
    const cuts: number[] = [];
    for (let j = Math.max(0, Math.floor(lo) - this.z0); j < Math.min(this.h, hi - this.z0); j++) {
      const z = j + this.z0 + 0.5;
      cuts.length = 0;
      for (let a = 0, b = n - 1; a < n; b = a++) {
        const za = ring[a * 2 + 1];
        const zb = ring[b * 2 + 1];
        if (za > z !== zb > z) cuts.push(ring[a * 2] + ((z - za) / (zb - za)) * (ring[b * 2] - ring[a * 2]));
      }
      cuts.sort((p, q) => p - q);
      for (let k = 0; k + 1 < cuts.length; k += 2) {
        const i0 = Math.max(0, Math.round(cuts[k] - this.x0));
        const i1 = Math.min(this.w, Math.round(cuts[k + 1] - this.x0));
        if (i1 > i0) this.cells.fill(kind, j * this.w + i0, j * this.w + i1);
      }
    }
  }
}
