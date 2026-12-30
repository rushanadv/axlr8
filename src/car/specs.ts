/** Everything that makes one car drive, sound and present differently from another. */
export interface EngineSound {
  /** Crank angles (0..1 of a four-stroke cycle) at which each cylinder fires, and which exhaust bank it feeds. */
  firing: ReadonlyArray<readonly [number, 0 | 1]>;
  /** Exhaust primary/tail lengths in metres: longer is deeper. */
  pipe: number;
  tail: number;
  /** 0..1 amounts of combustion rasp, intake growl and turbo whistle. */
  rasp: number;
  intake: number;
  turbo: number;
}

export interface CarSpec {
  id: 'wedge' | 'gt' | 'apex' | 'kestrel' | 'vandal' | 'razor';
  name: string;
  blurb: string;
  /** Engine power per tonne in W/kg. */
  power: number;
  /** Share of drive sent to the rear wheels (1 = rear-wheel drive). */
  rearDrive: number;
  /** Peak tyre friction, front and rear. */
  gripFront: number;
  gripRear: number;
  /** Downforce in g per (m/s)^2. */
  aero: number;
  drag: number;
  /** Relative engine torque at 0, 1/8 ... 8/8 of the redline. */
  torque: readonly number[];
  /** 0 = instant response, 1 = most of the torque waits for the turbo to spin up. */
  lag: number;
  /** Seconds without drive during a gear change. */
  shift: number;
  /** How much wheel slip traction control allows, normally and once a slide is being held. */
  tcSlip: number;
  tcSlide: number;
  /** How far the car may turn beyond its grip before stability control steps in (1 = not at all). */
  esc: number;
  /** Drift angle (radians) with the wheel straight, and with it turned fully into the slide. */
  driftHold: number;
  driftMax: number;
  /** Extra drive along the direction of travel while drifting (m/s^2 at a right angle). */
  driftPush: number;
  /** Spring stiffness (1/s^2 per corner) and anti-roll bars, front and rear. */
  spring: number;
  barFront: number;
  barRear: number;
  /** Speed at redline in each forward gear (m/s). */
  gears: readonly number[];
  redline: number;
  idle: number;
  sound: EngineSound;
  /** Which recording plays when it is started. */
  start: 'v8' | 'v10' | 'flat6';
}

export const CAR_SPECS: readonly CarSpec[] = [
  {
    id: 'wedge',
    name: 'Wedge 88',
    blurb: 'V8, rear-wheel drive. Loose and loud.',
    power: 262,
    rearDrive: 1,
    gripFront: 1.5,
    gripRear: 1.58,
    aero: 0.00013,
    drag: 0.00058,
    torque: [0.6, 0.76, 0.88, 0.96, 1, 1, 0.97, 0.92, 0.82],
    lag: 0,
    shift: 0.17,
    tcSlip: 0.17,
    tcSlide: 0.21,
    esc: 1.12,
    driftHold: 0.42,
    driftMax: 0.68,
    driftPush: 8,
    spring: 24,
    barFront: 9,
    barRear: 15,
    gears: [21, 32, 43.5, 55, 66.5, 79],
    redline: 7400,
    start: 'v8',
    idle: 950,
    sound: {
      // Cross-plane V8: uneven spacing per bank gives the burble
      firing: [[0, 0], [0.125, 1], [0.25, 1], [0.375, 0], [0.5, 1], [0.625, 0], [0.75, 0], [0.875, 1]],
      pipe: 0.95,
      tail: 2.3,
      rasp: 0.5,
      intake: 0.5,
      turbo: 0,
    },
  },
  {
    id: 'gt',
    name: 'Meridian GT',
    blurb: 'Turbo flat-six, all-wheel drive. Planted and quick.',
    power: 284,
    rearDrive: 0.64,
    gripFront: 1.58,
    gripRear: 1.72,
    aero: 0.00018,
    drag: 0.0006,
    torque: [0.42, 0.55, 0.78, 0.97, 1, 1, 0.98, 0.94, 0.86],
    lag: 0.32,
    shift: 0.08,
    tcSlip: 0.075,
    tcSlide: 0.12,
    esc: 1.02,
    driftHold: 0.27,
    driftMax: 0.46,
    driftPush: 6,
    spring: 30,
    barFront: 15,
    barRear: 14,
    gears: [20, 30.5, 41.5, 53, 65.5, 80],
    redline: 8400,
    start: 'flat6',
    idle: 1050,
    sound: {
      firing: [[0, 0], [0.1667, 1], [0.3333, 0], [0.5, 1], [0.6667, 0], [0.8333, 1]],
      pipe: 0.62,
      tail: 1.45,
      rasp: 0.42,
      intake: 0.65,
      turbo: 0.5,
    },
  },
  {
    id: 'apex',
    name: 'Apex GT90',
    blurb: 'Race car. Huge grip, and it bites if you are clumsy.',
    power: 318,
    rearDrive: 1,
    gripFront: 1.72,
    gripRear: 1.82,
    aero: 0.00042,
    drag: 0.00078,
    torque: [0.4, 0.55, 0.7, 0.84, 0.94, 1, 1, 0.99, 0.95],
    lag: 0,
    shift: 0.05,
    tcSlip: 0.09,
    tcSlide: 0.15,
    esc: 1.05,
    driftHold: 0.3,
    driftMax: 0.5,
    driftPush: 6,
    spring: 38,
    barFront: 18,
    barRear: 17,
    gears: [22, 32, 42.5, 53, 64, 76],
    redline: 9200,
    start: 'v8',
    idle: 1500,
    sound: {
      // Flat-plane V8: the banks take turns, so it screams rather than burbles
      firing: [[0, 0], [0.125, 1], [0.25, 0], [0.375, 1], [0.5, 0], [0.625, 1], [0.75, 0], [0.875, 1]],
      pipe: 0.5,
      tail: 1.1,
      rasp: 0.62,
      intake: 0.75,
      turbo: 0,
    },
  },
  {
    id: 'kestrel',
    name: 'Kestrel R10',
    blurb: 'V10, all-wheel drive. Does everything well.',
    power: 298,
    rearDrive: 0.7,
    gripFront: 1.62,
    gripRear: 1.73,
    aero: 0.00022,
    drag: 0.0006,
    torque: [0.5, 0.64, 0.78, 0.89, 0.96, 1, 1, 0.98, 0.92],
    lag: 0,
    shift: 0.07,
    tcSlip: 0.09,
    tcSlide: 0.14,
    esc: 1.04,
    driftHold: 0.3,
    driftMax: 0.52,
    driftPush: 6.5,
    spring: 31,
    barFront: 15,
    barRear: 15,
    gears: [21, 31.5, 42.5, 54.5, 67.5, 82],
    redline: 8700,
    start: 'v10',
    idle: 1000,
    sound: {
      firing: [[0, 0], [0.1, 1], [0.2, 0], [0.3, 1], [0.4, 0], [0.5, 1], [0.6, 0], [0.7, 1], [0.8, 0], [0.9, 1]],
      pipe: 0.56,
      tail: 1.3,
      rasp: 0.5,
      intake: 0.7,
      turbo: 0,
    },
  },
  {
    id: 'vandal',
    name: 'Vandal V12',
    blurb: 'V12, rear-wheel drive. Sharp, loud and very fast in a straight line.',
    power: 328,
    rearDrive: 1,
    gripFront: 1.58,
    gripRear: 1.68,
    aero: 0.00024,
    drag: 0.00058,
    torque: [0.55, 0.7, 0.83, 0.93, 0.99, 1, 0.99, 0.96, 0.9],
    lag: 0,
    shift: 0.09,
    tcSlip: 0.12,
    tcSlide: 0.18,
    esc: 1.09,
    driftHold: 0.37,
    driftMax: 0.62,
    driftPush: 7.5,
    spring: 28,
    barFront: 13,
    barRear: 16,
    gears: [23, 34.5, 46.5, 59, 73, 89],
    redline: 8500,
    start: 'v10',
    idle: 950,
    sound: {
      // Long pipes: twelve even beats a cycle, but deep
      firing: [[0, 0], [0.0833, 1], [0.1667, 0], [0.25, 1], [0.3333, 0], [0.4167, 1], [0.5, 0], [0.5833, 1], [0.6667, 0], [0.75, 1], [0.8333, 0], [0.9167, 1]],
      pipe: 0.85,
      tail: 2,
      rasp: 0.55,
      intake: 0.6,
      turbo: 0,
    },
  },
  {
    id: 'razor',
    name: 'Razor 63',
    blurb: 'V12 on short pipes, all-wheel drive. The most grip here, and it never shuts up.',
    power: 334,
    rearDrive: 0.76,
    gripFront: 1.74,
    gripRear: 1.84,
    aero: 0.0004,
    drag: 0.00074,
    torque: [0.42, 0.56, 0.7, 0.83, 0.93, 0.99, 1, 1, 0.96],
    lag: 0,
    shift: 0.05,
    tcSlip: 0.1,
    tcSlide: 0.16,
    esc: 1.06,
    driftHold: 0.32,
    driftMax: 0.54,
    driftPush: 6.5,
    spring: 36,
    barFront: 17,
    barRear: 17,
    gears: [22, 32.5, 43.5, 55, 67.5, 81],
    redline: 9600,
    start: 'v10',
    idle: 1300,
    sound: {
      firing: [[0, 0], [0.0833, 1], [0.1667, 0], [0.25, 1], [0.3333, 0], [0.4167, 1], [0.5, 0], [0.5833, 1], [0.6667, 0], [0.75, 1], [0.8333, 0], [0.9167, 1]],
      pipe: 0.42,
      tail: 0.95,
      rasp: 0.6,
      intake: 0.8,
      turbo: 0,
    },
  },
];
