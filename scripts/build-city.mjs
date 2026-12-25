#!/usr/bin/env node
/**
 * Converts one track's cached OSM data into the compact CityData file the game loads.
 *   node scripts/build-city.mjs [track]     tracks are defined in data/tracks.json
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import earcut from 'earcut';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TRACKS = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'tracks.json'), 'utf8'));
const TRACK_ID = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'marina-bay';
const TRACK = TRACKS[TRACK_ID];
if (!TRACK) {
  console.error(`[build-city] Unknown track "${TRACK_ID}". Known: ${Object.keys(TRACKS).join(', ')}`);
  process.exit(1);
}
const IS_BAY = TRACK_ID === 'marina-bay';
const RAW_FILE = path.join(ROOT, '.cache', TRACK.raw);
const DETAILS_FILE = RAW_FILE.replace(/\.json$/, '-details.json');
const OVERRIDES_FILE = path.join(ROOT, 'data', 'landmark-overrides.json');
const OUT_DIR = path.join(ROOT, 'public');
const OUT_FILE = path.join(OUT_DIR, TRACK.out);

// Exact bounds (south, west, north, east) and the point that becomes x = 0, z = 0
const BOUNDS_GEO = TRACK.bounds;

const WATER_Y = -2.2;
// The circuit is as wide as its street allows: the full width where there is room, never less than the minimum
const ROUTE_HALF_WIDTH = 12.0;
const ROUTE_MIN_HALF_WIDTH = TRACK.halfWidth ?? 10.0;
const ROUTE_VERGE = 1.7; // kerb, rail and a strip of pavement between the road and the nearest wall
const ROUTE_REACH = ROUTE_HALF_WIDTH + ROUTE_VERGE + 1;
const ELEVATED_HEIGHT = 14.0;
const CHECKPOINT_COUNT = TRACK.checkpoints ?? 11;

const EARTH_RADIUS = 6378137;
const DEG2RAD = Math.PI / 180;
const COS_CENTER_LAT = Math.cos(BOUNDS_GEO.centerLat * DEG2RAD);

function project(lat, lon) {
  const x = (lon - BOUNDS_GEO.centerLon) * DEG2RAD * COS_CENTER_LAT * EARTH_RADIUS;
  const z = -(lat - BOUNDS_GEO.centerLat) * DEG2RAD * EARTH_RADIUS; // +Z south, -Z north
  return [x, z];
}

function round1(v) {
  const r = Math.round(v * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
}

function round3(v) {
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

function round4(v) {
  const r = Math.round(v * 10000) / 10000;
  return Object.is(r, -0) ? 0 : r;
}

function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return round4((h >>> 0) / 4294967296);
}

// Compute projected bounds
const [minXRaw, maxZRaw] = project(BOUNDS_GEO.south, BOUNDS_GEO.west);
const [maxXRaw, minZRaw] = project(BOUNDS_GEO.north, BOUNDS_GEO.east);
const BOUNDS = {
  ...BOUNDS_GEO,
  minX: round1(minXRaw),
  maxX: round1(maxXRaw),
  minZ: round1(minZRaw),
  maxZ: round1(maxZRaw),
  width: round1(maxXRaw - minXRaw),
  depth: round1(maxZRaw - minZRaw),
};

// ---------------- Geometry helpers ----------------

function signedArea(ring) {
  let sum = 0;
  const n = ring.length;
  for (let i = 0; i < n; i += 2) {
    const j = (i + 2) % n;
    sum += ring[i] * ring[j + 1] - ring[j] * ring[i + 1];
  }
  return sum * 0.5;
}

function reverseRing(ring) {
  const out = new Array(ring.length);
  for (let i = 0, j = ring.length - 2; i < ring.length; i += 2, j -= 2) {
    out[i] = ring[j];
    out[i + 1] = ring[j + 1];
  }
  return out;
}

function ringBBox(ring) {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < ring.length; i += 2) {
    const x = ring[i], z = ring[i + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return [minX, minZ, maxX, maxZ];
}

function ringCentroid(ring) {
  const n = ring.length / 2;
  if (n === 0) return [0, 0];
  let cx = 0, cz = 0;
  let a = 0;
  for (let i = 0; i < n; i++) {
    const x0 = ring[i * 2], z0 = ring[i * 2 + 1];
    const j = (i + 1) % n;
    const x1 = ring[j * 2], z1 = ring[j * 2 + 1];
    const f = x0 * z1 - x1 * z0;
    a += f;
    cx += (x0 + x1) * f;
    cz += (z0 + z1) * f;
  }
  if (Math.abs(a) < 1e-4) {
    let sx = 0, sz = 0;
    for (let i = 0; i < n; i++) {
      sx += ring[i * 2];
      sz += ring[i * 2 + 1];
    }
    return [sx / n, sz / n];
  }
  return [cx / (3 * a), cz / (3 * a)];
}

function pointInRing(x, z, ring) {
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
    const xi = ring[i], zi = ring[i + 1];
    const xj = ring[j], zj = ring[j + 1];
    const intersect = (zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygon(x, z, outer, holes) {
  if (!pointInRing(x, z, outer)) return false;
  if (holes) {
    for (const h of holes) {
      if (pointInRing(x, z, h)) return false;
    }
  }
  return true;
}

function distSqToSegment(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-9) return (px - ax) ** 2 + (pz - az) ** 2;
  let t = ((px - ax) * dx + (pz - az) * dz) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const cx = ax + dx * t, cz = az + dz * t;
  return (px - cx) ** 2 + (pz - cz) ** 2;
}

function minDistToPolyline(px, pz, pts, closed = false) {
  let best = Infinity;
  const n = pts.length / 2;
  const count = closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % n;
    const d2 = distSqToSegment(px, pz, pts[i * 2], pts[i * 2 + 1], pts[j * 2], pts[j * 2 + 1]);
    if (d2 < best) best = d2;
  }
  return Math.sqrt(best);
}

function orient2d(ax, az, bx, bz, cx, cz) {
  return (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
}

function segmentsIntersect(ax, az, bx, bz, cx, cz, dx, dz) {
  const o1 = orient2d(ax, az, bx, bz, cx, cz);
  const o2 = orient2d(ax, az, bx, bz, dx, dz);
  const o3 = orient2d(cx, cz, dx, dz, ax, az);
  const o4 = orient2d(cx, cz, dx, dz, bx, bz);
  return (o1 > 0) !== (o2 > 0) && (o3 > 0) !== (o4 > 0);
}

function ringSelfIntersects(ring) {
  const n = ring.length / 2;
  if (n < 4) return false;
  for (let i = 0; i < n; i++) {
    const i2 = (i + 1) % n;
    const ax = ring[i * 2], az = ring[i * 2 + 1];
    const bx = ring[i2 * 2], bz = ring[i2 * 2 + 1];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const j2 = (j + 1) % n;
      const cx = ring[j * 2], cz = ring[j * 2 + 1];
      const dx = ring[j2 * 2], dz = ring[j2 * 2 + 1];
      if (segmentsIntersect(ax, az, bx, bz, cx, cz, dx, dz)) return true;
    }
  }
  return false;
}

function bboxOverlap(a, b, pad = 0) {
  return !(a[2] + pad < b[0] || a[0] - pad > b[2] || a[3] + pad < b[1] || a[1] - pad > b[3]);
}

function cleanFlatRing(rawPts, minDist = 0.25, simplifyCollinear = 0.15) {
  // rawPts: array of [x, z]
  if (!rawPts || rawPts.length < 3) return null;
  let pts = rawPts.slice();
  // Drop closing duplicate
  while (pts.length > 2) {
    const a = pts[0], b = pts[pts.length - 1];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.05) pts.pop();
    else break;
  }
  // Remove tiny edges
  const dedup = [];
  for (const p of pts) {
    if (dedup.length === 0) {
      dedup.push(p);
    } else {
      const prev = dedup[dedup.length - 1];
      if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) >= minDist) dedup.push(p);
    }
  }
  if (dedup.length >= 2) {
    const first = dedup[0], last = dedup[dedup.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) < minDist) dedup.pop();
  }
  if (dedup.length < 3) return null;

  // Remove nearly-collinear vertices
  if (simplifyCollinear > 0 && dedup.length > 4) {
    const simp = [];
    const n = dedup.length;
    for (let i = 0; i < n; i++) {
      const prev = dedup[(i - 1 + n) % n];
      const curr = dedup[i];
      const next = dedup[(i + 1) % n];
      const d = Math.sqrt(distSqToSegment(curr[0], curr[1], prev[0], prev[1], next[0], next[1]));
      if (d >= simplifyCollinear) simp.push(curr);
    }
    if (simp.length >= 3) pts = simp;
    else pts = dedup;
  } else {
    pts = dedup;
  }

  const flat = [];
  for (const [x, z] of pts) flat.push(round1(x), round1(z));
  return flat.length >= 6 ? flat : null;
}

function cleanPolyline(rawPts, minDist = 0.5, simplifyEps = 0.25) {
  if (!rawPts || rawPts.length < 2) return null;
  const dedup = [rawPts[0]];
  for (let i = 1; i < rawPts.length; i++) {
    const p = rawPts[i], prev = dedup[dedup.length - 1];
    if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) >= minDist || i === rawPts.length - 1) {
      dedup.push(p);
    }
  }
  if (dedup.length < 2) return null;
  const out = simplifyEps > 0 ? rdp(dedup, simplifyEps) : dedup;
  const flat = [];
  for (const [x, z] of out) flat.push(round1(x), round1(z));
  return flat.length >= 4 ? flat : null;
}

function rdp(pts, eps) {
  if (pts.length <= 2) return pts;
  const eps2 = eps * eps;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length > 0) {
    const [lo, hi] = stack.pop();
    let bestD2 = -1, bestI = -1;
    const ax = pts[lo][0], az = pts[lo][1];
    const bx = pts[hi][0], bz = pts[hi][1];
    for (let i = lo + 1; i < hi; i++) {
      const d2 = distSqToSegment(pts[i][0], pts[i][1], ax, az, bx, bz);
      if (d2 > bestD2) {
        bestD2 = d2;
        bestI = i;
      }
    }
    if (bestD2 > eps2 && bestI !== -1) {
      keep[bestI] = 1;
      stack.push([lo, bestI], [bestI, hi]);
    }
  }
  const res = [];
  for (let i = 0; i < pts.length; i++) if (keep[i]) res.push(pts[i]);
  return res;
}

// Sutherland-Hodgman clip against axis-aligned rectangle [minX, minZ, maxX, maxZ]
function clipRingToRect(flatRing, minX, minZ, maxX, maxZ) {
  let pts = [];
  for (let i = 0; i < flatRing.length; i += 2) pts.push([flatRing[i], flatRing[i + 1]]);
  const clipEdge = (input, insideFn, intersectFn) => {
    if (input.length === 0) return [];
    const output = [];
    let s = input[input.length - 1];
    let sIn = insideFn(s);
    for (const e of input) {
      const eIn = insideFn(e);
      if (eIn) {
        if (!sIn) output.push(intersectFn(s, e));
        output.push(e);
      } else if (sIn) {
        output.push(intersectFn(s, e));
      }
      s = e;
      sIn = eIn;
    }
    return output;
  };
  const ix = (a, b, x) => {
    const t = (x - a[0]) / (b[0] - a[0] || 1e-12);
    return [x, a[1] + t * (b[1] - a[1])];
  };
  const iz = (a, b, z) => {
    const t = (z - a[1]) / (b[1] - a[1] || 1e-12);
    return [a[0] + t * (b[0] - a[0]), z];
  };
  pts = clipEdge(pts, (p) => p[0] >= minX, (a, b) => ix(a, b, minX));
  pts = clipEdge(pts, (p) => p[0] <= maxX, (a, b) => ix(a, b, maxX));
  pts = clipEdge(pts, (p) => p[1] >= minZ, (a, b) => iz(a, b, minZ));
  pts = clipEdge(pts, (p) => p[1] <= maxZ, (a, b) => iz(a, b, maxZ));
  return cleanFlatRing(pts, 0.25, 0.1);
}

// Clip polyline to axis-aligned rectangle (returns array of clipped segments)
function clipPolylineToRect(pts, minX, minZ, maxX, maxZ) {
  function clipSeg(ax, az, bx, bz) {
    let t0 = 0, t1 = 1;
    const dx = bx - ax, dz = bz - az;
    const checks = [
      [-dx, ax - minX],
      [dx, maxX - ax],
      [-dz, az - minZ],
      [dz, maxZ - az],
    ];
    for (const [p, q] of checks) {
      if (Math.abs(p) < 1e-12) {
        if (q < 0) return null;
      } else {
        const r = q / p;
        if (p < 0) {
          if (r > t1) return null;
          if (r > t0) t0 = r;
        } else {
          if (r < t0) return null;
          if (r < t1) t1 = r;
        }
      }
    }
    return [ax + t0 * dx, az + t0 * dz, ax + t1 * dx, az + t1 * dz];
  }
  const chains = [];
  let cur = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const seg = clipSeg(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
    if (!seg) {
      if (cur.length >= 2) chains.push(cur);
      cur = [];
      continue;
    }
    const [x0, z0, x1, z1] = seg;
    if (cur.length === 0) {
      cur.push([x0, z0], [x1, z1]);
    } else {
      const last = cur[cur.length - 1];
      if (Math.hypot(last[0] - x0, last[1] - z0) < 0.2) {
        cur.push([x1, z1]);
      } else {
        if (cur.length >= 2) chains.push(cur);
        cur = [[x0, z0], [x1, z1]];
      }
    }
  }
  if (cur.length >= 2) chains.push(cur);
  return chains;
}

function stitchWayIds(wayIds, waysMap) {
  const segs = [];
  for (const wid of wayIds) {
    const w = waysMap.get(wid);
    if (!w || !w.nodes || w.nodes.length < 2) continue;
    segs.push(w.nodes.slice());
  }
  const closedRings = [];
  const used = new Uint8Array(segs.length);

  // Pull already-closed ways first
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (s.length >= 4 && s[0] === s[s.length - 1]) {
      used[i] = 1;
      closedRings.push(s);
    }
  }

  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    let chain = segs[i].slice();
    let changed = true;
    while (changed && chain[0] !== chain[chain.length - 1]) {
      changed = false;
      const head = chain[0];
      const tail = chain[chain.length - 1];
      for (let j = 0; j < segs.length; j++) {
        if (used[j]) continue;
        const s = segs[j];
        const sHead = s[0], sTail = s[s.length - 1];
        if (tail === sHead) {
          chain.push(...s.slice(1));
          used[j] = 1;
          changed = true;
          break;
        } else if (tail === sTail) {
          chain.push(...s.slice(0, -1).reverse());
          used[j] = 1;
          changed = true;
          break;
        } else if (head === sTail) {
          chain = [...s.slice(0, -1), ...chain];
          used[j] = 1;
          changed = true;
          break;
        } else if (head === sHead) {
          chain = [...s.slice(1).reverse(), ...chain];
          used[j] = 1;
          changed = true;
          break;
        }
      }
    }
    if (chain.length >= 4 && chain[0] === chain[chain.length - 1]) {
      closedRings.push(chain);
    }
  }
  return closedRings;
}

function validateEarcut(outer, holes = []) {
  const flat = outer.slice();
  const holeIndices = [];
  for (const h of holes) {
    holeIndices.push(flat.length / 2);
    for (let i = 0; i < h.length; i++) flat.push(h[i]);
  }
  const tris = earcut(flat, holeIndices.length > 0 ? holeIndices : undefined, 2);
  return tris.length >= 3;
}

function parseLengthMeters(val) {
  if (val === undefined || val === null) return null;
  const s = String(val).trim().toLowerCase();
  if (!s) return null;
  const m = s.match(/^([0-9]+(?:\.[0-9]+)?)\s*(m|meter|meters|metre|metres|ft|feet|')?$/);
  if (!m) return null;
  let num = parseFloat(m[1]);
  if (!Number.isFinite(num) || num <= 0) return null;
  if (m[2] === 'ft' || m[2] === 'feet' || m[2] === "'") num *= 0.3048;
  if (num > 350) return null;
  return num;
}

function classifyBuildingKind(tags, height) {
  const b = (tags.building || '').toLowerCase();
  const am = (tags.amenity || '').toLowerCase();
  const tour = (tags.tourism || '').toLowerCase();
  const hist = tags.historic || '';
  if (hist || b === 'cathedral' || b === 'church' || b === 'temple' || b === 'mosque' || b === 'heritage') return 'heritage';
  if (b === 'civic' || b === 'public' || b === 'government' || b === 'museum' || b === 'theatre' || b === 'library' || b === 'school' || b === 'university' || am === 'theatre' || tour === 'museum') return 'civic';
  if (b === 'residential' || b === 'apartments' || b === 'condominium' || b === 'house') return 'residential';
  if (height >= 65 && (b === 'office' || b === 'commercial' || b === 'hotel' || b === 'skyscraper' || b === 'yes' || !b)) return 'tower';
  if (b === 'commercial' || b === 'office' || b === 'retail' || b === 'hotel' || b === 'parking' || b === 'mall') return 'commercial';
  if (height >= 90) return 'tower';
  return 'other';
}

function estimateHeight(tags, area) {
  const b = (tags.building || '').toLowerCase();
  const bp = (tags['building:part'] || '').toLowerCase();
  if (b === 'roof' || bp === 'roof' || b === 'canopy' || b === 'shed' || b === 'kiosk' || tags.amenity === 'toilets') {
    return 5.0;
  }
  if (b === 'parking') return 15.0;
  if (b === 'retail' || b === 'mall' || b === 'civic' || b === 'public' || b === 'museum' || b === 'theatre' || b === 'school') {
    return area > 2000 ? 22 : 15;
  }
  if (b === 'residential' || b === 'apartments') {
    return area > 1500 ? 64 : 42;
  }
  if (b === 'hotel') return area > 1000 ? 78 : 54;
  if (b === 'office' || b === 'commercial') {
    if (area < 300) return 32;
    if (area < 900) return 68;
    if (area < 2200) return 48;
    return 30;
  }
  if (area < 100) return 9;
  if (area < 350) return 18;
  if (area < 1000) return 26;
  return 22;
}

const CSS_COLORS = {
  white: 0xffffff, beige: 0xe6dcc0, lightgrey: 0xd3d3d3, lightgray: 0xd3d3d3, grey: 0x8c8c8c, gray: 0x8c8c8c,
  black: 0x2a2a2a, brown: 0x7a4f35, red: 0xa53c30, orange: 0xd08040, yellow: 0xe6cc6a, blue: 0x5f7fa8, green: 0x6b8f6b,
  pink: 0xe0b0a8, maroon: 0x6d2f2a, silver: 0xc0c0c0, cream: 0xf5ecd0, tan: 0xd2b48c, ivory: 0xfffff0, lightblue: 0xadd8e6,
};
function parseColor(value) {
  if (!value) return undefined;
  const v = value.trim().toLowerCase().split(';')[0];
  if (v in CSS_COLORS) return CSS_COLORS[v];
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/.exec(v);
  if (!m) return undefined;
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return parseInt(h, 16);
}

/** What OSM knows about a building beyond its outline: type of place, colours, roof and block number. */
function describeBuilding(c, area) {
  const t = c.tags;
  const out = {};
  const b = (t.building || '').toLowerCase();
  const year = parseInt(t.start_date, 10);
  const number = t['addr:housenumber'];
  const hdb = /hdb/i.test(`${t.residential || ''} ${t.operator || ''} ${t.owner || ''}`) || /^blk /i.test(t.name || '');
  if (hdb || (TRACK.hdb && !c.isPart && c.height > 11 && area > 220 && (/^(apartments|residential)$/.test(b) || (b === 'yes' && c.height > 27 && /^\d+[a-z]?$/i.test(number || '') && !t.name)) && !t.condo && !/condo/i.test(t.residential || ''))) {
    out.use = 'hdb';
    const block = /^(?:blk )?(\d+[a-z]?)$/i.exec(number || '') ?? /^blk (\d+[a-z]?)/i.exec(t.name || '');
    if (block) out.block = block[1].toUpperCase();
  } else if (!c.isPart && area < 420 && area > 30 && c.height <= 17 && c.minHeight === 0 && !/^(roof|school|church|temple|mosque|house|semidetached_house|train_station|service)$/.test(b)
    // OSM dates many shophouses by their restoration, so on a shophouse track only a clearly newer year rules one out
    && ((year && year < 1965) || b === 'terrace' || (TRACK.shophouses && !(year > 1992) && area < 300))) {
    out.use = 'shophouse';
  } else if (b === 'retail' || b === 'mall' || t.shop === 'mall' || t.shop === 'department_store' || (TRACK.malls && TRACK.malls.some((m) => (t.name || '').includes(m)))) {
    out.use = 'mall';
  }
  const wall = parseColor(t['building:colour']);
  if (wall !== undefined) out.color = wall;
  const roof = parseColor(t['roof:colour']);
  if (roof !== undefined && (out.use === 'shophouse' || /gabled|hipped/.test(t['roof:shape'] || ''))) out.roofColor = roof;
  if (/gabled|hipped|mansard/.test(t['roof:shape'] || '') || out.use === 'shophouse') out.pitched = true;
  return out;
}

// Hand-traced fallback Marina Bay + Singapore River + Marina Channel (only merged if OSM misses checks)
function fallbackMarinaBayPoly() {
  const geo = [
    [1.2896, 103.8543], [1.2886, 103.8546], [1.2877, 103.8545], [1.2869, 103.8545],
    [1.2860, 103.8542], [1.2848, 103.8539], [1.2836, 103.8538], [1.2823, 103.8542],
    [1.2814, 103.8551], [1.2815, 103.8563], [1.2824, 103.8573], [1.2837, 103.8579],
    [1.2847, 103.8582], [1.2856, 103.8585], [1.2864, 103.8588], [1.2870, 103.8598],
    [1.2866, 103.8612], [1.2861, 103.8628], [1.2867, 103.8665], [1.2905, 103.8665],
    [1.2902, 103.8625], [1.2890, 103.8606], [1.2883, 103.8592], [1.2888, 103.8576],
    [1.2890, 103.8557], [1.2896, 103.8543],
  ];
  return cleanFlatRing(geo.map(([la, lo]) => project(la, lo)), 0.5, 0.2);
}

// ---------------- The circuit ----------------

/** Rounds off any bend too tight for the width of the road, moving as few points as it can. */
function relaxTurns(pts, passes) {
  const n = pts.length;
  for (let it = 0; it < passes; it++) {
    const next = pts.map((p) => p.slice());
    for (let i = 0; i < n; i++) {
      const a = pts[(i - 1 + n) % n], p = pts[i], b = pts[(i + 1) % n];
      let turn = Math.atan2(b[1] - p[1], b[0] - p[0]) - Math.atan2(p[1] - a[1], p[0] - a[0]);
      turn = Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn)));
      if (turn < 0.36) continue;
      next[i] = [p[0] * 0.5 + (a[0] + b[0]) * 0.25, p[1] * 0.5 + (a[1] + b[1]) * 0.25];
    }
    for (let i = 0; i < n; i++) pts[i] = next[i];
  }
}

function resampleClosed(pts, spacing) {
  const cum = [0];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    cum.push(cum[i] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const total = cum[pts.length];
  const count = Math.round(total / spacing);
  const out = [];
  for (let i = 0, k = 0; i < count; i++) {
    const s = (i * total) / count;
    while (k < pts.length - 1 && cum[k + 1] < s) k++;
    const a = pts[k], b = pts[(k + 1) % pts.length];
    const t = (s - cum[k]) / (cum[k + 1] - cum[k] || 1);
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
}

const ringMean = (list, reach) => list.map((_, i) => {
  let sum = 0;
  for (let k = -reach; k <= reach; k++) sum += list[(i + k + list.length) % list.length];
  return sum / (reach * 2 + 1);
});

/**
 * Turns the OSM centreline into the circuit. Where a wall is close on one side and there is room on the other the line
 * moves over, so the road can be wide without cutting into real buildings; where both are close the road narrows.
 */
function fitRoute(centreline, walls, isOverWater, metaAt) {
  const REACH = 34;
  const want = ROUTE_HALF_WIDTH + ROUTE_VERGE;

  const tangents = (pts) => pts.map((_, i) => {
    const a = pts[(i - 1 + pts.length) % pts.length], b = pts[(i + 1) % pts.length];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  });
  /** Free metres to the left and right of each point, up to REACH. */
  const measure = (pts) => {
    const tan = tangents(pts);
    return pts.map((p, i) => {
      const [tx, tz] = tan[i];
      const near = walls.filter((w) => p[0] > w.bbox[0] - REACH && p[0] < w.bbox[2] + REACH && p[1] > w.bbox[1] - REACH && p[1] < w.bbox[3] + REACH);
      const { bridge } = metaAt(p[0], p[1]);
      return [-1, 1].map((side) => {
        let free = REACH;
        const dx = -tz * side, dz = tx * side;
        for (const w of near) {
          const r = w.ring;
          for (let k = 0; k < r.length; k += 2) {
            const m = (k + 2) % r.length;
            // The wall in this point's own frame: u along the road, v out from the centre
            let u0 = (r[k] - p[0]) * tx + (r[k + 1] - p[1]) * tz, v0 = (r[k] - p[0]) * dx + (r[k + 1] - p[1]) * dz;
            let u1 = (r[m] - p[0]) * tx + (r[m + 1] - p[1]) * tz, v1 = (r[m] - p[0]) * dx + (r[m + 1] - p[1]) * dz;
            if (u0 > u1) [u0, v0, u1, v1] = [u1, v1, u0, v0];
            if (u1 < -4.2 || u0 > 4.2) continue;
            const at = (u) => (u1 - u0 < 1e-6 ? Math.min(v0, v1) : v0 + ((v1 - v0) * (u - u0)) / (u1 - u0));
            const v = Math.min(at(Math.max(u0, -4.2)), at(Math.min(u1, 4.2)));
            if (v > 0) free = Math.min(free, v);
          }
        }
        if (!bridge) for (let d = 7; d < free; d += 1) if (isOverWater(p[0] + dx * d, p[1] + dz * d)) free = d;
        return free;
      });
    });
  };

  let pts = centreline;
  for (let round = 0; round < 3; round++) {
    const tan = tangents(pts);
    const shift = measure(pts).map(([l, r]) => {
      if (l >= want && r >= want) return 0;
      const over = l + r >= want * 2 ? (l < want ? want - l : r - want) : (r - l) / 2;
      return Math.max(-7, Math.min(7, over));
    });
    const eased = ringMean(ringMean(shift, 3), 3);
    pts = pts.map((p, i) => [p[0] - tan[i][1] * eased[i], p[1] + tan[i][0] * eased[i]]);
    pts = resampleClosed(pts, 8);
    relaxTurns(pts, 60);
  }
  pts = resampleClosed(pts, 8);

  const n = pts.length;
  const tan = tangents(pts);
  let half = measure(pts).map(([l, r]) => Math.min(ROUTE_HALF_WIDTH, Math.min(l, r) - ROUTE_VERGE));
  // Widths change gradually, or the rails would step in and out
  for (let k = 0; k < n * 2; k++) half[k % n] = Math.min(half[k % n], half[(k - 1 + n) % n] + 0.3);
  for (let k = n * 2 - 1; k >= 0; k--) half[k % n] = Math.min(half[k % n], half[(k + 1) % n] + 0.3);
  half = ringMean(half, 2);

  const step = pts.map((p, i) => Math.hypot(pts[(i + 1) % n][0] - p[0], pts[(i + 1) % n][1] - p[1]));
  const bend = pts.map((_, i) => {
    const a = tan[(i - 1 + n) % n], b = tan[(i + 1) % n];
    return Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]) / (step[(i - 1 + n) % n] + step[i]);
  });
  const curvature = ringMean(bend, 2);
  let s = 0;
  const route = pts.map((p, i) => {
    if (i > 0) s += step[i - 1];
    return {
      x: round1(p[0]),
      z: round1(p[1]),
      s: round1(s),
      tx: round4(tan[i][0]),
      tz: round4(tan[i][1]),
      halfWidth: round1(Math.max(ROUTE_MIN_HALF_WIDTH, half[i])),
      curvature: round4(curvature[i]),
      ...metaAt(p[0], p[1]),
    };
  });
  return { route, routeLength: round1(s + step[n - 1]) };
}

/** Trees, crossings, signals, bus stops and seats where OSM has them, relative to the finished circuit. */
function streetDetails(route) {
  const out = { trees: [], crossings: [], signals: [], stops: [], benches: [] };
  if (!fs.existsSync(DETAILS_FILE)) {
    console.warn(`[build-city] ${path.basename(DETAILS_FILE)} is missing: run fetch-city for the street details`);
    return out;
  }
  const beside = (x, z) => {
    let best = null;
    let bd = Infinity;
    route.forEach((a, i) => {
      const b = route[(i + 1) % route.length];
      const d = distSqToSegment(x, z, a.x, a.z, b.x, b.z);
      if (d < bd) [bd, best] = [d, a];
    });
    const along = (x - best.x) * best.tx + (z - best.z) * best.tz;
    return { dist: Math.sqrt(bd), s: round1(best.s + along), side: (z - best.z) * best.tx - (x - best.x) * best.tz >= 0 ? 1 : -1, half: best.halfWidth, bridge: best.bridge };
  };
  const inside = (x, z) => x > BOUNDS.minX && x < BOUNDS.maxX && z > BOUNDS.minZ && z < BOUNDS.maxZ;
  const plant = (x, z) => {
    if (!inside(x, z)) return;
    const r = beside(x, z);
    if (r.dist > r.half + 2.4) out.trees.push(round1(x), round1(z));
  };
  for (const e of JSON.parse(fs.readFileSync(DETAILS_FILE, 'utf8')).elements) {
    const t = e.tags ?? {};
    if (e.type === 'way') {
      const row = (e.geometry ?? []).map((g) => project(g.lat, g.lon));
      let next = 0;
      for (let i = 0; i + 1 < row.length; i++) {
        const [a, b] = [row[i], row[i + 1]];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        for (; next < len; next += 9) plant(a[0] + ((b[0] - a[0]) * next) / len, a[1] + ((b[1] - a[1]) * next) / len);
        next -= len;
      }
      continue;
    }
    const [x, z] = project(e.lat, e.lon);
    if (t.natural === 'tree') {
      plant(x, z);
      continue;
    }
    if (!inside(x, z)) continue;
    const r = beside(x, z);
    if (t.highway === 'crossing' && r.dist < 7 && !r.bridge) out.crossings.push(r.s);
    else if (t.highway === 'traffic_signals' && r.dist < 7 && !r.bridge) out.signals.push(r.s);
    else if (t.highway === 'bus_stop' && r.dist < r.half + 14 && !r.bridge) out.stops.push({ s: r.s, side: r.side, name: t.name ?? '' });
    else if (t.amenity === 'bench' && r.dist > r.half + 2 && r.dist < 90) out.benches.push(round1(x), round1(z));
  }
  // One crossing or set of lights is often mapped as a node per lane
  const thin = (list, gap) => list.sort((a, b) => a - b).filter((s, i, all) => i === 0 || s - all[i - 1] > gap);
  out.crossings = thin(out.crossings, 9);
  out.signals = thin(out.signals, 24);
  return out;
}

// ---------------- Min-heap for Dijkstra ----------------

class MinHeap {
  constructor() {
    this.items = [];
  }
  get size() {
    return this.items.length;
  }
  push(item) {
    this.items.push(item);
    let i = this.items.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.items[p].f <= this.items[i].f) break;
      [this.items[p], this.items[i]] = [this.items[i], this.items[p]];
      i = p;
    }
  }
  pop() {
    const top = this.items[0];
    const last = this.items.pop();
    if (this.items.length > 0) {
      this.items[0] = last;
      let i = 0;
      const n = this.items.length;
      while (true) {
        let l = i * 2 + 1, r = l + 1, smallest = i;
        if (l < n && this.items[l].f < this.items[smallest].f) smallest = l;
        if (r < n && this.items[r].f < this.items[smallest].f) smallest = r;
        if (smallest === i) break;
        [this.items[i], this.items[smallest]] = [this.items[smallest], this.items[i]];
        i = smallest;
      }
    }
    return top;
  }
}

// ---------------- Main Build ----------------

function main() {
  if (!fs.existsSync(RAW_FILE)) {
    console.error(`[build-city] Missing ${RAW_FILE}. Run scripts/fetch-city.mjs first.`);
    process.exit(1);
  }
  const raw = JSON.parse(fs.readFileSync(RAW_FILE, 'utf8'));
  const overrides = JSON.parse(fs.readFileSync(OVERRIDES_FILE, 'utf8'));

  const nodes = new Map();
  const ways = new Map();
  const rels = [];
  for (const el of raw.elements) {
    if (el.type === 'node') nodes.set(el.id, el);
    else if (el.type === 'way') {
      // Overpass can return a way twice (tagged, then as an untagged relation member): never lose the tags.
      const prev = ways.get(el.id);
      ways.set(el.id, prev ? { ...prev, ...el, tags: el.tags ?? prev.tags } : el);
    }
    else if (el.type === 'relation') rels.push(el);
  }

  const nodePos = (nid) => {
    const n = nodes.get(nid);
    if (!n) return null;
    return project(n.lat, n.lon);
  };

  const wayRing = (wid) => {
    const w = ways.get(wid);
    if (!w) return null;
    const pts = [];
    for (const nid of w.nodes) {
      const p = nodePos(nid);
      if (p) pts.push(p);
    }
    return cleanFlatRing(pts, 0.2, 0.12);
  };

  const wayCentroid = (wid) => {
    const r = wayRing(wid);
    if (!r) return null;
    return ringCentroid(r);
  };

  // ---------- 1. Water Polygons ----------
  const WATER_CLIP_PAD = 180;
  const wMinX = BOUNDS.minX - WATER_CLIP_PAD;
  const wMaxX = BOUNDS.maxX + WATER_CLIP_PAD;
  const wMinZ = BOUNDS.minZ - WATER_CLIP_PAD;
  const wMaxZ = BOUNDS.maxZ + WATER_CLIP_PAD;
  const waterBBox = [wMinX, wMinZ, wMaxX, wMaxZ];

  const water = [];
  const usedWaterWayIds = new Set();

  function pushWaterPoly(id, outerFlat, holesFlat, kind, name) {
    if (!outerFlat || outerFlat.length < 6) return;
    const clippedOuter = clipRingToRect(outerFlat, wMinX, wMinZ, wMaxX, wMaxZ);
    if (!clippedOuter) return;
    const area = Math.abs(signedArea(clippedOuter));
    if (area < 90) return; // skip tiny fountains/puddles
    const out = signedArea(clippedOuter) > 0 ? reverseRing(clippedOuter) : clippedOuter;
    const holes = [];
    for (const h of holesFlat || []) {
      const ch = clipRingToRect(h, wMinX, wMinZ, wMaxX, wMaxZ);
      if (!ch || Math.abs(signedArea(ch)) < 40) continue;
      const holeC = ringCentroid(ch);
      if (!pointInRing(holeC[0], holeC[1], out)) continue;
      holes.push(signedArea(ch) < 0 ? reverseRing(ch) : ch);
    }
    if (!validateEarcut(out, holes)) return;
    const poly = { id, outer: out };
    if (holes.length > 0) poly.holes = holes;
    if (kind) poly.kind = kind;
    if (name) poly.name = name;
    water.push(poly);
  }

  for (const r of rels) {
    const t = r.tags || {};
    if (t.natural !== 'water' && !t.water && t.waterway !== 'riverbank') continue;
    const outerIds = [];
    const innerIds = [];
    for (const m of r.members || []) {
      if (m.type !== 'way' || !ways.has(m.ref)) continue;
      usedWaterWayIds.add(m.ref);
      if (m.role === 'inner') innerIds.push(m.ref);
      else outerIds.push(m.ref);
    }
    const outerChains = stitchWayIds(outerIds, ways);
    const innerChains = stitchWayIds(innerIds, ways);
    const innerRings = innerChains
      .map((ids) => cleanFlatRing(ids.map(nodePos).filter(Boolean), 0.3, 0.15))
      .filter(Boolean);
    const kind = t.water || t.waterway || 'water';
    for (let i = 0; i < outerChains.length; i++) {
      const pts = outerChains[i].map(nodePos).filter(Boolean);
      const outer = cleanFlatRing(pts, 0.3, 0.15);
      if (!outer) continue;
      const myHoles = innerRings.filter((hr) => {
        const c = ringCentroid(hr);
        return pointInRing(c[0], c[1], outer);
      });
      pushWaterPoly(`w_r${r.id}_${i}`, outer, myHoles, kind, t.name);
    }
  }

  for (const [wid, w] of ways.entries()) {
    if (usedWaterWayIds.has(wid)) continue;
    const t = w.tags || {};
    if (t.natural !== 'water' && t.waterway !== 'riverbank') continue;
    if (/fountain of wealth/i.test(t.name || '')) continue;
    if (w.nodes[0] !== w.nodes[w.nodes.length - 1]) continue;
    const pts = w.nodes.map(nodePos).filter(Boolean);
    const outer = cleanFlatRing(pts, 0.3, 0.15);
    if (!outer || !bboxOverlap(ringBBox(outer), waterBBox)) continue;
    pushWaterPoly(`w_w${wid}`, outer, [], t.water || t.waterway || 'water', t.name);
  }

  // Verify Marina Bay, Singapore River, and Marina Channel are covered by water!
  const waterCheckPts = !IS_BAY ? [] : [
    { name: 'Marina Bay center', ll: [1.2850, 103.8568] },
    { name: 'Singapore River (Esplanade Bridge)', ll: [1.2875, 103.8538] },
    { name: 'Marina Channel (Bayfront Bridge)', ll: [1.2865, 103.8606] },
  ];
  const isOverWater = (x, z) => water.some((p) => pointInPolygon(x, z, p.outer, p.holes));
  let missingBayWater = false;
  for (const chk of waterCheckPts) {
    const [cx, cz] = project(chk.ll[0], chk.ll[1]);
    if (!isOverWater(cx, cz)) {
      console.warn(`[build-city] Water check MISSED ${chk.name}; adding Marina Bay fallback polygon.`);
      missingBayWater = true;
    }
  }
  if (missingBayWater) {
    const fb = fallbackMarinaBayPoly();
    if (fb) pushWaterPoly('w_fallback_bay', fb, [], 'reservoir', 'Marina Bay');
  }

  // ---------- 2. Parks & Gardens ----------
  const parks = [];
  const usedParkWayIds = new Set();

  function pushParkPoly(id, outerFlat, holesFlat, kind, name) {
    if (!outerFlat || outerFlat.length < 6) return;
    const clippedOuter = clipRingToRect(outerFlat, BOUNDS.minX, BOUNDS.minZ, BOUNDS.maxX, BOUNDS.maxZ);
    if (!clippedOuter) return;
    if (Math.abs(signedArea(clippedOuter)) < 180) return;
    const out = signedArea(clippedOuter) > 0 ? reverseRing(clippedOuter) : clippedOuter;
    const holes = [];
    for (const h of holesFlat || []) {
      const ch = clipRingToRect(h, BOUNDS.minX, BOUNDS.minZ, BOUNDS.maxX, BOUNDS.maxZ);
      if (!ch || Math.abs(signedArea(ch)) < 80) continue;
      const hc = ringCentroid(ch);
      if (!pointInRing(hc[0], hc[1], out)) continue;
      holes.push(signedArea(ch) < 0 ? reverseRing(ch) : ch);
    }
    if (!validateEarcut(out, holes)) return;
    const poly = { id, outer: out };
    if (holes.length > 0) poly.holes = holes;
    if (kind) poly.kind = kind;
    if (name) poly.name = name;
    parks.push(poly);
  }

  for (const r of rels) {
    const t = r.tags || {};
    const isPark = /^(park|garden)$/.test(t.leisure || '') || /^(grass|forest|park)$/.test(t.landuse || '');
    if (!isPark) continue;
    const outerIds = [], innerIds = [];
    for (const m of r.members || []) {
      if (m.type !== 'way' || !ways.has(m.ref)) continue;
      usedParkWayIds.add(m.ref);
      if (m.role === 'inner') innerIds.push(m.ref);
      else outerIds.push(m.ref);
    }
    const outerChains = stitchWayIds(outerIds, ways);
    const innerRings = stitchWayIds(innerIds, ways)
      .map((ids) => cleanFlatRing(ids.map(nodePos).filter(Boolean), 0.4, 0.2))
      .filter(Boolean);
    for (let i = 0; i < outerChains.length; i++) {
      const outer = cleanFlatRing(outerChains[i].map(nodePos).filter(Boolean), 0.4, 0.2);
      if (!outer) continue;
      const myHoles = innerRings.filter((hr) => pointInRing(...ringCentroid(hr), outer));
      pushParkPoly(`p_r${r.id}_${i}`, outer, myHoles, t.leisure || t.landuse, t.name);
    }
  }

  for (const [wid, w] of ways.entries()) {
    if (usedParkWayIds.has(wid)) continue;
    const t = w.tags || {};
    const isPark = /^(park|garden)$/.test(t.leisure || '') || /^(grass|forest|park)$/.test(t.landuse || '');
    if (!isPark) continue;
    if (w.nodes[0] !== w.nodes[w.nodes.length - 1]) continue;
    const outer = cleanFlatRing(w.nodes.map(nodePos).filter(Boolean), 0.4, 0.2);
    if (!outer) continue;
    pushParkPoly(`p_w${wid}`, outer, [], t.leisure || t.landuse, t.name);
  }

  // ---------- 3. Hero Landmark Anchors ----------
  const hero = overrides.heroLandmarks;
  const landmarks = [];

  if (IS_BAY) {
  // MBS: 3 real towers + SkyPark axis yaw
  const mbsTowerPts = [];
  for (const tid of hero.mbs.towerWayIds) {
    const r = wayRing(tid);
    if (!r) continue;
    const [cx, cz] = ringCentroid(r);
    // Longest edge orientation
    let bestLen = 0, bestDx = 0, bestDz = 0;
    const n = r.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const dx = r[j * 2] - r[i * 2], dz = r[j * 2 + 1] - r[i * 2 + 1];
      const len = Math.hypot(dx, dz);
      if (len > bestLen) { bestLen = len; bestDx = dx; bestDz = dz; }
    }
    const tYaw = Math.atan2(-bestDx, -bestDz);
    mbsTowerPts.push({ x: round1(cx), z: round1(cz), height: 200, yaw: round3(tYaw) });
  }
  const mbsCenter = mbsTowerPts[1] || {
    x: round1(project(...hero.mbs.fallbackLatLon)[0]),
    z: round1(project(...hero.mbs.fallbackLatLon)[1]),
  };
  let mbsYaw = 0;
  if (mbsTowerPts.length >= 3) {
    const dx = mbsTowerPts[2].x - mbsTowerPts[0].x;
    const dz = mbsTowerPts[2].z - mbsTowerPts[0].z;
    mbsYaw = Math.atan2(-dx, -dz); // points from Tower 1 (S) toward Tower 3 (NNE)
  }
  landmarks.push({
    key: 'mbs',
    x: round1(mbsCenter.x),
    z: round1(mbsCenter.z),
    yaw: round3(mbsYaw),
    points: mbsTowerPts,
  });

  // ArtScience Museum
  let artPos = project(...hero.artscience.fallbackLatLon);
  const artRel = rels.find((r) => r.id === hero.artscience.anchorRelId);
  if (artRel) {
    let sx = 0, sz = 0, cnt = 0;
    for (const m of artRel.members || []) {
      if (m.type === 'way' && ways.has(m.ref)) {
        for (const nid of ways.get(m.ref).nodes) {
          const p = nodePos(nid);
          if (p) { sx += p[0]; sz += p[1]; cnt++; }
        }
      }
    }
    if (cnt > 0) artPos = [sx / cnt, sz / cnt];
  }
  landmarks.push({ key: 'artscience', x: round1(artPos[0]), z: round1(artPos[1]), yaw: 0 });

  // Singapore Flyer (yaw aligned to real OSM wheel long axis)
  const flyerNode = nodes.get(hero.flyer.anchorNodeId);
  const flyerPos = flyerNode ? project(flyerNode.lat, flyerNode.lon) : project(...hero.flyer.fallbackLatLon);
  let flyerYaw = -0.904;
  if (hero.flyer.wheelWayId) {
    const fw = wayRing(hero.flyer.wheelWayId);
    if (fw) {
      let bestLen = 0, bdx = 0, bdz = 0;
      const n = fw.length / 2;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const dx = fw[j * 2] - fw[i * 2], dz = fw[j * 2 + 1] - fw[i * 2 + 1];
        const l = Math.hypot(dx, dz);
        if (l > bestLen) { bestLen = l; bdx = dx; bdz = dz; }
      }
      if (bestLen > 10) flyerYaw = Math.atan2(-bdx, -bdz);
    }
  }
  landmarks.push({ key: 'flyer', x: round1(flyerPos[0]), z: round1(flyerPos[1]), yaw: round3(flyerYaw) });

  // Esplanade twin domes
  const domePts = [];
  for (const wid of hero.esplanade.domeWayIds) {
    const c = wayCentroid(wid);
    if (c) domePts.push({ x: round1(c[0]), z: round1(c[1]), height: 35 });
  }
  const espPos = domePts.length === 2
    ? [(domePts[0].x + domePts[1].x) * 0.5, (domePts[0].z + domePts[1].z) * 0.5]
    : project(...hero.esplanade.fallbackLatLon);
  landmarks.push({
    key: 'esplanade',
    x: round1(espPos[0]),
    z: round1(espPos[1]),
    yaw: round3(Math.PI * 0.85), // facing SE toward Marina Bay
    points: domePts,
  });

  // Merlion (faces East across Marina Bay toward MBS -> yaw = -PI/2)
  const merlionPos = wayCentroid(hero.merlion.anchorWayId) || project(...hero.merlion.fallbackLatLon);
  landmarks.push({ key: 'merlion', x: round1(merlionPos[0]), z: round1(merlionPos[1]), yaw: round3(-Math.PI / 2) });

  // Supertree Grove (all 12 real OSM supertree positions)
  const stPts = hero.supertrees.treePositions.map((tp) => {
    const [x, z] = project(tp.lat, tp.lon);
    return { x: round1(x), z: round1(z), height: tp.height };
  });
  const stCenter = [
    stPts.reduce((s, p) => s + p.x, 0) / stPts.length,
    stPts.reduce((s, p) => s + p.z, 0) / stPts.length,
  ];
  landmarks.push({
    key: 'supertrees',
    x: round1(stCenter[0]),
    z: round1(stCenter[1]),
    yaw: 0,
    points: stPts,
  });

  }
  for (const l of TRACK.landmarks ?? []) landmarks.push(l);

  // ---------- 4. Roads & Route Graph ----------
  const DRIVABLE_HW = new Set([
    'motorway', 'motorway_link', 'trunk', 'trunk_link',
    'primary', 'primary_link', 'secondary', 'secondary_link',
    'tertiary', 'tertiary_link', 'unclassified', 'residential', 'service',
  ]);
  const ROUTE_ALLOWED_HW = new Set([
    'trunk', 'trunk_link', 'primary', 'primary_link',
    'secondary', 'secondary_link', 'tertiary', 'tertiary_link',
  ]);
  const TARGET_STREETS = new Set(TRACK.streets);

  function estimateRoadWidth(tags) {
    const hw = tags.highway || '';
    const lanes = parseInt(tags.lanes, 10);
    if (Number.isFinite(lanes) && lanes >= 1 && lanes <= 8) {
      return Math.max(6, Math.min(24, lanes * 3.5));
    }
    if (hw === 'motorway') return 18;
    if (hw === 'trunk') return 16;
    if (hw === 'primary') return 14;
    if (hw === 'secondary') return 12;
    if (hw === 'tertiary') return 9;
    if (hw.endsWith('_link')) return 8;
    if (hw === 'service') return 5.5;
    return 7.5;
  }

  function isElevatedViaduct(tags) {
    const name = tags.name || '';
    const bname = tags['bridge:name'] || '';
    if (/East Coast Parkway|Benjamin Sheares/i.test(name) || /Benjamin Sheares/i.test(bname)) {
      return true;
    }
    const layer = parseInt(tags.layer || '0', 10);
    if ((tags.highway === 'motorway' || tags.highway === 'motorway_link') && (tags.bridge === 'yes' || layer >= 1)) {
      return true;
    }
    return false;
  }

  const ROAD_PAD = 110;
  const rMinX = BOUNDS.minX - ROAD_PAD, rMaxX = BOUNDS.maxX + ROAD_PAD;
  const rMinZ = BOUNDS.minZ - ROAD_PAD, rMaxZ = BOUNDS.maxZ + ROAD_PAD;

  // Build directed graph for main route BEFORE clipping road coordinates
  const graphAdj = new Map(); // nid -> Array<{ to, cost, dist, wayId, street, hw, bridge, width, coords }>
  function addEdge(from, to, edge) {
    if (!graphAdj.has(from)) graphAdj.set(from, []);
    graphAdj.get(from).push({ to, ...edge });
  }

  const roadWayMeta = [];
  for (const [wid, w] of ways.entries()) {
    const t = w.tags || {};
    const hw = t.highway;
    if (!hw || !DRIVABLE_HW.has(hw)) continue;
    // Skip underground/tunnels and private parking aisles
    const layer = parseInt(t.layer || '0', 10);
    if (t.tunnel === 'yes' || t.covered === 'yes' && layer < 0 || layer < 0) continue;
    if (hw === 'service' && (/^(parking_aisle|driveway)$/.test(t.service || '') || t.access === 'private')) continue;
    if (hw === 'service' && !t.name) continue; // keep output compact and graph clean

    const elevated = isElevatedViaduct(t);
    const bridge = t.bridge === 'yes' || Boolean(t.bridge && t.bridge !== 'no') || elevated;
    const width = estimateRoadWidth(t);
    const onewayRaw = String(t.oneway || '').toLowerCase();
    const oneway =
      onewayRaw === 'yes' || onewayRaw === '1' || onewayRaw === 'true' || hw === 'motorway'
        ? 1
        : onewayRaw === '-1' || onewayRaw === 'reverse'
          ? -1
          : 0;
    const pts = w.nodes.map(nodePos).filter(Boolean);
    if (pts.length < 2) continue;

    roadWayMeta.push({ wid, tags: t, hw, elevated, bridge, width, oneway, pts });

    // Add to routing graph if surface drivable & route-allowed
    if (!elevated && ROUTE_ALLOWED_HW.has(hw)) {
      const name = t.name || '';
      const isTarget = TARGET_STREETS.has(name);
      const isLink = hw.endsWith('_link');
      const weightMul = isTarget ? 0.65 : isLink ? 0.95 : 2.1;
      for (let i = 0; i < w.nodes.length - 1; i++) {
        const u = w.nodes[i], v = w.nodes[i + 1];
        const pu = nodePos(u), pv = nodePos(v);
        if (!pu || !pv) continue;
        const dist = Math.hypot(pv[0] - pu[0], pv[1] - pu[1]);
        if (dist < 0.05) continue;
        const edgeBase = { dist, cost: dist * weightMul, wayId: wid, street: name, hw, bridge, width };
        if (oneway >= 0) addEdge(u, v, edgeBase);
        if (oneway <= 0) addEdge(v, u, edgeBase);
      }
    }
  }

  // Helper: find nearest graph node to a lat/lon (preferring edges of given street name)
  function findNearestGraphNode(lat, lon, preferStreet) {
    const [tx, tz] = project(lat, lon);
    let bestId = null, bestScore = Infinity;
    for (const [nid, edges] of graphAdj.entries()) {
      if (edges.length === 0) continue;
      const p = nodePos(nid);
      if (!p) continue;
      const d = Math.hypot(p[0] - tx, p[1] - tz);
      if (d > 140) continue;
      const hasPref = preferStreet && edges.some((e) => e.street === preferStreet);
      const score = hasPref ? d * 0.4 : d;
      if (score < bestScore) {
        bestScore = score;
        bestId = nid;
      }
    }
    return bestId;
  }

  function dijkstraPath(startId, goalId) {
    if (!startId || !goalId) return null;
    const dist = new Map([[startId, 0]]);
    const prev = new Map();
    const heap = new MinHeap();
    const goalPos = nodePos(goalId);
    heap.push({ id: startId, g: 0, f: 0 });
    while (heap.size > 0) {
      const cur = heap.pop();
      if (cur.g > (dist.get(cur.id) ?? Infinity)) continue;
      if (cur.id === goalId) {
        const edges = [];
        let x = goalId;
        while (x !== startId) {
          const rec = prev.get(x);
          edges.push(rec.edge);
          x = rec.from;
        }
        edges.reverse();
        return edges;
      }
      const adj = graphAdj.get(cur.id);
      if (!adj) continue;
      for (const e of adj) {
        const ng = cur.g + e.cost;
        if (ng < (dist.get(e.to) ?? Infinity)) {
          dist.set(e.to, ng);
          prev.set(e.to, { from: cur.id, edge: e });
          const p = nodePos(e.to);
          const h = goalPos && p ? Math.hypot(goalPos[0] - p[0], goalPos[1] - p[1]) * 0.5 : 0;
          heap.push({ id: e.to, g: ng, f: ng + h });
        }
      }
    }
    return null;
  }

  // Places the lap passes through, in order. The lap follows the real one-way directions between them.
  const routeRefs = TRACK.via;

  // Try matching exact carriageway nodes cleanly so the whole loop connects one-way!
  function findCandidateNodes(ref, maxDist = 75) {
    const [tx, tz] = project(ref.lat, ref.lon);
    const out = [];
    for (const [nid, edges] of graphAdj.entries()) {
      const p = nodePos(nid);
      if (!p) continue;
      const d = Math.hypot(p[0] - tx, p[1] - tz);
      if (d > maxDist) continue;
      const matchesTarget = edges.some((e) => e.street === ref.name || TARGET_STREETS.has(e.street));
      if (!matchesTarget && d > 35) continue;
      out.push({ nid, d, matchesTarget });
    }
    out.sort((a, b) => (a.matchesTarget === b.matchesTarget ? a.d - b.d : a.matchesTarget ? -1 : 1));
    return out.slice(0, 8).map((c) => c.nid);
  }

  const startCandidates = IS_BAY ? findCandidateNodes(routeRefs[0], 60) : [];
  const fullLoopLegs = [...routeRefs];
  let bestLoop = null;
  let bestLoopLen = Infinity;

  // Pick waypoints starting from each candidate of Esplanade Drive (southbound)
  for (const sNode of startCandidates) {
    const legs = [];
    let cur = sNode;
    let ok = true;
    // Check heading of outgoing edge from sNode (must point roughly SOUTH, dz > 0)
    const outEdges = graphAdj.get(sNode) || [];
    const goesSouth = outEdges.some((e) => {
      const p0 = nodePos(sNode), p1 = nodePos(e.to);
      return p0 && p1 && p1[1] - p0[1] > 0.5 && /Esplanade/i.test(e.street);
    });
    if (!goesSouth) continue;

    for (let i = 1; i <= fullLoopLegs.length; i++) {
      const targetRef = fullLoopLegs[i % fullLoopLegs.length];
      const goalCandidates = i === fullLoopLegs.length ? [sNode] : findCandidateNodes(targetRef, 80);
      let segBest = null;
      let segCost = Infinity;
      let segGoal = null;
      for (const g of goalCandidates) {
        const pathEdges = dijkstraPath(cur, g);
        if (!pathEdges) continue;
        const c = pathEdges.reduce((s, e) => s + e.cost, 0);
        if (c < segCost) {
          segCost = c;
          segBest = pathEdges;
          segGoal = g;
        }
      }
      if (!segBest) { ok = false; break; }
      legs.push(...segBest);
      cur = segGoal;
    }
    if (ok) {
      const totalM = legs.reduce((s, e) => s + e.dist, 0);
      if (totalM > 2800 && totalM < 5000 && totalM < bestLoopLen) {
        bestLoopLen = totalM;
        bestLoop = { startNode: sNode, edges: legs };
      }
    }
  }

  if (!bestLoop) {
    if (IS_BAY) console.warn('[build-city] Strict southbound search failed; trying relaxed loop search.');
    const anchors = routeRefs.map((r) => findNearestGraphNode(r.lat, r.lon, r.name));
    const legs = [];
    for (let i = 0; i < anchors.length; i++) {
      const seg = dijkstraPath(anchors[i], anchors[(i + 1) % anchors.length]);
      if (!seg) {
        throw new Error(`Failed to route leg ${routeRefs[i].name} -> ${routeRefs[(i + 1) % anchors.length].name}`);
      }
      legs.push(...seg);
      if (process.argv.includes('--legs')) {
        const at = nodePos(anchors[i]).map(Math.round);
        console.log(`[leg] ${routeRefs[i].name} @${at}: ${[...new Set(seg.map((e) => e.street))].join(' > ')} ${Math.round(seg.reduce((s, e) => s + e.dist, 0))} m`);
      }
    }
    bestLoop = { startNode: anchors[0], edges: legs };
  }

  const routeWayIds = new Set(bestLoop.edges.map((e) => e.wayId));

  // Raw node sequence along loop (carrying street name, bridge, width per edge)
  const rawRouteSegs = bestLoop.edges.map((e) => {
    const p1 = nodePos(e.to);
    return { x: p1[0], z: p1[1], street: e.street, bridge: e.bridge, width: e.width };
  });
  const sPos = nodePos(bestLoop.startNode);
  const rawPts = [{ x: sPos[0], z: sPos[1], street: rawRouteSegs[0].street, bridge: rawRouteSegs[0].bridge, width: rawRouteSegs[0].width }, ...rawRouteSegs];
  // Remove closing duplicate
  rawPts.pop();

  // Fill blank street names from previous non-blank segment
  let lastStreet = rawPts.find((p) => p.street)?.street || routeRefs[0].name;
  for (const p of rawPts) {
    if (p.street) lastStreet = p.street;
    else p.street = lastStreet;
  }

  // Ensure anticlockwise winding in (x, z): negative signed area = CCW from above!
  const rawFlat = [];
  for (const p of rawPts) rawFlat.push(p.x, p.z);
  if (IS_BAY && signedArea(rawFlat) > 0) {
    rawPts.reverse();
  }

  // Helper to attach nearest metadata from rawPts after smoothing
  function nearestRawMeta(x, z) {
    let bestD2 = Infinity, bestIdx = 0;
    const n = rawPts.length;
    for (let i = 0; i < n; i++) {
      const a = rawPts[i], b = rawPts[(i + 1) % n];
      const d2 = distSqToSegment(x, z, a.x, a.z, b.x, b.z);
      if (d2 < bestD2) { bestD2 = d2; bestIdx = i; }
    }
    return rawPts[(bestIdx + 1) % n];
  }

  // Chaikin closed-loop smoothing (2 iterations for silky corners without shrinking curves)
  function chaikinClosed(pts, iters) {
    let cur = pts.map((p) => [p.x, p.z]);
    for (let it = 0; it < iters; it++) {
      const next = [];
      const n = cur.length;
      for (let i = 0; i < n; i++) {
        const a = cur[i], b = cur[(i + 1) % n];
        next.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
        next.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
      }
      cur = next;
    }
    return cur;
  }

  // Pre-subdivide long straight segments before Chaikin so straight runs don't drift toward intersections
  const subdivided = [];
  for (let i = 0; i < rawPts.length; i++) {
    const a = rawPts[i], b = rawPts[(i + 1) % rawPts.length];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const steps = Math.max(1, Math.round(len / 14));
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      subdivided.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
    }
  }
  const smoothed = chaikinClosed(subdivided, 2);

  // Measure perimeter & resample uniformly every ~8 m
  const cumLen = [0];
  for (let i = 0; i < smoothed.length; i++) {
    const a = smoothed[i], b = smoothed[(i + 1) % smoothed.length];
    cumLen.push(cumLen[i] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const totalSmoothed = cumLen[cumLen.length - 1];
  const sampleCount = Math.round(totalSmoothed / 8.0);
  const stepLen = totalSmoothed / sampleCount;

  const resampled = [];
  let segIdx = 0;
  for (let i = 0; i < sampleCount; i++) {
    const targetS = i * stepLen;
    while (segIdx < smoothed.length - 1 && cumLen[segIdx + 1] < targetS) segIdx++;
    const s0 = cumLen[segIdx], s1 = cumLen[segIdx + 1];
    const t = s1 > s0 ? (targetS - s0) / (s1 - s0) : 0;
    const a = smoothed[segIdx], b = smoothed[(segIdx + 1) % smoothed.length];
    resampled.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }

  // OSM draws a junction turn as one sharp point. Relax those points until a car can follow them
  // and the inside edge of the road still has a radius of its own.
  relaxTurns(resampled, 90);

  // Rotate resampled loop so index 0 sits right on Esplanade Drive facing south near 1.28893, 103.85437
  const [startTargetX, startTargetZ] = project(routeRefs[0].lat, routeRefs[0].lon);
  let startIdx = 0, bestStartD = Infinity;
  for (let i = 0; i < resampled.length; i++) {
    const [rx, rz] = resampled[i];
    const next = resampled[(i + 1) % resampled.length];
    const dz = next[1] - rz;
    if (IS_BAY && dz <= 0.1) continue; // must be heading south (+Z)
    const d = Math.hypot(rx - startTargetX, rz - startTargetZ);
    if (d < bestStartD) { bestStartD = d; startIdx = i; }
  }
  const ordered = [...resampled.slice(startIdx), ...resampled.slice(0, startIdx)];

  const metaAt = (x, z) => {
    const meta = nearestRawMeta(x, z);
    return { street: meta.street || routeRefs[0].name, bridge: Boolean(meta.bridge) || isOverWater(x, z) };
  };
  // The final line and width wait until the buildings are known: see fitRoute below
  let route = [];
  let routeLength = 0;

  // Final CityRoad[] emission (clipped cleanly)
  const roads = [];
  for (const m of roadWayMeta) {
    const chains = clipPolylineToRect(m.pts, rMinX, rMinZ, rMaxX, rMaxZ);
    for (let i = 0; i < chains.length; i++) {
      const flat = cleanPolyline(chains[i], 0.8, 0.35);
      if (!flat) continue;
      const isRoute = routeWayIds.has(m.wid);
      const rObj = {
        id: `rd_${m.wid}${chains.length > 1 ? `_${i}` : ''}`,
        highway: m.hw,
        points: flat,
        width: round1(isRoute ? ROUTE_HALF_WIDTH * 2 : m.width),
        drivable: !m.elevated,
      };
      if (m.tags.name) rObj.name = m.tags.name;
      if (m.bridge) rObj.bridge = true;
      if (m.elevated) {
        rObj.elevated = true;
        rObj.elevation = ELEVATED_HEIGHT;
      }
      if (isRoute) rObj.isRoute = true;
      if (m.oneway !== 0) rObj.oneway = m.oneway;
      roads.push(rObj);
    }
  }

  // ---------- 5. Buildings & building:part ----------
  const skyOverrides = IS_BAY ? overrides.skyscrapers : (TRACK.heights ?? []);
  const landmarkHeights = {};

  // Build suppression sets from heroLandmarks
  const suppressWayIds = new Set();
  const suppressRelIds = new Set();
  for (const h of IS_BAY ? Object.values(hero) : [TRACK]) {
    for (const id of h.suppressWayIds || []) suppressWayIds.add(id);
    for (const id of h.suppressRelIds || []) suppressRelIds.add(id);
  }
  const stZone = hero.supertrees.suppressZone;
  const [stZoneX, stZoneZ] = project(stZone.lat, stZone.lon);
  const artSuppressR = hero.artscience.suppressRadiusM || 48;
  const artCenter = landmarks.find((l) => l.key === 'artscience');
  const flyerSuppressR = hero.flyer.suppressRadiusM || 65;
  const flyerCenter = landmarks.find((l) => l.key === 'flyer');
  const merlionSuppressR = hero.merlion.suppressRadiusM || 16;
  const merlionCenter = landmarks.find((l) => l.key === 'merlion');

  // Map explicit skyscraper override OSM IDs -> target height
  const skyByWayId = new Map();
  for (const s of skyOverrides) {
    for (const wid of s.osmWayIds || []) skyByWayId.set(wid, s);
  }

  // Collect relation outline/part roles first
  const relOutlineWayIds = new Set();
  const rawBuildings = [];
  const usedBuildingWayIds = new Set();

  function addRawCandidate({ id, osmId, isRel, isPart, tags, outer, holes }) {
    if (!outer || outer.length < 6) return;
    const bbox = ringBBox(outer);
    const boundsBBox = [BOUNDS.minX, BOUNDS.minZ, BOUNDS.maxX, BOUNDS.maxZ];
    if (!bboxOverlap(bbox, boundsBBox, 20)) return;
    const area = Math.abs(signedArea(outer));
    if (area < 8) return;
    const out = signedArea(outer) > 0 ? reverseRing(outer) : outer;
    const normHoles = (holes || [])
      .filter((h) => Math.abs(signedArea(h)) >= 6)
      .map((h) => (signedArea(h) < 0 ? reverseRing(h) : h));
    if (!validateEarcut(out, normHoles)) return;

    rawBuildings.push({
      id,
      osmId,
      isRel,
      isPart,
      tags: tags || {},
      outer: out,
      holes: normHoles,
      area,
      bbox,
      centroid: ringCentroid(out),
    });
  }

  // Process building/building:part relations
  for (const r of rels) {
    const t = r.tags || {};
    const isBuilding = Boolean(t.building);
    const isPart = Boolean(t['building:part']);
    if (!isBuilding && !isPart) continue;
    if (suppressRelIds.has(r.id)) continue;

    if (t.type === 'building') {
      // Collect relation parts & track outline IDs to suppress duplicates
      const hasParts = (r.members || []).some((m) => m.role === 'part');
      for (const m of r.members || []) {
        if (m.type === 'way' && m.role === 'outline' && hasParts) {
          relOutlineWayIds.add(m.ref);
        }
      }
      if (hasParts) continue; // child parts will be emitted via ways/rels!
    }

    const outerIds = [], innerIds = [];
    for (const m of r.members || []) {
      if (m.type !== 'way' || !ways.has(m.ref)) continue;
      if (m.role === 'inner') innerIds.push(m.ref);
      else if (m.role === 'outer' || m.role === '' || m.role === 'outline') {
        outerIds.push(m.ref);
        if (t.type === 'multipolygon' || m.role === 'outer') usedBuildingWayIds.add(m.ref);
      }
    }
    const outerChains = stitchWayIds(outerIds, ways);
    const innerRings = stitchWayIds(innerIds, ways)
      .map((ids) => cleanFlatRing(ids.map(nodePos).filter(Boolean), 0.25, 0.12))
      .filter(Boolean);
    for (let i = 0; i < outerChains.length; i++) {
      const outer = cleanFlatRing(outerChains[i].map(nodePos).filter(Boolean), 0.25, 0.12);
      if (!outer) continue;
      const myHoles = innerRings.filter((hr) => pointInRing(...ringCentroid(hr), outer));
      addRawCandidate({
        id: `b_r${r.id}_${i}`,
        osmId: r.id,
        isRel: true,
        isPart: isPart && !isBuilding,
        tags: t,
        outer,
        holes: myHoles,
      });
    }
  }

  // Process building/building:part ways
  for (const [wid, w] of ways.entries()) {
    const t = w.tags || {};
    const hasB = Boolean(t.building);
    const hasBP = Boolean(t['building:part']);
    if (!hasB && !hasBP) continue;
    if (usedBuildingWayIds.has(wid)) continue;
    if (w.nodes[0] !== w.nodes[w.nodes.length - 1]) continue;
    if (relOutlineWayIds.has(wid)) continue;
    const outer = cleanFlatRing(w.nodes.map(nodePos).filter(Boolean), 0.2, 0.12);
    if (!outer) continue;
    addRawCandidate({
      id: `b_${wid}`,
      osmId: wid,
      isRel: false,
      isPart: hasBP,
      tags: t,
      outer,
      holes: [],
    });
  }

  // Separate parts & parents; resolve heights
  let suppressedBuildings = 0;
  let partCount = 0;

  function isHeroSuppressed(cand) {
    if (cand.isRel && suppressRelIds.has(cand.osmId)) return true;
    if (!cand.isRel && suppressWayIds.has(cand.osmId)) return true;

    const name = cand.tags.name || '';
    const [cx, cz] = cand.centroid;
    // Mapped parts of a building that the game models by hand
    if (cand.isPart && TRACK.clear?.some((c) => Math.hypot(cx - c.x, cz - c.z) < c.r)) return true;

    // Supertree Grove grass boxes/towers
    if (IS_BAY && Math.hypot(cx - stZoneX, cz - stZoneZ) < stZone.radiusM) {
      if (cand.tags['building:material'] === 'grass' || cand.tags.man_made === 'tower') {
        return true;
      }
    }
    // ArtScience Museum (suppress building & nested lotus shelter inside radius)
    if (artCenter && Math.hypot(cx - artCenter.x, cz - artCenter.z) < artSuppressR) {
      return true;
    }
    // Singapore Flyer (suppress wheel slice parts & terminal inside radius, keep Car Park)
    if (flyerCenter && Math.hypot(cx - flyerCenter.x, cz - flyerCenter.z) < flyerSuppressR && !/Car Park/i.test(name)) {
      return true;
    }
    // Merlion
    if (merlionCenter && Math.hypot(cx - merlionCenter.x, cz - merlionCenter.z) < merlionSuppressR) {
      return true;
    }
    // MBS towers & SkyPark
    if (/^(Marina Bay Sands Tower|SkyPark)/i.test(name)) return true;
    return false;
  }

  function resolveHeights(cand) {
    const t = cand.tags;
    let override = null;
    if (!cand.isRel && skyByWayId.has(cand.osmId)) {
      override = skyByWayId.get(cand.osmId);
    } else if (t.name) {
      for (const s of skyOverrides) {
        if (s.excludeNames && s.excludeNames.some((ex) => t.name.includes(ex))) continue;
        if (s.matchNames.some((mn) => t.name === mn || t.name.includes(mn))) {
          const [ax, az] = project(s.approxLatLon[0], s.approxLatLon[1]);
          if (Math.hypot(cand.centroid[0] - ax, cand.centroid[1] - az) <= s.radiusM) {
            override = s;
            break;
          }
        }
      }
    }

    const rawMinH = parseLengthMeters(t.min_height);
    const minLevel = parseFloat(t['building:min_level'] || t.min_level || '');
    let minHeight = rawMinH !== null ? rawMinH : Number.isFinite(minLevel) && minLevel > 0 ? minLevel * 3.5 : 0;

    let height = parseLengthMeters(t.height) ?? parseLengthMeters(t['building:height']);
    if (override) {
      // Only override if this isn't a low podium unless it matches by explicit OSM ID
      if (!cand.isRel && skyByWayId.has(cand.osmId)) {
        height = override.height;
        landmarkHeights[override.key] = Math.max(landmarkHeights[override.key] || 0, override.height);
      } else if (cand.isPart || (height === null || height > 60)) {
        height = override.height;
        landmarkHeights[override.key] = Math.max(landmarkHeights[override.key] || 0, override.height);
      }
    }
    if (height === null) {
      const levels = parseFloat(t['building:levels'] || '');
      if (Number.isFinite(levels) && levels > 0 && levels <= 100) {
        height = levels * 3.5;
      }
    }
    if (height === null && TRACK.shophouses && !cand.isPart && cand.area < 300) height = 10.5;
    if (height === null) {
      height = estimateHeight(t, cand.area);
    }

    // Sanitize inverted OSM min_height >= height (like Republic Plaza 282..280 or Supertree 36..13!)
    if (minHeight >= height) {
      if (rawMinH !== null && parseLengthMeters(t.height) !== null) {
        return null; // degenerate inverted OSM sliver
      }
      minHeight = 0;
    }
    if (height - minHeight < 1.2) return null;
    height = Math.min(320, Math.max(2.0, height));
    minHeight = Math.max(0, minHeight);
    return { minHeight: round1(minHeight), height: round1(height) };
  }

  // Track MBS override height explicitly since its 3 towers are suppressed from buildings[]
  if (IS_BAY) landmarkHeights['Marina Bay Sands'] = 200;

  // Pre-filter hero-suppressed and compute valid heights
  const liveCandidates = [];
  for (const cand of rawBuildings) {
    if (isHeroSuppressed(cand)) {
      suppressedBuildings++;
      continue;
    }
    const h = resolveHeights(cand);
    if (!h) {
      suppressedBuildings++;
      continue;
    }
    cand.minHeight = h.minHeight;
    cand.height = h.height;
    liveCandidates.push(cand);
  }

  // Suppress parent `building` outlines wherever `building:part` covers them
  const parts = liveCandidates.filter((c) => c.isPart);
  const parents = liveCandidates.filter((c) => !c.isPart);

  const keptCandidates = [];
  for (const p of parents) {
    let partAreaInside = 0;
    let partCountInside = 0;
    let maxPartH = 0;
    for (const bp of parts) {
      if (!bboxOverlap(p.bbox, bp.bbox)) continue;
      if (!pointInPolygon(bp.centroid[0], bp.centroid[1], p.outer, p.holes)) continue;
      partCountInside++;
      if (bp.minHeight < 6) partAreaInside += bp.area;
      if (bp.height > maxPartH) maxPartH = bp.height;
    }
    // Suppress parent when parts cover >= 50% of base OR a taller tower/structure completely replaces it
    if (partCountInside > 0 && (partAreaInside >= p.area * 0.5 || (p.height <= 45 && maxPartH > p.height + 20 && partAreaInside >= p.area * 0.25))) {
      suppressedBuildings++;
      continue;
    }
    keptCandidates.push(p);
  }
  for (const bp of parts) {
    keptCandidates.push(bp);
    partCount++;
  }

  // Lay the circuit between what stands along the street, including landmarks the game models by hand
  {
    const solid = keptCandidates.filter((c) => c.minHeight < 4.5 && !(c.tags.building === 'roof' && c.area < 150));
    const walls = [...solid, ...rawBuildings.filter((c) => c.area > 40 && isHeroSuppressed(c))].map((c) => ({ ring: c.outer, bbox: c.bbox }));
    ({ route, routeLength } = fitRoute(ordered, walls, isOverWater, metaAt));
  }

  // Trim / push back / drop whatever still reaches over the road or its verge
  // Build fast route lookup grid or simple bucketed segment list
  const ROUTE_CELL = 40;
  const routeGrid = new Map();
  for (let i = 0; i < route.length; i++) {
    const a = route[i], b = route[(i + 1) % route.length];
    const minCx = Math.floor((Math.min(a.x, b.x) - ROUTE_REACH - 2) / ROUTE_CELL);
    const maxCx = Math.floor((Math.max(a.x, b.x) + ROUTE_REACH + 2) / ROUTE_CELL);
    const minCz = Math.floor((Math.min(a.z, b.z) - ROUTE_REACH - 2) / ROUTE_CELL);
    const maxCz = Math.floor((Math.max(a.z, b.z) + ROUTE_REACH + 2) / ROUTE_CELL);
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const key = `${cx},${cz}`;
        if (!routeGrid.has(key)) routeGrid.set(key, []);
        routeGrid.get(key).push(i);
      }
    }
  }

  function nearestRoutePoint(px, pz) {
    const cx = Math.floor(px / ROUTE_CELL);
    const cz = Math.floor(pz / ROUTE_CELL);
    const seen = new Set();
    let bestD2 = Infinity, bestX = px, bestZ = pz, bestSeg = -1;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const list = routeGrid.get(`${cx + dx},${cz + dz}`);
        if (!list) continue;
        for (const i of list) {
          if (seen.has(i)) continue;
          seen.add(i);
          const a = route[i], b = route[(i + 1) % route.length];
          const sdx = b.x - a.x, sdz = b.z - a.z;
          const len2 = sdx * sdx + sdz * sdz || 1;
          const t = Math.max(0, Math.min(1, ((px - a.x) * sdx + (pz - a.z) * sdz) / len2));
          const qx = a.x + sdx * t, qz = a.z + sdz * t;
          const d2 = (px - qx) ** 2 + (pz - qz) ** 2;
          if (d2 < bestD2) {
            bestD2 = d2; bestX = qx; bestZ = qz; bestSeg = i;
          }
        }
      }
    }
    return { dist: Math.sqrt(bestD2), qx: bestX, qz: bestZ, seg: bestSeg };
  }

  /** Room between a building and the wall line of the road: negative when it stands in the way. */
  function buildingMargin(ring) {
    let minD = Infinity;
    const bb = ringBBox(ring);
    const minCx = Math.floor((bb[0] - ROUTE_REACH - 2) / ROUTE_CELL);
    const maxCx = Math.floor((bb[2] + ROUTE_REACH + 2) / ROUTE_CELL);
    const minCz = Math.floor((bb[1] - ROUTE_REACH - 2) / ROUTE_CELL);
    const maxCz = Math.floor((bb[3] + ROUTE_REACH + 2) / ROUTE_CELL);
    const segs = new Set();
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const list = routeGrid.get(`${cx},${cz}`);
        if (list) for (const idx of list) segs.add(idx);
      }
    }
    if (segs.size === 0) return Infinity;
    for (const idx of segs) {
      const a = route[idx], b = route[(idx + 1) % route.length];
      const line = wallLine(idx);
      if (pointInRing(a.x, a.z, ring)) return -line;
      // Check vertex -> ring and ring edge -> segment
      const dA = minDistToPolyline(a.x, a.z, ring, true) - line;
      if (dA < minD) minD = dA;
      const n = ring.length / 2;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const ax = ring[i * 2], az = ring[i * 2 + 1];
        const bx = ring[j * 2], bz = ring[j * 2 + 1];
        if (segmentsIntersect(ax, az, bx, bz, a.x, a.z, b.x, b.z)) return -line;
        const dV = Math.sqrt(distSqToSegment(ax, az, a.x, a.z, b.x, b.z)) - line;
        if (dV < minD) minD = dV;
      }
    }
    return minD;
  }

  const wallLine = (seg) => (seg < 0 ? ROUTE_REACH : Math.max(route[seg].halfWidth, route[(seg + 1) % route.length].halfWidth) + ROUTE_VERGE - 0.4);

  let trimmedBuildings = 0;
  const lost = [];
  const buildings = [];

  for (const c of keptCandidates) {
    let outer = c.outer;
    let holes = c.holes;
    if (buildingMargin(outer) < 0) {
      trimmedBuildings++;
      // If it's a low overhang / skybridge / directly straddling the route, push back or exclude
      const pushed = outer.slice();
      let feasible = true;
      for (let i = 0; i < pushed.length; i += 2) {
        const px = pushed[i], pz = pushed[i + 1];
        const nr = nearestRoutePoint(px, pz);
        const line = wallLine(nr.seg);
        if (nr.dist < line + 0.2) {
          let nx = px - nr.qx, nz = pz - nr.qz;
          const nLen = Math.hypot(nx, nz);
          if (nLen < 0.01) {
            feasible = false;
            break;
          }
          // Make sure vertex stays on the SAME side as building centroid
          const [cx, cz] = c.centroid;
          const cnr = nearestRoutePoint(cx, cz);
          const sideDot = (cx - cnr.qx) * nx + (cz - cnr.qz) * nz;
          if (sideDot < 0) {
            feasible = false;
            break;
          }
          const target = line + 0.4;
          pushed[i] = round1(nr.qx + (nx / nLen) * target);
          pushed[i + 1] = round1(nr.qz + (nz / nLen) * target);
        }
      }
      if (
        feasible &&
        !ringSelfIntersects(pushed) &&
        Math.abs(signedArea(pushed)) >= Math.max(25, c.area * 0.3) &&
        buildingMargin(pushed) >= -0.5 &&
        validateEarcut(pushed, [])
      ) {
        outer = signedArea(pushed) > 0 ? reverseRing(pushed) : pushed;
        holes = []; // drop holes if pushed back to avoid hole leaking outside
      } else {
        lost.push(`${c.id} ${c.tags.name || c.tags.building || 'part'} ${Math.round(c.area)} m2`);
        continue; // nothing sensible is left of it
      }
    }

    const bb = ringBBox(outer);
    const kind = classifyBuildingKind(c.tags, c.height);
    const areaFinal = Math.abs(signedArea(outer));
    const bObj = {
      id: c.id,
      outer,
      minHeight: c.minHeight,
      height: c.height,
      kind,
      seed: hashSeed(c.id),
      bbox: [round1(bb[0]), round1(bb[1]), round1(bb[2]), round1(bb[3])],
      collidable: c.minHeight < 3.5 && c.height >= 2.5 && areaFinal >= 15,
    };
    if (holes && holes.length > 0) bObj.holes = holes;
    if (c.tags.name) bObj.name = c.tags.name;
    Object.assign(bObj, describeBuilding(c, areaFinal));
    buildings.push(bObj);
  }

  // ---------- 6. Checkpoints (11) ----------
  const checkpoints = [];
  for (let i = 0; i < CHECKPOINT_COUNT; i++) {
    const targetS = (i * routeLength) / CHECKPOINT_COUNT;
    let rp = route[0];
    let bestDiff = Infinity;
    for (const p of route) {
      const diff = Math.abs(p.s - targetS);
      if (diff < bestDiff) { bestDiff = diff; rp = p; }
    }
    const yaw = Math.atan2(-rp.tx, -rp.tz); // Three.js: forward = (-sin(yaw), 0, -cos(yaw))
    checkpoints.push({
      index: i,
      x: rp.x,
      z: rp.z,
      tx: rp.tx,
      tz: rp.tz,
      yaw: round4(yaw),
      halfWidth: rp.halfWidth,
      s: rp.s,
      street: rp.street,
      isFinish: i === 0,
    });
  }

  // ---------- 7. Barriers ----------
  const barriers = [];

  // 7a. Outer bbox safety edge barrier (inset 18 m)
  const inset = 18;
  barriers.push({
    kind: 'edge',
    closed: true,
    points: [
      round1(BOUNDS.minX + inset), round1(BOUNDS.minZ + inset),
      round1(BOUNDS.maxX - inset), round1(BOUNDS.minZ + inset),
      round1(BOUNDS.maxX - inset), round1(BOUNDS.maxZ - inset),
      round1(BOUNDS.minX + inset), round1(BOUNDS.maxZ - inset),
    ],
  });

  // 7b. Bridge barriers on main route bridge spans (strictly parallel along sides, >= halfWidth + 1.4 m)
  function segDistToRoute(ax, az, bx, bz) {
    let bestMargin = Infinity;
    let bestDist = Infinity;
    let intersects = false;
    const minX = Math.min(ax, bx) - 20, maxX = Math.max(ax, bx) + 20;
    const minZ = Math.min(az, bz) - 20, maxZ = Math.max(az, bz) + 20;
    for (let k = 0; k < route.length; k++) {
      const r0 = route[k], r1 = route[(k + 1) % route.length];
      if (Math.max(r0.x, r1.x) < minX || Math.min(r0.x, r1.x) > maxX ||
          Math.max(r0.z, r1.z) < minZ || Math.min(r0.z, r1.z) > maxZ) continue;
      if (segmentsIntersect(ax, az, bx, bz, r0.x, r0.z, r1.x, r1.z)) {
        intersects = true;
        return { intersects: true, minDist: 0, minMargin: -(Math.max(r0.halfWidth, r1.halfWidth) + 1) };
      }
      const d = Math.min(
        Math.sqrt(distSqToSegment(r0.x, r0.z, ax, az, bx, bz)),
        Math.sqrt(distSqToSegment(r1.x, r1.z, ax, az, bx, bz)),
        Math.sqrt(distSqToSegment(ax, az, r0.x, r0.z, r1.x, r1.z)),
        Math.sqrt(distSqToSegment(bx, bz, r0.x, r0.z, r1.x, r1.z))
      );
      const hw = Math.max(r0.halfWidth, r1.halfWidth);
      if (d < bestDist) bestDist = d;
      const margin = d - hw;
      if (margin < bestMargin) bestMargin = margin;
    }
    return { intersects, minDist: bestDist, minMargin: bestMargin };
  }

  function pointInsideRouteBuffer(px, pz, extraPad) {
    const nr = nearestRoutePoint(px, pz);
    if (!Number.isFinite(nr.dist) || nr.seg < 0) return false;
    const hw = Math.max(route[nr.seg].halfWidth, route[(nr.seg + 1) % route.length].halfWidth);
    return nr.dist < hw + extraPad;
  }

  // Push only clean polylines where every individual segment clears route by >= minClearanceExtra
  function pushValidatedBarrier(kind, rawPts, minClearanceExtra) {
    if (!rawPts || rawPts.length < 2) return;
    let cur = [rawPts[0]];
    const flush = () => {
      if (cur.length >= 2) {
        const flat = cleanPolyline(cur, 2.0, kind === 'bridge' ? 0.0 : 0.5);
        if (flat && flat.length >= 4) {
          // Verify post-simplification that RDP didn't chord across the route
          let sub = [[flat[0], flat[1]]];
          for (let i = 0; i < flat.length - 2; i += 2) {
            const ax = flat[i], az = flat[i + 1];
            const bx = flat[i + 2], bz = flat[i + 3];
            const chk = segDistToRoute(ax, az, bx, bz);
            if (!chk.intersects && chk.minMargin >= minClearanceExtra) {
              sub.push([bx, bz]);
            } else {
              if (sub.length >= 2) {
                const sf = [];
                for (const [sx, sz] of sub) sf.push(round1(sx), round1(sz));
                barriers.push({ kind, points: sf });
              }
              sub = [[bx, bz]];
            }
          }
          if (sub.length >= 2) {
            const sf = [];
            for (const [sx, sz] of sub) sf.push(round1(sx), round1(sz));
            barriers.push({ kind, points: sf });
          }
        }
      }
      cur = [];
    };
    for (let i = 0; i < rawPts.length - 1; i++) {
      const a = rawPts[i], b = rawPts[i + 1];
      const chk = segDistToRoute(a[0], a[1], b[0], b[1]);
      if (!chk.intersects && chk.minMargin >= minClearanceExtra) {
        if (cur.length === 0) cur.push(a);
        cur.push(b);
      } else {
        flush();
      }
    }
    flush();
  }

  let bStart = -1;
  for (let i = 0; i <= route.length; i++) {
    const isB = i < route.length && route[i].bridge;
    if (isB && bStart === -1) bStart = i;
    if (!isB && bStart !== -1) {
      if (i - bStart >= 2) {
        const leftPts = [], rightPts = [];
        for (let k = bStart; k < i; k++) {
          const p = route[k];
          // forward = (tx, tz), right = (-tz, tx)
          const rx = -p.tz, rz = p.tx;
          const off = p.halfWidth + 1.4;
          leftPts.push([p.x - rx * off, p.z - rz * off]);
          rightPts.push([p.x + rx * off, p.z + rz * off]);
        }
        pushValidatedBarrier('bridge', leftPts, 1.0);
        pushValidatedBarrier('bridge', rightPts, 1.0);
      }
      bStart = -1;
    }
  }

  // 7c. Waterfront barriers along main water shoreline, subdivided densely so NO chord ever crosses route/bridges
  const bridgeRoadPolys = roads.filter((r) => r.bridge && !r.elevated);
  function isBlockedWaterfrontPt(px, pz) {
    if (
      px <= wMinX + 2 || px >= wMaxX - 2 || pz <= wMinZ + 2 || pz >= wMaxZ - 2 ||
      px <= BOUNDS.minX + 12 || px >= BOUNDS.maxX - 12 || pz <= BOUNDS.minZ + 12 || pz >= BOUNDS.maxZ - 12
    ) {
      return true;
    }
    if (pointInsideRouteBuffer(px, pz, 2.8)) return true; // >= halfWidth + 2.8 m (>= 10.8 m from centerline)
    for (const br of bridgeRoadPolys) {
      if (minDistToPolyline(px, pz, br.points, false) < br.width * 0.6 + 3.0) return true;
    }
    return false;
  }

  for (const w of water) {
    if (Math.abs(signedArea(w.outer)) < 100000) continue; // main Marina Bay + Singapore River only (skip inland park ponds)
    const n = w.outer.length / 2;
    let cur = [];
    const flush = () => {
      pushValidatedBarrier('waterfront', cur, 2.5);
      cur = [];
    };
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const ax = w.outer[i * 2], az = w.outer[i * 2 + 1];
      const bx = w.outer[j * 2], bz = w.outer[j * 2 + 1];
      const segLen = Math.hypot(bx - ax, bz - az);
      if (segLen > 200) {
        flush();
        continue;
      }
      const steps = Math.max(1, Math.ceil(segLen / 2.5));
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        const px = ax + (bx - ax) * t;
        const pz = az + (bz - az) * t;
        if (isBlockedWaterfrontPt(px, pz)) {
          flush();
        } else {
          cur.push([px, pz]);
        }
      }
    }
    flush();
  }

  const details = streetDetails(route);

  // ---------- 8. Street Labels ----------
  const streetGroups = new Map();
  for (const r of roads) {
    if (!r.name || r.elevated) continue;
    if (!TARGET_STREETS.has(r.name) && !['primary', 'trunk'].includes(r.highway)) continue;
    if (!streetGroups.has(r.name)) streetGroups.set(r.name, []);
    streetGroups.get(r.name).push({ name: r.name, points: r.points, width: r.width });
  }
  const streets = [];
  for (const [name, list] of streetGroups.entries()) {
    // Emit the longest segment (plus any long distinct segment) for crisp non-cluttered labels
    list.sort((a, b) => b.points.length - a.points.length);
    for (const seg of list.slice(0, TARGET_STREETS.has(name) ? 3 : 1)) {
      let len = 0;
      for (let i = 0; i < seg.points.length - 2; i += 2) {
        len += Math.hypot(seg.points[i + 2] - seg.points[i], seg.points[i + 3] - seg.points[i + 1]);
      }
      if (len >= 90) streets.push(seg);
    }
  }

  // Measure true max height near each named skyscraper inside emitted city.buildings (MBS stays 200m hero)
  for (const s of skyOverrides) {
    if (s.key === 'Marina Bay Sands') {
      landmarkHeights[s.key] = 200;
      continue;
    }
    if (landmarkHeights[s.key]) continue; // already verified by exact OSM way ID / name override
    const [ax, az] = project(s.approxLatLon[0], s.approxLatLon[1]);
    let maxH = 0;
    for (const b of buildings) {
      const cx = (b.bbox[0] + b.bbox[2]) * 0.5;
      const cz = (b.bbox[1] + b.bbox[3]) * 0.5;
      if (Math.hypot(cx - ax, cz - az) <= s.radiusM && b.height > maxH) {
        maxH = b.height;
      }
    }
    landmarkHeights[s.key] = round1(maxH);
  }

  // ---------- 9. Assemble CityData ----------
  const minRouteWidthM = round1(Math.min(...route.map((p) => p.halfWidth * 2)));
  const city = {
    version: 1,
    bounds: BOUNDS,
    waterY: WATER_Y,
    routeLength,
    buildings,
    roads,
    water,
    parks,
    route,
    checkpoints,
    landmarks,
    barriers,
    streets,
    details,
    stats: {
      buildingCount: buildings.length,
      partCount,
      trimmedBuildings,
      suppressedBuildings,
      roadCount: roads.length,
      waterCount: water.length,
      parkCount: parks.length,
      routeLengthM: routeLength,
      minRouteWidthM,
      checkpointCount: checkpoints.length,
      landmarkHeights,
    },
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const json = JSON.stringify(city);
  fs.writeFileSync(OUT_FILE, json);
  const gz = zlib.gzipSync(json, { level: 9 });
  console.log(`[build-city] Wrote ${OUT_FILE}`);
  console.log(
    `[build-city] Size: ${(json.length / 1024).toFixed(1)} KB raw | ${(gz.length / 1024).toFixed(1)} KB gzip`
  );
  if (lost.length) console.log(`[build-city] In the way of the road and left out: ${lost.join(' | ')}`);
  console.log(`[build-city] Details: ${Object.entries(details).map(([k, v]) => `${v.length} ${k}`).join(', ')}`);
  console.log('[build-city] Stats:', JSON.stringify(city.stats, null, 2));
}

main();
