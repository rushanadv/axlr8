import type { HeightGrid } from '../types';

/** A height grid read as a smooth surface instead of flat facets. */
export class HeightField {
  private readonly h: Int16Array;

  constructor(readonly grid: HeightGrid) {
    const raw = atob(grid.heights);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    this.h = new Int16Array(bytes.buffer);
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
