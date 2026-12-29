import type { CityBarrier, CityData, RoutePoint } from '../types';
import { Lot } from './lot';

/** Extra points between the map's own, so that edges curve through corners instead of turning at every sample. */
export const CIRCUIT_DETAIL = 3;

/** The lap as a closed curve through every route point; point i of the map is point i * CIRCUIT_DETAIL here. */
export function smoothCircuit(route: RoutePoint[], routeLength: number): RoutePoint[] {
  const n = route.length;
  const out: RoutePoint[] = [];
  const spline = (a: number, b: number, c: number, d: number, t: number) =>
    0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
  for (let i = 0; i < n; i++) {
    const [a, b, c, d] = [route[(i + n - 1) % n], route[i], route[(i + 1) % n], route[(i + 2) % n]];
    const end = i === n - 1 ? routeLength : c.s;
    for (let k = 0; k < CIRCUIT_DETAIL; k++) {
      const t = k / CIRCUIT_DETAIL;
      out.push({
        ...b,
        x: spline(a.x, b.x, c.x, d.x, t),
        z: spline(a.z, b.z, c.z, d.z, t),
        y: spline(a.y ?? 0, b.y ?? 0, c.y ?? 0, d.y ?? 0, t),
        s: b.s + (end - b.s) * t,
        halfWidth: b.halfWidth + (c.halfWidth - b.halfWidth) * t,
        curvature: b.curvature + (c.curvature - b.curvature) * t,
        bridge: k === 0 ? b.bridge : b.bridge || c.bridge,
      });
    }
  }
  const m = out.length;
  out.forEach((p, i) => {
    const a = out[(i + m - 1) % m];
    const b = out[(i + 1) % m];
    const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    p.tx = (b.x - a.x) / l;
    p.tz = (b.z - a.z) / l;
  });
  return out;
}

/** How far outside the edge of the road the face of the rail stands (m). */
const RAIL_OFFSET = 0.42;

export interface RailPoint {
  x: number;
  z: number;
  y: number;
  /** Unit vector away from the road. */
  ox: number;
  oz: number;
}

/** The left and right rail, one point for each point of the smoothed lap. */
export function railEdges(circuit: RoutePoint[]): RailPoint[][] {
  return [-1, 1].map((side) =>
    circuit.map((p) => {
      const d = side * (p.halfWidth + RAIL_OFFSET);
      return { x: p.x - p.tz * d, z: p.z + p.tx * d, y: p.y ?? 0, ox: -p.tz * side, oz: p.tx * side };
    }),
  );
}

/** The same rails for the collision grid: nothing leaves the circuit. */
export function railBarriers(data: CityData): CityBarrier[] {
  const lot = new Lot(data.route);
  return railEdges(smoothCircuit(data.route, data.routeLength)).map((edge) => ({ kind: 'rail', closed: true, points: edge.flatMap((e) => [e.x, e.z]), y: edge.map((e) => e.y), gate: edge.map((e) => lot.isGate(e.x, e.z)) }));
}
