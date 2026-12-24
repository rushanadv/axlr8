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
  id: 'wedge' | 'gt';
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
  /** Speed at redline in each forward gear (m/s). */
  gears: readonly number[];
  redline: number;
  idle: number;
  sound: EngineSound;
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
    gears: [21, 32, 43.5, 55, 66.5, 79],
    redline: 7400,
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
    gears: [20, 30.5, 41.5, 53, 65.5, 80],
    redline: 8400,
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
];
