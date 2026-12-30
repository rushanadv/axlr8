import * as THREE from 'three';
import { CATCH } from '../audio/engine';
import type { SpatialGrid } from '../car/spatialGrid';
import type { CarState } from '../types';
import { LOT, type Lot } from './lot';

export type ArrivalPhase = 'walk' | 'enter' | 'seat' | 'crank' | 'drive';

export interface ArrivalCallbacks {
  /** The car within reach, or none. */
  onNear: (id: string | null) => void;
  /** Somebody opened this car's door. */
  onChoose: (id: string) => void;
  onPrompt: (rows: Array<[key: string, what: string]>) => void;
  /** 0 clear, 1 black. */
  onFade: (dark: number) => void;
  onStep: (left: boolean) => void;
  onDoor: () => void;
  onStarter: () => void;
  onEngine: () => void;
}

const EYE = 1.62;
const WALK = 2.5;
const REACH = 2.8;
const ENTER = 1.15;

const ease = (t: number) => {
  const k = Math.max(0, Math.min(1, t));
  return k * k * (3 - 2 * k);
};

/** How a drive begins: on foot among the cars in the car park, then into one of them, start it, and away. */
export class Arrival {
  phase: ArrivalPhase = 'walk';
  private readonly pos = new THREE.Vector3();
  private readonly seen = new THREE.Vector3();
  private readonly aim = new THREE.Vector3();
  private readonly start = new THREE.Vector3();
  private readonly startAim = new THREE.Vector3();
  private yaw = 0;
  private pitch = 0;
  private speed = 0;
  private stride = 0;
  private time = 0;
  private near: string | null = null;
  private shown = '';
  still = false;
  /** Whether the mouse turns the head already. */
  looking = false;
  /** Where the camera stands until the car is under way. */
  readonly pose = { position: new THREE.Vector3(), lookAt: new THREE.Vector3(), fov: 62 };

  /** `bays` says how far along the car park each car stands. */
  constructor(private readonly lot: Lot, private readonly grid: SpatialGrid, private readonly bays: ReadonlyMap<string, number>, private readonly on: ArrivalCallbacks) {}

  /** On foot: in front of one car, or where all of them can be seen. */
  begin(id?: string): void {
    const bay = id === undefined ? undefined : this.bays.get(id);
    const { eye, bayAt } = LOT;
    const [u, v] = bay === undefined ? [eye.u, eye.v] : [bay - 1.7, bayAt - 4.6];
    const [x, z] = this.lot.at(u, v);
    this.pos.set(x, this.lot.y + LOT.high + EYE, z);
    // The whole row, with the mountain a little to the right of the middle
    this.yaw = bay === undefined ? this.lot.yaw(0.31, 0.951) : this.lot.yaw(bay - u, bayAt - v);
    this.pitch = bay === undefined ? -0.035 : -0.13;
    this.phase = 'walk';
    this.speed = this.stride = this.time = 0;
    this.setNear(null);
    this.shown = '';
  }

  /** Straight into the driver's seat. */
  sit(): void {
    this.setNear(null);
    this.phase = 'seat';
    this.time = 0;
  }

  /** The car somebody on foot could get into. */
  get within(): string | null {
    return this.phase === 'walk' ? this.near : null;
  }

  private setNear(id: string | null): void {
    if (id === this.near) return;
    this.near = id;
    this.on.onNear(id);
  }

  look(dx: number, dy: number): void {
    if (this.phase !== 'walk') return;
    this.yaw -= dx * 0.0023;
    this.pitch = Math.max(-1.2, Math.min(1.2, this.pitch - dy * 0.0021));
  }

  /** F or E. Returns whether it did something. */
  press(code: string): boolean {
    if (code === 'KeyF' && this.within) {
      this.on.onChoose(this.within);
      this.setNear(null);
      this.phase = 'enter';
      this.time = 0;
      this.start.copy(this.pos);
      this.startAim.set(-Math.sin(this.yaw), Math.tan(this.pitch), -Math.cos(this.yaw)).multiplyScalar(3).add(this.pos);
      this.on.onDoor();
      return true;
    }
    if (code === 'KeyE' && this.phase === 'seat') {
      this.phase = 'crank';
      this.time = 0;
      this.on.onStarter();
      return true;
    }
    return false;
  }

  get engineOn(): boolean {
    return this.phase === 'drive';
  }

  /** The engine catches, flares and settles. */
  revs(rpm: number): number {
    if (this.phase !== 'drive' || this.time > 1.6) return rpm;
    const k = this.time / 1.6;
    return Math.max(rpm, 0.14 + 0.36 * Math.min(1, k * 7) * (1 - ease(k)));
  }

  private prompt(...rows: Array<[string, string]>): void {
    const id = rows.flat().join();
    if (id === this.shown) return;
    this.shown = id;
    this.on.onPrompt(rows);
  }

  /** Works out `pose`, and returns false once the camera is up to the chase camera. */
  update(dt: number, keys: ReadonlySet<string>, car: CarState): boolean {
    this.time += dt;
    if (this.phase === 'walk') {
      this.walk(dt, keys);
      this.aim.set(-Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), -Math.cos(this.yaw) * Math.cos(this.pitch)).add(this.pos);
      const bob = this.still ? 0 : Math.abs(Math.sin(this.stride * Math.PI)) * 0.035 * Math.min(1, this.speed / WALK);
      this.stand(62, bob);
      this.on.onFade(1 - ease(this.time / 0.7));
      return true;
    }
    if (this.phase === 'enter') {
      // Bend down to the door, and the picture goes dark as it shuts
      const k = ease(this.time / ENTER);
      const side = this.sideOf(car, this.start);
      this.seen.set(car.x + Math.cos(car.yaw) * side * 0.9, car.y + 1.05, car.z - Math.sin(car.yaw) * side * 0.9);
      this.pos.lerpVectors(this.start, this.seen, k * 0.92);
      this.aim.lerpVectors(this.startAim, this.seen.set(car.x - Math.sin(car.yaw) * 0.6, car.y + 0.75, car.z - Math.cos(car.yaw) * 0.6), Math.min(1, k * 1.6));
      this.stand(62);
      this.on.onFade(ease((this.time - ENTER * 0.45) / (ENTER * 0.5)));
      this.prompt();
      if (this.time > ENTER) {
        this.phase = 'seat';
        this.time = 0;
      }
      return true;
    }
    if (this.phase === 'seat' || this.phase === 'crank') {
      // A slow pass across the nose, with the mountain behind
      const t = this.phase === 'seat' ? this.time : this.time + 9;
      const drift = this.still ? 0.5 : 0.5 - 0.5 * Math.cos(Math.min(t, 40) * 0.12);
      const u = this.lot.u(car.x, car.z);
      const v = this.lot.v(car.x, car.z);
      const [x, z] = this.lot.at(u - 5.4 + drift * 1.5, v - 5.2 - drift * 0.7);
      this.pos.set(x, car.y + 0.82 + drift * 0.25, z);
      const [ax, az] = this.lot.at(u - 0.7, v);
      this.aim.set(ax, car.y + 0.95, az);
      if (this.phase === 'crank' && !this.still) this.aim.y += Math.sin(this.time * 71) * 0.006;
      this.stand(46);
      this.on.onFade(this.phase === 'seat' ? 1 - ease(this.time / 0.6) : 0);
      if (this.phase === 'seat') this.prompt(['E', 'Start the engine']);
      else {
        this.prompt();
        if (this.time > CATCH) {
          this.phase = 'drive';
          this.time = 0;
          this.on.onEngine();
        }
      }
      return true;
    }
    if (this.time < 1.5) this.prompt();
    else if (this.lot.contains(car.x, car.z)) this.prompt(['WASD', 'Drive down the ramp to the road']);
    else this.prompt(['', 'Your lap starts at the line']);
    return false;
  }

  private sideOf(car: CarState, p: THREE.Vector3): number {
    return (p.x - car.x) * Math.cos(car.yaw) - (p.z - car.z) * Math.sin(car.yaw) >= 0 ? 1 : -1;
  }

  private walk(dt: number, keys: ReadonlySet<string>): void {
    const ahead = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
    const aside = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
    const turn = (keys.has('ArrowLeft') ? 1 : 0) - (keys.has('ArrowRight') ? 1 : 0);
    this.yaw += turn * dt * 1.9;
    const moving = ahead !== 0 || aside !== 0;
    const run = keys.has('ShiftLeft') || keys.has('ShiftRight') ? 1.9 : 1;
    this.speed += ((moving ? WALK * run : 0) - this.speed) * (1 - Math.exp(-dt * 9));
    if (moving) {
      const l = Math.hypot(ahead, aside);
      const sin = Math.sin(this.yaw);
      const cos = Math.cos(this.yaw);
      this.pos.x += ((-sin * ahead + cos * aside) / l) * this.speed * dt;
      this.pos.z += ((-cos * ahead - sin * aside) / l) * this.speed * dt;
    }
    const hit = this.grid.resolveCircleCollision(this.pos.x, this.pos.z, 0.38, this.lot.y + LOT.high);
    if (hit.hit) {
      this.pos.x += hit.pushX;
      this.pos.z += hit.pushZ;
    }
    const u = this.lot.u(this.pos.x, this.pos.z);
    const v = this.lot.v(this.pos.x, this.pos.z);
    this.pos.y = this.lot.floor(u, v, this.lot.y) + EYE;

    const before = Math.floor(this.stride);
    this.stride += (this.speed * dt) / 0.78;
    if (moving && Math.floor(this.stride) !== before) this.on.onStep(before % 2 === 0);

    let near: string | null = null;
    let best = REACH;
    for (const [id, bay] of this.bays) {
      const away = Math.hypot(Math.max(0, Math.abs(u - bay) - 1), Math.max(0, Math.abs(v - LOT.bayAt) - 2.2));
      if (away < best) [near, best] = [id, away];
    }
    this.setNear(near);
    if (near) this.prompt(['F', 'Get in'], ['G', 'Look closer']);
    else if (this.looking) this.prompt(['WASD', 'Walk to a car'], ['Enter', 'Skip to the start line']);
    else this.prompt(['WASD', 'Walk to a car'], ['Click', 'Look around'], ['Enter', 'Skip to the start line']);
  }

  private stand(fov: number, lift = 0): void {
    this.pose.position.copy(this.pos);
    this.pose.lookAt.copy(this.aim);
    this.pose.position.y += lift;
    this.pose.lookAt.y += lift;
    this.pose.fov = fov;
  }
}
