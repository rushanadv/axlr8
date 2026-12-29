import type { CarInput, CarState, CheckpointDef, CityData } from '../types';
import { SpatialGrid, isInWater } from './spatialGrid';
import { CAR_SPECS, type CarSpec } from './specs';
import { ROAD, SURFACES, SurfaceMap } from './surface';
import { RoadHeight } from '../game/roadHeight';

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
const SLIP_RATIO_PEAK = 0.11;  // wheelspin or lock-up fraction of peak grip
const HALF_TRACK = 0.8;
const PITCH_INERTIA = 1.6;     // radii of gyration squared (m^2)
const ROLL_INERTIA = 0.36;
const WHEEL_MASS = 0.02;       // rotating inertia of one wheel as a share of the car's mass
const ENGINE_MASS = 0.07;
/** Longest frame that is still simulated in full. Longer ones only happen after the tab was hidden. */
const MAX_FRAME = 0.25;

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

/** Tyre force, normalised: rises to 1 at its peak slip, then falls away gently as the tyre slides. */
function tyreCurve(slip: number): number {
  return Math.sin(1.38 * Math.atan(2.16 * slip));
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
    wheelSpin: [0, 0, 0, 0],
    wheelSlip: [0, 0, 0, 0],
    wheelLift: [0, 0, 0, 0],
    heave: 0,
    slopeX: 0,
    slopeZ: 0,
    along: 0,
    surface: ROAD,
    gear: 1,
    rpm: 0.14,
    drifting: false,
    braking: false,
    reversing: false,
    pitch: 0,
    roll: 0,
    collided: 0,
    stuckTimer: 0,
    checkpointIndex: 0,
    streetName: '',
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
  for (let i = 0; i < 4; i++) {
    dst.wheelSpin[i] = src.wheelSpin[i];
    dst.wheelSlip[i] = src.wheelSlip[i];
    dst.wheelLift[i] = src.wheelLift[i];
  }
  dst.heave = src.heave;
  dst.slopeX = src.slopeX;
  dst.slopeZ = src.slopeZ;
  dst.along = src.along;
  dst.surface = src.surface;
  dst.gear = src.gear;
  dst.rpm = src.rpm;
  dst.drifting = src.drifting;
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
 * Fixed 120 Hz four-wheel car: every tyre has its own load, spin, slip and surface, the body rides on
 * springs, and an engine with a torque curve drives through a gearbox and a limited-slip differential.
 * Assists sit on top (traction control, anti-lock, castor, spin control), then wall collisions and resets.
 */
export class CarPhysics {
  private readonly cityData: CityData;
  private readonly grid: SpatialGrid;
  private readonly prevState: CarState;
  private readonly currState: CarState;
  private readonly interpState: CarState;

  private accumulator = 0;
  private spec: CarSpec = CAR_SPECS[0];
  private manual = false;
  private gear = 1;
  private shiftTimer = 0;
  private steerInput = 0;
  private slideTime = 0;
  /** 0..1: how far the car has settled into a drift that the driver is holding on the throttle. */
  private drift = 0;
  /** Seconds the wheel has been left straight during it. */
  private handsOff = 0;
  /** Seconds left in which the car, just off the handbrake or out of a drift, is easily thrown into the next one. */
  private loose = 0;
  /** Speed of each tyre's tread (m/s): equals ground speed when rolling, more when spinning, less when locking. */
  private readonly tread = [0, 0, 0, 0];
  private readonly ground = [0, 0, 0, 0];
  private readonly load = [0, 0, 0, 0];
  private readonly wheelGrip = [1, 1, 1, 1];
  private heaveVel = 0;
  private pitchVel = 0;
  private rollVel = 0;
  private spool = 0;
  private readonly surfaces: SurfaceMap;
  /** Null where the ground is flat. */
  private readonly road: RoadHeight | null;
  /** Vertical push from crests and dips (m/s^2). */
  private roadPush = 0;
  private streetQueryCooldown = 0;
  private lastCheckpoint: CheckpointDef | null = null;
  private framePeakCollision = 0;

  constructor(cityData: CityData, spatialGrid?: SpatialGrid) {
    this.cityData = cityData;
    this.grid = spatialGrid ?? new SpatialGrid(cityData.buildings, cityData.barriers);
    this.surfaces = new SurfaceMap(cityData);
    this.road = cityData.mountain ? new RoadHeight(cityData) : null;
    this.prevState = createInitialState();
    this.currState = createInitialState();
    this.interpState = createInitialState();

    if (cityData.checkpoints.length > 0) {
      this.resetToCheckpoint(cityData.checkpoints[0]);
    }
  }

  public getSpatialGrid(): SpatialGrid {
    return this.grid;
  }

  public setSpec(spec: CarSpec): void {
    this.spec = spec;
  }

  public setManual(manual: boolean): void {
    this.manual = manual;
  }

  public isManual(): boolean {
    return this.manual;
  }

  /** Manual upshift (P): R -> 1 -> 2 -> ... -> top gear. */
  public shiftUp(): boolean {
    if (!this.manual) return false;
    if (this.gear < 1) {
      this.gear = 1;
      this.shiftTimer = this.spec.shift * 0.7;
      this.currState.gear = this.gear;
      return true;
    }
    if (this.gear >= this.spec.gears.length) return false;
    this.gear++;
    this.shiftTimer = this.spec.shift;
    this.currState.gear = this.gear;
    return true;
  }

  /** Manual downshift (L): top gear -> ... -> 1 -> R (when nearly stopped). */
  public shiftDown(): boolean {
    if (!this.manual) return false;
    if (this.gear > 1) {
      this.gear--;
      this.shiftTimer = this.spec.shift * 0.7;
      this.currState.gear = this.gear;
      return true;
    }
    if (this.gear === 1 && this.currState.speed < 1.5) {
      this.gear = -1;
      this.shiftTimer = this.spec.shift * 0.7;
      this.currState.gear = this.gear;
      return true;
    }
    return false;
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
    for (let i = 0; i < 4; i++) {
      o.wheelSpin[i] = lerp(p.wheelSpin[i], c.wheelSpin[i], alpha);
      o.wheelSlip[i] = c.wheelSlip[i];
      o.wheelLift[i] = lerp(p.wheelLift[i], c.wheelLift[i], alpha);
    }
    o.heave = lerp(p.heave, c.heave, alpha);
    o.slopeX = lerp(p.slopeX, c.slopeX, alpha);
    o.slopeZ = lerp(p.slopeZ, c.slopeZ, alpha);
    o.along = c.along;
    o.surface = c.surface;
    o.gear = c.gear;
    o.rpm = lerp(p.rpm, c.rpm, alpha);
    o.drifting = c.drifting;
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

  /** Puts the car somewhere at a given speed, already rolling in the right gear. */
  public place(x: number, z: number, yaw: number, speed: number): void {
    const s = this.currState;
    s.x = x;
    s.z = z;
    s.yaw = yaw;
    s.vx = -Math.sin(yaw) * speed;
    s.vz = -Math.cos(yaw) * speed;
    s.angularVel = 0;
    s.speed = s.speedAbs = speed;
    s.speedKmh = speed * 3.6;
    this.tread.fill(speed);
    this.drift = 0;
    this.loose = 0;
    this.gear = 1;
    while (this.gear < this.spec.gears.length && this.spec.gears[this.gear - 1] * 0.9 < speed) this.gear++;
    s.gear = this.gear;
    this.settle(s);
    copyState(this.prevState, s);
  }

  /** Puts the car on the road's surface after it was moved by hand. */
  private settle(s: CarState): void {
    this.road?.forget();
    this.roadPush = 0;
    this.followRoad(s);
  }

  private followRoad(s: CarState): number {
    if (!this.road) return 0;
    const spot = this.road.at(s.x, s.z);
    s.y = spot.y;
    s.slopeX = spot.slopeX;
    s.slopeZ = spot.slopeZ;
    s.along = spot.s;
    return spot.bend;
  }

  public setLastCheckpoint(cp: CheckpointDef): void {
    this.lastCheckpoint = cp;
    this.currState.checkpointIndex = cp.index;
  }

  public resetToCheckpoint(cp: CheckpointDef): void {
    this.lastCheckpoint = cp;
    const s = this.currState;

    s.x = cp.x;
    s.z = cp.z;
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
    s.heave = 0;
    s.surface = ROAD;
    s.wheelSlip.fill(0);
    s.wheelLift.fill(0);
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
    this.drift = 0;
    this.loose = 0;
    this.tread.fill(0);
    this.ground.fill(0);
    this.heaveVel = 0;
    this.spool = 0;
    this.pitchVel = 0;
    this.rollVel = 0;
    this.accumulator = 0;
    this.framePeakCollision = 0;
    this.streetQueryCooldown = 0;
    this.settle(s);

    copyState(this.prevState, s);
    copyState(this.interpState, s);
  }

  /**
   * Advances simulation using fixed 120 Hz substeps.
   * Pass active=false during countdown/pause/title so car stays parked while still keeping clean state.
   */
  public update(dt: number, input: CarInput, active = true): PhysicsStepResult {
    const clampedDt = clamp(dt, 0, MAX_FRAME);
    this.framePeakCollision = 0;

    if (!active) {
      copyState(this.prevState, this.currState);
      this.currState.collided = 0;
      this.currState.drifting = false;
      this.currState.braking = input.brake > 0.1;
      // Gently settle suspension pitch/roll
      const settle = 1 - Math.exp(-8 * clampedDt);
      this.currState.pitch = lerp(this.currState.pitch, 0, settle);
      this.currState.roll = lerp(this.currState.roll, 0, settle);
      this.currState.heave = lerp(this.currState.heave, 0, settle);
      this.currState.steerAngle = lerp(this.currState.steerAngle, input.steer * 0.42, settle);
      // Let the driver rev against the clutch on the grid
      this.currState.rpm = lerp(this.currState.rpm, 0.13 + input.throttle * 0.62, 1 - Math.exp(-6 * clampedDt));
      this.accumulator = 0;
      return { collided: 0, autoReset: false, autoResetReason: null, streetName: this.currState.streetName };
    }

    this.accumulator += clampedDt;
    let autoReset = false;
    let autoResetReason: 'water' | 'stuck' | null = null;

    while (this.accumulator >= FIXED_DT) {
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
    // Keys are on/off, so the wheel turns quickly at low speed for sharp corners and calmly at high speed.
    const fast = clamp((speedMag - 8) / 50, 0, 1);
    const highSpeed = clamp((speedMag - 18) / 46, 0, 1);
    const returning = Math.abs(steerIn) < Math.abs(this.steerInput) || steerIn * this.steerInput < 0;
    const steerRate = (returning ? lerp(8.5, 5.4, fast) : lerp(6.8, 1.9, fast)) * dt;
    this.steerInput += clamp(steerIn - this.steerInput, -steerRate, steerRate);

    // Sharp lock and full front bite at low speed; progressively narrower lock and wider arcs at high speed.
    const slipBudget = SLIP_PEAK * lerp(1.15, 0.42, highSpeed);
    const usable = slipBudget + (WHEELBASE * spec.gripFront * G * lerp(1.25, 0.65, highSpeed)) / Math.max(speedMag * speedMag, 12);
    const maxSteer = Math.min(0.68, usable);
    // Castor: the wheels swing toward the direction of travel, which catches slides without hiding them.
    const travel = u > 4 ? Math.atan2(v - w * CG_FRONT, u) : 0;
    const beyond = Math.sign(travel) * Math.max(0, Math.abs(travel) - 0.045);
    // Holding steering into the slide with the power on keeps it alive; easing off lets it straighten.
    const holding = this.steerInput * travel > 0 ? Math.abs(this.steerInput) * throttle : 0;
    const castor = clamp(-beyond * (handbrake ? 0.3 : lerp(0.85, 0.42 + 0.2 * (1 - spec.rearDrive), holding)), -0.5, 0.5);
    // A big enough slide with the power on becomes a drift; closing the throttle or straightening up ends it.
    const slide = speedMag > 3 && u > 0 ? Math.atan2(v, u) : 0;
    const way = Math.sign(slide);
    const into = this.steerInput * way; // +1 steering into the slide, -1 on opposite lock
    this.loose = this.drift > 0.5 ? 0.9 : handbrake && speedMag > 8 ? 0.6 : Math.max(0, this.loose - dt);
    const entry = this.loose > 0 && into > 0.5 ? 0.03 : 0.24;
    const keep = throttle > 0.3 && speedMag > 8 && Math.abs(slide) > (this.drift > 0.05 ? Math.min(entry, 0.07) : entry);
    this.handsOff = this.drift > 0 && Math.abs(this.steerInput) < 0.15 ? this.handsOff + dt : 0;
    this.drift = clamp(this.drift + (keep ? 5 : handbrake ? 0 : -3.2) * dt, 0, 1);
    // While it lasts the front wheels follow the direction of travel, turned in just enough to pull the nose round
    const follow = -travel + way * (0.075 + 0.05 * into);
    s.steerAngle = clamp(lerp(this.steerInput * maxSteer + castor, follow, this.drift), -0.72, 0.72);
    const steer = s.steerAngle;

    // --- Gearbox ------------------------------------------------------------
    const gears = spec.gears;
    if (this.shiftTimer > 0) this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    if (this.manual) {
      if (isReversing && u <= 0.1) {
        this.gear = -1;
      } else if (this.gear < 1 && u >= -0.6 && throttle > 0.05) {
        this.gear = 1;
      }
    } else if (u < -0.6 || (isReversing && u <= 0.1)) {
      this.gear = -1;
    } else {
      if (this.gear < 1) this.gear = 1;
      const upAt = gears[this.gear - 1] * (throttle > 0.4 ? 0.965 : 0.74);
      if (this.shiftTimer === 0 && this.gear < gears.length && u > upAt && !(s.drifting && throttle > 0.4)) {
        this.gear++;
        this.shiftTimer = spec.shift;
      } else if (this.shiftTimer === 0 && this.gear > 1 && u < gears[this.gear - 2] * (throttle > 0.4 ? 0.72 : 0.56)) {
        this.gear--;
        this.shiftTimer = spec.shift * 0.7;
      }
    }
    const gear = this.gear;

    // --- Tyre loads: each corner is a spring, a damper and its share of an anti-roll bar ---
    const downforce = spec.aero * speedMag * speedMag * G;
    const load = this.load;
    const ground = this.ground;
    const squash = [0, 0, 0, 0];
    let roughest = ROAD;
    let offRoadDrag = 0;
    for (let i = 0; i < 4; i++) {
      const ax = i < 2 ? CG_FRONT : -CG_REAR;
      const sx = i % 2 ? HALF_TRACK : -HALF_TRACK;
      const px = s.x + fx * ax + rx * sx;
      const pz = s.z + fz * ax + rz * sx;
      const kind = this.surfaces.at(px, pz);
      const surf = SURFACES[kind];
      if (kind > roughest) roughest = kind;
      this.wheelGrip[i] = surf.grip;
      offRoadDrag += surf.drag * 0.25;
      // Tread rubber rounds off the sharpest bumps
      const height = surf.bump * Math.sin(px * surf.pitch * 2.1 + 0.7 * Math.sin(pz * surf.pitch)) * Math.sin(pz * surf.pitch * 1.7 + 1.3);
      const was = ground[i];
      ground[i] += (height - was) * 0.4;
      const body = s.heave + s.pitch * ax + s.roll * sx;
      const bodyVel = this.heaveVel + this.pitchVel * ax + this.rollVel * sx;
      squash[i] = ground[i] - body;
      const spring = spec.spring * squash[i] + spec.spring * 0.105 * ((ground[i] - was) / dt - bodyVel);
      const rest = ((i < 2 ? CG_REAR : CG_FRONT) / WHEELBASE) * G * 0.5;
      load[i] = rest + spring;
    }
    for (const [l, bar] of [[0, spec.barFront], [2, spec.barRear]] as const) {
      const twist = (squash[l] - squash[l + 1]) * bar;
      load[l] += twist;
      load[l + 1] -= twist;
    }
    let lift = -G - this.roadPush; // a crest drops away under the car, a dip pushes up into it
    let pitchPush = 0;
    let rollPush = 0;
    for (let i = 0; i < 4; i++) {
      load[i] = Math.max(0, load[i]);
      lift += load[i];
      pitchPush += load[i] * (i < 2 ? CG_FRONT : -CG_REAR);
      rollPush += load[i] * (i % 2 ? HALF_TRACK : -HALF_TRACK);
      load[i] += downforce * (i < 2 ? 0.21 : 0.29);
    }

    // --- Engine: torque curve, turbo lag, gear ratio, clutch slip off the line ---
    const treadSpeed = this.tread;
    const rearSpeed = (treadSpeed[2] + treadSpeed[3]) / 2;
    const frontSpeed = (treadSpeed[0] + treadSpeed[1]) / 2;
    const drivenSpeed = lerp(frontSpeed, rearSpeed, spec.rearDrive >= 1 ? 1 : 0.5);
    const ratio = gear > 0 ? gears[gear - 1] : V_MAX_REVERSE;
    const pedal = isReversing ? 0 : throttle;
    const rev = Math.max(Math.abs(drivenSpeed) / ratio, gear === 1 ? 0.22 + 0.26 * pedal : 0.12);
    const boostTarget = pedal * clamp((rev - 0.16) / 0.26, 0, 1);
    this.spool += (boostTarget - this.spool) * (1 - Math.exp(-(boostTarget > this.spool ? 3.4 : 5) * dt));
    let drive = 0;
    if (pedal > 0.01 && gear > 0) {
      const r = clamp(rev, 0, 1) * 8;
      const k = Math.min(7, Math.floor(r));
      const torque = lerp(spec.torque[k], spec.torque[k + 1], r - k) * (1 - spec.lag * (1 - this.spool));
      if (rev > 1.04) {
        drive = -Math.sign(u) * (0.35 + 0.9 * Math.min(rev, 1.4)) * Math.min(3, 79 / ratio) * 0.5;
      } else {
        drive = rev > 1.01 ? 0 : (spec.power * torque * pedal) / (ratio * 0.84);
      }
      if (this.shiftTimer > 0) drive = 0;
    } else if (isReversing) {
      drive = -6.5 * brake * (1 - clamp(-u / V_MAX_REVERSE, 0, 1));
    } else if (gear > 0 && Math.abs(u) > 1) {
      drive = -Math.sign(u) * (0.35 + 0.9 * rev) * Math.min(3, 79 / ratio) * 0.5; // engine braking
    }

    // --- Each tyre: spin, slip in both directions, one shared grip budget ----------
    let isBraking = false;
    if (brake > 0.01 && !isReversing) isBraking = true;
    if (pedal > 0.01 && u < -1) isBraking = true;
    const cosS = Math.cos(steer);
    const sinS = Math.sin(steer);
    const locked = handbrake && speedMag > 1;
    let accelU = 0;
    let accelV = 0;
    let accelW = 0;
    let rearSlip = 0;
    for (let i = 0; i < 4; i++) {
      const front = i < 2;
      const ax = front ? CG_FRONT : -CG_REAR;
      const sx = i % 2 ? HALF_TRACK : -HALF_TRACK;
      // Ground velocity under this tyre, turned into its own rolling and sideways directions (+yaw is left)
      const gu = u + w * sx;
      const gv = v - w * ax;
      const roll = front ? gu * cosS - gv * sinS : gu;
      const side = front ? gu * sinS + gv * cosS : gv;
      const restLoad = ((front ? CG_REAR : CG_FRONT) / WHEELBASE) * G * 0.5;
      const mu = (front ? spec.gripFront : spec.gripRear) * this.wheelGrip[i] * clamp(1.06 - 0.06 * (load[i] / restLoad), 0.8, 1.04);
      const cap = Math.max(0.05, mu * load[i]);
      const ref = Math.max(Math.abs(roll), 3);
      const sideSlip = Math.atan2(side, Math.max(Math.abs(roll), 2.5)) / SLIP_PEAK;

      // Drive torque through the differential
      const share = (front ? 1 - spec.rearDrive : spec.rearDrive) * 0.5;
      const other = treadSpeed[i ^ 1];
      let torque = 0;
      let inertia = WHEEL_MASS;
      if (share > 0) {
        torque = drive * share + (other - treadSpeed[i]) * (front ? 0.5 : 1.8);
        inertia += (ENGINE_MASS / Math.max(1, Math.abs(gear))) * share;
      }

      // The tread is solved implicitly, so grip holds firm at any speed without jitter
      const before = treadSpeed[i];
      const spinSlip = (before - roll) / ref / SLIP_RATIO_PEAK;
      const rhoWas = Math.max(0.05, Math.hypot(spinSlip, sideSlip));
      const hold = (cap * tyreCurve(rhoWas)) / (rhoWas * SLIP_RATIO_PEAK * ref);
      const give = inertia + dt * hold;
      let next = (before * inertia + dt * (torque + hold * roll)) / give;
      let stop = 0;
      if (isBraking) stop = brake > 0.01 ? cap * 1.5 * brake : cap * pedal;
      if (locked && !front) stop = cap * 3;
      if (stop > 0) next = Math.sign(next) * Math.max(0, Math.abs(next) - (dt * stop) / give);

      // Assists: anti-lock and traction control hold the tread near the slip where the tyre works best
      const dirR = roll >= 0 ? 1 : -1;
      if (stop > 0 && Math.abs(roll) > 1.5) {
        const floor = Math.abs(roll) * (locked && !front ? 0.74 : 0.915);
        if (next * dirR < floor) next = floor * dirR;
      }
      if (pedal > 0.01 && share > 0 && roll > -1) {
        const allow = s.drifting ? lerp(spec.tcSlip, spec.tcSlide, Math.abs(this.steerInput)) : spec.tcSlip;
        next = Math.min(next, Math.max(roll, 0) + Math.max(gear === 1 ? 0.9 : 0.45, allow * ref));
      }
      treadSpeed[i] = next;

      const longSlip = (next - roll) / ref / SLIP_RATIO_PEAK;
      const rho = Math.hypot(longSlip, sideSlip);
      const force = rho > 1e-4 ? (cap * tyreCurve(rho)) / rho : 0;
      const fLong = force * longSlip;
      const fSide = -force * sideSlip;
      const bu = front ? fLong * cosS + fSide * sinS : fLong;
      const bv = front ? -fLong * sinS + fSide * cosS : fSide;
      accelU += bu;
      accelV += bv;
      accelW += (-bv * ax + bu * sx) / YAW_INERTIA;
      s.wheelSlip[i] = speedMag > 1.5 || Math.abs(next) > 2 ? rho : 0;
      if (!front) rearSlip += Math.abs(sideSlip) * SLIP_PEAK * 0.5;
      s.wheelSpin[i] += (next * dt) / WHEEL_RADIUS;
      s.wheelLift[i] = ground[i] + (load[i] <= 0.01 ? -0.04 : 0);
    }
    accelU -= G * (s.slopeX * fx + s.slopeZ * fz);
    accelV -= G * (s.slopeX * rx + s.slopeZ * rz);
    accelU -= spec.drag * u * Math.abs(u) + (offRoadDrag + 0.12) * clamp(u / 2, -1, 1);

    // --- Body motion on the springs -----------------------------------------
    this.heaveVel += lift * dt;
    this.pitchVel += ((pitchPush + accelU * CG_HEIGHT * 1.3) / PITCH_INERTIA) * dt;
    this.rollVel += ((rollPush + accelV * CG_HEIGHT) / ROLL_INERTIA) * dt;
    s.heave = clamp(s.heave + this.heaveVel * dt, -0.09, 0.12);
    s.pitch = clamp(s.pitch + this.pitchVel * dt, -0.08, 0.08);
    s.roll = clamp(s.roll + this.rollVel * dt, -0.11, 0.11);

    // In a drift the wheel sets the angle and the throttle keeps it alive: the car is steered toward that angle
    // instead of being left to spin or snap straight. Opposite lock swings it through to the other side.
    if (this.drift > 0) {
      // Left alone it holds for a moment, long enough to tap the keys, and then straightens itself
      const rest = spec.driftHold * (1 - clamp((this.handsOff - 0.25) / 0.7, 0, 1));
      const angle = way * (into >= 0 ? lerp(rest, spec.driftMax, into) : lerp(rest, -0.12, -into));
      const pathTurn = (accelU * v - accelV * u) / Math.max(speedMag * speedMag, 25);
      const wanted = 22 * (angle - slide) - 8.5 * (w - pathTurn);
      accelW = lerp(accelW, clamp(wanted, -14, 14), this.drift * 0.9);
      // Spinning rear tyres push along the slide, so an angle costs some speed but not all of it
      const push = this.drift * throttle * spec.driftPush * Math.abs(Math.sin(slide));
      accelU += (push * u) / speedMag;
      accelV += (push * v) / speedMag;
    }

    // Stability control: a full key at speed would swing the nose round faster than the tyres can bend the path.
    // Turning beyond what the grip can hold is braked away, gently in town and firmly on a fast road. The handbrake
    // and a held drift switch it off.
    if (u > 6 && !handbrake) {
      const hold = (spec.gripFront * G + spec.aero * speedMag * speedMag * G) / speedMag;
      const extra = Math.max(0, Math.abs(w) - hold * spec.esc * lerp(1.08, 0.72, highSpeed));
      accelW -= Math.sign(w) * extra * lerp(4, 16, fast) * (1 - this.drift) * (this.loose > 0 ? 0.35 : 1);
    }

    // Spin control: damps the rotation only past the angle where a slide would become a spin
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
    if (pedal < 0.05 && !isReversing && Math.abs(nu) < 0.15 && Math.abs(nv) < 0.15) nu = nv = 0;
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

    if (rearSlip > 0.17 && speedMag > 8) this.slideTime = Math.min(0.3, this.slideTime + dt);
    else this.slideTime = Math.max(0, this.slideTime - dt * 1.5);
    const drifting = this.slideTime > 0.08;

    // Dual-circle sliding collision against spatial grid (front + rear axle circles)
    let hitIntensity = 0;
    for (const reach of [CAR_HALF_AXLE, -CAR_HALF_AXLE]) {
      const res = this.grid.resolveCircleCollision(s.x + fx * reach, s.z + fz * reach, CAR_RADIUS);
      if (!res.hit) continue;
      s.x += res.pushX;
      s.z += res.pushZ;
      const { nx, nz } = res;
      // Velocity of that end of the car, including its rotation
      const ex = s.vx - rx * reach * s.angularVel;
      const ez = s.vz - rz * reach * s.angularVel;
      const vn = ex * nx + ez * nz;
      if (vn >= 0) continue;
      // An off-centre hit also turns the car, so glancing blows deflect it instead of stopping it dead
      const armN = -(rx * nx + rz * nz) * reach;
      const push = (-1.12 * vn) / (1 + (armN * armN) / YAW_INERTIA);
      const tx = -nz;
      const tz = nx;
      const vt = ex * tx + ez * tz;
      const armT = -(rx * tx + rz * tz) * reach;
      const scrape = clamp(-vt / (1 + (armT * armT) / YAW_INERTIA), -0.22 * push, 0.22 * push);
      s.vx += nx * push + tx * scrape;
      s.vz += nz * push + tz * scrape;
      s.angularVel = clamp(s.angularVel + (armN * push + armT * scrape) / YAW_INERTIA, -3.2, 3.2);
      hitIntensity = Math.max(hitIntensity, clamp(-vn / 24, 0.08, 1));
    }

    if (this.road) {
      const bend = this.followRoad(s);
      const along = s.vx * s.vx + s.vz * s.vz;
      this.roadPush += (clamp(along * bend, -5.5, 5.5) - this.roadPush) * (1 - Math.exp(-14 * dt));
    }

    // Recompute final local telemetry
    const fwdSpeed = s.vx * fx + s.vz * fz;
    const latSpeed = s.vx * rx + s.vz * rz;
    const finalSpeedAbs = Math.hypot(s.vx, s.vz);
    const finalSlip = finalSpeedAbs > 1.8 ? Math.atan2(latSpeed, Math.max(Math.abs(fwdSpeed), 1.8)) : 0;

    // Revs follow the driven wheels through the gear, so wheelspin and gear changes are heard
    const idle = spec.idle / spec.redline;
    const rpm = gear === -1 ? clamp(idle + (Math.abs(fwdSpeed) / V_MAX_REVERSE) * 0.55, idle, 0.8) : clamp(rev, idle, 1);
    s.rpm += (rpm - s.rpm) * (1 - Math.exp(-(this.shiftTimer > 0 ? 24 : 34) * dt));

    s.speed = fwdSpeed;
    s.speedAbs = finalSpeedAbs;
    s.speedKmh = finalSpeedAbs * 3.6;
    s.lateralSpeed = latSpeed;
    s.slipAngle = finalSlip;
    s.gear = gear;
    s.drifting = drifting && finalSpeedAbs > 7.0;
    s.surface = roughest;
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

    return bestStreet || this.currState.streetName;
  }
}
