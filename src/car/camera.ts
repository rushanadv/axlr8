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
 * Spring-lagged chase camera with drift framing, dynamic speed FOV, wall raycast pullback,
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
    const safeDt = clamp(dt, 0, 0.05);

    if (this.mode !== 'chase') {
      this.beginBlendToChase(0.85);
    }

    if (!this.chaseYawInitialized) {
      this.snapToState(state);
      return;
    }

    // Blend chase yaw between car heading and actual travel direction during drifts
    let targetYaw = state.yaw;
    if (state.speedAbs > 8.0 && state.speed > 0) {
      const velYaw = Math.atan2(-state.vx, -state.vz);
      const driftMix = state.drifting ? 0.42 : 0.16;
      targetYaw = lerpAngle(state.yaw, velYaw, driftMix);
    }

    const yawLagRate = this.reducedMotion ? 9.0 : state.drifting ? 4.4 : 6.8;
    this.chaseYaw = lerpAngle(this.chaseYaw, targetYaw, 1 - Math.exp(-yawLagRate * safeDt));

    this.computeDesiredChase(state, this.tmpPos, this.tmpLook);

    // Smooth positional & look-at spring lag
    const posRate = this.reducedMotion ? 11.0 : 9.2;
    const lookRate = 13.5;
    this.camPos.lerp(this.tmpPos, 1 - Math.exp(-posRate * safeDt));
    this.camLook.lerp(this.tmpLook, 1 - Math.exp(-lookRate * safeDt));

    // Dynamic FOV (60..85° normal, 60..68° reducedMotion)
    const targetFov = this.computeTargetFov(state);
    this.curFov = lerp(this.curFov, targetFov, 1 - Math.exp(-5.0 * safeDt));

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

      const speedFactor = clamp((state.speedKmh - 130) / 130, 0, 1);
      const boostVib = state.boosting ? 0.022 : 0;
      const microAmp = speedFactor * 0.026 + boostVib;
      const impAmp = this.impactShake * 0.22;

      if (microAmp > 0 || impAmp > 0) {
        const totalAmp = microAmp + impAmp;
        this.tmpVec.x += (Math.sin(elapsed * 47.3) * 0.7 + Math.sin(elapsed * 93.7) * 0.3) * totalAmp;
        this.tmpVec.y += (Math.cos(elapsed * 53.1) * 0.6 + Math.sin(elapsed * 111.2) * 0.4) * totalAmp * 0.75;
        shakeRoll = Math.sin(elapsed * 61.9) * (this.impactShake * 0.018 + (state.boosting ? 0.003 : 0));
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
    const speedT = clamp(state.speedKmh / 230, 0, 1);
    if (this.reducedMotion) {
      return 60 + speedT * 6.0 + (state.boosting ? 2.0 : 0);
    }
    const boostExtra = state.boosting ? clamp((state.speedKmh - 190) / 75, 0.35, 1.0) * 5.0 : 0;
    return 60 + Math.pow(speedT, 1.15) * 20.0 + boostExtra;
  }

  private computeDesiredChase(state: CarState, outPos: THREE.Vector3, outLook: THREE.Vector3): void {
    const fx = -Math.sin(this.chaseYaw);
    const fz = -Math.cos(this.chaseYaw);
    const speedT = clamp(state.speedKmh / 230, 0, 1);
    const boostPull = state.boosting ? 0.55 : 0;

    // Dramatic rear 3/4 chase framing: coupe fills lower center, skyline rises ahead
    const dist = 6.0 + speedT * 0.55 + boostPull;
    const height = 2.18 - speedT * 0.22;

    outPos.set(state.x - fx * dist, state.y + height, state.z - fz * dist);

    // Slight drift swing reveals glowing side strakes & sparks
    if (state.drifting && !this.reducedMotion) {
      const rx = Math.cos(this.chaseYaw);
      const rz = -Math.sin(this.chaseYaw);
      const sideOffset = clamp(state.slipAngle * 1.15, -0.75, 0.75);
      outPos.x -= rx * sideOffset;
      outPos.z -= rz * sideOffset;
    }

    // Look slightly above the car toward the road horizon ahead
    const lookAhead = 8.5 + speedT * 4.5;
    outLook.set(state.x + fx * lookAhead, state.y + 1.12, state.z + fz * lookAhead);
  }

  private applyWallPullback(state: CarState, pos: THREE.Vector3): void {
    if (this.grid) {
      const hit = this.grid.raycastWalls(state.x, state.z, pos.x, pos.z, {
        includeBarriers: false,
        minBuildingHeight: 3.5,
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
        pos.y = Math.max(pos.y, 2.0 + squeeze * 1.45);
      }
    }
    if (pos.y < 0.75) pos.y = 0.75;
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
