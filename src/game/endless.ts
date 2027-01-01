import type { CarState, CheckpointDef, RoutePoint } from '../types';

const KEY = 'axlr8.endless';

export interface DriveView {
  /** Metres driven since leaving the car park. */
  metres: number;
  longest: number;
  /** Time of day, as a clock shows it. */
  clock: string;
}

/** A drive with no finish: round and round, either way, for as long as it is fun. */
export class EndlessDrive {
  private metres = 0;
  private longest = 0;
  private since = 0;

  constructor(private readonly route: RoutePoint[], private readonly routeLength: number) {
    try {
      const n = Number(localStorage.getItem(KEY));
      if (Number.isFinite(n) && n > 0) this.longest = n;
    } catch {
      // Start from nothing
    }
  }

  start(): void {
    this.metres = this.since = 0;
  }

  update(car: CarState, dt: number): void {
    this.metres += car.speedAbs * dt;
    this.since += dt;
    if (this.since > 5) this.keep();
  }

  /** Remembers the longest drive so far. */
  keep(): void {
    this.since = 0;
    if (this.metres <= this.longest) return;
    this.longest = this.metres;
    try {
      localStorage.setItem(KEY, String(Math.round(this.longest)));
    } catch {
      // Not remembered next time
    }
  }

  view(clock: string): DriveView {
    return { metres: this.metres, longest: Math.max(this.longest, this.metres), clock };
  }

  /** The middle of the road beside the car, facing the way it was going. */
  spot(car: CarState): CheckpointDef {
    const n = this.route.length;
    const i = Math.round((car.along / this.routeLength) * n) % n;
    const p = this.route[i];
    const way = -Math.sin(car.yaw) * p.tx - Math.cos(car.yaw) * p.tz < 0 ? -1 : 1;
    const [tx, tz] = [p.tx * way, p.tz * way];
    return { index: 0, x: p.x, z: p.z, y: p.y, tx, tz, yaw: Math.atan2(-tx, -tz), halfWidth: p.halfWidth, s: p.s, street: p.street, isFinish: false };
  }
}
