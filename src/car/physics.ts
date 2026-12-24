import type { CarInput, CarState, CheckpointDef, CityData } from '../types';
import { SpatialGrid, isInWater } from './spatialGrid';

export const FIXED_DT = 1 / 120;

const V_MAX_NORMAL = 63.9;     // ~230 km/h
const V_MAX_BOOST = 73.6;      // ~265 km/h
const V_MAX_REVERSE = 19.0;    // ~68 km/h
const WHEEL_RADIUS = 0.34;
const CAR_HALF_AXLE = 1.24;    // dual-circle collision matches 4.55m x 2.08m wedge
const CAR_RADIUS = 1.04;

// Simulated 6-speed gearbox thresholds (m/s)
const GEAR_SPEEDS = [0, 14.5, 25.0, 36.2, 47.0, 56.5, 76.0];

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

function createInitialState(): CarState {
  return {
    x: 0,
    z: 0,
    y: 0,
    vx: 0,
    vz: 0,
    yaw: 0,
    angularVel: 0,
    speed: 0,
    speedAbs: 0,
    speedKmh: 0,
    lateralSpeed: 0,
    slipAngle: 0,
    steerAngle: 0,
    wheelSpin: 0,
    gear: 1,
    rpm: 0.14,
    drifting: false,
    driftCharge: 0,
    boost: 50,
    boosting: false,
    braking: false,
    reversing: false,
    pitch: 0,
    roll: 0,
    collided: 0,
    stuckTimer: 0,
    checkpointIndex: 0,
    streetName: 'Esplanade Drive',
  };
}

function copyState(dst: CarState, src: CarState): void {
  dst.x = src.x;
  dst.z = src.z;
  dst.y = src.y;
  dst.vx = src.vx;
  dst.vz = src.vz;
  dst.yaw = src.yaw;
  dst.angularVel = src.angularVel;
  dst.speed = src.speed;
  dst.speedAbs = src.speedAbs;
  dst.speedKmh = src.speedKmh;
  dst.lateralSpeed = src.lateralSpeed;
  dst.slipAngle = src.slipAngle;
  dst.steerAngle = src.steerAngle;
  dst.wheelSpin = src.wheelSpin;
  dst.gear = src.gear;
  dst.rpm = src.rpm;
  dst.drifting = src.drifting;
  dst.driftCharge = src.driftCharge;
  dst.boost = src.boost;
  dst.boosting = src.boosting;
  dst.braking = src.braking;
  dst.reversing = src.reversing;
  dst.pitch = src.pitch;
  dst.roll = src.roll;
  dst.collided = src.collided;
  dst.stuckTimer = src.stuckTimer;
  dst.checkpointIndex = src.checkpointIndex;
  dst.streetName = src.streetName;
}

export interface PhysicsStepResult {
  collided: number;
  autoReset: boolean;
  autoResetReason: 'water' | 'stuck' | null;
  streetName: string;
}

/**
 * Fixed 120 Hz arcade vehicle physics with drift/boost economy, dual-circle sliding wall collision,
 * stuck/water auto-reset, and smooth prev/curr interpolation.
 */
export class CarPhysics {
  private readonly cityData: CityData;
  private readonly grid: SpatialGrid;
  private readonly prevState: CarState;
  private readonly currState: CarState;
  private readonly interpState: CarState;

  private accumulator = 0;
  private prevGear = 1;
  private shiftBlipTimer = 0;
  private steerSmoothed = 0;
  private gripBlend = 1.0; // 1 = full grip, 0 = full drift slip
  private streetQueryCooldown = 0;
  private lastCheckpoint: CheckpointDef | null = null;
  private framePeakCollision = 0;

  constructor(cityData: CityData, spatialGrid?: SpatialGrid) {
    this.cityData = cityData;
    this.grid = spatialGrid ?? new SpatialGrid(cityData.buildings, cityData.barriers);
    this.prevState = createInitialState();
    this.currState = createInitialState();
    this.interpState = createInitialState();

    if (cityData.checkpoints.length > 0) {
      this.resetToCheckpoint(cityData.checkpoints[0], 50);
    }
  }

  public getSpatialGrid(): SpatialGrid {
    return this.grid;
  }

  public getState(): CarState {
    return this.currState;
  }

  public getInterpolatedState(): CarState {
    const alpha = clamp(this.accumulator / FIXED_DT, 0, 1);
    const p = this.prevState;
    const c = this.currState;
    const o = this.interpState;

    o.x = lerp(p.x, c.x, alpha);
    o.z = lerp(p.z, c.z, alpha);
    o.y = lerp(p.y, c.y, alpha);
    o.vx = lerp(p.vx, c.vx, alpha);
    o.vz = lerp(p.vz, c.vz, alpha);
    o.yaw = lerpAngle(p.yaw, c.yaw, alpha);
    o.angularVel = lerp(p.angularVel, c.angularVel, alpha);
    o.speed = lerp(p.speed, c.speed, alpha);
    o.speedAbs = lerp(p.speedAbs, c.speedAbs, alpha);
    o.speedKmh = lerp(p.speedKmh, c.speedKmh, alpha);
    o.lateralSpeed = lerp(p.lateralSpeed, c.lateralSpeed, alpha);
    o.slipAngle = lerp(p.slipAngle, c.slipAngle, alpha);
    o.steerAngle = lerp(p.steerAngle, c.steerAngle, alpha);
    o.wheelSpin = lerp(p.wheelSpin, c.wheelSpin, alpha);
    o.gear = c.gear;
    o.rpm = lerp(p.rpm, c.rpm, alpha);
    o.drifting = c.drifting;
    o.driftCharge = lerp(p.driftCharge, c.driftCharge, alpha);
    o.boost = lerp(p.boost, c.boost, alpha);
    o.boosting = c.boosting;
    o.braking = c.braking;
    o.reversing = c.reversing;
    o.pitch = lerp(p.pitch, c.pitch, alpha);
    o.roll = lerp(p.roll, c.roll, alpha);
    o.collided = this.framePeakCollision;
    o.stuckTimer = c.stuckTimer;
    o.checkpointIndex = c.checkpointIndex;
    o.streetName = c.streetName;
    return o;
  }

  public setLastCheckpoint(cp: CheckpointDef): void {
    this.lastCheckpoint = cp;
    this.currState.checkpointIndex = cp.index;
  }

  public resetToCheckpoint(cp: CheckpointDef, boostLevel?: number): void {
    this.lastCheckpoint = cp;
    const s = this.currState;
    const boostKeep = boostLevel !== undefined ? clamp(boostLevel, 0, 100) : Math.max(s.boost, 25);

    s.x = cp.x;
    s.z = cp.z;
    s.y = 0;
    s.vx = 0;
    s.vz = 0;
    s.yaw = cp.yaw;
    s.angularVel = 0;
    s.speed = 0;
    s.speedAbs = 0;
    s.speedKmh = 0;
    s.lateralSpeed = 0;
    s.slipAngle = 0;
    s.steerAngle = 0;
    s.gear = 1;
    s.rpm = 0.14;
    s.drifting = false;
    s.driftCharge = 0;
    s.boost = boostKeep;
    s.boosting = false;
    s.braking = false;
    s.reversing = false;
    s.pitch = 0;
    s.roll = 0;
    s.collided = 0;
    s.stuckTimer = 0;
    s.checkpointIndex = cp.index;
    s.streetName = cp.street || this.queryStreetName(cp.x, cp.z);

    this.prevGear = 1;
    this.shiftBlipTimer = 0;
    this.steerSmoothed = 0;
    this.gripBlend = 1.0;
    this.accumulator = 0;
    this.framePeakCollision = 0;
    this.streetQueryCooldown = 0;

    copyState(this.prevState, s);
    copyState(this.interpState, s);
  }

  /**
   * Advances simulation using fixed 120 Hz substeps.
   * Pass active=false during countdown/pause/title so car stays parked while still keeping clean state.
   */
  public update(dt: number, input: CarInput, active = true): PhysicsStepResult {
    const clampedDt = clamp(dt, 0, 0.05);
    this.framePeakCollision = 0;

    if (!active) {
      copyState(this.prevState, this.currState);
      this.currState.collided = 0;
      this.currState.driftCharge = 0;
      this.currState.boosting = false;
      this.currState.drifting = false;
      this.currState.braking = input.brake > 0.1;
      // Gently settle suspension pitch/roll
      const settle = 1 - Math.exp(-8 * clampedDt);
      this.currState.pitch = lerp(this.currState.pitch, 0, settle);
      this.currState.roll = lerp(this.currState.roll, 0, settle);
      this.currState.steerAngle = lerp(this.currState.steerAngle, input.steer * 0.42, settle);
      this.accumulator = 0;
      return { collided: 0, autoReset: false, autoResetReason: null, streetName: this.currState.streetName };
    }

    this.accumulator += clampedDt;
    let autoReset = false;
    let autoResetReason: 'water' | 'stuck' | null = null;
    let substeps = 0;

    while (this.accumulator >= FIXED_DT && substeps < 8) {
      copyState(this.prevState, this.currState);
      const res = this.stepFixed(input);
      if (res.collided > this.framePeakCollision) {
        this.framePeakCollision = res.collided;
      }
      if (res.autoReset) {
        autoReset = true;
        autoResetReason = res.autoResetReason;
        this.accumulator = 0;
        break;
      }
      this.accumulator -= FIXED_DT;
      substeps++;
    }

    if (substeps === 8) {
      this.accumulator = 0;
    }

    return {
      collided: this.framePeakCollision,
      autoReset,
      autoResetReason,
      streetName: this.currState.streetName,
    };
  }

  public stepFixed(input: CarInput): PhysicsStepResult {
    const dt = FIXED_DT;
    const s = this.currState;

    const throttle = clamp(input.throttle, 0, 1);
    const brake = clamp(input.brake, 0, 1);
    const steerIn = clamp(input.steer, -1, 1);
    const handbrake = Boolean(input.handbrake);

    // Smooth steering input slightly for natural feel without lag
    const steerRate = Math.abs(steerIn) > Math.abs(this.steerSmoothed) ? 11.5 : 14.0;
    this.steerSmoothed += (steerIn - this.steerSmoothed) * (1 - Math.exp(-steerRate * dt));

    // Car basis matching src/types.ts convention (yaw=0 -> -Z, +yaw CCW left)
    let fx = -Math.sin(s.yaw);
    let fz = -Math.cos(s.yaw);
    let rx = Math.cos(s.yaw);
    let rz = -Math.sin(s.yaw);

    // Decompose current world velocity into car local forward & lateral components
    let fwdSpeed = s.vx * fx + s.vz * fz;
    let latSpeed = s.vx * rx + s.vz * rz;
    const prevFwdSpeed = fwdSpeed;

    // Boost logic
    const wantsBoost = Boolean(input.boost) && s.boost > 0.25 && throttle >= 0.0 && brake < 0.5 && fwdSpeed > -1.0;
    s.boosting = wantsBoost;
    if (s.boosting) {
      s.boost = Math.max(0, s.boost - 25.5 * dt);
      if (s.boost <= 0.01) s.boosting = false;
    }

    const vCap = s.boosting ? V_MAX_BOOST : V_MAX_NORMAL;

    // Longitudinal thrust curve: tuned for ~3.0 s 0-100 km/h, 230 km/h top, 265 km/h boost
    const absFwd = Math.abs(fwdSpeed);
    let driveAccel = 0;
    let isBraking = false;
    let isReversing = false;

    if (throttle > 0.01) {
      if (fwdSpeed < -1.0) {
        // Braking from reverse
        driveAccel = 22.0 * throttle;
        isBraking = true;
      } else {
        const speedRatio = clamp(fwdSpeed / vCap, 0, 1.05);
        // Strong low-end pull (~3.0 s 0-100 km/h) that carries cleanly to 230 / 265 km/h
        const torqueCurve = 1.0 - 0.14 * speedRatio;
        const basePull = 10.0 * torqueCurve * throttle;
        const boostPull = s.boosting ? 7.2 : 0;
        const rawAccel = basePull + boostPull;
        // Soft rev-limiter in the top 5% so speed settles gracefully onto exact cap
        const capFade = speedRatio > 0.94 ? clamp((1.0 - speedRatio) / 0.06, 0, 1) : 1.0;
        driveAccel = rawAccel * (0.48 + 0.52 * capFade);
        if (fwdSpeed >= vCap) {
          driveAccel = Math.min(driveAccel, 0);
        }
      }
    }

    if (brake > 0.01) {
      if (fwdSpeed > 1.2) {
        driveAccel -= 22.5 * brake;
        isBraking = true;
      } else {
        // Reverse gear
        isReversing = true;
        const revRatio = clamp(-fwdSpeed / V_MAX_REVERSE, 0, 1);
        driveAccel -= 9.5 * (1 - revRatio * 0.85) * brake;
      }
    }

    // Boost alone still thrusts gently forward even if throttle isn't pressed
    if (s.boosting && throttle < 0.01 && brake < 0.01) {
      const speedRatio = clamp(fwdSpeed / V_MAX_BOOST, 0, 1);
      driveAccel += 10.5 * (1 - speedRatio * 0.55);
    }

    // Aerodynamic drag & rolling resistance (low enough to hit 230 km/h & 265 km/h boost easily)
    const dragMag =
      0.016 * absFwd + 0.00072 * absFwd * absFwd + (throttle < 0.05 && !s.boosting ? 0.95 * Math.min(1, absFwd) : 0);
    const dragAccel = fwdSpeed >= 0 ? -dragMag : dragMag;

    // Gentle speed trim while holding handbrake (keeps drift juicy without stalling!)
    const hbDrag = handbrake ? (fwdSpeed >= 0 ? -1.4 : 1.4) * Math.min(1, absFwd / 5) : 0;

    fwdSpeed += (driveAccel + dragAccel + hbDrag) * dt;
    if (Math.abs(fwdSpeed) < 0.04 && throttle < 0.01 && brake < 0.01 && !s.boosting) {
      fwdSpeed = 0;
    }

    // Clamp overspeed softly (e.g. exiting boost back down to 230 km/h)
    if (!s.boosting && fwdSpeed > V_MAX_NORMAL) {
      fwdSpeed = Math.max(V_MAX_NORMAL, fwdSpeed - 6.8 * dt);
    }
    if (fwdSpeed > V_MAX_BOOST + 1.5) fwdSpeed = V_MAX_BOOST + 1.5;
    if (fwdSpeed < -V_MAX_REVERSE) fwdSpeed = -V_MAX_REVERSE;

    // Compute current slip angle before deciding drift state
    const speedMag = Math.hypot(fwdSpeed, latSpeed);
    const curSlip = speedMag > 2.0 ? Math.atan2(latSpeed, Math.max(Math.abs(fwdSpeed), 2.0)) : 0;

    // Drift detection & grip blending
    const initiateDrift = handbrake && speedMag > 7.5;
    const powerSlide = !handbrake && speedMag > 22.0 && Math.abs(curSlip) > 0.21 && Math.abs(this.steerSmoothed) > 0.35;
    const drifting = initiateDrift || (this.gripBlend < 0.52 && speedMag > 7.0 && Math.abs(curSlip) > 0.14) || powerSlide;

    const targetGrip = handbrake && speedMag > 7.0 ? 0.0 : drifting ? 0.26 : 1.0;
    const gripSpeed = targetGrip < this.gripBlend ? 8.5 : 3.1; // drop fast into drift, recover smoothly!
    this.gripBlend += (targetGrip - this.gripBlend) * (1 - Math.exp(-gripSpeed * dt));

    // Speed-sensitive steering (agile at low speed, rock-solid at 200+ km/h)
    const highSpeedT = clamp((speedMag - 12) / 52, 0, 1);
    const visualMaxSteer = lerp(0.56, 0.24, highSpeedT);
    s.steerAngle = this.steerSmoothed * visualMaxSteer;

    // Compute target yaw rate (+steer = +yaw = CCW LEFT)
    const speedTurnFactor = clamp(speedMag / 7.5, 0, 1);
    const reverseSign = fwdSpeed < -0.5 ? -1 : 1;
    const baseYawAuthority = lerp(1.75, 0.72, Math.pow(highSpeedT, 0.82));
    let targetYawRate = this.steerSmoothed * baseYawAuthority * speedTurnFactor * reverseSign;

    if (drifting && fwdSpeed > 6.0) {
      // Juicy drift swing + assisted countersteer stability so spins are rare and drifts feel effortless!
      const driftBoost = handbrake ? 0.54 : 0.26;
      targetYawRate *= 1 + driftBoost;

      // Keep car pointing broadly into the slide (soft angle limiter around ~40 deg)
      const absSlip = Math.abs(curSlip);
      if (absSlip > 0.56) {
        // Gentle counter-yaw stabilizing torque
        const over = absSlip - 0.56;
        // Note: positive latSpeed means sliding toward +right (nose turned LEFT / CCW -> +yaw)
        targetYawRate -= Math.sign(curSlip) * over * 3.1;
      }
    }

    // Rebuild world velocity in OLD basis before rotating yaw so momentum naturally creates slip!
    const worldVx = fx * fwdSpeed + rx * latSpeed;
    const worldVz = fz * fwdSpeed + rz * latSpeed;

    // Damped angular velocity
    const yawResp = drifting ? 9.5 : 12.5;
    s.angularVel += (targetYawRate - s.angularVel) * (1 - Math.exp(-yawResp * dt));
    s.yaw = wrapAngle(s.yaw + s.angularVel * dt);

    // Recompute basis after yaw step
    fx = -Math.sin(s.yaw);
    fz = -Math.cos(s.yaw);
    rx = Math.cos(s.yaw);
    rz = -Math.sin(s.yaw);

    // Project preserved world velocity onto NEW car basis -> authentic arcade drift slip!
    let newFwd = worldVx * fx + worldVz * fz;
    let newLat = worldVx * rx + worldVz * rz;

    // Lateral tyre grip: firm on normal driving, loose & controllable during handbrake/drift
    const lateralGripCoeff = lerp(1.65, 11.8, this.gripBlend);
    newLat *= Math.exp(-lateralGripCoeff * dt);

    // Preserve cornering speed under grip AND partial momentum under powered drift so hairpins rip!
    const driftThrottleAssist = drifting && throttle > 0.25 ? 0.52 : 0.18;
    const energyRestore = lerp(driftThrottleAssist, 0.78, this.gripBlend);
    if (energyRestore > 0 && Math.abs(newFwd) > 2.0) {
      const prevMag = Math.hypot(worldVx, worldVz);
      const curMag = Math.hypot(newFwd, newLat);
      if (curMag > 0.1 && prevMag > curMag) {
        const scale = lerp(curMag, prevMag, energyRestore) / curMag;
        newFwd *= scale;
        newLat *= scale;
      }
    }

    // Soft slide limiter keeps sustained handbrake drifts thrilling (~20–40 deg) instead of spinning out
    if (drifting && newFwd > 4.0) {
      const maxLat = Math.max(newFwd * 0.82, 5.0);
      newLat = clamp(newLat, -maxLat, maxLat);
    }

    fwdSpeed = newFwd;
    latSpeed = newLat;

    // Rebuild world velocity
    s.vx = fx * fwdSpeed + rx * latSpeed;
    s.vz = fz * fwdSpeed + rz * latSpeed;

    // Move position
    s.x += s.vx * dt;
    s.z += s.vz * dt;

    // Dual-circle sliding collision against spatial grid (front + rear axle circles)
    let hitIntensity = 0;
    let totalPushX = 0;
    let totalPushZ = 0;
    let hitNx = 0;
    let hitNz = 0;
    let hitWeight = 0;
    let frontHit = false;
    let rearHit = false;

    const frontRes = this.grid.resolveCircleCollision(s.x + fx * CAR_HALF_AXLE, s.z + fz * CAR_HALF_AXLE, CAR_RADIUS);
    if (frontRes.hit) {
      frontHit = true;
      totalPushX += frontRes.pushX;
      totalPushZ += frontRes.pushZ;
      hitNx += frontRes.nx * frontRes.penetration;
      hitNz += frontRes.nz * frontRes.penetration;
      hitWeight += frontRes.penetration;
    }

    const rearRes = this.grid.resolveCircleCollision(
      s.x + totalPushX - fx * CAR_HALF_AXLE,
      s.z + totalPushZ - fz * CAR_HALF_AXLE,
      CAR_RADIUS
    );
    if (rearRes.hit) {
      rearHit = true;
      totalPushX += rearRes.pushX;
      totalPushZ += rearRes.pushZ;
      hitNx += rearRes.nx * rearRes.penetration;
      hitNz += rearRes.nz * rearRes.penetration;
      hitWeight += rearRes.penetration;
    }

    if (hitWeight > 0) {
      s.x += totalPushX;
      s.z += totalPushZ;
      const nLen = Math.hypot(hitNx, hitNz);
      if (nLen > 1e-6) {
        const nx = hitNx / nLen;
        const nz = hitNz / nLen;
        const vn = s.vx * nx + s.vz * nz;
        if (vn < 0) {
          const speedBefore = Math.hypot(s.vx, s.vz);
          const tx = s.vx - vn * nx;
          const tz = s.vz - vn * nz;
          // Angle-dependent tangential friction loss: ~12% glancing .. ~25% head-on
          const impactSin = clamp(-vn / Math.max(speedBefore, 1.0), 0, 1);
          const keepTangent = 1.0 - (0.12 + 0.13 * impactSin);
          const bounce = 0.08;
          s.vx = tx * keepTangent - vn * bounce * nx;
          s.vz = tz * keepTangent - vn * bounce * nz;
          hitIntensity = clamp(-vn / 24, 0.08, 1.0);

          // Gentle glancing torque aligns the car parallel to wall ONLY while nose points into it
          const noseIntoWall = fx * nx + fz * nz;
          if (frontHit && !rearHit && noseIntoWall < -0.04 && speedBefore > 4.0) {
            const cross = fx * nz - fz * nx;
            s.angularVel += clamp(-cross * 2.2, -1.0, 1.0) * 0.18;
          }
        }
      }
    }

    // Recompute final local telemetry
    fwdSpeed = s.vx * fx + s.vz * fz;
    latSpeed = s.vx * rx + s.vz * rz;
    const finalSpeedAbs = Math.hypot(s.vx, s.vz);
    const finalSlip = finalSpeedAbs > 1.8 ? Math.atan2(latSpeed, Math.max(Math.abs(fwdSpeed), 1.8)) : 0;

    // Charge boost during real drifts! (also allow while boosting=false; reward slip even if holding slightly)
    let driftCharge = 0;
    if (drifting && finalSpeedAbs > 8.5 && Math.abs(finalSlip) > 0.11 && !s.boosting) {
      const slipBonus = clamp((Math.abs(finalSlip) - 0.11) / 0.42, 0, 1);
      const speedBonus = clamp(finalSpeedAbs / 38, 0.45, 1.0);
      driftCharge = (20 + 26 * slipBonus) * speedBonus;
      s.boost = Math.min(100, s.boost + driftCharge * dt);
    }

    // Simulated 6-speed gearbox & RPM curve
    let gear = 1;
    if (fwdSpeed < -0.6 || (isReversing && fwdSpeed <= 0.1)) {
      gear = -1;
    } else {
      for (let g = 1; g <= 6; g++) {
        if (fwdSpeed >= GEAR_SPEEDS[g - 1]) gear = g;
      }
    }
    if (gear > this.prevGear && gear > 1) {
      this.shiftBlipTimer = 0.095;
    }
    this.prevGear = gear;
    if (this.shiftBlipTimer > 0) this.shiftBlipTimer = Math.max(0, this.shiftBlipTimer - dt);

    let rpm: number;
    if (gear === -1) {
      rpm = clamp(0.18 + Math.abs(fwdSpeed) / V_MAX_REVERSE * 0.78, 0.15, 0.96);
    } else {
      const lo = GEAR_SPEEDS[gear - 1];
      const hi = GEAR_SPEEDS[gear];
      const band = clamp((fwdSpeed - lo) / Math.max(1, hi - lo), 0, 1);
      rpm = gear === 1 ? 0.14 + band * 0.84 : 0.38 + band * 0.60;
      if (this.shiftBlipTimer > 0) {
        rpm = Math.max(0.28, rpm - 0.18 * (this.shiftBlipTimer / 0.095));
      }
      if (s.boosting) rpm = Math.min(1.0, rpm + 0.06);
    }

    // Suspension pitch & roll (matches carModel.ts right-handed axes!)
    const longAccel = (fwdSpeed - prevFwdSpeed) / dt;
    const latAccel = s.angularVel * fwdSpeed; // >0 turning left -> body leans right (roll < 0)
    const targetPitch = clamp(longAccel * 0.0044 + (s.boosting ? 0.018 : 0), -0.048, 0.058);
    const targetRoll = clamp(-latAccel * 0.0022 - latSpeed * 0.0022, -0.068, 0.068);
    const suspLerp = 1 - Math.exp(-9.5 * dt);
    s.pitch += (targetPitch - s.pitch) * suspLerp;
    s.roll += (targetRoll - s.roll) * suspLerp;

    // Update wheel spin
    s.wheelSpin += (fwdSpeed * dt) / WHEEL_RADIUS;

    s.speed = fwdSpeed;
    s.speedAbs = finalSpeedAbs;
    s.speedKmh = finalSpeedAbs * 3.6;
    s.lateralSpeed = latSpeed;
    s.slipAngle = finalSlip;
    s.gear = gear;
    s.rpm = rpm;
    s.drifting = drifting && finalSpeedAbs > 7.0;
    s.driftCharge = driftCharge;
    s.braking = isBraking || (handbrake && fwdSpeed > 1.0);
    s.reversing = isReversing && fwdSpeed < -0.15;
    s.collided = hitIntensity;

    // Stuck detection
    if ((throttle > 0.25 || brake > 0.25) && finalSpeedAbs < 1.2) {
      s.stuckTimer += dt;
    } else {
      s.stuckTimer = Math.max(0, s.stuckTimer - dt * 2.0);
    }

    // Periodic OSM street lookup (~12 Hz)
    this.streetQueryCooldown -= dt;
    if (this.streetQueryCooldown <= 0) {
      this.streetQueryCooldown = 0.08;
      s.streetName = this.queryStreetName(s.x, s.z);
    }

    // Water & stuck auto-reset check
    let autoReset = false;
    let autoResetReason: 'water' | 'stuck' | null = null;

    if (isInWater(s.x, s.z, this.cityData.water, this.cityData.roads, this.cityData.route)) {
      autoReset = true;
      autoResetReason = 'water';
    } else if (s.stuckTimer > 2.5) {
      autoReset = true;
      autoResetReason = 'stuck';
    }

    if (autoReset && this.lastCheckpoint) {
      this.resetToCheckpoint(this.lastCheckpoint);
    }

    return {
      collided: hitIntensity,
      autoReset,
      autoResetReason,
      streetName: s.streetName,
    };
  }

  private queryStreetName(x: number, z: number): string {
    const route = this.cityData.route;
    let bestDistSq = Infinity;
    let bestStreet = '';

    for (let i = 0; i < route.length; i++) {
      const rp = route[i];
      if (!rp.street) continue;
      const dx = x - rp.x;
      const dz = z - rp.z;
      const dSq = dx * dx + dz * dz;
      const threshold = rp.halfWidth + 16;
      if (dSq < bestDistSq && dSq <= threshold * threshold) {
        bestDistSq = dSq;
        bestStreet = rp.street;
      }
    }
    if (bestStreet) return bestStreet;

    // Fallback to nearest StreetLabel segment
    const streets = this.cityData.streets;
    let labelBestSq = 65 * 65;
    for (let i = 0; i < streets.length; i++) {
      const st = streets[i];
      if (!st.name) continue;
      const pts = st.points;
      for (let j = 0; j < pts.length - 2; j += 2) {
        const x0 = pts[j];
        const z0 = pts[j + 1];
        const dx = pts[j + 2] - x0;
        const dz = pts[j + 3] - z0;
        const lenSq = dx * dx + dz * dz;
        let t = lenSq > 1e-6 ? ((x - x0) * dx + (z - z0) * dz) / lenSq : 0;
        t = clamp(t, 0, 1);
        const px = x0 + dx * t - x;
        const pz = z0 + dz * t - z;
        const dSq = px * px + pz * pz;
        if (dSq < labelBestSq) {
          labelBestSq = dSq;
          bestStreet = st.name;
        }
      }
    }

    return bestStreet || this.currState.streetName || 'Marina Bay';
  }
}
