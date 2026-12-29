import type { HeightGrid } from '../types';

/** A height grid read as a smooth surface instead of flat facets. */
export class HeightField {
  private readonly h: Int16Array;

  constructor(readonly grid: HeightGrid) {
    const raw = atob(grid.heights);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    // Unpacks what scripts/build-mountain.mjs packed: each height is a step from what its neighbours suggest
    const { cols } = grid;
    const n = bytes.length / 2;
    const h = (this.h = new Int16Array(n));
    for (let i = 0; i < n; i++) {
      const zig = bytes[i] | (bytes[n + i] << 8);
      const west = i % cols ? h[i - 1] : 0;
      const north = i >= cols ? h[i - cols] : 0;
      const guess = i % cols && i >= cols ? west + north - h[i - cols - 1] : west || north;
      h[i] = guess + ((zig >>> 1) ^ -(zig & 1));
    }
  }

  /** Whether any of the points around this place has exactly this height, in tenths of a metre. */
  near(x: number, z: number, tenths: number): boolean {
    const { x0, z0, cell, cols, rows } = this.grid;
    const i = Math.round((x - x0) / cell);
    const j = Math.round((z - z0) / cell);
    for (let q = Math.max(0, j - 1); q <= Math.min(rows - 1, j + 1); q++) for (let p = Math.max(0, i - 1); p <= Math.min(cols - 1, i + 1); p++) if (this.h[q * cols + p] === tenths) return true;
    return false;
  }

  at(x: number, z: number): number {
    const { x0, z0, cell, cols, rows } = this.grid;
    const u = Math.max(0, Math.min(cols - 1.001, (x - x0) / cell));
    const v = Math.max(0, Math.min(rows - 1.001, (z - z0) / cell));
    const i = Math.round(u);
    const j = Math.round(v);
    const a = u - i;
    const b = v - j;
    const wx = [0.5 * (0.5 - a) ** 2, 0.75 - a * a, 0.5 * (0.5 + a) ** 2];
    const wz = [0.5 * (0.5 - b) ** 2, 0.75 - b * b, 0.5 * (0.5 + b) ** 2];
    let sum = 0;
    for (let q = 0; q < 3; q++) {
      const row = Math.max(0, Math.min(rows - 1, j + q - 1)) * cols;
      for (let p = 0; p < 3; p++) sum += this.h[row + Math.max(0, Math.min(cols - 1, i + p - 1))] * wx[p] * wz[q];
    }
    return sum / 10;
  }
}
