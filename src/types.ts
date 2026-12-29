/**
 * Shared contracts for axlr8.
 *
 * Coordinate system (right-handed, metres around the centre of the track's map):
 *   +X = East, -X = West
 *   +Z = South, -Z = North
 *   +Y = Up (drivable road plane is y = 0; bay water is y = -2.2)
 *
 * Yaw / heading convention (matches Three.js Object3D.rotation.y):
 *   yaw = 0 faces -Z (North).
 *   +yaw rotates CCW from above (left, toward -X West).
 *   forward = (-sin(yaw), 0, -cos(yaw))
 *   right   = ( cos(yaw), 0, -sin(yaw))
 *   Car model MUST be authored with its nose toward -Z and tail-light bar toward +Z.
 */

export interface CityBounds {
  south: number;
  west: number;
  north: number;
  east: number;
  centerLat: number;
  centerLon: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  width: number;
  depth: number;
}

/** Flat interleaved [x0, z0, x1, z1, ...] polygon ring (metres). */
export type FlatRing = number[];

export interface CityBuilding {
  id: string;
  /** Something that is not always there: see SpatialGrid.setPart. */
  part?: number;
  /** Outer footprint ring, flat [x0, z0, ...] (CCW or CW, handled by earcut). */
  outer: FlatRing;
  /** Optional hole rings inside outer footprint. */
  holes?: FlatRing[];
  /** Base elevation in metres (0 for ground buildings, >0 for elevated building:part). */
  minHeight: number;
  /** Height of the ground it stands on (m), for a map where one road passes over another. */
  groundY?: number;
  /** Top elevation in metres (must be > minHeight). */
  height: number;
  /** Building classification for subtle shader/material variation. */
  kind: 'tower' | 'commercial' | 'civic' | 'residential' | 'heritage' | 'other';
  /** Optional name from OSM (never used to draw real brand logos). */
  name?: string;
  /** What OSM says the place is, where it changes how the building should look. */
  use?: 'shophouse' | 'hdb' | 'mall';
  /** Wall and roof colours from OSM, 0xrrggbb. */
  color?: number;
  roofColor?: number;
  /** Tiled, sloping roof. */
  pitched?: boolean;
  /** Housing block number, painted on its end walls. */
  block?: string;
  /** Deterministic seed derived from id for procedural facades. */
  seed: number;
  /** Axis-aligned bounding box [minX, minZ, maxX, maxZ]. */
  bbox: [number, number, number, number];
  /** Whether this footprint participates in 2D vehicle collision (false for floating parts / tiny canopies). */
  collidable: boolean;
}

export interface CityRoad {
  id: string;
  name?: string;
  highway: string;
  /** Flat interleaved [x0, z0, x1, z1, ...] polyline. */
  points: FlatRing;
  /** Total road width in metres. */
  width: number;
  /** True if this segment is a bridge over water. */
  bridge?: boolean;
  /** True if this road is elevated scenery only (e.g. ECP / Sheares Viaduct). */
  elevated?: boolean;
  /** Elevation height in metres (0 for drivable roads). */
  elevation?: number;
  /** True if this road segment belongs to the main racing route. */
  isRoute?: boolean;
  /** One-way direction (+1 forward, -1 reverse, 0 two-way). */
  oneway?: number;
  /** True if road surface should be painted as a drivable apron/track. */
  drivable: boolean;
}

export interface CityPolygon {
  id: string;
  outer: FlatRing;
  holes?: FlatRing[];
  kind?: string;
  name?: string;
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

/** Something the lap passes through or over. Distances are metres along the lap. */
export type Structure =
  | { kind: 'tunnel'; from: number; to: number }
  | { kind: 'lakeBridge'; from: number; to: number };

/** Only mountain tracks have this; everywhere else the ground is flat. */
export interface MountainData {
  near: HeightGrid;
  far: HeightGrid;
  /** Mt Fuji and where its summit is, 17 km away. */
  fuji: HeightGrid & { x: number; z: number };
  structures: Structure[];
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
  /** True when passing over water (bridge deck). */
  bridge: boolean;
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

export interface LandmarkAnchor {
  key: 'mbs' | 'artscience' | 'flyer' | 'esplanade' | 'merlion' | 'supertrees';
  x: number;
  z: number;
  yaw: number;
  scale?: number;
  /** Actual OSM tower points (optional, e.g. 3 MBS towers or multiple Supertree positions). */
  points?: Array<{ x: number; z: number; height?: number; yaw?: number }>;
}

export interface CityBarrier {
  /** Closed or open polyline of soft barrier vertices [x0, z0, x1, z1, ...]. */
  points: FlatRing;
  kind: 'edge' | 'waterfront' | 'bridge' | 'rail';
  closed?: boolean;
  /** Height of each vertex (m), for a map where one road passes over another. */
  y?: number[];
  /** Stretches that can be opened, by the vertex they start at. */
  gate?: boolean[];
}

export interface StreetLabel {
  name: string;
  points: FlatRing;
  width: number;
}

/** Street furniture OSM knows about. `s` is metres along the lap; positions are flat [x0, z0, ...] lists. */
export interface StreetDetails {
  trees: number[];
  benches: number[];
  crossings: number[];
  signals: number[];
  stops: Array<{ s: number; side: 1 | -1; name: string }>;
}

export interface CityData {
  version: number;
  bounds: CityBounds;
  waterY: number;
  routeLength: number;
  buildings: CityBuilding[];
  roads: CityRoad[];
  water: CityPolygon[];
  parks: CityPolygon[];
  route: RoutePoint[];
  checkpoints: CheckpointDef[];
  landmarks: LandmarkAnchor[];
  barriers: CityBarrier[];
  streets: StreetLabel[];
  details: StreetDetails;
  mountain?: MountainData;
  /** Stats embedded by build-city.mjs for verification & diagnostics. */
  stats: {
    buildingCount: number;
    partCount: number;
    trimmedBuildings: number;
    suppressedBuildings: number;
    roadCount: number;
    waterCount: number;
    parkCount: number;
    routeLengthM: number;
    minRouteWidthM: number;
    checkpointCount: number;
    landmarkHeights: Record<string, number>;
  };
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
