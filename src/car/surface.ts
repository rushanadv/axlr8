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

/** What lies this many metres outside the edge of the road. The rails keep the car from anything further out. */
export const surfaceAt = (out: number): number => (out < 0.1 ? ROAD : out < 1.1 ? KERB : PAVING);
