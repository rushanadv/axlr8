#!/usr/bin/env node
/**
 * Generates .cache/map-check.svg and runs comprehensive geometry/contract checks
 * on one track's map file.
 *   node scripts/check-map.mjs [track]
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TRACKS = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'tracks.json'), 'utf8'));
const TRACK_ID = process.argv[2] ?? 'marina-bay';
const TRACK = TRACKS[TRACK_ID];
if (!TRACK) throw new Error(`Unknown track "${TRACK_ID}"`);
const IS_BAY = TRACK_ID === 'marina-bay';
const MAX_TURN = 0.62;
const MIN_WIDTH = (TRACK.halfWidth ?? 10) * 2;
const CITY_FILE = path.join(ROOT, 'public', TRACK.out);
const SVG_FILE = path.join(ROOT, '.cache', `map-check-${TRACK_ID}.svg`);

function signedArea(ring) {
  let s = 0;
  for (let i = 0; i < ring.length; i += 2) {
    const j = (i + 2) % ring.length;
    s += ring[i] * ring[j + 1] - ring[j] * ring[i + 1];
  }
  return s * 0.5;
}

function pointInRing(x, z, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const xi = ring[i], zi = ring[i + 1];
    const xj = ring[j], zj = ring[j + 1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-18) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function pointInPoly(x, z, poly) {
  if (!pointInRing(x, z, poly.outer)) return false;
  if (poly.holes) for (const h of poly.holes) if (pointInRing(x, z, h)) return false;
  return true;
}

function distSqToSeg(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const len2 = dx * dx + dz * dz;
  if (len2 < 1e-9) return (px - ax) ** 2 + (pz - az) ** 2;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / len2));
  return (px - (ax + dx * t)) ** 2 + (pz - (az + dz * t)) ** 2;
}

function orient2d(ax, az, bx, bz, cx, cz) {
  return (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
}

function segsIntersect(ax, az, bx, bz, cx, cz, dx, dz) {
  const o1 = orient2d(ax, az, bx, bz, cx, cz);
  const o2 = orient2d(ax, az, bx, bz, dx, dz);
  const o3 = orient2d(cx, cz, dx, dz, ax, az);
  const o4 = orient2d(cx, cz, dx, dz, bx, bz);
  return (o1 > 0) !== (o2 > 0) && (o3 > 0) !== (o4 > 0);
}

function ringToSvgPath(ring) {
  let d = '';
  for (let i = 0; i < ring.length; i += 2) {
    d += (i === 0 ? 'M' : 'L') + ring[i] + ',' + ring[i + 1];
  }
  return d + 'Z';
}

function main() {
  const raw = fs.readFileSync(CITY_FILE, 'utf8');
  const city = JSON.parse(raw);
  const gz = zlib.gzipSync(raw, { level: 9 });

  const b = city.bounds;
  const pad = 40;
  const vb = `${b.minX - pad} ${b.minZ - pad} ${b.width + pad * 2} ${b.depth + pad * 2}`;

  const waterPaths = city.water
    .map((w) => {
      const d = [ringToSvgPath(w.outer), ...(w.holes || []).map(ringToSvgPath)].join(' ');
      return `<path d="${d}" fill="#0c2b4a" fill-rule="evenodd" stroke="#1e5684" stroke-width="1"/>`;
    })
    .join('\n');

  const parkPaths = city.parks
    .map((p) => {
      const d = [ringToSvgPath(p.outer), ...(p.holes || []).map(ringToSvgPath)].join(' ');
      return `<path d="${d}" fill="#123026" fill-rule="evenodd" opacity="0.85"/>`;
    })
    .join('\n');

  const bldPaths = city.buildings
    .map((bl) => {
      const d = [ringToSvgPath(bl.outer), ...(bl.holes || []).map(ringToSvgPath)].join(' ');
      const shade = bl.height > 180 ? '#a9b8ff' : bl.height > 90 ? '#6e7ca8' : bl.height > 35 ? '#424b6b' : '#2a3047';
      return `<path d="${d}" fill="${shade}" fill-rule="evenodd" stroke="#101320" stroke-width="0.4"/>`;
    })
    .join('\n');

  const roadPaths = city.roads
    .map((r) => {
      let d = '';
      for (let i = 0; i < r.points.length; i += 2) {
        d += (i === 0 ? 'M' : 'L') + r.points[i] + ',' + r.points[i + 1];
      }
      const color = r.elevated ? '#ff2bd6' : r.isRoute ? '#19e3ff' : '#3a4258';
      const sw = r.elevated ? 6 : r.isRoute ? 4 : Math.max(1.5, r.width * 0.25);
      const op = r.elevated ? 0.65 : r.isRoute ? 0.45 : 0.7;
      return `<path d="${d}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" opacity="${op}"/>`;
    })
    .join('\n');

  const routePath =
    city.route.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.z}`).join('') + 'Z';

  const edge = (side) => city.route.map((p) => `${(p.x - p.tz * p.halfWidth * side).toFixed(1)},${(p.z + p.tx * p.halfWidth * side).toFixed(1)}`);
  const roadShape = `<path d="M${edge(1).join('L')}ZM${edge(-1).join('L')}Z" fill="#7d8794" fill-rule="evenodd"/>`;
  const dots = (list, colour) => list.reduce((out, v, i) => (i % 2 ? out : `${out}<circle cx="${v}" cy="${list[i + 1]}" r="2" fill="${colour}"/>`), '');

  const barrierPaths = city.barriers
    .map((br) => {
      let d = br.points.reduce((acc, v, i) => (i % 2 === 0 ? `${acc}${i === 0 ? 'M' : 'L'}${v},` : `${acc}${v}`), '');
      if (br.closed) d += 'Z';
      const c = br.kind === 'bridge' ? '#ffb020' : br.kind === 'waterfront' ? '#ff5f8a' : '#777';
      return `<path d="${d}" fill="none" stroke="${c}" stroke-width="2" stroke-dasharray="${br.kind === 'edge' ? '8,6' : 'none'}" opacity="0.8"/>`;
    })
    .join('\n');

  const cpMarkers = city.checkpoints
    .map((cp) => {
      const col = cp.isFinish ? '#ffffff' : '#ffb020';
      return `<circle cx="${cp.x}" cy="${cp.z}" r="${cp.isFinish ? 14 : 9}" fill="${col}" stroke="#05060d" stroke-width="2"/>
<text x="${cp.x + 12}" y="${cp.z + 5}" fill="${col}" font-size="18" font-family="monospace">${cp.index}</text>`;
    })
    .join('\n');

  const lmMarkers = city.landmarks
    .map((lm) => {
      const pts = (lm.points || [])
        .map((p) => `<circle cx="${p.x}" cy="${p.z}" r="7" fill="#ff2bd6"/>`)
        .join('');
      return `${pts}<circle cx="${lm.x}" cy="${lm.z}" r="14" fill="none" stroke="#ff2bd6" stroke-width="3"/>
<text x="${lm.x + 18}" y="${lm.z - 8}" fill="#ff9ef0" font-size="22" font-weight="bold" font-family="sans-serif">${lm.key}</text>`;
    })
    .join('\n');

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" width="1200" height="1200" style="background:#05060d">
${waterPaths}
${parkPaths}
${roadPaths}
${bldPaths}
${roadShape}
${barrierPaths}
${dots(city.details?.trees ?? [], '#5fae62')}
<path d="${routePath}" fill="none" stroke="#19e3ff" stroke-width="1.5" stroke-linejoin="round"/>
<line x1="${city.route[0].x}" y1="${city.route[0].z}" x2="${city.route[0].x + city.route[0].tx * 90}" y2="${city.route[0].z + city.route[0].tz * 90}" stroke="#fff" stroke-width="6"/>
${cpMarkers}
${lmMarkers}
<text x="${b.minX + 20}" y="${b.minZ + 40}" fill="#e6f7ff" font-size="28" font-family="monospace">axlr8 ${TRACK.name} | route ${(city.routeLength / 1000).toFixed(2)} km | bld=${city.buildings.length}</text>
</svg>`;

  fs.mkdirSync(path.dirname(SVG_FILE), { recursive: true });
  fs.writeFileSync(SVG_FILE, svg);

  // ---- Checks ----
  const routeFlat = [];
  for (const p of city.route) routeFlat.push(p.x, p.z);
  const routeArea = signedArea(routeFlat);
  const routeCCW = routeArea < 0;
  const minW = Math.min(...city.route.map((p) => p.halfWidth * 2));
  const bridgePts = city.route.filter((p) => p.bridge).length;
  const elevatedRoads = city.roads.filter((r) => r.elevated).length;

  // No building may stand on the road or its kerb
  let onRoad = 0;
  let minBuildingClearance = Infinity;
  let closestBld = null;
  for (const bl of city.buildings) {
    const [bx0, bz0, bx1, bz1] = bl.bbox;
    for (let i = 0; i < city.route.length; i++) {
      const a = city.route[i];
      if (a.x < bx0 - 15 || a.x > bx1 + 15 || a.z < bz0 - 15 || a.z > bz1 + 15) continue;
      const c = city.route[(i + 1) % city.route.length];
      let dMin = Infinity;
      if (pointInRing(a.x, a.z, bl.outer)) dMin = 0;
      else {
        const n = bl.outer.length / 2;
        for (let k = 0; k < n; k++) {
          const k2 = (k + 1) % n;
          const ax = bl.outer[k * 2], az = bl.outer[k * 2 + 1];
          const bx = bl.outer[k2 * 2], bz = bl.outer[k2 * 2 + 1];
          if (segsIntersect(ax, az, bx, bz, a.x, a.z, c.x, c.z)) {
            dMin = 0; break;
          }
          const d1 = Math.sqrt(distSqToSeg(a.x, a.z, ax, az, bx, bz));
          const d2 = Math.sqrt(distSqToSeg(ax, az, a.x, a.z, c.x, c.z));
          if (d1 < dMin) dMin = d1;
          if (d2 < dMin) dMin = d2;
        }
      }
      dMin -= Math.max(a.halfWidth, c.halfWidth);
      if (dMin < minBuildingClearance) {
        minBuildingClearance = dMin;
        closestBld = `${bl.id} (${bl.name || 'unnamed'})`;
      }
      if (dMin < 0.7) {
        onRoad++;
        console.error(`[FAIL] Building ${bl.id} (${bl.name || ''}) is ${dMin.toFixed(2)}m from the edge of the road at ${i} (${a.street})`);
        break;
      }
    }
  }

  // Verify ZERO barrier segment intersections or violations (< halfWidth + 0.5 m) with route centerline
  let barrierViolations = 0;
  let minBarrierMargin = Infinity;
  let closestBarrierInfo = '';
  for (let bi = 0; bi < city.barriers.length; bi++) {
    const br = city.barriers[bi];
    const n = br.points.length / 2;
    const count = br.closed ? n : n - 1;
    for (let i = 0; i < count; i++) {
      const j = (i + 1) % n;
      const ax = br.points[i * 2], az = br.points[i * 2 + 1];
      const bx = br.points[j * 2], bz = br.points[j * 2 + 1];
      for (let k = 0; k < city.route.length; k++) {
        const r0 = city.route[k], r1 = city.route[(k + 1) % city.route.length];
        const inter = segsIntersect(ax, az, bx, bz, r0.x, r0.z, r1.x, r1.z);
        const dMin = Math.min(
          Math.sqrt(distSqToSeg(r0.x, r0.z, ax, az, bx, bz)),
          Math.sqrt(distSqToSeg(r1.x, r1.z, ax, az, bx, bz)),
          Math.sqrt(distSqToSeg(ax, az, r0.x, r0.z, r1.x, r1.z)),
          Math.sqrt(distSqToSeg(bx, bz, r0.x, r0.z, r1.x, r1.z))
        );
        const hw = Math.max(r0.halfWidth, r1.halfWidth);
        const margin = inter ? -hw : dMin - hw;
        if (margin < minBarrierMargin) {
          minBarrierMargin = margin;
          closestBarrierInfo = `barrier[${bi}](${br.kind}) seg=${i} vs route[${k}](${r0.street}) dist=${dMin.toFixed(2)}m hw=${hw}m`;
        }
        if (inter || margin < 0.5) {
          barrierViolations++;
          console.error(
            `[FAIL] Barrier ${bi} (${br.kind}) seg ${i} violates route[${k}] (${r0.street}): intersect=${inter}, dist=${dMin.toFixed(2)}m, hw=${hw}m`
          );
          break;
        }
      }
    }
  }

  // Water coverage check
  const bayPts = !IS_BAY ? [] : [
    ['Marina Bay center', 0, 220],
    ['Singapore River (Esplanade Br)', -350, -55],
    ['Marina Channel (Bayfront Br)', 400, 55],
  ];
  const waterChecks = bayPts.map(([name, x, z]) => ({
    name,
    inWater: city.water.some((w) => pointInPoly(x, z, w)),
  }));

  // Quadrant check for landmarks
  console.log('=== MAP CHECK REPORT ===');
  console.log(`SVG written: ${SVG_FILE}`);
  console.log(`${TRACK.out} size: ${(raw.length / 1024).toFixed(1)} KB raw (${(raw.length / 1024 / 1024).toFixed(2)} MB) | ${(gz.length / 1024).toFixed(1)} KB gzip`);
  console.log('Stats:', city.stats);
  console.log(`Route length: ${city.routeLength} m (${(city.routeLength / 1000).toFixed(2)} km), samples: ${city.route.length}`);
  console.log(`Route winding signed area: ${routeArea.toFixed(0)} -> ${routeCCW ? 'anticlockwise' : 'clockwise'}`);
  console.log(`Route min width: ${minW.toFixed(1)} m (${minW >= MIN_WIDTH ? 'OK' : 'FAIL'})`);
  console.log(`Route bridge points: ${bridgePts} | Elevated viaduct road segments: ${elevatedRoads}`);
  console.log(`Route start pt[0]: x=${city.route[0].x}, z=${city.route[0].z}, tx=${city.route[0].tx}, tz=${city.route[0].tz}, street=${city.route[0].street}`);
  console.log(`Closest building to the edge of the road: ${minBuildingClearance.toFixed(2)} m (${closestBld}) | too close: ${onRoad}`);
  console.log(`Closest barrier margin beyond halfWidth: +${minBarrierMargin.toFixed(2)} m (${closestBarrierInfo}) | violations (< +0.5m or intersecting): ${barrierViolations}`);
  console.log('Water checks:', waterChecks);
  console.log('Landmarks:');
  for (const lm of city.landmarks) {
    console.log(`  ${lm.key}: x=${lm.x}, z=${lm.z}, yaw=${lm.yaw} (${((lm.yaw * 180) / Math.PI).toFixed(1)} deg), pts=${lm.points?.length || 0}`);
  }
  console.log('Skyscraper heights found:');
  for (const [k, v] of Object.entries(city.stats.landmarkHeights)) {
    console.log(`  ${k}: ${v} m`);
  }
  console.log('Checkpoints:', city.checkpoints.map((c) => `${c.index}:${c.street}@${c.s}m`).join(' | '));
  console.log('Barriers:', {
    edge: city.barriers.filter((x) => x.kind === 'edge').length,
    waterfront: city.barriers.filter((x) => x.kind === 'waterfront').length,
    bridge: city.barriers.filter((x) => x.kind === 'bridge').length,
  });
  console.log(`Streets: ${city.streets.length}`);

  // Print actual max heights of named skyscrapers inside city.buildings too
  console.log('Top 12 tallest buildings in city.json:');
  const sorted = [...city.buildings].sort((a, b) => b.height - a.height).slice(0, 12);
  for (const bl of sorted) {
    console.log(`  ${bl.id} ${bl.name || '(part)'} h=${bl.height}m minH=${bl.minHeight}m [${bl.bbox[0]},${bl.bbox[1]}]`);
  }

  // Sharpest turn between neighbouring points: a doubled-back or kinked route shows up here
  const worstTurn = Math.max(...city.route.map((p, i) => {
    const q = city.route[(i + 1) % city.route.length];
    return Math.abs(Math.atan2(p.tx * q.tz - p.tz * q.tx, p.tx * q.tx + p.tz * q.tz));
  }));
  console.log(`Sharpest turn between samples: ${((worstTurn * 180) / Math.PI).toFixed(0)} deg (${worstTurn < MAX_TURN ? 'OK' : 'FAIL'})`);

  if (worstTurn >= MAX_TURN || (IS_BAY && !routeCCW) || minW < MIN_WIDTH || onRoad > 0 || barrierViolations > 0 || city.routeLength < 2500 || city.routeLength > 4500) {
    process.exitCode = 1;
  }
}

main();
