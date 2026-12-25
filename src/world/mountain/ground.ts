import { smoothCircuit } from '../../game/circuit';
import { HeightField } from '../../game/heightField';
import { between } from '../../game/roadHeight';
import type { CityData, RoutePoint, Structure } from '../../types';

const smooth = (t: number) => {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
};

export interface RoadNear {
  /** Metres from the middle of the road, and which side of it: +1 right, -1 left. */
  d: number;
  side: number;
  y: number;
  s: number;
  half: number;
}

const REACH = 96;
const HASH = 32;
/** Clear height under the bridges, and how thick their decks are (m). */
export const BRIDGE_CLEAR = 6.4;
export const BRIDGE_DECK = 1.5;
export const TUNNEL_TOP = 9.2;
/** Flat strip either side of the road before the ground starts to rise or fall. */
export const SHELF = 2.7;

/** Banked earth starts this far outside the shelf: the walls that hold it back stand in between. */
const RAMP_FROM = 4.4;

interface SideRoad {
  half: number;
  x: number[];
  z: number[];
  y: number[];
}

/** The shape of the land: real heights, with the road, side roads and bridge ramps cut into it. */
export class Ground {
  readonly circuit: RoutePoint[];
  readonly length: number;
  readonly sideRoads: SideRoad[] = [];
  /** Spots that plants must leave free. */
  readonly claimed: Array<{ x: number; z: number; r: number }> = [];
  private readonly natural: HeightField;
  private readonly cells = new Map<number, number[]>();
  private readonly sideCells = new Map<number, Array<[number, number]>>();
  private readonly structures: Structure[];
  private readonly near: RoadNear = { d: 0, side: 1, y: 0, s: 0, half: 8 };

  constructor(data: CityData) {
    this.natural = new HeightField(data.mountain!.near);
    this.structures = data.mountain!.structures;
    this.length = data.routeLength;
    this.circuit = smoothCircuit(data.route, data.routeLength);
    this.circuit.forEach((p, i) => this.stamp(p.x, p.z, REACH, (key) => (this.cells.get(key) ?? this.cells.set(key, []).get(key)!).push(i)));

    for (const r of data.roads) {
      const road: SideRoad = { half: r.width / 2, x: [], z: [], y: [] };
      for (let i = 0; i + 3 < r.points.length; i += 2) {
        const [ax, az, bx, bz] = r.points.slice(i, i + 4);
        const steps = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / 5));
        for (let k = i ? 1 : 0; k <= steps; k++) {
          road.x.push(ax + ((bx - ax) * k) / steps);
          road.z.push(az + ((bz - az) * k) / steps);
        }
      }
      const raw = road.x.map((x, i) => this.height(x, road.z[i], false));
      road.y = raw.map((_, i) => {
        let sum = 0;
        let count = 0;
        for (let k = Math.max(0, i - 2); k <= Math.min(raw.length - 1, i + 2); k++, count++) sum += raw[k];
        return sum / count;
      });
      this.sideRoads.push(road);
    }
    this.sideRoads.forEach((r, id) => r.x.forEach((x, i) => this.stamp(x, r.z[i], 14, (key) => (this.sideCells.get(key) ?? this.sideCells.set(key, []).get(key)!).push([id, i]))));
  }

  private key(i: number, j: number): number {
    return (i + 512) * 1024 + j + 512;
  }

  private stamp(x: number, z: number, reach: number, put: (key: number) => void): void {
    for (let i = Math.floor((x - reach) / HASH); i <= Math.floor((x + reach) / HASH); i++) {
      for (let j = Math.floor((z - reach) / HASH); j <= Math.floor((z + reach) / HASH); j++) put(this.key(i, j));
    }
  }

  /** The nearest stretch of the lap, or null when it is further than 96 m away. The result is reused. */
  road(x: number, z: number): RoadNear | null {
    const list = this.cells.get(this.key(Math.floor(x / HASH), Math.floor(z / HASH)));
    if (!list) return null;
    const c = this.circuit;
    const n = c.length;
    const find = (awayFrom: number) => {
      let best = REACH * REACH;
      let bi = -1;
      let bt = 0;
      for (const i of list) {
        const a = c[i];
        if (awayFrom >= 0) {
          const gap = Math.abs(a.s - awayFrom);
          if (Math.min(gap, this.length - gap) < 80) continue;
        }
        const b = c[(i + 1) % n];
        const t = between(a, b, x, z);
        const d = (a.x + (b.x - a.x) * t - x) ** 2 + (a.z + (b.z - a.z) * t - z) ** 2;
        if (d < best) {
          best = d;
          bi = i;
          bt = t;
        }
      }
      return bi < 0 ? null : { d: Math.sqrt(best), i: bi, t: bt };
    };
    const one = find(-1);
    if (!one) return null;
    const a = c[one.i];
    const b = c[(one.i + 1) % n];
    const o = this.near;
    o.d = one.d;
    o.half = a.halfWidth;
    o.s = (a.s + ((one.i + 1 === n ? this.length : b.s) - a.s) * one.t) % this.length;
    o.y = a.y! + (b.y! - a.y!) * one.t;
    o.side = (x - a.x) * -a.tz + (z - a.z) * a.tx >= 0 ? 1 : -1;
    // Between two arms of a hairpin the land runs from one to the other
    const two = one.d > a.halfWidth + SHELF ? find(a.s) : null;
    if (two) {
      const p = c[two.i];
      const q = c[(two.i + 1) % n];
      const e1 = Math.max(0.05, one.d - a.halfWidth - SHELF) ** 2;
      const e2 = Math.max(0.05, two.d - a.halfWidth - SHELF) ** 2;
      const y2 = p.y! + (q.y! - p.y!) * two.t;
      o.y = (o.y * e2 + y2 * e1) / (e1 + e2);
    }
    return o;
  }

  /** Height of the ground at any point of the mapped square. `full` adds the side roads. */
  height(x: number, z: number, full = true): number {
    const land = this.natural.at(x, z);
    const r = this.road(x, z);
    let h = land;
    let clear = 1;
    if (r) {
      const out = r.d - r.half - SHELF;
      const width = Math.max(7, Math.min(48, Math.abs(land - r.y) * 1.6));
      const k = smooth(out / width);
      h = r.y - 0.3 + (land - r.y + 0.3) * k;
      clear = smooth((out - 0.5) / 5);
      if (out > RAMP_FROM) h = Math.max(h, this.ramp(r));
    }
    if (full && clear > 0) {
      const list = this.sideCells.get(this.key(Math.floor(x / HASH), Math.floor(z / HASH)));
      if (list) {
        let best = 14;
        let y = 0;
        let half = 0;
        for (const [id, i] of list) {
          const road = this.sideRoads[id];
          if (i + 1 >= road.x.length) continue;
          const dx = road.x[i + 1] - road.x[i];
          const dz = road.z[i + 1] - road.z[i];
          const t = Math.max(0, Math.min(1, ((x - road.x[i]) * dx + (z - road.z[i]) * dz) / (dx * dx + dz * dz || 1)));
          const d = Math.hypot(road.x[i] + dx * t - x, road.z[i] + dz * t - z);
          if (d < best) [best, y, half] = [d, road.y[i] + (road.y[i + 1] - road.y[i]) * t, road.half];
        }
        if (best < 14) h += (y - 0.14 - h) * (1 - smooth((best - half - 1) / 6)) * clear;
      }
    }
    return h;
  }

  /** Height of the earth over the tunnel above its road, or null outside it. */
  cover(s: number): number | null {
    for (const o of this.structures) {
      if (o.kind === 'tunnel' && s >= o.from && s <= o.to) return TUNNEL_TOP + 5 * Math.sin((Math.PI * (s - o.from)) / (o.to - o.from));
    }
    return null;
  }

  /** What you would stand on: the ground, or the hill over the tunnel. */
  surface(x: number, z: number): number {
    const r = this.road(x, z);
    if (r && r.d < r.half + SHELF + RAMP_FROM + 1.5) {
      const top = this.cover(r.s);
      if (top !== null) return r.y + top;
    }
    return this.height(x, z);
  }

  /** Metres along the lap to the nearest thing that crosses over the road. */
  toStructure(s: number): number {
    let best = Infinity;
    for (const o of this.structures) {
      const [from, to] = o.kind === 'bridge' ? [o.at, o.at] : [o.from, o.to];
      best = Math.min(best, Math.max(0, from - s, s - to));
    }
    return best;
  }

  /** Earth banked up beside the tunnel and under the ends of the bridges. */
  private ramp(r: RoadNear): number {
    let top = -Infinity;
    for (const o of this.structures) {
      if (o.kind === 'shed') continue;
      const from = o.kind === 'tunnel' ? o.from : o.at - 5;
      const to = o.kind === 'tunnel' ? o.to : o.at + 5;
      const along = Math.max(0, from - r.s, r.s - to);
      const crest = o.kind === 'tunnel' ? (this.cover(r.s) ?? TUNNEL_TOP) : BRIDGE_CLEAR + BRIDGE_DECK - 0.15;
      const flat = o.kind === 'tunnel' ? 6 : 12;
      const fall = Math.max(0, r.d - r.half - SHELF - flat) * (o.kind === 'tunnel' ? 0.42 : 0.17);
      top = Math.max(top, r.y + crest - fall - along * (o.kind === 'tunnel' ? 1.3 : 0.75));
    }
    return top;
  }
}
