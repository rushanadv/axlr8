/**
 * Shared contracts for axlr8.
 *
 * Coordinate system (right-handed, metres around the centre of the track's map):
 *   +X = East, -X = West
 *   +Z = South, -Z = North
 *   +Y = Up (heights are relative to the shore road; the lake lies at y = -2.2)
 *
 * Yaw / heading convention (matches Three.js Object3D.rotation.y):
 *   yaw = 0 faces -Z (North).
 *   +yaw rotates CCW from above (left, toward -X West).
 *   forward = (-sin(yaw), 0, -cos(yaw))
 *   right   = ( cos(yaw), 0, -sin(yaw))
 *   Car model MUST be authored with its nose toward -Z and tail-light bar toward +Z.
 */

/** Flat interleaved [x0, z0, x1, z1, ...] polygon ring (metres). */
export type FlatRing = number[];

/** Something solid that stands on the ground. */
export interface Wall {
  outer: FlatRing;
  height: number;
  /** Height of the ground it stands on (m), where one road passes over another. */
  groundY?: number;
  /** Something that is not always there: see SpatialGrid.setPart. */
  part?: number;
}

export interface CityBuilding extends Wall {
  /** Decides its colours and the shape of its roof. */
  seed: number;
  /** [minX, minZ, maxX, maxZ] */
  bbox: [number, number, number, number];
}

/** A road that crosses or meets the lap. */
export interface CityRoad {
  points: FlatRing;
  width: number;
}

export interface CityPolygon {
  outer: FlatRing;
  holes?: FlatRing[];
}

/** Heights on a square grid, row by row from the north-west corner: base64 of 16-bit decimetres. */
export interface HeightGrid {
  x0: number;
  z0: number;
  cell: number;
  cols: number;
  rows: number;
  heights: string;
}

/** Where the lap runs through the hill, in metres along it. */
export interface Tunnel {
  from: number;
  to: number;
}

/** Left out only by scripts/lap-data.ts, which measures the cars on flat ground. */
export interface MountainData {
  near: HeightGrid;
  far: HeightGrid;
  /** Mt Fuji and where its summit is, 17 km away. */
  fuji: HeightGrid & { x: number; z: number };
  tunnels: Tunnel[];
  /** Height of the lap's zero above the sea (m). */
  seaLevel: number;
  /** How built-up the land is, one digit 0..9 for each square. */
  town: { x0: number; z0: number; cell: number; cols: number; rows: number; density: string };
  /** Every building as a box: x, z, half length, half width, height (negative if `buildings` has it too), turn in hundredths. */
  roofs: string;
}

export interface RoutePoint {
  x: number;
  z: number;
  /** Height of the road (m); missing on flat tracks. */
  y?: number;
  /** Cumulative arc length in metres from start line. */
  s: number;
  /** Unit tangent along anticlockwise racing direction. */
  tx: number;
  tz: number;
  /** Half the width of the road here: 12 m where the street has room, less between close walls. */
  halfWidth: number;
  /** Signed curvature (rad/m); high magnitude = sharp corner for chevrons. */
  curvature: number;
  /** OSM street name at this point. */
  street: string;
}

export interface CheckpointDef {
  index: number;
  x: number;
  z: number;
  y?: number;
  /** Tangent direction (forward through gate). */
  tx: number;
  tz: number;
  /** Yaw aligned to tangent (Three.js rotation.y). */
  yaw: number;
  halfWidth: number;
  s: number;
  street: string;
  isFinish: boolean;
}

export interface CityBarrier {
  /** Closed or open polyline of soft barrier vertices [x0, z0, x1, z1, ...]. */
  points: FlatRing;
  closed?: boolean;
  /** Height of each vertex (m), for a map where one road passes over another. */
  y?: number[];
  /** Stretches that can be opened, by the vertex they start at. */
  gate?: boolean[];
}

export interface CityData {
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  /** Height of the lake. */
  waterY: number;
  routeLength: number;
  buildings: CityBuilding[];
  roads: CityRoad[];
  water: CityPolygon[];
  route: RoutePoint[];
  checkpoints: CheckpointDef[];
  mountain?: MountainData;
}

export interface CarInput {
  throttle: number;   // 0..1
  brake: number;      // 0..1
  steer: number;      // -1 (right) .. +1 (left)  [matches +yaw CCW]
  handbrake: boolean;
}

export interface CarState {
  x: number;
  z: number;
  y: number;
  vx: number;
  vz: number;
  yaw: number;
  angularVel: number;
  speed: number;       // signed forward speed (m/s)
  speedAbs: number;    // magnitude (m/s)
  speedKmh: number;    // true speed over the ground, which is what the dial shows
  lateralSpeed: number;
  slipAngle: number;   // radians
  steerAngle: number;  // front wheel visual steer (radians)
  /** Per wheel, in the order front-left, front-right, rear-left, rear-right. */
  wheelSpin: number[];  // cumulative rotation (radians)
  wheelSlip: number[];  // how far past its grip each tyre is: 1 = at the limit
  wheelLift: number[];  // height above its resting place (m)
  heave: number;        // body height above its resting place (m)
  slopeX: number;       // rise of the road per metre toward +x
  slopeZ: number;       // and toward +z
  along: number;        // metres along the lap (mountain tracks only)
  surface: number;      // roughest surface under the car (see car/surface.ts)
  gear: number;        // 1..6 (or -1 reverse)
  rpm: number;         // 0..1 normalised within gear band
  drifting: boolean;
  braking: boolean;
  reversing: boolean;
  pitch: number;       // body dive/squat (radians)
  roll: number;        // body roll (radians)
  collided: number;    // impact intensity 0..1 this step
  stuckTimer: number;
  checkpointIndex: number;
  streetName: string;
}

export type GameMode = 'lot' | 'countdown' | 'racing' | 'paused' | 'results';
export type QualityTier = 'high' | 'low';

export interface LapResult {
  lapTimeMs: number;
  bestTimeMs: number | null;
  isNewBest: boolean;
  splitsMs: number[];
  topSpeedKmh: number;
}
