import * as THREE from 'three';
import type { CarState } from '../types';
import type { SpatialGrid } from './spatialGrid';

export interface FlyoverPose {
  position: THREE.Vector3 | [number, number, number];
  lookAt: THREE.Vector3 | [number, number, number];
  fov?: number;
}

export type CameraTargetInput = THREE.Vector3 | { x: number; y?: number; z: number; yaw?: number };

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function lerpAngle(a: number, b: number, t: number): number {
  return a + wrapAngle(b - a) * t;
}

function smoothstep01(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

/**
 * Chase camera locked to the car at a fixed distance: it swings behind the direction of travel, and only
 * leans a few centimetres with acceleration. Speed is felt through the road, not a stretching lens. Wall raycast pullback,
 * reduced-motion damping, and smooth blend transitions from title orbit / flyover modes.
 */
export class ChaseCamera {
  private readonly camera: THREE.PerspectiveCamera;
  private grid: SpatialGrid | null;
  private reducedMotion = false;

  private mode: 'chase' | 'title' | 'flyover' = 'chase';
  private blendTimer = 1.0;
  private blendDuration = 0.9;
  private blendFromPos = new THREE.Vector3();
  private blendFromLook = new THREE.Vector3();
  private blendFromFov = 60;

  private chaseYaw = 0;
  private chaseYawInitialized = false;
  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private curFov = 60;
  /** How far the car has pulled ahead of (+) or closed on (-) the camera, in metres. */
  private surge = 0;
  private lastSpeed = 0;
  /** Slope under the car, eased so that the view does not nod at every change. */
  private slopeX = 0;
  private slopeZ = 0;
  /** Height of the land, on tracks that have hills. */
  private ground: ((x: number, z: number) => number) | null = null;
  private impactShake = 0;
  private lastAppliedPos = new THREE.Vector3();
  private lastAppliedLook = new THREE.Vector3();
  private lastAppliedFov = 60;
  private hasApplied = false;

  private tmpPos = new THREE.Vector3();
  private tmpLook = new THREE.Vector3();
  private tmpVec = new THREE.Vector3();

  constructor(camera: THREE.PerspectiveCamera, spatialGrid?: SpatialGrid) {
    this.camera = camera;
    this.grid = spatialGrid ?? null;
    this.curFov = camera.fov;
    this.lastAppliedFov = camera.fov;
  }

  public setSpatialGrid(grid: SpatialGrid): void {
    this.grid = grid;
  }

  public setGround(ground: (x: number, z: number) => number): void {
    this.ground = ground;
  }

  public setReducedMotion(flag: boolean): void {
    this.reducedMotion = flag;
  }

  public addImpact(intensity: number): void {
    if (this.reducedMotion) return;
    this.impactShake = Math.max(this.impactShake, clamp(intensity, 0, 1));
  }

  public snapToState(state: CarState): void {
    this.mode = 'chase';
    this.blendTimer = 1.0;
    this.chaseYaw = state.yaw;
    this.chaseYawInitialized = true;
    this.impactShake = 0;
    this.surge = 0;
    this.lastSpeed = state.speed;
    this.slopeX = state.slopeX;
    this.slopeZ = state.slopeZ;
    this.computeDesiredChase(state, this.camPos, this.camLook);
    this.curFov = this.computeTargetFov(state);
    this.applyWallPullback(state, this.camPos);
    this.applyPose(this.camPos, this.camLook, this.curFov, 0);
  }

  /**
   * Smooth hero orbit around a target (e.g. parked coupe on Esplanade Drive during title screen).
   */
  public setTitleOrbit(t: number, target: CameraTargetInput): void {
    this.mode = 'title';
    const tx = target.x;
    const ty = target.y ?? 0;
    const tz = target.z;
    const baseYaw = 'yaw' in target && target.yaw !== undefined ? target.yaw : 0;

    // Slow sweep favoring dramatic rear 3/4 -> side profile -> front 3/4 angles
    const orbitAngle = baseYaw + Math.PI * 0.22 + Math.sin(t * 0.14) * 1.15;
    const dist = 6.9 + Math.sin(t * 0.21) * 0.65;
    const height = 2.05 + Math.sin(t * 0.17) * 0.35;

    this.tmpPos.set(tx + Math.sin(orbitAngle) * dist, ty + height, tz + Math.cos(orbitAngle) * dist);
    this.tmpLook.set(tx - Math.sin(baseYaw) * 1.1, ty + 0.92, tz - Math.cos(baseYaw) * 1.1);

    // Keep orbit camera outside buildings
    if (this.grid) {
      const hit = this.grid.raycastWalls(tx, tz, this.tmpPos.x, this.tmpPos.z, {
        includeBarriers: false,
        minBuildingHeight: 3.5,
        y: ty,
      });
      if (hit && hit.t < 1) {
        const safeT = Math.max(0.45, hit.t - 0.14);
        this.tmpPos.x = lerp(tx, this.tmpPos.x, safeT);
        this.tmpPos.z = lerp(tz, this.tmpPos.z, safeT);
        this.tmpPos.y = Math.max(this.tmpPos.y, 2.3);
      }
    }

    const fov = 56;
    this.applyPose(this.tmpPos, this.tmpLook, fov, 0);
  }

  /**
   * Sets an explicit flyover pose (for city intro or cinematic sweeps).
   */
  public setFlyover(pose: FlyoverPose): void {
    this.mode = 'flyover';
    if (Array.isArray(pose.position)) {
      this.tmpPos.set(pose.position[0], pose.position[1], pose.position[2]);
    } else {
      this.tmpPos.copy(pose.position);
    }
    if (Array.isArray(pose.lookAt)) {
      this.tmpLook.set(pose.lookAt[0], pose.lookAt[1], pose.lookAt[2]);
    } else {
      this.tmpLook.copy(pose.lookAt);
    }
    const fov = pose.fov ?? 60;
    this.applyPose(this.tmpPos, this.tmpLook, fov, 0);
  }

  private showcaseHeight = 1.35;

  /**
   * Where to look at the parked car from: an angle off its nose, positive on its right. `side` is where there is more
   * room (+1 right, -1 left). Angles with a trunk, lamp post, hedge or wall in front of the car are passed over;
   * when none is clear the camera goes up, to look over whatever is there.
   */
  public pickShowcase(state: CarState, side: number, posts: ReadonlyArray<{ x: number; z: number; low?: boolean }>): number {
    const near = posts.filter((p) => Math.hypot(p.x - state.x, p.z - state.z) < 11);
    let best = side * 0.72;
    let least = Infinity;
    for (const turn of [0.72, 0.5, 0.95, -0.72, -0.5, -0.95, 0.28, -0.28, 1.25, -1.25].map((a) => a * side)) {
      const angle = state.yaw + Math.PI - turn;
      let blocked = 0;
      for (const p of near) {
        const d = Math.max(1, Math.hypot(p.x - state.x, p.z - state.z));
        const off = Math.abs(wrapAngle(Math.atan2(p.x - state.x, p.z - state.z) - angle));
        // The camera drifts 0.22 to each side, and the car is about five metres long
        blocked += Math.max(0, 0.22 + Math.atan(2.2 / d) - off) * (p.low ? 0.35 : 1);
      }
      const reach = 10.8;
      const hit = this.grid?.raycastWalls(state.x, state.z, state.x + Math.sin(angle) * reach, state.z + Math.cos(angle) * reach, {
        includeBarriers: false,
        minBuildingHeight: 2.5,
        y: state.y,
      });
      if (hit && hit.t < 1) blocked += 1.5 * (1 - hit.t);
      if (blocked < least - 0.02) {
        least = blocked;
        best = turn;
      }
    }
    this.showcaseHeight = least > 0.12 ? 4.2 : 1.35;
    return best;
  }

  /** The pause screen's view: swings round to the front of the car and drifts there. `t` is seconds since pausing. */
  public setShowcase(state: CarState, turn: number, t: number): void {
    const side = Math.sign(turn);
    const portrait = this.camera.aspect < 1;
    const settle = this.reducedMotion ? 1 : 1 - Math.pow(1 - clamp(t / 1.1, 0, 1), 4);
    const drift = this.reducedMotion ? 0 : Math.sin(t * 0.16) * 0.22;
    const yaw = state.yaw + Math.PI - turn - side * drift;
    // From the chase position round the side of the car, never through it
    const angle = lerpAngle(this.chaseYaw, this.chaseYaw + wrapAngle(yaw - this.chaseYaw - side * 0.001), settle);
    const dist = lerp(5.75, portrait ? 13 : 9.6, settle);
    this.tmpPos.set(state.x + Math.sin(angle) * dist, state.y + lerp(1.92, this.showcaseHeight, settle), state.z + Math.cos(angle) * dist);
    this.applyWallPullback(state, this.tmpPos);
    // Aimed below the car, which lifts it clear of the model of the lap
    this.tmpLook.set(state.x, state.y + lerp(0.98, portrait ? -1.6 : -0.6, settle), state.z);
    // and to the left of it, as the list on the right is wider than the one on the left
    const aside = this.camera.aspect > 1.3 ? settle * 0.2 * this.camera.aspect : 0;
    this.tmpLook.x -= Math.cos(angle) * aside;
    this.tmpLook.z += Math.sin(angle) * aside;
    this.mode = 'chase';
    this.applyPose(this.tmpPos, this.tmpLook, lerp(this.curFov, 41, settle), 0);
  }

  public beginBlendToChase(duration = 0.85): void {
    if (this.hasApplied) {
      this.blendFromPos.copy(this.lastAppliedPos);
      this.blendFromLook.copy(this.lastAppliedLook);
      this.blendFromFov = this.lastAppliedFov;
      this.blendDuration = Math.max(0.15, duration);
      this.blendTimer = 0;
    } else {
      this.blendTimer = 1;
    }
    this.mode = 'chase';
  }

  public update(state: CarState, dt: number, elapsed = 0): void {
    const safeDt = clamp(dt, 0, 0.25);

    if (this.mode !== 'chase') {
      this.beginBlendToChase(0.85);
    }

    if (!this.chaseYawInitialized) {
      this.snapToState(state);
      return;
    }

    // Swing behind where the car is going rather than where it points, so slides show off its flank
    let targetYaw = state.yaw;
    if (state.speedAbs > 5 && state.speed > 0) {
      const velYaw = Math.atan2(-state.vx, -state.vz);
      const follow = 0.62 * clamp((state.speedAbs - 5) / 8, 0, 1);
      targetYaw = lerpAngle(state.yaw, velYaw, follow);
    }
    const yawRate = this.reducedMotion ? 10 : lerp(4.2, 7.2, clamp(state.speedAbs / 45, 0, 1));
    this.chaseYaw = lerpAngle(this.chaseYaw, targetYaw, 1 - Math.exp(-yawRate * safeDt));

    const accel = safeDt > 0 ? clamp((state.speed - this.lastSpeed) / safeDt, -18, 14) : 0;
    this.lastSpeed = state.speed;
    const surgeTarget = this.reducedMotion ? 0 : accel * 0.022;
    this.surge += (surgeTarget - this.surge) * (1 - Math.exp(-3.2 * safeDt));

    const lean = 1 - Math.exp(-5 * safeDt);
    this.slopeX += (state.slopeX - this.slopeX) * lean;
    this.slopeZ += (state.slopeZ - this.slopeZ) * lean;

    // The pose is rebuilt from the car every frame: no positional lag, so it never trails off at speed
    this.computeDesiredChase(state, this.camPos, this.camLook);
    this.curFov = lerp(this.curFov, this.computeTargetFov(state), 1 - Math.exp(-2.5 * safeDt));

    // Copy before pullback so smoothing operates on unobstructed anchor
    this.tmpVec.copy(this.camPos);
    this.applyWallPullback(state, this.tmpVec);

    // Impact & speed micro-shake (strictly zero when reducedMotion is enabled)
    let shakeRoll = 0;
    if (!this.reducedMotion) {
      if (state.collided > 0.05) {
        this.impactShake = Math.max(this.impactShake, state.collided);
      }
      this.impactShake *= Math.exp(-9.5 * safeDt);
      if (this.impactShake < 0.002) this.impactShake = 0;

      // Fine road buzz at speed, plus a knock on impact
      const amp = clamp((state.speedKmh - 90) / 190, 0, 1) * 0.0065 + this.impactShake * 0.16;
      if (amp > 0) {
        this.tmpVec.x += (Math.sin(elapsed * 47.3) * 0.7 + Math.sin(elapsed * 93.7) * 0.3) * amp;
        this.tmpVec.y += (Math.cos(elapsed * 53.1) * 0.6 + Math.sin(elapsed * 111.2) * 0.4) * amp;
        shakeRoll = Math.sin(elapsed * 61.9) * this.impactShake * 0.014;
      }
    } else {
      this.impactShake = 0;
    }

    // Smooth blend when emerging from title orbit / flyover
    let outPos = this.tmpVec;
    let outLook = this.camLook;
    let outFov = this.curFov;
    if (this.blendTimer < 1.0) {
      this.blendTimer = Math.min(1.0, this.blendTimer + safeDt / this.blendDuration);
      const k = smoothstep01(this.blendTimer);
      this.tmpPos.lerpVectors(this.blendFromPos, this.tmpVec, k);
      this.tmpLook.lerpVectors(this.blendFromLook, this.camLook, k);
      outPos = this.tmpPos;
      outLook = this.tmpLook;
      outFov = lerp(this.blendFromFov, this.curFov, k);
    }

    this.applyPose(outPos, outLook, outFov, shakeRoll);
  }

  private computeTargetFov(state: CarState): number {
    return this.reducedMotion ? 58 : 58 + clamp(state.speedKmh / 260, 0, 1) * 4;
  }

  private computeDesiredChase(state: CarState, outPos: THREE.Vector3, outLook: THREE.Vector3): void {
    const fx = -Math.sin(this.chaseYaw);
    const fz = -Math.cos(this.chaseYaw);
    const dist = 5.75 + this.surge;
    const grade = this.slopeX * fx + this.slopeZ * fz;
    outPos.set(state.x - fx * dist, state.y + 1.92 - grade * dist, state.z - fz * dist);
    outLook.set(state.x + fx * 9, state.y + 0.98 + grade * 9, state.z + fz * 9);
  }

  private applyWallPullback(state: CarState, pos: THREE.Vector3): void {
    if (this.grid) {
      const hit = this.grid.raycastWalls(state.x, state.z, pos.x, pos.z, {
        includeBarriers: false,
        minBuildingHeight: 3.5,
        y: state.y,
      });
      if (hit && hit.t < 1) {
        const dx = pos.x - state.x;
        const dz = pos.z - state.z;
        const fullDist = Math.hypot(dx, dz);
        const pullBackPad = 0.85;
        const safeDist = Math.max(1.85, hit.t * fullDist - pullBackPad);
        const scale = fullDist > 1e-4 ? safeDist / fullDist : hit.t;
        pos.x = state.x + dx * scale;
        pos.z = state.z + dz * scale;
        // Raise slightly if squeezed close to a building facade so the car stays unobstructed
        const squeeze = clamp(1 - scale, 0, 1);
        pos.y = Math.max(pos.y, state.y + 2.0 + squeeze * 1.45);
      }
    }
    // Land far overhead is the hill above a tunnel
    const land = this.ground ? this.ground(pos.x, pos.z) : 0;
    const floor = land > state.y + 14 ? state.y - 6 : Math.max(state.y - 6, land);
    if (pos.y < floor + 0.75) pos.y = floor + 0.75;
  }

  private applyPose(pos: THREE.Vector3, look: THREE.Vector3, fov: number, roll: number): void {
    this.camera.position.copy(pos);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(look);
    if (Math.abs(roll) > 1e-5) {
      this.camera.rotateZ(roll);
    }
    if (Math.abs(this.camera.fov - fov) > 0.01) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    this.lastAppliedPos.copy(pos);
    this.lastAppliedLook.copy(look);
    this.lastAppliedFov = fov;
    this.hasApplied = true;
  }
}
