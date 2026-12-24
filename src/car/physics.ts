import type { CarInput, CarState, CheckpointDef, CityData } from '../types';
import { SpatialGrid, isInWater } from './spatialGrid';
import { CAR_SPECS, type CarSpec } from './specs';

export const FIXED_DT = 1 / 120;

const V_MAX_REVERSE = 16;
const WHEEL_RADIUS = 0.34;
const CAR_HALF_AXLE = 1.24;    // dual-circle collision matches 4.55m x 2.08m body
const CAR_RADIUS = 1.04;

const G = 9.81;
const CG_FRONT = 1.36;         // centre of gravity to front axle (m)
const CG_REAR = 1.26;
const WHEELBASE = CG_FRONT + CG_REAR;
const CG_HEIGHT = 0.42;
const YAW_INERTIA = 1.75;      // radius of gyration squared (m^2)
const SLIP_PEAK = 0.125;       // slip angle of peak grip, about 7 degrees
const SHIFT_TIME = 0.16;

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

/** Tyre side force, normalised: rises to 1 at SLIP_PEAK, then falls away gently as the tyre slides. */
function tyreCurve(slip: number): number {
  return Math.sin(1.38 * Math.atan(2.16 * (slip / SLIP_PEAK)));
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
  private spec: CarSpec = CAR_SPECS[0];
  private gear = 1;
  private shiftTimer = 0;
  private steerInput = 0;
  private slideTime = 0;
  private longAccel = 0;
  private pitchVel = 0;
  private rollVel = 0;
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

  public setSpec(spec: CarSpec): void {
    this.spec = spec;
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

    this.gear = 1;
    this.shiftTimer = 0;
    this.steerInput = 0;
    this.slideTime = 0;
    this.longAccel = 0;
    this.pitchVel = 0;
    this.rollVel = 0;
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
      // Let the driver rev against the clutch on the grid
      this.currState.rpm = lerp(this.currState.rpm, 0.13 + input.throttle * 0.62, 1 - Math.exp(-6 * clampedDt));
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

    // Car basis matching src/types.ts convention (yaw=0 -> -Z, +yaw CCW left)
    let fx = -Math.sin(s.yaw);
    let fz = -Math.cos(s.yaw);
    let rx = Math.cos(s.yaw);
    let rz = -Math.sin(s.yaw);
    const u = s.vx * fx + s.vz * fz; // forward speed
    const v = s.vx * rx + s.vz * rz; // sideways speed, + = right
    const w = s.angularVel;
    const spec = this.spec;
    const speedMag = Math.hypot(u, v);
    const isReversing = brake > 0.01 && u < 0.6 && throttle < 0.05;

    // --- Steering -----------------------------------------------------------
    // Keys are on/off, so the wheel turns at a human rate: quick in town, calmer at speed, quickest to centre.
    const fast = clamp((speedMag - 8) / 50, 0, 1);
    const returning = Math.abs(steerIn) < Math.abs(this.steerInput) || steerIn * this.steerInput < 0;
    const steerRate = (returning ? lerp(7.5, 6.0, fast) : lerp(4.6, 2.7, fast)) * dt;
    this.steerInput += clamp(steerIn - this.steerInput, -steerRate, steerRate);

    // Lock is limited to what the front tyres can use at this speed, so full key means full grip, not a plough.
    const usable = SLIP_PEAK * 1.02 + (WHEELBASE * spec.gripFront * G) / Math.max(speedMag * speedMag, 20);
    const maxSteer = Math.min(0.56, usable);
    // Castor: the wheels swing toward the direction of travel, which catches slides without hiding them.
    const travel = u > 4 ? Math.atan2(v - w * CG_FRONT, u) : 0;
    const beyond = Math.sign(travel) * Math.max(0, Math.abs(travel) - 0.045);
    // Holding steering into the slide with the power on keeps it alive; easing off lets it straighten.
    const holding = this.steerInput * travel > 0 ? Math.abs(this.steerInput) * throttle : 0;
    const castor = clamp(-beyond * (handbrake ? 0.3 : lerp(0.85, 0.42 + 0.2 * (1 - spec.rearDrive), holding)), -0.5, 0.5);
    s.steerAngle = clamp(this.steerInput * maxSteer + castor, -0.62, 0.62);
    const steer = s.steerAngle;

    // --- Gearbox ------------------------------------------------------------
    const gears = spec.gears;
    if (this.shiftTimer > 0) this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    if (u < -0.6 || (isReversing && u <= 0.1)) {
      this.gear = -1;
    } else {
      if (this.gear < 1) this.gear = 1;
      const upAt = gears[this.gear - 1] * (throttle > 0.4 ? 0.965 : 0.74);
      if (this.shiftTimer === 0 && this.gear < gears.length && u > upAt && !(s.drifting && throttle > 0.4)) {
        this.gear++;
        this.shiftTimer = SHIFT_TIME;
      } else if (this.shiftTimer === 0 && this.gear > 1 && u < gears[this.gear - 2] * (throttle > 0.4 ? 0.72 : 0.56)) {
        this.gear--;
        this.shiftTimer = SHIFT_TIME * 0.7;
      }
    }
    const gear = this.gear;

    // --- Boost --------------------------------------------------------------
    s.boosting = Boolean(input.boost) && s.boost > 0.25 && brake < 0.5 && u > -1;
    if (s.boosting) s.boost = Math.max(0, s.boost - 24 * dt);

    // --- Weight on each axle (g), from downforce and acceleration ------------
    const down = spec.aero * speedMag * speedMag;
    const shiftG = clamp((this.longAccel / G) * (CG_HEIGHT / WHEELBASE), -0.22, 0.22);
    const loadF = Math.max(0.15, CG_REAR / WHEELBASE - shiftG + down * 0.42);
    const loadR = Math.max(0.15, CG_FRONT / WHEELBASE + shiftG + down * 0.58);
    const capF = spec.gripFront * loadF * G;
    const capR = spec.gripRear * loadR * G;

    // --- Drive and brakes ----------------------------------------------------
    let driveF = 0;
    let driveR = 0;
    let brakeF = 0;
    let brakeR = 0;
    let isBraking = false;
    const pedal = s.boosting ? Math.max(throttle, 0.6) : throttle;
    if (pedal > 0.01 && !isReversing) {
      const rev = gear > 0 ? clamp(u / gears[gear - 1], 0, 1.02) : 0;
      // Torque swells through the mid range and tails off at the limiter
      const pull = gear > 0 ? 0.82 + 0.26 * Math.sin(Math.min(1, rev * 1.12) * Math.PI * 0.62) - 0.14 * rev : 0.8;
      const power = spec.power * (s.boosting ? 1.42 : 1) * pull;
      let force = Math.min(power / Math.max(u, 7), (capF + capR) * 1.1) * pedal;
      if (this.shiftTimer > 0) force *= 0.25;
      if (u < -1) isBraking = true;
      driveR = force * spec.rearDrive;
      driveF = force - driveR;
      // Traction control: lets the tyre work just past its limit, more so once the driver is holding a slide
      driveR = Math.min(driveR, capR * (s.drifting ? 0.94 : 0.8));
      driveF = Math.min(driveF, capF * 0.7);
    }
    if (brake > 0.01) {
      if (isReversing) {
        driveR -= 6.5 * brake * (1 - clamp(-u / V_MAX_REVERSE, 0, 1));
      } else {
        isBraking = true;
        brakeF = capF * 0.92 * brake; // anti-lock keeps these just short of the limit
        brakeR = capR * 0.80 * brake;
      }
    }
    if (pedal < 0.05 && brake < 0.05 && Math.abs(u) > 0.3) brakeR += 0.55 + Math.min(1.5, Math.abs(u) * 0.03);
    if (handbrake) brakeR = Math.max(brakeR, capR * 0.52);

    const dir = u >= 0 ? 1 : -1;
    const stopping = Math.min(1, Math.abs(u) / 0.8);
    const longF = driveF - brakeF * dir * stopping;
    const longR = driveR - brakeR * dir * stopping;

    // --- Side force: each tyre has one budget shared between driving and turning ---
    const au = Math.max(Math.abs(u), 2.5);
    const slipF = Math.atan2(v - w * CG_FRONT, au) + steer * dir;
    const slipR = Math.atan2(v + w * CG_REAR, au);
    const leftF = Math.sqrt(Math.max(0.2, 1 - (longF / capF) ** 2));
    const leftR = handbrake && speedMag > 5 ? 0.4 : Math.sqrt(Math.max(0.24, 1 - (longR / capR) ** 2));
    const sideF = -capF * leftF * tyreCurve(slipF);
    const sideR = -capR * leftR * tyreCurve(slipR);

    const drag = spec.drag * u * Math.abs(u) + 0.012 * u;
    const cosS = Math.cos(steer);
    const sinS = Math.sin(steer);
    const accelU = longF * cosS + sideF * sinS + longR - drag;
    const accelV = sideF * cosS - longF * sinS + sideR;
    let accelW = (-(sideF * cosS - longF * sinS) * CG_FRONT + sideR * CG_REAR) / YAW_INERTIA;

    // Stability control: damps the rotation only past the angle where a slide would become a spin
    const bodySlip = speedMag > 3 ? Math.atan2(v, Math.max(Math.abs(u), 2)) : 0;
    const spin = clamp((Math.abs(bodySlip) - 0.5) / 0.35, 0, 1);
    accelW -= w * (0.35 + spin * 5.5) + bodySlip * spin * 7;

    // --- Integrate in world space ------------------------------------------
    let nu = u;
    let nv = v;
    const wasMoving = Math.abs(u) > 0.02;
    nu += accelU * dt;
    nv += accelV * dt;
    if (wasMoving && nu * u < 0 && pedal < 0.05 && !isReversing) nu = 0;
    s.vx = fx * nu + rx * nv;
    s.vz = fz * nu + rz * nv;
    s.angularVel = clamp(w + accelW * dt, -3.2, 3.2);

    // Below walking pace tyres simply roll where they point
    const roll = 1 - clamp((speedMag - 1.5) / 3, 0, 1);
    if (roll > 0) {
      const rollW = (nu * Math.tan(steer)) / WHEELBASE;
      s.angularVel = lerp(s.angularVel, rollW, roll);
      const rollV = lerp(nv, -rollW * CG_REAR, roll);
      s.vx = fx * nu + rx * rollV;
      s.vz = fz * nu + rz * rollV;
    }

    s.yaw = wrapAngle(s.yaw + s.angularVel * dt);
    fx = -Math.sin(s.yaw);
    fz = -Math.cos(s.yaw);
    rx = Math.cos(s.yaw);
    rz = -Math.sin(s.yaw);
    s.x += s.vx * dt;
    s.z += s.vz * dt;

    this.longAccel += (accelU - this.longAccel) * (1 - Math.exp(-14 * dt));
    if (Math.abs(slipR) > 0.17 && speedMag > 8) this.slideTime = Math.min(0.3, this.slideTime + dt);
    else this.slideTime = Math.max(0, this.slideTime - dt * 1.5);
    const drifting = this.slideTime > 0.08;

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
    const fwdSpeed = s.vx * fx + s.vz * fz;
    const latSpeed = s.vx * rx + s.vz * rz;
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

    // Revs follow the wheels through the gear, with a little flare while the rears are slipping
    let rpm: number;
    const idle = spec.idle / spec.redline;
    if (gear === -1) {
      rpm = clamp(idle + (Math.abs(fwdSpeed) / V_MAX_REVERSE) * 0.55, idle, 0.8);
    } else {
      const launch = gear === 1 ? pedal * 0.42 * (1 - clamp(fwdSpeed / 9, 0, 1)) : 0;
      const slipFlare = drifting && pedal > 0.3 ? 0.08 : 0;
      rpm = clamp(Math.max(idle, fwdSpeed / gears[gear - 1], idle + launch) + slipFlare, idle, 1);
    }
    s.rpm += (rpm - s.rpm) * (1 - Math.exp(-(this.shiftTimer > 0 ? 24 : 34) * dt));

    // The body rides on springs: it leans, dives and settles with a slight overshoot
    const leftAccel = s.angularVel * fwdSpeed;
    const targetPitch = clamp(this.longAccel * 0.0036, -0.06, 0.045);
    const targetRoll = clamp(-leftAccel * 0.0034, -0.075, 0.075);
    this.pitchVel += ((targetPitch - s.pitch) * 105 - this.pitchVel * 11.5) * dt;
    this.rollVel += ((targetRoll - s.roll) * 88 - this.rollVel * 10) * dt;
    s.pitch += this.pitchVel * dt;
    s.roll += this.rollVel * dt;

    // Update wheel spin
    s.wheelSpin += (fwdSpeed * dt) / WHEEL_RADIUS;

    s.speed = fwdSpeed;
    s.speedAbs = finalSpeedAbs;
    s.speedKmh = finalSpeedAbs * 3.6;
    s.lateralSpeed = latSpeed;
    s.slipAngle = finalSlip;
    s.gear = gear;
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
