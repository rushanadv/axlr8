import type { CityBarrier, CityBuilding, RoutePoint } from '../types';

/**
 * The car park beside the road just before the start line. Its own coordinates run `u` metres along the road and `v`
 * metres to the left of its middle; the cars stand on an upper deck and leave by a ramp that joins the lap.
 */
export const LOT = {
  from: -32,
  to: 20,
  near: 17,
  far: 48,
  /** Between the ramp, on the road's side, and the deck. */
  divide: 26,
  rampFrom: -12,
  /** Height of the deck, and from there to the ceiling (m). */
  high: 3.6,
  clear: 4.6,
  sill: 0.95,
  /** The stretch of rail that slides away while somebody is leaving. */
  gateFrom: 21,
  gateTo: 54,
  /** One bay for each car, two between columns; they stand nose toward the road. */
  bays: [-7.79, -3.46, 0.87, 5.2, 9.53, 13.86],
  bayWide: 4.33,
  bayAt: 42.5,
  /** Where you come in on foot. */
  eye: { u: -3, v: 29.6 },
  columns: [-31.6, -23.3, -14.7, -6, 2.7, 11.3, 19.6],
} as const;

/** Parts of the map that come and go, by number: the gate in the rail, then the bays. */
export const GATE_PART = 1;
export const BAY_PART = 2;

const smooth = (t: number) => {
  const k = Math.max(0, Math.min(1, t));
  return k * k * (3 - 2 * k);
};

/** Left edge of the way out, from the building to where it meets the rail. */
const WAY_OUT = [[20, 26], [27, 25.4], [36, 22.5], [46, 18.2], [55, 14.6]] as const;

export class Lot {
  /** Its origin, in the middle of the road. */
  readonly x: number;
  readonly z: number;
  readonly y: number;
  readonly fx: number;
  readonly fz: number;

  constructor(route: RoutePoint[]) {
    const p = route[route.length - 14];
    [this.x, this.z, this.y, this.fx, this.fz] = [p.x, p.z, p.y ?? 0, p.tx, p.tz];
  }

  u(x: number, z: number): number {
    return (x - this.x) * this.fx + (z - this.z) * this.fz;
  }

  v(x: number, z: number): number {
    return (x - this.x) * this.fz - (z - this.z) * this.fx;
  }

  at(u: number, v: number): [number, number] {
    return [this.x + this.fx * u + this.fz * v, this.z + this.fz * u - this.fx * v];
  }

  /** The heading of something that points along (u, v). */
  yaw(u: number, v: number): number {
    return Math.atan2(-(this.fx * u + this.fz * v), -(this.fz * u - this.fx * v));
  }

  contains(x: number, z: number): boolean {
    const u = this.u(x, z);
    const v = this.v(x, z);
    return (u > LOT.from - 0.5 && u <= LOT.to && v > LOT.near - 0.5 && v < LOT.far + 0.5) || (u > LOT.to && u < 58 && v > 11 && v < 27);
  }

  /** Metres above the road. */
  rise(u: number, v: number): number {
    if (u > LOT.to) return 0;
    if (v > LOT.divide || u < LOT.rampFrom) return LOT.high;
    return LOT.high * (1 - smooth((u - LOT.rampFrom) / (LOT.to - LOT.rampFrom)));
  }

  /** Height of the floor where the road beside it is at `road`. */
  floor(u: number, v: number, road: number): number {
    return this.y + (road - this.y) * smooth((u - LOT.to) / 10) + this.rise(u, v);
  }

  /** How steeply the floor climbs along u. */
  grade(u: number, v: number): number {
    return (this.rise(u + 0.2, v) - this.rise(u - 0.2, v)) / 0.4;
  }

  isGate(x: number, z: number): boolean {
    const u = this.u(x, z);
    const v = this.v(x, z);
    return u > LOT.gateFrom && u < LOT.gateTo && v > 9 && v < 20;
  }

  /** What keeps the car and the driver on the floor. */
  barriers(): CityBarrier[] {
    const line = (pts: ReadonlyArray<readonly [number, number]>): CityBarrier => ({ kind: 'edge', points: pts.flatMap(([u, v]) => this.at(u, v)), y: pts.map(() => this.y + LOT.high) });
    const { from, to, near, far, divide } = LOT;
    return [
      line([[to, divide], [to - 0.2, far - 0.2], [from + 0.2, far - 0.2], [from + 0.2, near + 0.2], [to, near + 0.2], [to + 1.4, 11.3]]),
      line([[-9.5, divide], [to, divide]]),
      line(WAY_OUT),
    ];
  }

  columnWalls(): CityBuilding[] {
    return LOT.columns.flatMap((u) => [LOT.far - 0.45, LOT.near + 0.45].map((v, i) => {
      const outer = [[u - 0.3, v - 0.3], [u + 0.3, v - 0.3], [u + 0.3, v + 0.3], [u - 0.3, v + 0.3]].flatMap(([a, b]) => this.at(a, b));
      return { id: `lot-${u}-${i}`, outer, minHeight: 0, groundY: this.y + LOT.high, height: 3.4, kind: 'other', seed: 0, bbox: [0, 0, 0, 0], collidable: true } as unknown as CityBuilding;
    }));
  }

  /** The cars themselves, as something to walk into. `part` tells the grid which bay it belongs to. */
  parkedCars(): CityBuilding[] {
    return LOT.bays.map((u, i) => {
      const outer = [[u - 1, LOT.bayAt - 2.25], [u + 1, LOT.bayAt - 2.25], [u + 1, LOT.bayAt + 2.25], [u - 1, LOT.bayAt + 2.25]].flatMap(([a, b]) => this.at(a, b));
      return { id: `bay-${i}`, outer, minHeight: 0, groundY: this.y + LOT.high, height: 1.2, kind: 'other', collidable: true, part: BAY_PART + i, seed: 0, bbox: [0, 0, 0, 0] };
    });
  }

  wayOut(): ReadonlyArray<readonly [number, number]> {
    return WAY_OUT;
  }
}
