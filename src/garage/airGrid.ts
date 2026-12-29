import type { CarSpec } from '../car/specs';

export type AirCar = CarSpec['id'];

/** Layout of public/garage/air-*.bin, written by scripts/airflow.ts: four bytes a cell, x fastest, then y, then z. */
export const AIR = {
  /** Metres. Cells start at the car's centreline, the ground and z0; the other half of the car is a mirror image. */
  cell: 0.07,
  z0: -3.15,
  nx: 26,
  ny: 30,
  nz: 116,
  /** Bytes 0 to 2: velocity as a share of the wind speed, times this, plus 128. */
  unit: 60,
  /** Byte 3: pressure coefficient, spread over this range. */
  cpLow: -1.6,
  cpHigh: 1.1,
} as const;
