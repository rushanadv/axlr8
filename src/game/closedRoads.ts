import type { CityData, CityRoad } from '../types';
import { smoothCircuit } from './circuit';

/**
 * The lap is a closed circuit, so side roads end before they reach it: none runs under the rails or across the kerbs.
 * In town they stop behind the pavement. In the hills, where a stub of road would lead the eye off the track, they
 * stop far enough back for the forest to hide them.
 */
export function closeSideRoads(data: CityData): CityRoad[] {
  const circuit = smoothCircuit(data.route, data.routeLength);
  const verge = data.mountain ? 30 : 2.6;
  /** Metres from the edge of the track. */
  const gap = (x: number, z: number): number => {
    // A rough look first: most streets are nowhere near
    let near = Infinity;
    for (let i = 0; i < circuit.length; i += 12) near = Math.min(near, (circuit[i].x - x) ** 2 + (circuit[i].z - z) ** 2);
    near = Math.sqrt(near) - 60;
    if (near > 60) return near;
    let best = Infinity;
    for (const p of circuit) best = Math.min(best, Math.hypot(p.x - x, p.z - z) - p.halfWidth);
    return best;
  };
  const out: CityRoad[] = [];
  for (const road of data.roads) {
    if (road.isRoute || road.elevated || !road.drivable) {
      out.push(road);
      continue;
    }
    const keep = verge + road.width / 2;
    const pieces: number[][] = [];
    let piece: number[] = [];
    let cut = false;
    const end = () => {
      if (piece.length >= 4) pieces.push(piece);
      piece = [];
    };
    const pts = road.points;
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const [ax, az, bx, bz] = pts.slice(i, i + 4);
      const len = Math.hypot(bx - ax, bz - az);
      // Long strides far from the track, short ones close to it
      for (let d = 0; d < len; ) {
        const x = ax + ((bx - ax) * d) / len;
        const z = az + ((bz - az) * d) / len;
        const spare = gap(x, z) - keep;
        if (spare > 0) {
          if (d === 0 || !piece.length) piece.push(x, z);
        } else {
          cut = true;
          if (piece.length) {
            const back = Math.max(0, d - 1);
            piece.push(ax + ((bx - ax) * back) / len, az + ((bz - az) * back) / len);
          }
          end();
        }
        d += Math.max(1, Math.abs(spare) * 0.9);
      }
      if (i + 5 >= pts.length && gap(bx, bz) > keep) piece.push(bx, bz);
    }
    end();
    if (!cut) {
      out.push(road);
      continue;
    }
    pieces.forEach((points, n) => {
      let length = 0;
      for (let i = 2; i < points.length; i += 2) length += Math.hypot(points[i] - points[i - 2], points[i + 1] - points[i - 1]);
      if (length > 24) out.push({ ...road, id: `${road.id}/${n}`, points });
    });
  }
  return out;
}
