import earcut from 'earcut';
import * as THREE from 'three';
import { DAYLIGHT_GLSL, LAYER_CITY_CASTER, castsShadow, patchDaylight, sunUniforms } from './atmosphere';
import type { CityBuilding, CityData, CityPolygon, CityRoad, FlatRing, RoutePoint } from '../types';

export interface CityMeshHandle {
  group: THREE.Group;
  chunkCount: number;
  dispose: () => void;
}

const CHUNK_SIZE = 240;

const KIND_INDEX: Record<CityBuilding['kind'], number> = {
  tower: 0,
  commercial: 1,
  civic: 2,
  residential: 3,
  heritage: 4,
  other: 5,
};

const BUILDING_VERTEX_SHADER = /* glsl */ `
  attribute float aSeed;
  attribute float aHeight;
  attribute float aKind;
  attribute float aEdge;
  attribute vec2 aFacadeUv;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying vec2 vFacadeUv;
  varying float vSeed;
  varying float vHeight;
  varying float vKind;
  varying float vEdge;

  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vFacadeUv = aFacadeUv;
    vSeed = aSeed;
    vHeight = aHeight;
    vKind = aKind;
    vEdge = aEdge;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const BUILDING_FRAGMENT_SHADER = /* glsl */ `
  ${DAYLIGHT_GLSL}

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying vec2 vFacadeUv;
  varying float vSeed;
  varying float vHeight;
  varying float vKind;
  varying float vEdge;

  float hash11(float p) {
    p = fract(p * 0.1031);
    p *= p + 33.33;
    p *= p + p;
    return fract(p);
  }

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.53);
    return fract(p.x * p.y);
  }

  // Box filtered over the pixel footprint: detail melts into its average instead of shimmering.
  float aaBox(float u, float center, float halfW, float fw) {
    float d = abs(u - center);
    float e = max(fw * 0.7, 0.004);
    float hard = 1.0 - smoothstep(halfW - e, halfW + e, d);
    return mix(hard, min(halfW * 2.0, 1.0), smoothstep(0.35, 0.9, fw));
  }

  void main() {
    vec3 n = normalize(vWorldNormal);
    vec3 v = normalize(cameraPosition - vWorldPos);
    float vis = sunVisibility(vWorldPos, n);
    float s1 = hash11(vSeed * 13.37 + 0.17);
    float s2 = hash11(vSeed * 29.11 + 1.43);
    float s3 = hash11(vSeed * 53.79 + 2.91);
    float s4 = hash11(vSeed * 71.13 + 5.19);
    vec3 col;

    // Painted render and stone in the pale palette the tropics favour
    vec3 stone = mix(vec3(0.62, 0.58, 0.51), vec3(0.70, 0.69, 0.66), s1);
    stone = mix(stone, vec3(0.50, 0.44, 0.37), step(0.78, s2));
    stone = mix(stone, vec3(0.44, 0.46, 0.48), step(0.86, s3));

    if (n.y > 0.55) {
      // Flat roofs: waterproofing panels, stains, plant decks
      vec2 r = vFacadeUv;
      float stain = texture2D(uNoise, r * 0.013).a;
      vec3 roof = mix(vec3(0.34, 0.33, 0.31), vec3(0.50, 0.48, 0.44), stain);
      vec2 g = abs(fract(r / 6.0) - 0.5);
      roof *= 1.0 - 0.18 * smoothstep(0.485, 0.497, max(g.x, g.y));
      float plant = step(0.80, hash21(floor(r / 9.0) + vSeed * 11.0));
      roof = mix(roof, vec3(0.60, 0.61, 0.61), plant * 0.6);
      roof = mix(roof, vec3(0.13, 0.19, 0.07), step(0.84, s4) * smoothstep(0.42, 0.55, stain));
      col = daylight(roof, n, v, 0.9, 0.03, vis, 0.9);
    } else if (vEdge > 0.15) {
      col = daylight(stone * 0.85, n, v, 0.7, 0.04, vis, 0.95);
    } else {
      float tall = smoothstep(35.0, 70.0, vHeight);
      bool heritage = vKind > 3.5 && vKind < 4.5;
      bool homes = vKind > 2.5 && vKind < 3.5;
      bool glassy = !heritage && !homes && (s4 < mix(0.22, 0.74, tall));

      float bayW = heritage ? mix(3.0, 3.8, s1) : homes ? mix(3.2, 4.4, s1) : glassy ? mix(1.4, 1.9, s1) : mix(2.4, 3.6, s1);
      float floorH = heritage ? 4.4 : homes ? 3.1 : mix(3.5, 4.1, s2);
      vec2 cell = vec2(vFacadeUv.x / bayW, vFacadeUv.y / floorH);
      vec2 id = floor(cell);
      vec2 q = fract(cell);
      vec2 fw = fwidth(cell);
      float detail = 1.0 - smoothstep(0.35, 0.9, max(fw.x, fw.y));
      float rnd = hash21(id + vSeed * 13.7);
      float ground = 1.0 - smoothstep(4.6, 5.2, vFacadeUv.y);
      float ao = mix(0.55, 1.0, smoothstep(0.0, 14.0, vWorldPos.y));
      vec3 tangent = normalize(vec3(-n.z, 0.0, n.x));

      // How much of this cell is window, and how deep the reveal around it is
      float halfW = glassy ? 0.47 : heritage ? 0.24 : homes ? 0.40 : mix(0.30, 0.44, s3);
      float halfH = glassy ? mix(0.36, 0.46, s3) : heritage ? 0.32 : homes ? 0.30 : mix(0.24, 0.34, s2);
      float cy = glassy ? 0.54 : 0.52;
      float win = aaBox(q.x, 0.5, halfW, fw.x) * aaBox(q.y, cy, halfH, fw.y);
      float mech = glassy && vHeight > 90.0 ? step(mod(id.y + floor(s1 * 7.0), 16.0), 0.5) * step(4.0, id.y) : 0.0;
      win *= 1.0 - mech;

      // Solid wall: slab edges, weathering streaks, reveal shadow cast by the sun into each opening
      float streak = texture2D(uNoise, vec2(vFacadeUv.x * 0.11, vFacadeUv.y * 0.006) + vSeed).b;
      vec3 wall = glassy ? mix(vec3(0.30, 0.32, 0.34), vec3(0.58, 0.60, 0.61), s2) : stone;
      wall *= 0.86 + 0.26 * streak;
      wall *= 1.0 - 0.14 * aaBox(q.y, 0.02, 0.025, fw.y) * detail;
      wall = mix(wall, vec3(0.20, 0.21, 0.22) * (0.6 + 0.8 * step(0.5, fract(vFacadeUv.y * 1.6))), mech * 0.8);
      if (heritage) {
        float column = aaBox(q.x, 0.0, 0.12, fw.x) + aaBox(q.x, 1.0, 0.12, fw.x);
        wall *= 0.92 + 0.16 * column;
        wall *= 1.0 - 0.3 * aaBox(fract(vFacadeUv.y / 13.2), 0.98, 0.012, fwidth(vFacadeUv.y / 13.2));
      }
      vec3 wallLit = daylight(wall, n, v, glassy ? 0.38 : 0.82, 0.04, vis, ao);

      // Glass: each pane sits a hair off plumb, so reflections break up the way real curtain wall does
      vec3 pn = normalize(n + tangent * (rnd - 0.5) * 0.022 + vec3(0.0, (hash21(id * 1.9 + vSeed) - 0.5) * 0.016, 0.0));
      vec3 r = reflect(-v, pn);
      float fres = 0.05 + 0.95 * pow(1.0 - max(dot(v, pn), 0.0), 5.0);
      float coat = glassy ? mix(0.24, 0.46, s2) : 0.12;
      vec3 tint = mix(vec3(0.62, 0.82, 0.92), vec3(0.70, 0.88, 0.80), step(0.55, s1));
      tint = mix(tint, vec3(0.94, 0.80, 0.62), step(0.86, s1));
      float blind = step(0.70, rnd) * step(1.0 - fract(rnd * 7.3) * 0.8, q.y + 0.1);
      vec3 inside = mix(vec3(0.030, 0.040, 0.046) * tint, vec3(0.30, 0.29, 0.27) * (0.35 + 0.65 * vis), blind * 0.55);
      inside += vec3(0.95, 0.72, 0.42) * 0.10 * step(0.86, fract(rnd * 17.0)) * smoothstep(0.55, 0.9, q.y);
      vec3 glass = inside + cityReflection(r, vSeed) * mix(tint * coat, vec3(1.0), fres);
      float glint = pow(max(dot(r, uSunDir), 0.0), 900.0) * 34.0 + pow(max(dot(r, uSunDir), 0.0), 60.0) * 0.5;
      glass += uSunColor * glint * vis * (coat + fres);

      if (!glassy) {
        // Sun from one side leaves the far jamb and the lintel in shade
        float side = dot(uSunDir, tangent);
        float jamb = smoothstep(0.0, 0.14, side > 0.0 ? (0.5 + halfW) - q.x : q.x - (0.5 - halfW));
        float lintel = smoothstep(0.0, 0.16, (cy + halfH) - q.y);
        glass *= mix(1.0, 0.35 + 0.65 * jamb * lintel, detail);
      }
      if (homes) {
        // Recessed balcony with a pale parapet
        float parapet = aaBox(q.y, 0.17, 0.15, fw.y) * aaBox(q.x, 0.5, 0.44, fw.x);
        wallLit = mix(wallLit, daylight(stone * 1.1, n, v, 0.7, 0.04, vis, 1.0), parapet);
        win *= 1.0 - parapet;
      }
      col = mix(wallLit, glass, win);

      if (ground > 0.0) {
        // Shopfronts and shaded five-foot ways
        float b = vFacadeUv.x / 5.2;
        float bfw = fwidth(b);
        float open = aaBox(fract(b), 0.5, 0.40, bfw) * smoothstep(0.3, 0.5, vFacadeUv.y) * (1.0 - smoothstep(3.7, 3.9, vFacadeUv.y));
        vec3 shop = vec3(0.05, 0.055, 0.06) + vec3(1.0, 0.78, 0.50) * 0.16 * step(0.35, hash21(vec2(floor(b), vSeed * 9.0)));
        shop += cityReflection(reflect(-v, n), vSeed) * (0.08 + fres);
        vec3 base = daylight(stone * 0.9, n, v, 0.8, 0.04, vis, 0.6);
        col = mix(col, mix(base, shop, open), ground);
      }
    }

    col = aerial(max(col, 0.0), vWorldPos);
    gl_FragColor = vec4(min(col, vec3(30.0)), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function ringSignedArea(ring: FlatRing): number {
  let area = 0;
  const n = Math.floor(ring.length / 2);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    area += ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1];
  }
  return area * 0.5;
}

function cleanRing(ring: FlatRing): FlatRing {
  const out: number[] = [];
  const n = Math.floor(ring.length / 2);
  for (let i = 0; i < n; i++) {
    const x = ring[i * 2];
    const z = ring[i * 2 + 1];
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    if (out.length >= 2) {
      const dx = x - out[out.length - 2];
      const dz = z - out[out.length - 1];
      if (dx * dx + dz * dz < 0.0025) continue;
    }
    out.push(x, z);
  }
  if (out.length >= 4) {
    const dx = out[0] - out[out.length - 2];
    const dz = out[1] - out[out.length - 1];
    if (dx * dx + dz * dz < 0.0025) {
      out.pop();
      out.pop();
    }
  }
  return out;
}

function ensureWinding(ring: FlatRing, wantPositiveArea: boolean): FlatRing {
  const area = ringSignedArea(ring);
  if ((wantPositiveArea && area < 0) || (!wantPositiveArea && area > 0)) {
    const rev: number[] = new Array(ring.length);
    const n = ring.length / 2;
    for (let i = 0; i < n; i++) {
      rev[i * 2] = ring[(n - 1 - i) * 2];
      rev[i * 2 + 1] = ring[(n - 1 - i) * 2 + 1];
    }
    return rev;
  }
  return ring;
}

interface ChunkBuffers {
  pos: number[];
  norm: number[];
  uv: number[];
  seed: number[];
  height: number[];
  kind: number[];
  edge: number[];
}

function makeChunkBuffers(): ChunkBuffers {
  return { pos: [], norm: [], uv: [], seed: [], height: [], kind: [], edge: [] };
}

function pushVert(
  buf: ChunkBuffers,
  x: number,
  y: number,
  z: number,
  nx: number,
  ny: number,
  nz: number,
  u: number,
  v: number,
  seed: number,
  height: number,
  kind: number,
  edge: number,
) {
  buf.pos.push(x, y, z);
  buf.norm.push(nx, ny, nz);
  buf.uv.push(u, v);
  buf.seed.push(seed);
  buf.height.push(height);
  buf.kind.push(kind);
  buf.edge.push(edge);
}

function emitBuildingIntoBuffer(buf: ChunkBuffers, b: CityBuilding) {
  const outerClean = cleanRing(b.outer);
  if (outerClean.length < 6) return;
  const rawArea = Math.abs(ringSignedArea(outerClean));
  if (rawArea < 1.0) return;

  const outer = ensureWinding(outerClean, true); // CW in (x,z) viewed from +Y -> outward normal = (dz, 0, -dx)
  const holes: FlatRing[] = [];
  if (b.holes) {
    for (const h of b.holes) {
      const hc = cleanRing(h);
      if (hc.length >= 6 && Math.abs(ringSignedArea(hc)) >= 1.0) {
        holes.push(ensureWinding(hc, false));
      }
    }
  }

  const y0 = b.minHeight;
  const y1 = Math.max(b.height, y0 + 1.5);
  const totalH = y1;
  const seed = b.seed;
  const kind = KIND_INDEX[b.kind] ?? 5;

  const emitWallRing = (ring: FlatRing, isOuter: boolean) => {
    const n = ring.length / 2;
    let arc = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const x0 = ring[i * 2];
      const z0 = ring[i * 2 + 1];
      const x1 = ring[j * 2];
      const z1 = ring[j * 2 + 1];
      const dx = x1 - x0;
      const dz = z1 - z0;
      const segLen = Math.hypot(dx, dz);
      if (segLen < 0.05) continue;

      const nx = dz / segLen;
      const nz = -dx / segLen;
      const u0 = arc;
      const u1 = arc + segLen;
      arc = u1;

      // Winding (a, c, b) and (a, d, c) produces outward normal (dz, 0, -dx)
      pushVert(buf, x0, y0, z0, nx, 0, nz, u0, y0, seed, totalH, kind, 0);
      pushVert(buf, x1, y1, z1, nx, 0, nz, u1, y1, seed, totalH, kind, 0);
      pushVert(buf, x1, y0, z1, nx, 0, nz, u1, y0, seed, totalH, kind, 0);

      pushVert(buf, x0, y0, z0, nx, 0, nz, u0, y0, seed, totalH, kind, 0);
      pushVert(buf, x0, y1, z0, nx, 0, nz, u0, y1, seed, totalH, kind, 0);
      pushVert(buf, x1, y1, z1, nx, 0, nz, u1, y1, seed, totalH, kind, 0);

      if (isOuter) {
        if (y1 >= 10) {
          const ph = Math.min(1.3, 0.45 + y1 * 0.006);
          const ox = nx * 0.08;
          const oz = nz * 0.08;
          pushVert(buf, x0 + ox, y1, z0 + oz, nx, 0, nz, u0, y1, seed, totalH, kind, 0.35);
          pushVert(buf, x1 + ox, y1 + ph, z1 + oz, nx, 0, nz, u1, y1 + ph, seed, totalH, kind, 0.35);
          pushVert(buf, x1 + ox, y1, z1 + oz, nx, 0, nz, u1, y1, seed, totalH, kind, 0.35);

          pushVert(buf, x0 + ox, y1, z0 + oz, nx, 0, nz, u0, y1, seed, totalH, kind, 0.35);
          pushVert(buf, x0 + ox, y1 + ph, z0 + oz, nx, 0, nz, u0, y1 + ph, seed, totalH, kind, 0.35);
          pushVert(buf, x1 + ox, y1 + ph, z1 + oz, nx, 0, nz, u1, y1 + ph, seed, totalH, kind, 0.35);
        }
      }
    }
  };

  emitWallRing(outer, true);
  for (const h of holes) {
    emitWallRing(h, false);
  }

  // Triangulate roof (and optional soffit for elevated building:part)
  const flatCoords: number[] = outer.slice();
  const holeIndices: number[] = [];
  for (const h of holes) {
    holeIndices.push(flatCoords.length / 2);
    for (let i = 0; i < h.length; i++) flatCoords.push(h[i]);
  }
  const indices = earcut(flatCoords, holeIndices.length > 0 ? holeIndices : undefined, 2);

  for (let i = 0; i < indices.length; i += 3) {
    const i0 = indices[i];
    const i1 = indices[i + 1];
    let i2 = indices[i + 2];
    let t1 = i1;
    const x0 = flatCoords[i0 * 2];
    const z0 = flatCoords[i0 * 2 + 1];
    let x1 = flatCoords[t1 * 2];
    let z1 = flatCoords[t1 * 2 + 1];
    let x2 = flatCoords[i2 * 2];
    let z2 = flatCoords[i2 * 2 + 1];

    // Ensure +Y upward facing winding: crossY = (z1 - z0)*(x2 - x0) - (x1 - x0)*(z2 - z0) > 0
    const crossY = (z1 - z0) * (x2 - x0) - (x1 - x0) * (z2 - z0);
    if (Math.abs(crossY) < 1e-6) continue;
    if (crossY < 0) {
      const tmp = t1;
      t1 = i2;
      i2 = tmp;
      x1 = flatCoords[t1 * 2];
      z1 = flatCoords[t1 * 2 + 1];
      x2 = flatCoords[i2 * 2];
      z2 = flatCoords[i2 * 2 + 1];
    }

    pushVert(buf, x0, y1, z0, 0, 1, 0, x0, z0, seed, totalH, kind, 0);
    pushVert(buf, x1, y1, z1, 0, 1, 0, x1, z1, seed, totalH, kind, 0);
    pushVert(buf, x2, y1, z2, 0, 1, 0, x2, z2, seed, totalH, kind, 0);

    // Floating building:part underside soffit so looking up never sees hollow sky
    if (y0 > 3.0) {
      pushVert(buf, x0, y0, z0, 0, -1, 0, x0, z0, seed, totalH, kind, 0);
      pushVert(buf, x2, y0, z2, 0, -1, 0, x2, z2, seed, totalH, kind, 0);
      pushVert(buf, x1, y0, z1, 0, -1, 0, x1, z1, seed, totalH, kind, 0);
    }
  }
}

function triangulateFlatPolygons(polys: CityPolygon[], y: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const norm: number[] = [];
  for (const poly of polys) {
    const outer = cleanRing(poly.outer);
    if (outer.length < 6) continue;
    const flatCoords = outer.slice();
    const holeIndices: number[] = [];
    if (poly.holes) {
      for (const h of poly.holes) {
        const hc = cleanRing(h);
        if (hc.length < 6) continue;
        holeIndices.push(flatCoords.length / 2);
        for (let i = 0; i < hc.length; i++) flatCoords.push(hc[i]);
      }
    }
    const indices = earcut(flatCoords, holeIndices.length > 0 ? holeIndices : undefined, 2);
    for (let i = 0; i < indices.length; i += 3) {
      const i0 = indices[i];
      let i1 = indices[i + 1];
      let i2 = indices[i + 2];
      const x0 = flatCoords[i0 * 2];
      const z0 = flatCoords[i0 * 2 + 1];
      let x1 = flatCoords[i1 * 2];
      let z1 = flatCoords[i1 * 2 + 1];
      let x2 = flatCoords[i2 * 2];
      let z2 = flatCoords[i2 * 2 + 1];
      const crossY = (z1 - z0) * (x2 - x0) - (x1 - x0) * (z2 - z0);
      if (Math.abs(crossY) < 1e-6) continue;
      if (crossY < 0) {
        const t = i1;
        i1 = i2;
        i2 = t;
        x1 = flatCoords[i1 * 2];
        z1 = flatCoords[i1 * 2 + 1];
        x2 = flatCoords[i2 * 2];
        z2 = flatCoords[i2 * 2 + 1];
      }
      pos.push(x0, y, z0, x1, y, z1, x2, y, z2);
      norm.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.computeBoundingSphere();
  return geo;
}

export function pointInRing(x: number, z: number, ring: FlatRing): boolean {
  let inside = false;
  const n = ring.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2];
    const zi = ring[i * 2 + 1];
    const xj = ring[j * 2];
    const zj = ring[j * 2 + 1];
    const intersect = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distToSegmentSq(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax;
  const vz = bz - az;
  const wx = px - ax;
  const wz = pz - az;
  const lenSq = vx * vx + vz * vz;
  if (lenSq < 1e-8) return wx * wx + wz * wz;
  const t = Math.max(0, Math.min(1, (wx * vx + wz * vz) / lenSq));
  const cx = ax + vx * t;
  const cz = az + vz * t;
  const dx = px - cx;
  const dz = pz - cz;
  return dx * dx + dz * dz;
}

export function minDistToRoute(px: number, pz: number, route: RoutePoint[]): number {
  let minSq = Infinity;
  const n = route.length;
  for (let i = 0; i < n; i++) {
    const a = route[i];
    const b = route[(i + 1) % n];
    const dSq = distToSegmentSq(px, pz, a.x, a.z, b.x, b.z);
    if (dSq < minSq) minSq = dSq;
  }
  return Math.sqrt(minSq);
}

export function minDistToDrivableRoads(px: number, pz: number, roads: CityRoad[]): number {
  let minSq = Infinity;
  for (const r of roads) {
    if (!r.drivable || r.elevated) continue;
    const pts = r.points;
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const dSq = distToSegmentSq(px, pz, pts[i], pts[i + 1], pts[i + 2], pts[i + 3]);
      if (dSq < minSq) minSq = dSq;
    }
  }
  return Math.sqrt(minSq);
}

function buildRouteCurbsAndDecks(route: RoutePoint[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const norm: number[] = [];
  const n = route.length;

  const pushQuad = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number,
    nx: number, ny: number, nz: number,
  ) => {
    pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    pos.push(ax, ay, az, cx, cy, cz, dx, dy, dz);
    for (let k = 0; k < 6; k++) norm.push(nx, ny, nz);
  };

  for (let i = 0; i < n; i++) {
    const a = route[i];
    const b = route[(i + 1) % n];

    // Right normals from tangent (tx, tz) -> right = (-tz, tx)
    const arx = -a.tz;
    const arz = a.tx;
    const brx = -b.tz;
    const brz = b.tx;

    const isBridge = a.bridge || b.bridge;
    const curbTop = isBridge ? 0.38 : 0.16;
    const curbBottom = isBridge ? -0.95 : -0.05;
    const innerOff = a.halfWidth + 0.12;
    const outerOff = a.halfWidth + (isBridge ? 1.55 : 2.15);
    const bInnerOff = b.halfWidth + 0.12;
    const bOuterOff = b.halfWidth + (isBridge ? 1.55 : 2.15);

    for (const side of [-1, 1]) {
      const a0x = a.x + arx * side * innerOff;
      const a0z = a.z + arz * side * innerOff;
      const a1x = a.x + arx * side * outerOff;
      const a1z = a.z + arz * side * outerOff;
      const b0x = b.x + brx * side * bInnerOff;
      const b0z = b.z + brz * side * bInnerOff;
      const b1x = b.x + brx * side * bOuterOff;
      const b1z = b.z + brz * side * bOuterOff;

      // Top sidewalk/deck slab
      if (side > 0) {
        pushQuad(a0x, curbTop, a0z, b0x, curbTop, b0z, b1x, curbTop, b1z, a1x, curbTop, a1z, 0, 1, 0);
        // Inner curb face toward road
        pushQuad(a0x, curbBottom, a0z, b0x, curbBottom, b0z, b0x, curbTop, b0z, a0x, curbTop, a0z, -arx, 0, -arz);
        // Outer drop skirt / bridge fascia
        pushQuad(a1x, curbTop, a1z, b1x, curbTop, b1z, b1x, curbBottom, b1z, a1x, curbBottom, a1z, arx, 0, arz);
      } else {
        pushQuad(a1x, curbTop, a1z, b1x, curbTop, b1z, b0x, curbTop, b0z, a0x, curbTop, a0z, 0, 1, 0);
        pushQuad(a0x, curbTop, a0z, b0x, curbTop, b0z, b0x, curbBottom, b0z, a0x, curbBottom, a0z, arx, 0, arz);
        pushQuad(a1x, curbBottom, a1z, b1x, curbBottom, b1z, b1x, curbTop, b1z, a1x, curbTop, a1z, -arx, 0, -arz);
      }
    }

    // Bridge structural deck soffit slab underneath y = 0 so boats/water views see solid bridge underside
    if (isBridge) {
      const sy = -0.95;
      const alx = a.x - arx * (a.halfWidth + 1.55);
      const alz = a.z - arz * (a.halfWidth + 1.55);
      const arpx = a.x + arx * (a.halfWidth + 1.55);
      const arpz = a.z + arz * (a.halfWidth + 1.55);
      const blx = b.x - brx * (b.halfWidth + 1.55);
      const blz = b.z - brz * (b.halfWidth + 1.55);
      const brpx = b.x + brx * (b.halfWidth + 1.55);
      const brpz = b.z + brz * (b.halfWidth + 1.55);
      pushQuad(alx, sy, alz, blx, sy, blz, brpx, sy, brpz, arpx, sy, arpz, 0, -1, 0);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.computeBoundingSphere();
  return geo;
}

function buildElevatedViaducts(data: CityData): {
  group: THREE.Group;
  disposables: Array<{ dispose: () => void }>;
} {
  const group = new THREE.Group();
  group.name = 'ecpViaduct';
  const disposables: Array<{ dispose: () => void }> = [];

  const elevatedRoads = data.roads.filter((r) => r.elevated);
  if (elevatedRoads.length === 0) return { group, disposables };

  const deckPos: number[] = [];
  const deckNorm: number[] = [];
  const pierMatrices: THREE.Matrix4[] = [];
  const archMatrices: THREE.Matrix4[] = [];

  const pushQuad = (
    pArr: number[],
    nArr: number[],
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number,
    nx: number, ny: number, nz: number,
  ) => {
    pArr.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    pArr.push(ax, ay, az, cx, cy, cz, dx, dy, dz);
    for (let k = 0; k < 6; k++) nArr.push(nx, ny, nz);
  };

  const placedPiers: Array<[number, number]> = [];
  const dummy = new THREE.Object3D();

  for (const r of elevatedRoads) {
    const pts = r.points;
    if (pts.length < 4) continue;
    const elev = Math.max(12.5, r.elevation ?? 14);
    const halfW = Math.max(5.5, r.width * 0.5);
    const thickness = 1.6;
    const guardH = 0.95;

    let distSincePier = 22;
    let distSinceArch = 16;

    for (let i = 0; i + 3 < pts.length; i += 2) {
      const ax = pts[i];
      const az = pts[i + 1];
      const bx = pts[i + 2];
      const bz = pts[i + 3];
      const dx = bx - ax;
      const dz = bz - az;
      const segLen = Math.hypot(dx, dz);
      if (segLen < 0.2) continue;

      const tx = dx / segLen;
      const tz = dz / segLen;
      const rx = -tz;
      const rz = tx;

      // Deck top, underside tapered box girder, outer fascias & parapet walls
      const alx = ax - rx * halfW;
      const alz = az - rz * halfW;
      const arx = ax + rx * halfW;
      const arz = az + rz * halfW;
      const blx = bx - rx * halfW;
      const blz = bz - rz * halfW;
      const brx = bx + rx * halfW;
      const brz = bz + rz * halfW;

      const soffitW = halfW * 0.72;
      const salx = ax - rx * soffitW;
      const salz = az - rz * soffitW;
      const sarx = ax + rx * soffitW;
      const sarz = az + rz * soffitW;
      const sblx = bx - rx * soffitW;
      const sblz = bz - rz * soffitW;
      const sbrx = bx + rx * soffitW;
      const sbrz = bz + rz * soffitW;

      const yTop = elev;
      const yBot = elev - thickness;

      // Roadway top
      pushQuad(deckPos, deckNorm, alx, yTop, alz, blx, yTop, blz, brx, yTop, brz, arx, yTop, arz, 0, 1, 0);
      // Girder underside
      pushQuad(deckPos, deckNorm, salx, yBot, salz, sarx, yBot, sarz, sbrx, yBot, sbrz, sblx, yBot, sblz, 0, -1, 0);
      // Angled belly flanks
      pushQuad(deckPos, deckNorm, alx, yTop, alz, salx, yBot, salz, sblx, yBot, sblz, blx, yTop, blz, -rx, -0.5, -rz);
      pushQuad(deckPos, deckNorm, arx, yTop, arz, brx, yTop, brz, sbrx, yBot, sbrz, sarx, yBot, sarz, rx, -0.5, rz);

      // Guardrail sides
      pushQuad(deckPos, deckNorm, alx, yTop + guardH, alz, blx, yTop + guardH, blz, blx, yTop, blz, alx, yTop, alz, -rx, 0, -rz);
      pushQuad(deckPos, deckNorm, arx, yTop, arz, brx, yTop, brz, brx, yTop + guardH, brz, arx, yTop + guardH, arz, rx, 0, rz);

      // Step along segment for overhead arches and safe concrete piers
      const yaw = Math.atan2(-tx, -tz);
      let s = 0;
      while (s < segLen) {
        const remPier = 46 - distSincePier;
        const remArch = 50 - distSinceArch;
        const step = Math.min(remPier, remArch, segLen - s);
        s += step;
        distSincePier += step;
        distSinceArch += step;
        const px = ax + tx * s;
        const pz = az + tz * s;

        if (distSinceArch >= 50) {
          distSinceArch = 0;
          dummy.position.set(px, elev, pz);
          dummy.rotation.set(0, yaw, 0);
          dummy.scale.set(halfW * 2.0 + 0.4, 1, 1);
          dummy.updateMatrix();
          archMatrices.push(dummy.matrix.clone());
        }

        if (distSincePier >= 46) {
          distSincePier = 0;
          // Ensure pier is NEVER on/near the drivable racing route OR any drivable surface road!
          const tooClose = placedPiers.some(([ox, oz]) => (ox - px) ** 2 + (oz - pz) ** 2 < 24 * 24);
          if (
            !tooClose &&
            minDistToRoute(px, pz, data.route) >= 15.0 &&
            minDistToDrivableRoads(px, pz, data.roads) >= 10.0
          ) {
            placedPiers.push([px, pz]);
            const pierH = elev - thickness + 3.2;
            dummy.position.set(px, elev - thickness - pierH * 0.5, pz);
            dummy.rotation.set(0, yaw, 0);
            dummy.scale.set(1, pierH, 1);
            dummy.updateMatrix();
            pierMatrices.push(dummy.matrix.clone());
          }
        }
      }
    }
  }

  if (deckPos.length > 0) {
    const deckGeo = new THREE.BufferGeometry();
    deckGeo.setAttribute('position', new THREE.Float32BufferAttribute(deckPos, 3));
    deckGeo.setAttribute('normal', new THREE.Float32BufferAttribute(deckNorm, 3));
    deckGeo.computeBoundingSphere();
    const deckMat = new THREE.MeshStandardMaterial({
      color: 0xa39c90,
      roughness: 0.9,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    const deckMesh = new THREE.Mesh(deckGeo, deckMat);
    deckMesh.matrixAutoUpdate = false;
    deckMesh.updateMatrix();
    group.add(deckMesh);
    disposables.push(deckGeo, deckMat);
  }

  if (pierMatrices.length > 0) {
    const pierGeo = new THREE.BoxGeometry(2.6, 1.0, 2.1);
    const pierMat = new THREE.MeshStandardMaterial({
      color: 0x9a9388,
      roughness: 0.92,
      metalness: 0,
    });
    const piers = new THREE.InstancedMesh(pierGeo, pierMat, pierMatrices.length);
    for (let i = 0; i < pierMatrices.length; i++) piers.setMatrixAt(i, pierMatrices[i]);
    piers.instanceMatrix.needsUpdate = true;
    piers.computeBoundingSphere();
    group.add(piers);
    disposables.push(pierGeo, pierMat);
  }

  if (archMatrices.length > 0) {
    // Sleek overhead highway lamp arch portal (normalized width = 1.0)
    const archGeoParts: THREE.BufferGeometry[] = [];
    const postL = new THREE.BoxGeometry(0.025, 6.8, 0.28);
    postL.translate(-0.5, 3.4, 0);
    const postR = new THREE.BoxGeometry(0.025, 6.8, 0.28);
    postR.translate(0.5, 3.4, 0);
    const beam = new THREE.BoxGeometry(1.04, 0.24, 0.24);
    beam.translate(0, 6.75, 0);
    archGeoParts.push(postL, postR, beam);

    const apos: number[] = [];
    const anorm: number[] = [];
    for (const part of archGeoParts) {
      const ng = part.index ? part.toNonIndexed() : part;
      const p = ng.attributes.position as THREE.BufferAttribute;
      ng.computeVertexNormals();
      const n = ng.attributes.normal as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) {
        apos.push(p.getX(i), p.getY(i), p.getZ(i));
        anorm.push(n.getX(i), n.getY(i), n.getZ(i));
      }
      if (ng !== part) ng.dispose();
      part.dispose();
    }
    const archGeo = new THREE.BufferGeometry();
    archGeo.setAttribute('position', new THREE.Float32BufferAttribute(apos, 3));
    archGeo.setAttribute('normal', new THREE.Float32BufferAttribute(anorm, 3));
    archGeo.computeBoundingSphere();

    const archMat = new THREE.MeshStandardMaterial({
      color: 0x8d9296,
      roughness: 0.5,
      metalness: 0.6,
    });
    const arches = new THREE.InstancedMesh(archGeo, archMat, archMatrices.length);
    for (let i = 0; i < archMatrices.length; i++) arches.setMatrixAt(i, archMatrices[i]);
    arches.instanceMatrix.needsUpdate = true;
    arches.computeBoundingSphere();
    group.add(arches);
    disposables.push(archGeo, archMat);
  }

  return { group, disposables };
}

export function buildCityMeshes(data: CityData): CityMeshHandle {
  const group = new THREE.Group();
  group.name = 'cityMeshes';

  const disposables: Array<{ dispose: () => void }> = [];

  // ----- 1. Shared Building ShaderMaterial -----
  const buildingMat = new THREE.ShaderMaterial({
    uniforms: { ...sunUniforms },
    vertexShader: BUILDING_VERTEX_SHADER,
    fragmentShader: BUILDING_FRAGMENT_SHADER,
    side: THREE.FrontSide,
  });
  disposables.push(buildingMat);

  // ----- 2. Spatial Chunking (~200 m grid) -----
  const chunkMap = new Map<string, ChunkBuffers>();
  for (const b of data.buildings) {
    const cx = (b.bbox[0] + b.bbox[2]) * 0.5;
    const cz = (b.bbox[1] + b.bbox[3]) * 0.5;
    const key = `${Math.floor(cx / CHUNK_SIZE)},${Math.floor(cz / CHUNK_SIZE)}`;
    let buf = chunkMap.get(key);
    if (!buf) {
      buf = makeChunkBuffers();
      chunkMap.set(key, buf);
    }
    emitBuildingIntoBuffer(buf, b);
  }

  const buildingGroup = new THREE.Group();
  buildingGroup.name = 'buildingChunks';
  let chunkCount = 0;

  for (const [key, buf] of chunkMap.entries()) {
    if (buf.pos.length === 0) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(buf.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(buf.norm, 3));
    geo.setAttribute('aFacadeUv', new THREE.Float32BufferAttribute(buf.uv, 2));
    geo.setAttribute('aSeed', new THREE.Float32BufferAttribute(buf.seed, 1));
    geo.setAttribute('aHeight', new THREE.Float32BufferAttribute(buf.height, 1));
    geo.setAttribute('aKind', new THREE.Float32BufferAttribute(buf.kind, 1));
    geo.setAttribute('aEdge', new THREE.Float32BufferAttribute(buf.edge, 1));
    geo.computeBoundingSphere();
    geo.computeBoundingBox();

    const mesh = new THREE.Mesh(geo, buildingMat);
    mesh.name = `cityChunk_${key}`;
    mesh.frustumCulled = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    buildingGroup.add(mesh);
    disposables.push(geo);
    chunkCount++;
  }
  group.add(buildingGroup);

  // ----- 3. Parks -----
  const parkMat = new THREE.MeshStandardMaterial({
    color: 0x4c6b26,
    roughness: 0.95,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
  });
  patchDaylight(parkMat, (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
      vec4 g1 = texture2D(uNoise, vDayPos.xz * 0.011);
      vec4 g2 = texture2D(uNoise, vDayPos.xz * 0.34);
      diffuseColor.rgb = mix(vec3(0.075, 0.145, 0.030), vec3(0.20, 0.24, 0.065), g1.a * 1.3 - 0.2);
      diffuseColor.rgb *= 0.62 + 0.5 * g2.r + 0.3 * g2.g;`,
    );
  });
  disposables.push(parkMat);
  if (data.parks.length > 0) {
    const parkGeo = triangulateFlatPolygons(data.parks, -0.04);
    const parkMesh = new THREE.Mesh(parkGeo, parkMat);
    parkMesh.name = 'parks';
    group.add(parkMesh);
    disposables.push(parkGeo);
  }

  // ----- 4. Pavements & bridge decks -----
  const curbGeo = buildRouteCurbsAndDecks(data.route);
  const curbMat = new THREE.MeshStandardMaterial({ color: 0xa8a196, roughness: 0.88 });
  patchDaylight(curbMat, (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
      vec2 slab = vDayPos.xz / 0.9;
      vec2 sw = fwidth(slab);
      vec2 joint = smoothstep(vec2(0.47) - sw, vec2(0.49), abs(fract(slab) - 0.5)) * (1.0 - smoothstep(0.2, 0.6, max(sw.x, sw.y)));
      diffuseColor.rgb *= 0.80 + 0.34 * texture2D(uNoise, vDayPos.xz * 0.05).b;
      diffuseColor.rgb *= 1.0 - 0.28 * max(joint.x, joint.y);`,
    );
  });
  const curbMesh = new THREE.Mesh(curbGeo, curbMat);
  curbMesh.name = 'routeCurbsAndDecks';
  group.add(curbMesh);
  disposables.push(curbGeo, curbMat);

  // ----- 6. Elevated ECP / Sheares Viaduct Scenery -----
  const viaduct = buildElevatedViaducts(data);
  group.add(viaduct.group);
  for (const d of viaduct.disposables) disposables.push(d);

  viaduct.group.traverse((o) => {
    if (o instanceof THREE.Mesh) patchDaylight(o.material as THREE.Material);
  });
  castsShadow(buildingGroup, LAYER_CITY_CASTER);
  castsShadow(viaduct.group, LAYER_CITY_CASTER);

  const dispose = () => {
    for (const d of disposables) d.dispose();
  };

  return {
    group,
    chunkCount,
    dispose,
  };
}
