import { smoothCircuit } from '../../game/circuit';
import { LOT, Lot } from '../../game/lot';
import { HeightField } from '../../game/heightField';
import { between } from '../../game/roadHeight';
import type { CityData, MountainData, RoutePoint, Structure } from '../../types';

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
  /** 1 where the road is a bridge and leaves the ground alone. */
  deck: number;
}

const REACH = 96;
const HASH = 32;
const VIEW = 10; // squares in which views are kept open (m)
/** What scripts/build-mountain.mjs writes as the bed of the lake, in tenths of a metre. */
const LAKE_BED = -90;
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

/** The shape of the land: real heights, with the road and side roads cut into it. */
export class Ground {
  readonly circuit: RoutePoint[];
  readonly lot: Lot;
  readonly length: number;
  readonly sideRoads: SideRoad[] = [];
  /** Spots that plants must leave free. */
  readonly claimed: Array<{ x: number; z: number; r: number }> = [];
  private readonly natural: HeightField;
  private readonly cells = new Map<number, number[]>();
  private readonly sideCells = new Map<number, Array<[number, number]>>();
  private readonly structures: Structure[];
  private readonly plan: MountainData['town'];
  private readonly deck: Float32Array;
  /** 1 where the lap runs so far under a hill that the land above is left as it is. */
  readonly deep: Uint8Array;
  private readonly lake: Uint8Array;
  private readonly data: CityData;
  private inside: RoutePoint[] | null = null;
  private view: { cols: number; top: Float32Array } | null = null;
  private readonly near: RoadNear = { d: 0, side: 1, y: 0, s: 0, half: 8, deck: 0 };

  constructor(data: CityData) {
    this.data = data;
    this.natural = new HeightField(data.mountain!.near);
    this.structures = data.mountain!.structures;
    this.plan = data.mountain!.town;
    this.length = data.routeLength;
    this.circuit = smoothCircuit(data.route, data.routeLength);
    this.lot = new Lot(data.route);
    this.deep = this.deepParts();
    this.circuit.forEach((p, i) => this.deep[i] || this.stamp(p.x, p.z, REACH, (key) => (this.cells.get(key) ?? this.cells.set(key, []).get(key)!).push(i)));

    const n = this.circuit.length;
    this.deck = Float32Array.from(this.circuit, (_, i) => {
      let sum = 0;
      for (let k = -3; k <= 3; k++) sum += this.circuit[(i + k + n) % n].bridge ? 1 : 0;
      return smooth(sum / 7);
    });
    this.lake = new Uint8Array(n * 2);
    this.circuit.forEach((p, i) => {
      for (const side of [-1, 1]) {
        for (const d of [18, 30, 44, 58]) if (this.inLake(p.x - p.tz * d * side, p.z + p.tx * d * side)) this.lake[i * 2 + (side > 0 ? 1 : 0)] = 1;
      }
    });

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

  /** The lake or its beach. */
  inLake(x: number, z: number): boolean {
    return this.natural.near(x, z, LAKE_BED) && this.natural.at(x, z) < -1.4;
  }

  private deepParts(): Uint8Array {
    const c = this.circuit;
    const deep = new Uint8Array(c.length);
    for (const o of this.structures) {
      if (o.kind !== 'tunnel') continue;
      const thin = (i: number) => {
        const p = c[i];
        for (let d = -24; d <= 24; d += 8) if (this.natural.at(p.x - p.tz * d, p.z + p.tx * d) - p.y! < 17) return true;
        return Math.min(p.s - o.from, o.to - p.s) < 40;
      };
      const inside = c.map((_, i) => i).filter((i) => c[i].s > o.from && c[i].s < o.to);
      const from = inside.findIndex((i) => !thin(i));
      const to = inside.length - 1 - [...inside].reverse().findIndex((i) => !thin(i));
      if (from < 0 || to - from < 30 || inside.slice(from, to + 1).some(thin)) continue;
      for (let k = from; k <= to; k++) deep[inside[k]] = 1;
    }
    return deep;
  }

  /** Whether ground between these two heights would show inside a tunnel, as a wall or a heap on the road. */
  inBore(x: number, z: number, low: number, high: number): boolean {
    return this.bores.some((p) => high > p.y! + 0.1 && low < p.y! + TUNNEL_TOP && Math.abs((x - p.x) * p.tx + (z - p.z) * p.tz) < 5 && Math.abs((z - p.z) * p.tx - (x - p.x) * p.tz) < p.halfWidth + 4);
  }

  /** Points of the lap inside tunnels, clear of their mouths. */
  private get bores(): RoutePoint[] {
    return (this.inside ??= this.circuit.filter((p) => this.structures.some((o) => o.kind === 'tunnel' && p.s > o.from + 5 && p.s < o.to - 5)));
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
        // Past the point where the lap goes deep underground there is no road on the surface any more
        if ((t === 0 && this.deep[(i + n - 1) % n]) || (t === 1 && this.deep[(i + 1) % n])) continue;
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
    o.deck = this.deck[one.i];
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
      h = r.y - 0.3 + (land - r.y + 0.3) * Math.max(k, r.deck);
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

  /** Height of the hill over the tunnel above its road, or null outside it. */
  cover(s: number): number | null {
    for (const o of this.structures) {
      if (o.kind !== 'tunnel' || s < o.from || s > o.to) continue;
      const n = this.circuit.length;
      const i = Math.round((s / this.length) * n) % n;
      const low = TUNNEL_TOP + 2 * smooth(Math.min(s - o.from, o.to - s) / 20);
      const p = this.circuit[i];
      const hill = this.natural.at(p.x, p.z) - p.y!;
      return low + Math.max(0, hill - low) * smooth((Math.min(s - o.from, o.to - s) - 4) / 60);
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

  /** Metres along the lap to the nearest tunnel; 0 inside one. */
  toTunnel(s: number): number {
    let best = Infinity;
    for (const o of this.structures) if (o.kind === 'tunnel') best = Math.min(best, Math.max(0, o.from - s, s - o.to));
    return best;
  }

  /** Whether the lake lies close by on this side of the road, at a point of the lap. */
  lakeside(s: number, side: number): boolean {
    const n = this.circuit.length;
    return this.lake[(Math.round((s / this.length) * n) % n) * 2 + (side > 0 ? 1 : 0)] === 1;
  }

  /** How built-up the land is here, 0..1. */
  town(x: number, z: number): number {
    const t = this.plan;
    const u = Math.max(0, Math.min(t.cols - 1.001, (x - t.x0) / t.cell));
    const v = Math.max(0, Math.min(t.rows - 1.001, (z - t.z0) / t.cell));
    const [i, j] = [Math.floor(u), Math.floor(v)];
    const at = (a: number, b: number) => (t.density.charCodeAt((j + b) * t.cols + i + a) - 48) / 9;
    return (at(0, 0) * (1 - u + i) + at(1, 0) * (u - i)) * (1 - v + j) + (at(0, 1) * (1 - u + i) + at(1, 1) * (u - i)) * (v - j);
  }

  /** Metres from the edge of the nearest side road, up to 14. */
  toSideRoad(x: number, z: number): number {
    let best = 14;
    for (const [id, i] of this.sideCells.get(this.key(Math.floor(x / HASH), Math.floor(z / HASH))) ?? []) {
      const road = this.sideRoads[id];
      best = Math.min(best, Math.hypot(road.x[i] - x, road.z[i] - z) - road.half);
    }
    return best;
  }

  /** Where the power line's poles stand: inland only, so that wires never cross the view over the lake. */
  poleLine(): Array<Array<{ x: number; y: number; z: number }>> {
    const poles: Array<Array<{ x: number; y: number; z: number }>> = [[]];
    let next = 60;
    for (const p of this.circuit) {
      if (p.s < next) continue;
      const d = p.halfWidth + SHELF + 1.4;
      const [x, z] = [p.x - p.tz * d, p.z + p.tx * d];
      const near = this.road(x, z);
      if (this.toTunnel(p.s) < 26 || p.bridge || this.lakeside(p.s, 1) || this.lakeside(p.s, -1) || !near || near.d < p.halfWidth + SHELF + 1) {
        if (poles[poles.length - 1].length) poles.push([]);
        next = p.s + 6;
        continue;
      }
      poles[poles.length - 1].push({ x, y: this.height(x, z), z });
      next = p.s + 34;
    }
    return poles.filter((run) => run.length > 1);
  }

  /** How high something may reach here without hiding Mt Fuji from drivers who are heading for it. */
  viewCeiling(x: number, z: number): number {
    const v = (this.view ??= this.openViews());
    const { x0, z0 } = this.natural.grid;
    return v.top[Math.floor((z - z0) / VIEW) * v.cols + Math.floor((x - x0) / VIEW)] ?? Infinity;
  }

  private openViews(): { cols: number; top: Float32Array } {
    const { fuji, seaLevel, far } = this.data.mountain!;
    const { x0, z0, cell, cols: gc, rows: gr } = this.natural.grid;
    const [east, south] = [x0 + (gc - 1) * cell, z0 + (gr - 1) * cell];
    const cols = Math.ceil((east - x0) / VIEW);
    const rows = Math.ceil((south - z0) / VIEW);
    const top = new Float32Array(cols * rows).fill(Infinity);
    const hills = new HeightField(far);
    for (let i = 0; i < this.circuit.length; i += 3) {
      const p = this.circuit[i];
      const eye = p.y! + 2;
      const way = Math.atan2(fuji.z - p.z, fuji.x - p.x);
      if (Math.cos(way) * p.tx + Math.sin(way) * p.tz < 0.68) continue;
      const summit = (3756 - seaLevel - eye) / Math.hypot(fuji.x - p.x, fuji.z - p.z);
      let hidden = 0;
      for (let t = 40; t < 7000; t += t < 600 ? 20 : 80) {
        const [x, z] = [p.x + Math.cos(way) * t, p.z + Math.sin(way) * t];
        const land = x > x0 && x < east && z > z0 && z < south ? this.natural : hills;
        hidden = Math.max(hidden, (land.at(x, z) - eye) / t);
      }
      if (hidden > summit * 0.65) continue;
      for (let a = -0.15; a < 0.16; a += 0.03) {
        for (let t = 14; t < 420; t += 6) {
          const k = Math.floor((p.z + Math.sin(way + a) * t - z0) / VIEW) * cols + Math.floor((p.x + Math.cos(way + a) * t - x0) / VIEW);
          if (k >= 0 && k < top.length) top[k] = Math.min(top[k], eye + t * summit * 0.32);
        }
      }
    }
    return { cols, top };
  }

  /** Earth banked up beside the tunnel. */
  private ramp(r: RoadNear): number {
    let top = -Infinity;
    for (const o of this.structures) {
      if (o.kind !== 'tunnel') continue;
      const along = Math.max(0, o.from - r.s, r.s - o.to);
      if (along > 40) continue;
      const fall = Math.max(0, r.d - r.half - SHELF - 6) * 0.42;
      top = Math.max(top, r.y + (this.cover(r.s) ?? TUNNEL_TOP) - fall - along * 1.3);
    }
    return top;
  }
}

/** On the slope at the end of the long descent, where the road runs straight at it. The real one stands 400 m further east. */
export const PAGODA = { x: 4622, z: 556, scale: 1.35 };

/** Ground that trees and bushes leave free, for the worker that plants them. */
export function claimSights(ground: Ground): void {
  for (let r = 0; r < 8; r++) ground.claimed.push({ x: PAGODA.x + r * 1.5, z: PAGODA.z + 6 + r * 7, r: 13 });
  // The car park, its way out, and a gap in the wood through which Mt Fuji shows
  const { lot } = ground;
  const clear = (u: number, v: number, r: number) => {
    const [x, z] = lot.at(u, v);
    ground.claimed.push({ x, z, r });
  };
  for (let u = LOT.from; u <= LOT.to + 1; u += 5) for (let v = LOT.near - 2; v <= LOT.far + 2; v += 5) clear(u, v, 4);
  for (const [u, v] of lot.wayOut()) for (let k = 11; k < v + 1; k += 4) clear(u, k, 4.4);
  for (let t = 4; t < 44; t += 5) for (const a of [-1, 0, 1]) clear(5 + t * 0.61 + a * (3 + t * 0.2), LOT.far + t, 4);
  // and nothing between the slats and the morning sun
  for (let t = 4; t < 26; t += 5) for (let u = -34; u < 14; u += 6) clear(u - t * 0.78, LOT.far + t, 4);
}
