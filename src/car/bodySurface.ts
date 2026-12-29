import * as THREE from 'three';

export interface Axle {
  z: number;
  y: number;
  arch: number;
}

/**
 * A skin stretched over feature lines that run nose (-z) to tail (+z), like the tape lines on a clay model.
 * Every line has a half-width x and a height y at each station; crease 1 is a sharp fold, 0 flows through.
 */
interface Loft {
  z: readonly number[];
  lines: ReadonlyArray<{ x: readonly number[]; y: readonly number[]; crease?: number }>;
}

/** The surfaces that define one car. Metres throughout. */
export interface BodyShape {
  front: Axle;
  rear: Axle;
  /** Sill, rocker, flank, shoulder, wing top, bonnet edge, centreline. */
  hull: Loft;
  /** Base, belt, cant rail, roof, centreline. */
  cabin: Loft;
  /** How far the corners of nose, tail and windscreen sweep back from the centreline. */
  noseSweep: number;
  tailSweep: number;
  screenSweep: number;
  /** Radius of the nose and tail edges, and how much of their height is left as a flat face. */
  noseRound: number;
  noseFace: number;
  tailRound: number;
  tailFace: number;
  /** Relief of the tail face from top to bottom, as [height, how far it stands out]. Flat without it. */
  tailRelief?: ReadonlyArray<readonly [number, number]>;
  /** How far the wheel-arch lips stand out from the flank. */
  flare: number;
}

export const WEDGE_SHAPE: BodyShape = {
  front: { z: -1.32, y: 0.34, arch: 0.378 },
  rear: { z: 1.3, y: 0.355, arch: 0.398 },
  hull: {
    z: [-2.27, -2.0, -1.32, -0.8, 0, 0.7, 1.3, 1.9, 2.14, 2.28],
    lines: [
      { x: [0.8, 0.88, 0.9, 0.86, 0.86, 0.87, 0.92, 0.92, 0.91, 0.89], y: [0.17, 0.16, 0.17, 0.165, 0.165, 0.165, 0.175, 0.2, 0.22, 0.235] },
      { x: [0.83, 0.92, 0.95, 0.92, 0.915, 0.93, 0.99, 0.985, 0.97, 0.945], y: [0.25, 0.26, 0.3, 0.28, 0.28, 0.28, 0.32, 0.34, 0.36, 0.375], crease: 0.5 },
      { x: [0.83, 0.925, 0.965, 0.9, 0.885, 0.9, 1.0, 1.0, 0.985, 0.955], y: [0.36, 0.42, 0.52, 0.5, 0.48, 0.5, 0.55, 0.58, 0.6, 0.61] },
      { x: [0.8, 0.9, 0.955, 0.94, 0.935, 0.955, 1.01, 0.995, 0.975, 0.945], y: [0.42, 0.5, 0.65, 0.655, 0.66, 0.68, 0.72, 0.745, 0.765, 0.785], crease: 0.8 },
      { x: [0.74, 0.83, 0.87, 0.86, 0.85, 0.87, 0.92, 0.905, 0.885, 0.87], y: [0.455, 0.55, 0.755, 0.745, 0.755, 0.785, 0.865, 0.862, 0.875, 0.9], crease: 0.45 },
      { x: [0.5, 0.56, 0.6, 0.62, 0.62, 0.62, 0.64, 0.61, 0.6, 0.6], y: [0.465, 0.555, 0.695, 0.735, 0.77, 0.8, 0.83, 0.85, 0.872, 0.912], crease: 0.35 },
      { x: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], y: [0.47, 0.56, 0.69, 0.74, 0.78, 0.81, 0.83, 0.85, 0.872, 0.916] },
    ],
  },
  cabin: {
    z: [-0.98, -0.55, -0.16, 0.25, 0.7, 1.25, 1.82],
    lines: [
      { x: [0.7, 0.76, 0.785, 0.79, 0.78, 0.74, 0.62], y: [0.68, 0.68, 0.68, 0.68, 0.68, 0.7, 0.74] },
      { x: [0.69, 0.75, 0.775, 0.78, 0.77, 0.73, 0.61], y: [0.705, 0.79, 0.8, 0.81, 0.82, 0.83, 0.8] },
      { x: [0.64, 0.61, 0.565, 0.56, 0.55, 0.56, 0.57], y: [0.715, 0.9, 1.045, 1.09, 1.07, 0.955, 0.812], crease: 0.55 },
      { x: [0.35, 0.34, 0.33, 0.33, 0.33, 0.32, 0.32], y: [0.725, 0.925, 1.088, 1.14, 1.12, 0.98, 0.82] },
      { x: [0, 0, 0, 0, 0, 0, 0], y: [0.725, 0.93, 1.095, 1.15, 1.13, 0.985, 0.82] },
    ],
  },
  noseSweep: 0.14,
  tailSweep: 0.15,
  screenSweep: 0.16,
  noseRound: 0.09,
  noseFace: 0.8,
  tailRound: 0.055,
  tailFace: 0.98,
  // Lip, sunken lamp panel, bumper, then the valance tucking under
  tailRelief: [
    [0.812, 0], [0.785, -0.004], [0.779, -0.05], [0.626, -0.05], [0.62, 0.002], [0.607, 0.018], [0.56, 0.026],
    [0.42, 0.026], [0.385, 0.018], [0.376, -0.012], [0.3, -0.03], [0.1, -0.06],
  ],
  flare: 0.022,
};

/** Rear-engined GT: low nose between raised wings, pinched waist, wide haunches and a fastback into a ducktail. */
export const GT_SHAPE: BodyShape = {
  front: { z: -1.36, y: 0.345, arch: 0.386 },
  rear: { z: 1.26, y: 0.36, arch: 0.404 },
  hull: {
    z: [-2.24, -1.9, -1.36, -0.8, 0, 0.65, 1.26, 1.8, 2.12, 2.25],
    lines: [
      { x: [0.8, 0.87, 0.86, 0.84, 0.83, 0.85, 0.89, 0.86, 0.83, 0.8], y: [0.17, 0.15, 0.17, 0.17, 0.17, 0.17, 0.18, 0.22, 0.27, 0.3] },
      { x: [0.85, 0.93, 0.945, 0.915, 0.905, 0.935, 0.985, 0.955, 0.915, 0.885], y: [0.28, 0.28, 0.32, 0.3, 0.3, 0.31, 0.34, 0.37, 0.4, 0.42], crease: 0.3 },
      { x: [0.84, 0.94, 0.96, 0.9, 0.88, 0.92, 1.0, 0.98, 0.94, 0.9], y: [0.41, 0.46, 0.53, 0.5, 0.49, 0.52, 0.56, 0.58, 0.59, 0.6] },
      { x: [0.78, 0.9, 0.945, 0.92, 0.915, 0.95, 1.005, 0.975, 0.925, 0.88], y: [0.5, 0.6, 0.71, 0.705, 0.715, 0.745, 0.79, 0.775, 0.755, 0.745], crease: 0.45 },
      { x: [0.64, 0.75, 0.8, 0.81, 0.81, 0.83, 0.87, 0.82, 0.79, 0.76], y: [0.545, 0.695, 0.825, 0.8, 0.805, 0.835, 0.895, 0.88, 0.9, 0.925], crease: 0.2 },
      { x: [0.42, 0.5, 0.54, 0.58, 0.6, 0.61, 0.62, 0.58, 0.55, 0.53], y: [0.56, 0.665, 0.74, 0.79, 0.83, 0.86, 0.875, 0.885, 0.925, 0.96], crease: 0.3 },
      { x: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], y: [0.565, 0.66, 0.73, 0.795, 0.86, 0.88, 0.88, 0.89, 0.93, 0.968] },
    ],
  },
  cabin: {
    z: [-0.98, -0.55, -0.12, 0.3, 0.8, 1.35, 1.95],
    lines: [
      { x: [0.68, 0.735, 0.755, 0.765, 0.76, 0.71, 0.58], y: [0.72, 0.72, 0.72, 0.72, 0.72, 0.74, 0.8] },
      { x: [0.67, 0.73, 0.75, 0.76, 0.755, 0.7, 0.57], y: [0.765, 0.835, 0.845, 0.855, 0.87, 0.89, 0.875] },
      { x: [0.6, 0.6, 0.565, 0.56, 0.55, 0.53, 0.5], y: [0.775, 0.975, 1.135, 1.19, 1.15, 1.035, 0.888], crease: 0.3 },
      { x: [0.33, 0.33, 0.33, 0.33, 0.33, 0.31, 0.28], y: [0.785, 1.005, 1.185, 1.248, 1.212, 1.08, 0.9] },
      { x: [0, 0, 0, 0, 0, 0, 0], y: [0.785, 1.012, 1.195, 1.26, 1.225, 1.092, 0.905] },
    ],
  },
  noseSweep: 0.3,
  tailSweep: 0.2,
  screenSweep: 0.24,
  noseRound: 0.17,
  noseFace: 0.62,
  tailRound: 0.1,
  tailFace: 0.88,
  flare: 0.02,
};

/** Mid-engine V12 hyper-GT: razor-low sculpted nose, pinched waist, wide muscular haunches and a sleek teardrop canopy. */
export const STRADA_SHAPE: BodyShape = {
  front: { z: -1.36, y: 0.34, arch: 0.382 },
  rear: { z: 1.28, y: 0.36, arch: 0.405 },
  hull: {
    z: [-2.32, -1.96, -1.36, -0.78, 0, 0.68, 1.28, 1.88, 2.16, 2.3],
    lines: [
      { x: [0.78, 0.88, 0.9, 0.84, 0.83, 0.86, 0.93, 0.91, 0.88, 0.84], y: [0.145, 0.14, 0.155, 0.155, 0.155, 0.16, 0.175, 0.21, 0.25, 0.28] },
      { x: [0.83, 0.94, 0.96, 0.9, 0.88, 0.93, 1.02, 1.0, 0.96, 0.91], y: [0.24, 0.26, 0.3, 0.27, 0.265, 0.29, 0.33, 0.36, 0.39, 0.41], crease: 0.45 },
      { x: [0.82, 0.94, 0.98, 0.88, 0.85, 0.91, 1.04, 1.01, 0.97, 0.92], y: [0.34, 0.41, 0.5, 0.47, 0.45, 0.49, 0.56, 0.59, 0.6, 0.61] },
      { x: [0.77, 0.9, 0.955, 0.91, 0.895, 0.945, 1.035, 1.0, 0.95, 0.9], y: [0.41, 0.51, 0.66, 0.65, 0.645, 0.69, 0.77, 0.78, 0.775, 0.76], crease: 0.6 },
      { x: [0.66, 0.78, 0.83, 0.82, 0.81, 0.85, 0.92, 0.88, 0.85, 0.82], y: [0.45, 0.57, 0.74, 0.725, 0.73, 0.78, 0.865, 0.86, 0.875, 0.895], crease: 0.3 },
      { x: [0.44, 0.52, 0.57, 0.59, 0.6, 0.61, 0.63, 0.6, 0.58, 0.56], y: [0.46, 0.56, 0.67, 0.72, 0.755, 0.79, 0.825, 0.84, 0.86, 0.885], crease: 0.25 },
      { x: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], y: [0.465, 0.555, 0.66, 0.72, 0.76, 0.795, 0.825, 0.84, 0.865, 0.895] },
    ],
  },
  cabin: {
    z: [-1.06, -0.58, -0.15, 0.28, 0.76, 1.32, 1.9],
    lines: [
      { x: [0.68, 0.74, 0.76, 0.765, 0.74, 0.67, 0.54], y: [0.66, 0.66, 0.66, 0.66, 0.67, 0.7, 0.75] },
      { x: [0.67, 0.73, 0.75, 0.755, 0.73, 0.66, 0.53], y: [0.695, 0.775, 0.79, 0.8, 0.81, 0.82, 0.8] },
      { x: [0.58, 0.57, 0.53, 0.52, 0.5, 0.49, 0.46], y: [0.705, 0.89, 1.04, 1.085, 1.05, 0.945, 0.815], crease: 0.35 },
      { x: [0.32, 0.32, 0.31, 0.31, 0.3, 0.28, 0.26], y: [0.715, 0.92, 1.085, 1.135, 1.1, 0.975, 0.825] },
      { x: [0, 0, 0, 0, 0, 0, 0], y: [0.715, 0.925, 1.095, 1.145, 1.11, 0.985, 0.83] },
    ],
  },
  noseSweep: 0.26,
  tailSweep: 0.18,
  screenSweep: 0.26,
  noseRound: 0.12,
  noseFace: 0.72,
  tailRound: 0.07,
  tailFace: 0.92,
  flare: 0.026,
};

/** Wide-body AWD rally-homologation coupe: upright stance, blistered boxy arches, tall greenhouse and stubby tail. */
export const RALLY_SHAPE: BodyShape = {
  front: { z: -1.3, y: 0.345, arch: 0.388 },
  rear: { z: 1.24, y: 0.355, arch: 0.398 },
  hull: {
    z: [-2.12, -1.84, -1.3, -0.76, 0, 0.66, 1.24, 1.76, 2.02, 2.14],
    lines: [
      { x: [0.82, 0.89, 0.91, 0.86, 0.86, 0.87, 0.92, 0.9, 0.87, 0.85], y: [0.19, 0.18, 0.185, 0.185, 0.185, 0.185, 0.19, 0.21, 0.23, 0.245] },
      { x: [0.85, 0.94, 0.98, 0.91, 0.9, 0.92, 0.99, 0.96, 0.93, 0.9], y: [0.3, 0.32, 0.36, 0.33, 0.33, 0.34, 0.37, 0.38, 0.39, 0.4], crease: 0.6 },
      { x: [0.85, 0.945, 0.99, 0.9, 0.89, 0.91, 1.0, 0.97, 0.93, 0.9], y: [0.46, 0.52, 0.6, 0.56, 0.55, 0.57, 0.62, 0.63, 0.64, 0.65] },
      { x: [0.82, 0.91, 0.96, 0.91, 0.905, 0.92, 0.975, 0.945, 0.91, 0.88], y: [0.58, 0.66, 0.77, 0.76, 0.765, 0.78, 0.82, 0.83, 0.835, 0.84], crease: 0.75 },
      { x: [0.74, 0.82, 0.86, 0.84, 0.835, 0.85, 0.88, 0.86, 0.84, 0.82], y: [0.64, 0.74, 0.845, 0.84, 0.845, 0.86, 0.9, 0.91, 0.92, 0.93], crease: 0.45 },
      { x: [0.52, 0.58, 0.62, 0.63, 0.63, 0.63, 0.64, 0.62, 0.61, 0.6], y: [0.66, 0.75, 0.83, 0.845, 0.86, 0.875, 0.9, 0.915, 0.925, 0.94], crease: 0.3 },
      { x: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], y: [0.665, 0.755, 0.835, 0.85, 0.865, 0.88, 0.905, 0.92, 0.93, 0.945] },
    ],
  },
  cabin: {
    z: [-0.88, -0.48, -0.08, 0.36, 0.88, 1.38, 1.84],
    lines: [
      { x: [0.72, 0.77, 0.79, 0.79, 0.78, 0.75, 0.67], y: [0.8, 0.8, 0.8, 0.8, 0.81, 0.82, 0.84] },
      { x: [0.71, 0.76, 0.78, 0.78, 0.77, 0.74, 0.66], y: [0.84, 0.88, 0.89, 0.895, 0.9, 0.91, 0.9] },
      { x: [0.64, 0.64, 0.62, 0.62, 0.61, 0.6, 0.59], y: [0.85, 1.07, 1.24, 1.28, 1.26, 1.12, 0.94], crease: 0.65 },
      { x: [0.36, 0.36, 0.36, 0.36, 0.35, 0.34, 0.34], y: [0.86, 1.1, 1.285, 1.325, 1.305, 1.15, 0.95] },
      { x: [0, 0, 0, 0, 0, 0, 0], y: [0.86, 1.108, 1.295, 1.335, 1.315, 1.16, 0.955] },
    ],
  },
  noseSweep: 0.1,
  tailSweep: 0.08,
  screenSweep: 0.12,
  noseRound: 0.085,
  noseFace: 0.84,
  tailRound: 0.055,
  tailFace: 0.95,
  flare: 0.032,
};

const smooth = (a: number, b: number, v: number) => {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Smooth value of a line at station z. Tangents are limited so that uneven stations never overshoot. */
function along(zs: readonly number[], vs: readonly number[], z: number): number {
  const n = zs.length;
  if (z <= zs[0]) return vs[0];
  if (z >= zs[n - 1]) return vs[n - 1];
  let i = 0;
  while (z > zs[i + 1]) i++;
  const slope = (k: number) => (vs[k + 1] - vs[k]) / (zs[k + 1] - zs[k]);
  const tangent = (k: number) => {
    if (k === 0) return slope(0);
    if (k === n - 1) return slope(n - 2);
    const a = zs[k] - zs[k - 1];
    const b = zs[k + 1] - zs[k];
    return (slope(k - 1) * b + slope(k) * a) / (a + b);
  };
  const h = zs[i + 1] - zs[i];
  const t = (z - zs[i]) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    vs[i] * (2 * t3 - 3 * t2 + 1) + tangent(i) * h * (t3 - 2 * t2 + t) + vs[i + 1] * (3 * t2 - 2 * t3) + tangent(i + 1) * h * (t3 - t2)
  );
}

/** Point on a loft: v runs 0 (first line) to 1 (centreline). */
function loftPoint(loft: Loft, z: number, v: number): [number, number] {
  const n = loft.lines.length;
  const f = Math.max(0, Math.min(1, v)) * (n - 1);
  const i = Math.min(n - 2, Math.floor(f));
  const t = f - i;
  const xs = loft.lines.map((l) => along(loft.z, l.x, z));
  const ys = loft.lines.map((l) => along(loft.z, l.y, z));
  const out: [number, number] = [0, 0];
  for (const [axis, p] of [[0, xs], [1, ys]] as const) {
    const d = p[i + 1] - p[i];
    // Mirror past the centreline so the surface crosses it level
    const before = i > 0 ? p[i - 1] : p[i] - d;
    const after = i + 2 < n ? p[i + 2] : axis === 0 ? -p[i] : p[i];
    const cA = loft.lines[i].crease ?? 0;
    const cB = loft.lines[i + 1].crease ?? 0;
    const mA = ((p[i + 1] - before) / 2) * (1 - cA) + d * cA;
    const mB = ((after - p[i]) / 2) * (1 - cB) + d * cB;
    const t2 = t * t;
    const t3 = t2 * t;
    out[axis] = p[i] * (2 * t3 - 3 * t2 + 1) + mA * (t3 - 2 * t2 + t) + p[i + 1] * (3 * t2 - 2 * t3) + mB * (t3 - t2);
  }
  return out;
}

/** The wedge's rear wing: an aerofoil swept along a hoop from one rear wing, over the deck, to the other. */
export function hoopWing(): THREE.BufferGeometry {
  // Half the path in the plane across the car: up from the bodywork, round the corner, in to the middle
  const path: Array<[number, number, number, number]> = []; // x, y and the direction outward from the hoop
  const corner = 0.13;
  const [foot, top, half] = [0.83, 1.055, 0.845];
  for (let i = 0; i < 5; i++) path.push([half, foot + ((top - corner - foot) * i) / 5, 1, 0]);
  for (let i = 0; i <= 12; i++) {
    const a = (i / 12) * (Math.PI / 2);
    path.push([half - corner + Math.cos(a) * corner, top - corner + Math.sin(a) * corner, Math.cos(a), Math.sin(a)]);
  }
  for (let i = 1; i <= 8; i++) path.push([(half - corner) * (1 - i / 8), top + 0.012 * Math.sin((i / 8) * (Math.PI / 2)), 0, 1]);
  const all = [...path, ...path.slice(0, -1).reverse().map(([x, y, nx, ny]) => [-x, y, -nx, ny] as [number, number, number, number])];
  // Section: chord runs front to back, thickness along the outward direction
  const section: Array<[number, number]> = [];
  const n = 14;
  for (let i = 0; i < n * 2; i++) {
    const t = i < n ? i / n : 2 - i / n;
    const thick = 0.034 * (2.6 * Math.sqrt(t) * (1 - t) + 0.12 * t);
    section.push([t, i < n ? thick * 0.65 : -thick * 0.35]);
  }
  const pos: number[] = [];
  const idx: number[] = [];
  for (const [x, y, nx, ny] of all) {
    const rise = Math.max(0, Math.min(1, (y - foot) / (top - foot)));
    const lead = 1.8 + rise * 0.2;
    const chord = 0.4 - rise * 0.12;
    for (const [t, out] of section) {
      // Trailing edge kicked up, more so on the level part
      const lift = out + ny * 0.045 * t * t;
      pos.push(x + nx * lift, y + ny * lift, lead + t * chord);
    }
  }
  const m = section.length;
  for (let i = 0; i < all.length - 1; i++) {
    for (let k = 0; k < m; k++) {
      const a = i * m + k;
      const b = i * m + ((k + 1) % m);
      idx.push(a, b, a + m, b, b + m, a + m);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Builds the skin panels of one car from its shape. */
export function bodyPanels(shape: BodyShape) {
  const { hull, cabin } = shape;
  const z0 = hull.z[0];
  const z1 = hull.z[hull.z.length - 1];

  function hullPoint(z: number, v: number, side: number): THREE.Vector3 {
    let [x, y] = loftPoint(hull, z, v);
    for (const a of [shape.front, shape.rear]) {
      const d = Math.hypot(z - a.z, y - a.y) - a.arch;
      if (y < 0.8 && v < 0.62) x += shape.flare * Math.exp(-(d * d) / 0.0045) * smooth(0.62, 0.45, v);
    }
    const w = x / 0.9;
    const sweep = Math.pow(Math.abs(w), 2.4);
    const dz = shape.noseSweep * sweep * smooth(-1.0, z0, z) - shape.tailSweep * sweep * smooth(1.3, z1, z);
    return new THREE.Vector3(x * side, y, z + dz);
  }

  function cabinPoint(z: number, v: number, side: number, inflate: number): THREE.Vector3 {
    const [x, y] = loftPoint(cabin, z, v);
    const [xa, ya] = loftPoint(cabin, z, v - 0.02);
    const [xb, yb] = loftPoint(cabin, z, v + 0.02);
    const len = Math.hypot(xb - xa, yb - ya) || 1;
    const px = x + ((yb - ya) / len) * inflate;
    const dz = shape.screenSweep * Math.pow(Math.abs(x) / 0.65, 2) * smooth(0.1, -0.7, z);
    return new THREE.Vector3(px * side, y - ((xb - xa) / len) * inflate, z + dz);
  }

  function patch(nz: number, nv: number, point: (i: number, j: number) => THREE.Vector3, flip: boolean): THREE.BufferGeometry {
    const pos: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i <= nz; i++) for (let j = 0; j <= nv; j++) pos.push(...point(i / nz, j / nv).toArray());
    for (let i = 0; i < nz; i++) {
      for (let j = 0; j < nv; j++) {
        const a = i * (nv + 1) + j;
        const b = a + nv + 1;
        if (flip) idx.push(a, a + 1, b, a + 1, b + 1, b);
        else idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  }

  const cap = 0.1; // share of the length parameter spent rounding each end

  /** The finished skin: u runs nose to tail including the rounded ends, v from sill to centreline. */
  function skinPoint(u: number, v: number, side: number): THREE.Vector3 {
    const nose = u < 0.5;
    const end = nose ? (cap - u) / cap : (u - 1 + cap) / cap; // 0..1 across the rounded end
    const round = nose ? shape.noseRound : shape.tailRound;
    const z = nose ? Math.max(z0, z0 + ((u - cap) / (1 - 2 * cap)) * (z1 - z0)) : Math.min(z1, z0 + ((u - cap) / (1 - 2 * cap)) * (z1 - z0));
    const p = hullPoint(z, v, side);
    // Shift the whole end so the rounded edge stays inside the stated length
    p.z += (nose ? round : -round) * smooth(0.5, 1, Math.abs(u * 2 - 1));
    if (end <= 0) return p;
    const a = Math.min(1, end * 1.15) * (Math.PI / 2);
    const fold = 1 - Math.cos(a);
    const low = loftPoint(hull, z, 0)[1];
    p.z += (nose ? -1 : 1) * Math.sin(a) * round;
    p.x *= 1 - (fold * round) / 0.9;
    // Tops round over more than bottoms, then the face drops straight down to the sill
    p.y -= (p.y - low) * fold * (1 - (nose ? shape.noseFace : shape.tailFace));
    if (u === 0 || u === 1) p.y = low;
    return p;
  }

  /** Whole lower body as one continuous skin, with rounded nose and tail edges closing onto flat faces. */
  function buildHull(): THREE.BufferGeometry {
    const rings = 132;
    const relief = shape.tailRelief ?? [];
    const rows = relief.length ? rings - 1 + relief.length : rings;
    return patch(
      rows,
      96,
      (u, q) => {
        const v = q < 0.5 ? q * 2 : 2 - q * 2;
        const side = q < 0.5 ? -1 : 1;
        const row = Math.round(u * rows);
        const step = row - rings;
        if (!relief.length || step < 0) return skinPoint(row / rings, v, side);
        // Down the tail face from its rounded edge
        const p = skinPoint((rings - 1) / rings, v, side);
        const low = loftPoint(hull, z1, 0)[1];
        p.z += relief[step][1] * smooth(0.862, relief[step][1] > 0 ? 0.6 : 0.812, Math.abs(p.x)) * smooth(0, 0.03, p.y - relief[step][0]);
        p.y = Math.min(p.y, Math.max(low, relief[step][0]));
        return p;
      },
      false,
    );
  }

  /** z of the tail face at a distance x from the centreline, before any relief. */
  function tailZ(x: number): number {
    return z1 - shape.tailSweep * Math.pow(Math.abs(x) / (0.9 - shape.tailRound), 2.4);
  }

  /** A level blade across the tail that follows its curve, from `back` to `front` metres behind the face. */
  function buildTailBlade(x0: number, x1: number, y: number, thick: number, back: number, front: number): THREE.BufferGeometry {
    const outline: THREE.Vector2[] = [];
    const n = 28;
    for (let i = 0; i <= n; i++) outline.push(new THREE.Vector2(x0 + ((x1 - x0) * i) / n, tailZ(x0 + ((x1 - x0) * i) / n) + back));
    for (let i = n; i >= 0; i--) outline.push(new THREE.Vector2(x0 + ((x1 - x0) * i) / n, tailZ(x0 + ((x1 - x0) * i) / n) + front));
    return new THREE.ExtrudeGeometry(new THREE.Shape(outline), { depth: thick, bevelEnabled: false }).rotateX(Math.PI / 2).translate(0, y + thick / 2, 0);
  }

  /** A piece of the greenhouse between two stations and two heights, on one side or across both. */
  function buildCabinPatch(a: number, b: number, v0: number, v1: number, inflate: number, side?: number): THREE.BufferGeometry {
    if (side !== undefined) {
      return patch(24, 8, (u, q) => cabinPoint(a + (b - a) * u, v0 + (v1 - v0) * q, side, inflate), side > 0);
    }
    return patch(
      44,
      48,
      (u, q) => cabinPoint(a + (b - a) * u, v0 + (1 - v0) * (q < 0.5 ? q * 2 : 2 - q * 2), q < 0.5 ? -1 : 1, inflate),
      false,
    );
  }

  // Samples of the finished flank, for parts that have to sit on it
  const flank: THREE.Vector3[] = [];
  for (let u = 0.08; u <= 0.92; u += 0.004) for (let v = 0; v <= 0.66; v += 0.012) flank.push(skinPoint(u, v, 1));

  /** x of the body skin at a given station and height. */
  function flankX(z: number, y: number): number {
    let sum = 0;
    let weight = 0;
    for (const p of flank) {
      const d2 = (p.z - z) ** 2 + (p.y - y) ** 2;
      if (d2 > 0.0036) continue;
      const w = 1 / (d2 * d2 + 1e-9);
      sum += p.x * w;
      weight += w;
    }
    return weight > 0 ? sum / weight : 0.86;
  }

  /** Flat blade under the nose that follows its curve in plan. */
  function buildSplitter(reach: number, y: number): THREE.BufferGeometry {
    const outline: THREE.Vector2[] = [];
    for (let i = -20; i <= 20; i++) {
      const t = i / 20;
      const p = skinPoint(0.02, 1 - Math.abs(t), t < 0 ? -1 : 1);
      outline.push(new THREE.Vector2(p.x * 1.02, p.z - reach * (1 - 0.6 * t * t)));
    }
    outline.push(new THREE.Vector2(0.86, -1.72), new THREE.Vector2(-0.86, -1.72));
    return new THREE.ExtrudeGeometry(new THREE.Shape(outline), { depth: 0.018, bevelEnabled: false }).rotateX(Math.PI / 2).translate(0, y, 0);
  }

  /** Rolled wheel-arch lip that follows the flank it sits on. */
  function buildArchLip(axle: Axle, side: number): THREE.BufferGeometry {
    return patch(
      40,
      8,
      (u, q) => {
        const a = -0.42 + u * (Math.PI + 0.84);
        const ring = q * Math.PI * 2;
        const r = axle.arch + Math.cos(ring) * 0.012;
        const skin = flankX(axle.z - Math.cos(a) * axle.arch, axle.y + Math.sin(a) * axle.arch);
        return new THREE.Vector3(side * (skin - 0.004 + Math.sin(ring) * 0.014), axle.y + Math.sin(a) * r, axle.z - Math.cos(a) * r);
      },
      side < 0,
    );
  }

  /** Inside of a wheel arch: a half tunnel closed on the inboard side. */
  function buildWheelWell(axle: Axle, side: number): THREE.BufferGeometry {
    return patch(
      20,
      3,
      (u, q) => {
        const a = -0.45 + u * (Math.PI + 0.9);
        const r = q > 0.7 ? 0.02 : axle.arch + 0.012;
        const z = axle.z - Math.cos(a) * r;
        const roof = along(hull.z, hull.lines[5].y, z) - 0.05;
        const y = axle.y + Math.sin(a) * r;
        const x = q < 0.2 ? flankX(axle.z - Math.cos(a) * axle.arch, axle.y + Math.sin(a) * axle.arch) - 0.03 : q < 0.5 ? 0.66 : 0.46;
        return new THREE.Vector3(side * x, q < 0.2 ? y : Math.min(roof, y), z);
      },
      side > 0,
    );
  }

  return { buildHull, buildTailBlade, tailZ, buildSplitter, buildCabinPatch, buildArchLip, buildWheelWell };
}
