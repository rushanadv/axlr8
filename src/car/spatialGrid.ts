import { GATE_PART } from '../game/lot';
import type { CityBarrier, CityBuilding, CityPolygon, CityRoad, FlatRing, RoutePoint } from '../types';

export interface CollisionResult {
  hit: boolean;
  pushX: number;
  pushZ: number;
  nx: number;
  nz: number;
  penetration: number;
  isBarrier: boolean;
}

export interface RaycastHit {
  t: number;
  x: number;
  z: number;
  nx: number;
  nz: number;
}

export interface RaycastOptions {
  /** Whether low roadside/waterfront barriers block the ray (default: false). */
  includeBarriers?: boolean;
  /** Minimum building height required to block camera rays (default: 3.5 m). */
  minBuildingHeight?: number;
  /** Height the ray runs at: walls on another level are ignored. */
  y?: number;
}

/** Walls this much above or below belong to another road (m). */
const LEVEL = 9;

const CELL_SIZE = 24;
const CELL_OFFSET = 4096;
const CELL_MASK = 0x1fff; // supports coords within ~±98 km

interface WaterCacheEntry {
  bbox: [number, number, number, number];
  holesBbox: Array<[number, number, number, number]>;
}

interface BridgeRoadEntry {
  points: FlatRing;
  halfWidthPad: number;
  bbox: [number, number, number, number];
}

const waterCache = new WeakMap<CityPolygon[], WaterCacheEntry[]>();
const bridgeRoadCache = new WeakMap<CityRoad[], BridgeRoadEntry[]>();

function computeRingBbox(ring: FlatRing): [number, number, number, number] {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < ring.length; i += 2) {
    const x = ring[i];
    const z = ring[i + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return [minX, minZ, maxX, maxZ];
}

function pointInRing(x: number, z: number, ring: FlatRing): boolean {
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
    const xi = ring[i];
    const zi = ring[i + 1];
    const xj = ring[j];
    const zj = ring[j + 1];
    const intersect = (zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointNearPolyline(x: number, z: number, pts: FlatRing, maxDist: number): boolean {
  const maxDistSq = maxDist * maxDist;
  for (let i = 0; i < pts.length - 2; i += 2) {
    const x0 = pts[i];
    const z0 = pts[i + 1];
    const dx = pts[i + 2] - x0;
    const dz = pts[i + 3] - z0;
    const lenSq = dx * dx + dz * dz;
    let t = 0;
    if (lenSq > 1e-6) {
      t = ((x - x0) * dx + (z - z0) * dz) / lenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
    }
    const px = x0 + dx * t - x;
    const pz = z0 + dz * t - z;
    if (px * px + pz * pz <= maxDistSq) return true;
  }
  return false;
}

/**
 * Returns true if (x, z) lies inside any water polygon and NOT on a bridge deck.
 */
export function isInWater(
  x: number,
  z: number,
  waterPolys: CityPolygon[],
  roadPolys: CityRoad[],
  routePoints?: RoutePoint[]
): boolean {
  if (!waterPolys || waterPolys.length === 0) return false;

  // Quick check: if on a bridge route segment, car is safely above water
  if (routePoints) {
    for (let i = 0; i < routePoints.length; i++) {
      const rp = routePoints[i];
      if (!rp.bridge) continue;
      const dx = x - rp.x;
      const dz = z - rp.z;
      const r = rp.halfWidth + 2.2;
      if (dx * dx + dz * dz <= r * r) return false;
    }
  }

  // Check OSM bridge road polylines (cached bboxes)
  let bridges = bridgeRoadCache.get(roadPolys);
  if (!bridges) {
    bridges = [];
    for (let i = 0; i < roadPolys.length; i++) {
      const road = roadPolys[i];
      if (!road.bridge || road.elevated || road.drivable === false) continue;
      const halfWidthPad = Math.max(4, road.width * 0.5) + 1.8;
      const bb = computeRingBbox(road.points);
      bridges.push({
        points: road.points,
        halfWidthPad,
        bbox: [bb[0] - halfWidthPad, bb[1] - halfWidthPad, bb[2] + halfWidthPad, bb[3] + halfWidthPad],
      });
    }
    bridgeRoadCache.set(roadPolys, bridges);
  }
  for (let i = 0; i < bridges.length; i++) {
    const b = bridges[i];
    if (x < b.bbox[0] || x > b.bbox[2] || z < b.bbox[1] || z > b.bbox[3]) continue;
    if (pointNearPolyline(x, z, b.points, b.halfWidthPad)) return false;
  }

  // Check water polygons (cached bboxes + hole awareness)
  let waterEntries = waterCache.get(waterPolys);
  if (!waterEntries) {
    waterEntries = waterPolys.map((poly) => ({
      bbox: computeRingBbox(poly.outer),
      holesBbox: poly.holes ? poly.holes.map(computeRingBbox) : [],
    }));
    waterCache.set(waterPolys, waterEntries);
  }
  for (let i = 0; i < waterPolys.length; i++) {
    const e = waterEntries[i];
    if (x < e.bbox[0] || x > e.bbox[2] || z < e.bbox[1] || z > e.bbox[3]) continue;
    const poly = waterPolys[i];
    if (!pointInRing(x, z, poly.outer)) continue;
    let inHole = false;
    if (poly.holes) {
      for (let h = 0; h < poly.holes.length; h++) {
        const hb = e.holesBbox[h];
        if (x < hb[0] || x > hb[2] || z < hb[1] || z > hb[3]) continue;
        if (pointInRing(x, z, poly.holes[h])) {
          inHole = true;
          break;
        }
      }
    }
    if (!inHole) return true;
  }

  return false;
}

/**
 * 2D spatial hash grid indexing collidable building walls and soft roadside/waterfront barriers.
 * Supports smooth iterative circle push-out (no sticking/snagging) and DDA raycasts for chase camera pullback.
 */
export class SpatialGrid {
  private readonly cellSize: number;
  private readonly cells = new Map<number, number[]>();

  private readonly segX0: number[] = [];
  private readonly segZ0: number[] = [];
  private readonly segX1: number[] = [];
  private readonly segZ1: number[] = [];
  private readonly segNx: number[] = [];
  private readonly segNz: number[] = [];
  private readonly segIsBarrier: Uint8Array;
  private readonly segPart: Uint8Array;
  private readonly gone = new Uint8Array(16);
  private readonly segHeight: Float32Array;
  /** Height of the ground at its foot, or NaN where only one level exists. */
  private readonly segY: Float32Array;
  private readonly stamp: Int32Array;
  private currentStamp = 0;
  private segCount = 0;

  constructor(buildings: CityBuilding[], barriers: CityBarrier[], cellSize = CELL_SIZE) {
    this.cellSize = cellSize;

    // Pre-estimate segment capacity for flat typed arrays
    let est = 0;
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      if (!b.collidable || b.minHeight >= 2.5) continue;
      est += Math.floor(b.outer.length / 2);
    }
    for (let i = 0; i < barriers.length; i++) {
      const bar = barriers[i];
      const verts = Math.floor(bar.points.length / 2);
      est += bar.closed ? verts : Math.max(0, verts - 1);
    }

    const cap = Math.max(1, est);
    this.segIsBarrier = new Uint8Array(cap);
    this.segPart = new Uint8Array(cap);
    this.segHeight = new Float32Array(cap);
    this.segY = new Float32Array(cap);
    this.stamp = new Int32Array(cap);

    // Insert collidable building outer footprints
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      if (!b.collidable || b.minHeight >= 2.5) continue;
      const ring = b.outer;
      const n = ring.length;
      if (n < 6) continue;
      const h = b.height - b.minHeight;
      for (let j = 0; j < n; j += 2) {
        const k = (j + 2) % n;
        this.addSegment(ring[j], ring[j + 1], ring[k], ring[k + 1], false, h, b.groundY);
        if (b.part) this.segPart[this.segCount - 1] = b.part;
      }
    }

    // Insert barrier polyline segments
    for (let i = 0; i < barriers.length; i++) {
      const bar = barriers[i];
      const pts = bar.points;
      const n = pts.length;
      if (n < 4) continue;
      const limit = bar.closed ? n : n - 2;
      for (let j = 0; j < limit; j += 2) {
        const k = (j + 2) % n;
        this.addSegment(pts[j], pts[j + 1], pts[k], pts[k + 1], true, 1.2, bar.y?.[j / 2]);
        if (bar.gate?.[j / 2]) this.segPart[this.segCount - 1] = GATE_PART;
      }
    }
  }

  /** Puts a part of the map in place, or takes it away. */
  public setPart(part: number, there: boolean): void {
    this.gone[part] = there ? 0 : 1;
  }

  public getSegmentCount(): number {
    return this.segCount;
  }

  private packCell(cx: number, cz: number): number {
    return ((cx + CELL_OFFSET) & CELL_MASK) | (((cz + CELL_OFFSET) & CELL_MASK) << 13);
  }

  private addSegment(x0: number, z0: number, x1: number, z1: number, isBarrier: boolean, height: number, y = NaN): void {
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (len < 0.05) return;

    const id = this.segCount++;
    this.segX0.push(x0);
    this.segZ0.push(z0);
    this.segX1.push(x1);
    this.segZ1.push(z1);
    this.segNx.push(-dz / len);
    this.segNz.push(dx / len);
    this.segIsBarrier[id] = isBarrier ? 1 : 0;
    this.segHeight[id] = height;
    this.segY[id] = y;

    const inv = 1 / this.cellSize;
    const minCx = Math.floor(Math.min(x0, x1) * inv);
    const maxCx = Math.floor(Math.max(x0, x1) * inv);
    const minCz = Math.floor(Math.min(z0, z1) * inv);
    const maxCz = Math.floor(Math.max(z0, z1) * inv);

    for (let cz = minCz; cz <= maxCz; cz++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const key = this.packCell(cx, cz);
        let bucket = this.cells.get(key);
        if (!bucket) {
          bucket = [];
          this.cells.set(key, bucket);
        }
        bucket.push(id);
      }
    }
  }

  /**
   * Resolves overlap between a circle (x, z, radius) and nearby walls/barriers.
   * Performs up to 3 relaxation passes so multi-wall corners resolve cleanly without sticking.
   */
  public resolveCircleCollision(x: number, z: number, radius: number, y = NaN): CollisionResult {
    let curX = x;
    let curZ = z;
    let hit = false;
    let hitBarrier = false;
    let maxPen = 0;
    let accNx = 0;
    let accNz = 0;
    const rSq = radius * radius;
    const inv = 1 / this.cellSize;

    for (let pass = 0; pass < 3; pass++) {
      const stampVal = ++this.currentStamp;
      const minCx = Math.floor((curX - radius) * inv);
      const maxCx = Math.floor((curX + radius) * inv);
      const minCz = Math.floor((curZ - radius) * inv);
      const maxCz = Math.floor((curZ + radius) * inv);
      let passHit = false;

      for (let cz = minCz; cz <= maxCz; cz++) {
        for (let cx = minCx; cx <= maxCx; cx++) {
          const bucket = this.cells.get(this.packCell(cx, cz));
          if (!bucket) continue;

          for (let b = 0; b < bucket.length; b++) {
            const id = bucket[b];
            if (this.stamp[id] === stampVal) continue;
            this.stamp[id] = stampVal;
            if (Math.abs(this.segY[id] - y) > LEVEL || this.gone[this.segPart[id]]) continue;

            const x0 = this.segX0[id];
            const z0 = this.segZ0[id];
            const sx = this.segX1[id] - x0;
            const sz = this.segZ1[id] - z0;
            const lenSq = sx * sx + sz * sz;
            let t = ((curX - x0) * sx + (curZ - z0) * sz) / lenSq;
            if (t < 0) t = 0;
            else if (t > 1) t = 1;

            const dx = curX - (x0 + sx * t);
            const dz = curZ - (z0 + sz * t);
            const dSq = dx * dx + dz * dz;
            if (dSq >= rSq) continue;

            let nx: number;
            let nz: number;
            let dist: number;
            if (dSq > 1e-10) {
              dist = Math.sqrt(dSq);
              nx = dx / dist;
              nz = dz / dist;
            } else {
              dist = 0;
              nx = this.segNx[id];
              nz = this.segNz[id];
            }

            const pen = radius - dist;
            curX += nx * pen;
            curZ += nz * pen;
            hit = true;
            passHit = true;
            if (this.segIsBarrier[id] === 1) hitBarrier = true;
            if (pen > maxPen) maxPen = pen;
            accNx += nx * pen;
            accNz += nz * pen;
          }
        }
      }

      if (!passHit) break;
    }

    if (!hit) {
      return { hit: false, pushX: 0, pushZ: 0, nx: 0, nz: 0, penetration: 0, isBarrier: false };
    }

    const pushX = curX - x;
    const pushZ = curZ - z;
    let normLen = Math.hypot(pushX, pushZ);
    let nx = 0;
    let nz = 0;
    if (normLen > 1e-6) {
      nx = pushX / normLen;
      nz = pushZ / normLen;
    } else {
      normLen = Math.hypot(accNx, accNz);
      if (normLen > 1e-6) {
        nx = accNx / normLen;
        nz = accNz / normLen;
      }
    }

    return {
      hit: true,
      pushX,
      pushZ,
      nx,
      nz,
      penetration: Math.max(maxPen, Math.hypot(pushX, pushZ)),
      isBarrier: hitBarrier,
    };
  }

  /**
   * 2D DDA raycast against tall building walls (optionally barriers) from (x0, z0) to (x1, z1).
   * Returns earliest hit with parametric t in [0, 1], or null if unobstructed.
   */
  public raycastWalls(x0: number, z0: number, x1: number, z1: number, options?: RaycastOptions): RaycastHit | null {
    const includeBarriers = options?.includeBarriers ?? false;
    const minHeight = options?.minBuildingHeight ?? 3.5;
    const y = options?.y ?? NaN;

    const rdx = x1 - x0;
    const rdz = z1 - z0;
    const rayLenSq = rdx * rdx + rdz * rdz;
    if (rayLenSq < 1e-8) return null;

    const inv = 1 / this.cellSize;
    let cx = Math.floor(x0 * inv);
    let cz = Math.floor(z0 * inv);
    const endCx = Math.floor(x1 * inv);
    const endCz = Math.floor(z1 * inv);

    const stepX = rdx > 0 ? 1 : rdx < 0 ? -1 : 0;
    const stepZ = rdz > 0 ? 1 : rdz < 0 ? -1 : 0;
    const tDeltaX = stepX !== 0 ? Math.abs(this.cellSize / rdx) : Infinity;
    const tDeltaZ = stepZ !== 0 ? Math.abs(this.cellSize / rdz) : Infinity;

    let tMaxX =
      stepX > 0 ? ((cx + 1) * this.cellSize - x0) / rdx : stepX < 0 ? (cx * this.cellSize - x0) / rdx : Infinity;
    let tMaxZ =
      stepZ > 0 ? ((cz + 1) * this.cellSize - z0) / rdz : stepZ < 0 ? (cz * this.cellSize - z0) / rdz : Infinity;

    const stampVal = ++this.currentStamp;
    let bestT = 1.0001;
    let bestNx = 0;
    let bestNz = 0;
    let found = false;

    const maxSteps = Math.abs(endCx - cx) + Math.abs(endCz - cz) + 4;
    for (let step = 0; step <= maxSteps; step++) {
      const bucket = this.cells.get(this.packCell(cx, cz));
      if (bucket) {
        for (let b = 0; b < bucket.length; b++) {
          const id = bucket[b];
          if (this.stamp[id] === stampVal) continue;
          this.stamp[id] = stampVal;
          if (Math.abs(this.segY[id] - y) > LEVEL) continue;

          if (!includeBarriers && this.segIsBarrier[id] === 1) continue;
          if (this.segIsBarrier[id] === 0 && this.segHeight[id] < minHeight) continue;

          const sx0 = this.segX0[id];
          const sz0 = this.segZ0[id];
          const sdx = this.segX1[id] - sx0;
          const sdz = this.segZ1[id] - sz0;

          const denom = rdx * sdz - rdz * sdx;
          if (Math.abs(denom) < 1e-8) continue;

          const qpx = sx0 - x0;
          const qpz = sz0 - z0;
          const t = (qpx * sdz - qpz * sdx) / denom;
          if (t < 0 || t >= bestT) continue;
          const u = (qpx * rdz - qpz * rdx) / denom;
          if (u < 0 || u > 1) continue;

          bestT = t;
          let nx = this.segNx[id];
          let nz = this.segNz[id];
          if (nx * rdx + nz * rdz > 0) {
            nx = -nx;
            nz = -nz;
          }
          bestNx = nx;
          bestNz = nz;
          found = true;
        }
      }

      const cellExitT = Math.min(tMaxX, tMaxZ);
      if (found && bestT <= cellExitT) break;
      if (cx === endCx && cz === endCz) break;

      if (tMaxX < tMaxZ) {
        tMaxX += tDeltaX;
        cx += stepX;
      } else {
        tMaxZ += tDeltaZ;
        cz += stepZ;
      }
      if (Math.min(tMaxX, tMaxZ) > 1.05 && step > 1) break;
    }

    if (!found || bestT > 1) return null;
    return {
      t: bestT,
      x: x0 + rdx * bestT,
      z: z0 + rdz * bestT,
      nx: bestNx,
      nz: bestNz,
    };
  }

  public isInWater(x: number, z: number, waterPolys: CityPolygon[], roadPolys: CityRoad[], routePoints?: RoutePoint[]): boolean {
    return isInWater(x, z, waterPolys, roadPolys, routePoints);
  }
}
