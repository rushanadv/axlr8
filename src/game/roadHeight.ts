import type { CityData, RoutePoint } from '../types';
import { smoothCircuit } from './circuit';
import { Lot } from './lot';

export interface RoadSpot {
  y: number;
  /** Rise per metre toward +x and +z. */
  slopeX: number;
  slopeZ: number;
  /** How fast the gradient itself changes along the lap (1/m): crests are negative, dips positive. */
  bend: number;
  /** Metres along the lap. */
  s: number;
}

/**
 * How far a point is between two rows of the road, 0..1. Rows lie square to the lap at each point, as in the road's
 * own mesh, so the result runs on without a jump from one segment to the next, inside a hairpin as well.
 */
export function between(a: RoutePoint, b: RoutePoint, x: number, z: number): number {
  const past = (x - a.x) * a.tx + (z - a.z) * a.tz;
  const left = (b.x - x) * b.tx + (b.z - z) * b.tz;
  return past <= 0 ? 0 : left <= 0 ? 1 : past / (past + left);
}

/** Height and gradient of the road under a car. Remembers where the car was, so each look-up only checks nearby points. */
export class RoadHeight {
  private readonly lap: RoutePoint[];
  private readonly grade: number[];
  private readonly step: number[];
  private readonly lot: Lot;
  private readonly spot: RoadSpot = { y: 0, slopeX: 0, slopeZ: 0, bend: 0, s: 0 };
  private last = -1;

  constructor(data: CityData) {
    this.lap = smoothCircuit(data.route, data.routeLength);
    this.lot = new Lot(data.route);
    const n = this.lap.length;
    this.step = this.lap.map((p, i) => Math.hypot(this.lap[(i + 1) % n].x - p.x, this.lap[(i + 1) % n].z - p.z));
    this.grade = this.lap.map((_, i) => (this.lap[(i + 1) % n].y! - this.lap[(i + n - 1) % n].y!) / (this.step[i] + this.step[(i + n - 1) % n]));
  }

  /** Call after the car was moved by hand. */
  forget(): void {
    this.last = -1;
  }

  /** Metres outside the edge of the road, negative on it, for a point near the car. */
  outside(x: number, z: number): number {
    if (this.lot.contains(x, z)) return -1;
    const lap = this.lap;
    const n = lap.length;
    let best = Infinity;
    let half = 0;
    for (let k = -2; k <= 2; k++) {
      const a = lap[(Math.max(0, this.last) + k + n) % n];
      const b = lap[(Math.max(0, this.last) + k + 1 + n) % n];
      const f = between(a, b, x, z);
      const d = (a.x + (b.x - a.x) * f - x) ** 2 + (a.z + (b.z - a.z) * f - z) ** 2;
      if (d < best) [best, half] = [d, a.halfWidth + (b.halfWidth - a.halfWidth) * f];
    }
    return Math.sqrt(best) - half;
  }

  at(x: number, z: number): RoadSpot {
    const lap = this.lap;
    const n = lap.length;
    const everywhere = this.last < 0;
    const reach = everywhere ? n / 2 : 6;
    let best = Infinity;
    let i = 0;
    let t = 0;
    for (let k = -reach; k < reach; k++) {
      const at = (Math.max(0, this.last) + Math.floor(k) + n) % n;
      const a = lap[at];
      const b = lap[(at + 1) % n];
      const f = between(a, b, x, z);
      const d = (a.x + (b.x - a.x) * f - x) ** 2 + (a.z + (b.z - a.z) * f - z) ** 2;
      if (d < best) {
        best = d;
        i = at;
        t = f;
      }
    }
    this.last = i;

    const j = (i + 1) % n;
    const a = lap[i];
    const b = lap[j];
    const grade = this.grade[i] + (this.grade[j] - this.grade[i]) * t;
    const tx = a.tx + (b.tx - a.tx) * t;
    const tz = a.tz + (b.tz - a.tz) * t;
    const o = this.spot;
    o.y = a.y! + (b.y! - a.y!) * t;
    o.slopeX = grade * tx;
    o.slopeZ = grade * tz;
    o.bend = (this.grade[j] - this.grade[i]) / this.step[i];
    o.s = a.s + this.step[i] * t;
    if (this.lot.contains(x, z)) {
      const u = this.lot.u(x, z);
      const v = this.lot.v(x, z);
      const climb = this.lot.grade(u, v);
      o.y = this.lot.floor(u, v, o.y);
      o.slopeX = climb * this.lot.fx;
      o.slopeZ = climb * this.lot.fz;
      o.bend = 0;
    }
    return o;
  }
}
