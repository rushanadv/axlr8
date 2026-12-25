import type { RoutePoint } from '../types';

export interface RacingLine {
  /** Lateral offset from the centreline at each route point (metres, + = right). */
  offset: Float32Array;
  x: Float32Array;
  z: Float32Array;
  /** Fastest sensible speed at each point once braking for what follows is included (m/s). */
  speed: Float32Array;
}

/** Relaxes the centreline into a flowing line that uses the road's width, then works out its speed. */
export function buildRacingLine(route: RoutePoint[], lateralG = 1.15, brakeG = 0.95): RacingLine {
  const n = route.length;
  const offset = new Float32Array(n);
  const x = new Float32Array(n);
  const z = new Float32Array(n);
  const place = (i: number) => {
    x[i] = route[i].x - route[i].tz * offset[i];
    z[i] = route[i].z + route[i].tx * offset[i];
  };
  for (let i = 0; i < n; i++) place(i);

  for (let pass = 0; pass < 900; pass++) {
    for (let i = 0; i < n; i++) {
      const a = (i + n - 1) % n;
      const b = (i + 1) % n;
      const a2 = (i + n - 2) % n;
      const b2 = (i + 2) % n;
      // Fourth-order smoothing spreads the turn over the whole corner instead of its tightest point
      const mx = (4 * (x[a] + x[b]) - (x[a2] + x[b2])) / 6;
      const mz = (4 * (z[a] + z[b]) - (z[a2] + z[b2])) / 6;
      const pull = -(mx - x[i]) * route[i].tz + (mz - z[i]) * route[i].tx;
      const room = Math.max(0, route[i].halfWidth - 2.6);
      offset[i] = Math.max(-room, Math.min(room, offset[i] + pull * 0.7));
      place(i);
    }
  }

  const speed = new Float32Array(n);
  const seg = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = (i + n - 1) % n;
    const b = (i + 1) % n;
    const ux = x[i] - x[a];
    const uz = z[i] - z[a];
    const vx = x[b] - x[i];
    const vz = z[b] - z[i];
    const lu = Math.hypot(ux, uz);
    const lv = Math.hypot(vx, vz);
    const turn = Math.abs(Math.atan2(ux * vz - uz * vx, ux * vx + uz * vz));
    const curvature = turn / Math.max(1, (lu + lv) / 2);
    speed[i] = Math.min(78, Math.sqrt((lateralG * 9.81) / Math.max(curvature, 1e-4)));
    seg[i] = lv;
  }
  for (let k = 2 * n - 1; k >= 0; k--) {
    const i = k % n;
    const next = speed[(i + 1) % n];
    // Going down a hill, some of the brakes' force only holds the car back against it
    const grade = ((route[(i + 1) % n].y ?? 0) - (route[i].y ?? 0)) / Math.max(1, seg[i]);
    speed[i] = Math.min(speed[i], Math.sqrt(next * next + 2 * (brakeG + grade) * 9.81 * seg[i]));
  }
  return { offset, x, z, speed };
}
