#!/usr/bin/env node
/**
 * Builds a mountain track: the same kind of map file as build-city.mjs, plus ground heights.
 * Run fetch-city.mjs and fetch-heights.mjs first.
 *   node scripts/build-mountain.mjs [track]     also draws .cache/map-<track>.svg
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { heightReader } from './heights.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ID = process.argv[2] ?? 'fuji';
const TRACK = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'tracks.json'), 'utf8'))[ID];
if (!TRACK?.mountain) throw new Error(`${ID} is not a mountain track in data/tracks.json`);
const raw = JSON.parse(fs.readFileSync(path.join(ROOT, '.cache', TRACK.raw), 'utf8'));
const HEIGHTS = path.join(ROOT, '.cache', 'heights');

const { centerLat, centerLon, south, west, north, east } = TRACK.bounds;
const PER_DEG = (6378137 * Math.PI) / 180;
const COS = Math.cos((centerLat * Math.PI) / 180);
const project = (lat, lon) => [(lon - centerLon) * PER_DEG * COS, -(lat - centerLat) * PER_DEG];
const reader = (z) => {
  const at = heightReader(HEIGHTS, z);
  return (x, z2) => at(centerLat - z2 / PER_DEG, centerLon + x / (PER_DEG * COS)) - seaLevel;
};
// Heights count from a little above the lake, whose level is the commonest height on the map
let seaLevel = 0;
const natural = reader(14);
const beyond = reader(12);
const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const r4 = (v) => Math.round(v * 1e4) / 1e4;

const [minX, maxZ] = project(south, west);
const [maxX, minZ] = project(north, east);
const bounds = { south, west, north, east, centerLat, centerLon, minX: r1(minX), maxX: r1(maxX), minZ: r1(minZ), maxZ: r1(maxZ), width: r1(maxX - minX), depth: r1(maxZ - minZ) };

const nodes = new Map();
const ways = new Map();
const rels = [];
for (const e of raw.elements) {
  if (e.type === 'node') nodes.set(e.id, project(e.lat, e.lon));
  else if (e.type === 'way') ways.set(e.id, { ...e, tags: e.tags ?? ways.get(e.id)?.tags ?? {} });
  else rels.push(e);
}
{
  const count = new Map();
  for (let x = minX; x < maxX; x += 40) for (let z = minZ; z < maxZ; z += 40) {
    const h = Math.round(natural(x, z) * 10) / 10;
    count.set(h, (count.get(h) ?? 0) + 1);
  }
  seaLevel = r1([...count].reduce((a, b) => (b[1] > a[1] ? b : a))[0] + 2.2);
}
const line = (w) => w.nodes.map((n) => nodes.get(n)).filter(Boolean);
const flat = (pts) => pts.flatMap(([x, z]) => [r1(x), r1(z)]);
const inBounds = ([x, z]) => x > minX && x < maxX && z > minZ && z < maxZ;

// ---------------- The lap ----------------

const CLASSES = /^(trunk|primary|secondary|tertiary|unclassified|residential)$/;
const graph = new Map();
for (const w of ways.values()) {
  if (!CLASSES.test(w.tags.highway ?? '')) continue;
  for (let i = 1; i < w.nodes.length; i++) {
    const [a, b] = [w.nodes[i - 1], w.nodes[i]];
    if (!nodes.has(a) || !nodes.has(b)) continue;
    const [p, q] = [nodes.get(a), nodes.get(b)];
    const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    for (const [u, v] of [[a, b], [b, a]]) (graph.get(u) ?? graph.set(u, []).get(u)).push({ to: v, d, way: w });
  }
}

function shortest(from, to) {
  const best = new Map([[from, 0]]);
  const back = new Map();
  const open = new Set([from]);
  while (open.size) {
    let at = null;
    for (const n of open) if (at === null || best.get(n) < best.get(at)) at = n;
    if (at === to) break;
    open.delete(at);
    for (const e of graph.get(at)) {
      const d = best.get(at) + e.d;
      if (d < (best.get(e.to) ?? Infinity)) {
        best.set(e.to, d);
        back.set(e.to, { from: at, way: e.way });
        open.add(e.to);
      }
    }
  }
  const out = [];
  for (let n = to; n !== from; n = back.get(n).from) out.unshift({ node: n, way: back.get(n).way });
  return out;
}

const stops = TRACK.via.map(({ lat, lon }) => {
  const [x, z] = project(lat, lon);
  return [...graph.keys()].reduce((a, b) => (Math.hypot(nodes.get(a)[0] - x, nodes.get(a)[1] - z) <= Math.hypot(nodes.get(b)[0] - x, nodes.get(b)[1] - z) ? a : b));
});
const legs = stops.flatMap((from, i) => shortest(from, stops[(i + 1) % stops.length]));
const lapWays = new Set(legs.map((l) => l.way.id));
let pts = legs.map((l) => nodes.get(l.node));

function resample(list, spacing) {
  const cum = [0];
  list.forEach((a, i) => {
    const b = list[(i + 1) % list.length];
    cum.push(cum[i] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  });
  const total = cum[list.length];
  const count = Math.round(total / spacing);
  const out = [];
  for (let i = 0, k = 0; i < count; i++) {
    const s = (i * total) / count;
    while (k < list.length - 1 && cum[k + 1] < s) k++;
    const [a, b] = [list[k], list[(k + 1) % list.length]];
    const t = (s - cum[k]) / (cum[k + 1] - cum[k] || 1);
    out.push(a.map((v, c) => v + (b[c] - v) * t));
  }
  return out;
}
const segment = (x, z, a, b) => {
  const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(a[0] + dx * t - x, a[1] + dz * t - z);
};
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const ring = (list, i) => list[((i % list.length) + list.length) % list.length];
const mean = (list, reach) => list.map((_, i) => {
  let sum = 0;
  for (let k = -reach; k <= reach; k++) sum += ring(list, i + k);
  return sum / (2 * reach + 1);
});

// Real hairpins are tighter than the widened road can follow: ease only those open
const TIGHTEST = TRACK.tightest ?? 21;
const SPACING = 8;
// The mountain pass is narrower, so its bends may stay tighter
const PASS = TRACK.pass && { ...TRACK.pass, a: project(TRACK.pass.south, TRACK.pass.west), b: project(TRACK.pass.north, TRACK.pass.east) };
const onPass = ([x, z]) => Boolean(PASS) && x > PASS.a[0] && x < PASS.b[0] && z < PASS.a[1] && z > PASS.b[1];
pts = resample(pts, SPACING);
for (let pass = 0; pass < 1100; pass++) {
  const turn = pts.map((p, i) => {
    const [a, b] = [ring(pts, i - 2), ring(pts, i + 2)];
    return Math.abs(wrap(Math.atan2(b[1] - p[1], b[0] - p[0]) - Math.atan2(p[1] - a[1], p[0] - a[0]))) / (2 * SPACING);
  });
  const limit = pts.map((p) => 1 / (onPass(p) ? PASS.tightest : TIGHTEST));
  if (pass > 520 && turn.every((v, i) => v < limit[i])) break;
  pts = pts.map((p, i) => {
    const hot = Math.max(...[-2, -1, 0, 1, 2].map((k) => ring(turn, i + k)));
    const pull = hot > limit[i] ? 0.5 : onPass(p) ? 0.004 : 0.03;
    const [a, b] = [ring(pts, i - 1), ring(pts, i + 1)];
    return [p[0] + ((a[0] + b[0]) / 2 - p[0]) * pull, p[1] + ((a[1] + b[1]) / 2 - p[1]) * pull];
  });
  // The arms of a hairpin need room for two wide roads and the bank between them
  if (PASS && pass < 500) {
    const push = pts.map(() => [0, 0]);
    for (let i = 0; i < pts.length; i++) {
      if (!onPass(pts[i])) continue;
      for (let j = i + 9; j < i + 90; j++) {
        const q = ring(pts, j);
        const [dx, dz] = [q[0] - pts[i][0], q[1] - pts[i][1]];
        const d = Math.hypot(dx, dz) || 1;
        if (d > PASS.apart || !onPass(q)) continue;
        const f = (0.12 * (PASS.apart - d)) / d;
        push[i][0] -= dx * f;
        push[i][1] -= dz * f;
        push[j % pts.length][0] += dx * f;
        push[j % pts.length][1] += dz * f;
      }
    }
    pts = pts.map((p, i) => [p[0] + Math.max(-2, Math.min(2, push[i][0])), p[1] + Math.max(-2, Math.min(2, push[i][1]))]);
  }
  if (pass % 20 === 19) pts = resample(pts, SPACING);
}
pts = resample(pts, SPACING);

// ---------------- Its heights ----------------

// Which stretches are tunnel or bridge on the map; short culverts do not count
const on = (tag) => {
  const lines = [...lapWays].map((id) => ways.get(id)).filter((w) => w.tags[tag] && w.tags[tag] !== 'no').map(line);
  // The lap may also cross over its own tunnel, so the two must run the same way
  const along = (i, a, b) => {
    const [p, q] = [ring(pts, i - 1), ring(pts, i + 1)];
    const [ux, uz, vx, vz] = [q[0] - p[0], q[1] - p[1], b[0] - a[0], b[1] - a[1]];
    return Math.abs(ux * vx + uz * vz) > 0.9 * Math.hypot(ux, uz) * Math.hypot(vx, vz);
  };
  const flags = pts.map(([x, z], k) => lines.some((l) => l.some((b, i) => i && segment(x, z, l[i - 1], b) < 9 && along(k, l[i - 1], b))));
  const runs = [];
  flags.forEach((f, i) => {
    if (!f || (i && flags[i - 1])) return;
    let to = i;
    while (to + 1 < flags.length && flags[to + 1]) to++;
    if ((to - i) * SPACING > 90) runs.push([i, to]);
  });
  return runs;
};
const bridges = on('bridge');
const deck = pts.map((_, i) => bridges.some(([a, b]) => i >= a && i <= b));
let y = pts.map(([x, z]) => natural(x, z));
for (const [a, b] of on('tunnel')) {
  // Straight through the hill from one mouth to the other
  const [from, to] = [ring(y, a - 3), ring(y, b + 3)];
  for (let i = a - 2; i <= b + 2; i++) y[(i + y.length) % y.length] = from + ((to - from) * (i - a + 3)) / (b - a + 6);
}
for (const [a, b] of bridges) {
  // Clear of the water, highest in the middle
  const [from, to] = [ring(y, a - 3), ring(y, b + 3)];
  for (let i = a; i <= b; i++) {
    const t = (i - a) / (b - a);
    y[i] = Math.max(from + (to - from) * t, 2.5) + 5.5 * Math.sin(Math.PI * t);
  }
}
// The road keeps its feet dry
y = y.map((v, i) => (v > -6 ? Math.max(v, 0.6) : v)); // the town behind the mountain lies lower than the lake
for (let k = 0; k < 3; k++) y = mean(y, 4);
const STEEPEST = 0.125;
for (let k = 0; k < 4000; k++) {
  let changed = false;
  for (let i = 0; i < y.length; i++) {
    const j = (i + 1) % y.length;
    const over = Math.abs(y[j] - y[i]) - STEEPEST * SPACING;
    if (over <= 0.001) continue;
    const d = (Math.sign(y[j] - y[i]) * over) / 2;
    y[i] += d;
    y[j] -= d;
    changed = true;
  }
  if (!changed) break;
}
for (let k = 0; k < 3; k++) y = mean(y, 3);

const svgMap = (extra = '') => {
  let out = '';
  for (let z = minZ; z < maxZ; z += 20) {
    for (let x = minX; x < maxX; x += 20) {
      const lit = 45 + (natural(x - 15, z - 15) - natural(x + 15, z + 15)) * 2.2;
      out += `<rect x="${x | 0}" y="${z | 0}" width="21" height="21" fill="hsl(${125 - natural(x, z) * 0.2} 28% ${Math.max(8, Math.min(88, lit)) | 0}%)"/>`;
    }
  }
  for (const w of ways.values()) {
    const d = `M${line(w).map((p) => p.map(Math.round).join(' ')).join('L')}`;
    if (w.tags.building) out += `<path d="${d}" fill="#a44"/>`;
    else if (w.tags.natural === 'water') out += `<path d="${d}" fill="#48b"/>`;
    else if (CLASSES.test(w.tags.highway ?? '')) out += `<path d="${d}" fill="none" stroke="#fff" stroke-width="5"/>`;
  }
  out += `<path d="M${pts.map((p) => p.map(r1).join(' ')).join('L')}Z" fill="none" stroke="#f60" stroke-width="16"/>`;
  for (let i = 0; i < pts.length; i += 25) out += `<text x="${pts[i][0] + 12}" y="${pts[i][1]}" font-size="40" stroke="#fff" stroke-width="8" paint-order="stroke">${i}:${Math.round(y[i])}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX} ${minZ} ${maxX - minX} ${maxZ - minZ}" width="1800">${out}${extra}</svg>`;
};

// Start where the lap does
{
  const [sx, sz] = project(TRACK.startAt.lat, TRACK.startAt.lon);
  const first = pts.reduce((best, p, i) => (Math.hypot(p[0] - sx, p[1] - sz) < Math.hypot(pts[best][0] - sx, pts[best][1] - sz) ? i : best), 0);
  pts = [...pts.slice(first), ...pts.slice(0, first)];
  y = [...y.slice(first), ...y.slice(0, first)];
  deck.push(...deck.splice(0, first));
}
const n = pts.length;
const step = pts.map((p, i) => Math.hypot(ring(pts, i + 1)[0] - p[0], ring(pts, i + 1)[1] - p[1]));
const tangent = pts.map((_, i) => {
  const [a, b] = [ring(pts, i - 1), ring(pts, i + 1)];
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
});
const curvature = mean(pts.map((_, i) => {
  const [a, b] = [ring(tangent, i - 1), ring(tangent, i + 1)];
  return Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]) / (ring(step, i - 1) + step[i]);
}), 2);

const lapLines = [...lapWays].map((id) => ({ pts: line(ways.get(id)), tags: ways.get(id).tags }));
let street = '';
const names = pts.map(([x, z]) => {
  let best = Infinity;
  let tags = null;
  for (const l of lapLines) {
    for (let i = 1; i < l.pts.length; i++) {
      const d = segment(x, z, l.pts[i - 1], l.pts[i]);
      if (d < best) [best, tags] = [d, l.tags];
    }
  }
  street = TRACK.streetNames[tags['tunnel:name']] ?? TRACK.streetNames[tags.name] ?? (tags.ref ? `Route ${tags.ref.split(';')[0]}` : street);
  return street;
});
names.forEach((name, i) => { if (!name) names[i] = names[n - 1]; });

const tunnelled = on('tunnel');
const wide = mean(mean(pts.map((p, i) => (onPass(p) && !tunnelled.some(([a, b]) => i >= a - 4 && i <= b + 4) ? PASS.halfWidth : TRACK.halfWidth)), 6), 6);

let s = 0;
const route = pts.map((p, i) => {
  if (i) s += step[i - 1];
  return { x: r1(p[0]), z: r1(p[1]), y: r2(y[i]), s: r1(s), tx: r4(tangent[i][0]), tz: r4(tangent[i][1]), halfWidth: r2(wide[i]), curvature: r4(curvature[i]), street: names[i], bridge: deck[i] };
});
const routeLength = r1(s + step[n - 1]);
const toLap = (x, z) => {
  let best = Infinity;
  for (let i = 0; i < n; i++) best = Math.min(best, segment(x, z, pts[i], ring(pts, i + 1)));
  return best;
};

const checkpoints = Array.from({ length: TRACK.checkpoints }, (_, index) => {
  const p = route[Math.round((index * n) / TRACK.checkpoints)];
  return { index, x: p.x, z: p.z, y: p.y, tx: p.tx, tz: p.tz, yaw: Math.round(Math.atan2(-p.tx, -p.tz) * 1000) / 1000, halfWidth: p.halfWidth, s: p.s, street: p.street, isFinish: index === 0 };
});

// ---------------- Lake, side roads, houses ----------------

const FAR = 9600;
const water = [];
for (const rel of rels) {
  if (rel.tags?.natural !== 'water') continue;
  const parts = rel.members.filter((m) => m.type === 'way' && m.role !== 'inner' && ways.has(m.ref)).map((m) => [...ways.get(m.ref).nodes]);
  while (parts.length) {
    const chain = parts.shift();
    for (let grew = true; grew && chain[0] !== chain[chain.length - 1]; ) {
      grew = false;
      for (let i = 0; i < parts.length; i++) {
        const next = parts[i][0] === chain[chain.length - 1] ? parts[i] : parts[i][parts[i].length - 1] === chain[chain.length - 1] ? parts[i].reverse() : null;
        if (!next) continue;
        chain.push(...next.slice(1));
        parts.splice(i, 1);
        grew = true;
        break;
      }
    }
    let shore = chain.map((id) => nodes.get(id)).filter(Boolean);
    const holes = rel.members.filter((m) => m.role === 'inner' && ways.has(m.ref)).map((m) => flat(line(ways.get(m.ref)).slice(0, -1))).filter((h) => h.length > 14);
    let area = 0;
    shore.forEach((a, i) => { const b = ring(shore, i + 1); area += a[0] * b[1] - b[0] * a[1]; });
    if (Math.abs(area) < 2e5) continue;
    // Far shores need no detail
    let last = null;
    shore = shore.filter((p) => {
      const gap = Math.max(4, (toLap(...p) - 200) / 40);
      if (last && Math.hypot(p[0] - last[0], p[1] - last[1]) < gap) return false;
      last = p;
      return true;
    });
    water.push({ id: `lake-${rel.id}`, outer: flat(shore), kind: 'lake', name: rel.tags['name:en'] ?? 'Lake', holes });
  }
}
const inRing = (x, z, r) => {
  let inside = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    if (r[i + 1] > z !== r[j + 1] > z && x < ((r[j] - r[i]) * (z - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i]) inside = !inside;
  }
  return inside;
};
const inLake = (x, z) => water.some((w) => inRing(x, z, w.outer) && !w.holes.some((h) => inRing(x, z, h)));

const roads = [];
for (const w of ways.values()) {
  if (!CLASSES.test(w.tags.highway ?? '')) continue;
  let part = [];
  const flush = () => {
    if (part.length > 1) roads.push({ id: `r${w.id}-${roads.length}`, highway: w.tags.highway, points: flat(part), width: /unclassified|residential/.test(w.tags.highway) ? 5 : 7, drivable: true });
    part = [];
  };
  const pathway = line(w);
  for (let i = 0; i < pathway.length; i++) {
    const [a, b] = [pathway[i], pathway[i + 1]];
    const onLap = b && toLap((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) < TRACK.halfWidth + 1;
    const seen = inBounds(a) && toLap(a[0], a[1]) < 320;
    if (seen) part.push(a);
    if (onLap || !seen) flush();
  }
  flush();
}

const buildings = [];
for (const w of ways.values()) {
  if (!w.tags.building) continue;
  const outer = line(w).slice(0, -1);
  if (outer.length < 3 || !outer.every(inBounds)) continue;
  const near = Math.min(...outer.map(([x, z]) => toLap(x, z)));
  if (near < TRACK.halfWidth + 3.5 || near > 230) continue;
  const xs = outer.map((p) => p[0]);
  const zs = outer.map((p) => p[1]);
  const area = Math.abs(outer.reduce((sum, a, i) => sum + a[0] * ring(outer, i + 1)[1] - ring(outer, i + 1)[0] * a[1], 0)) / 2;
  if (area < 28) continue;
  // Nothing stands across a slope this steep: the map and the heights disagree there
  const feet = outer.map(([x, z]) => natural(x, z));
  if (Math.max(...feet) - Math.min(...feet) > 7) continue;
  const levels = Number(w.tags['building:levels']) || (area > 700 ? 4 : area > 320 ? 3 : 2);
  buildings.push({ id: `b${w.id}`, outer: flat(outer), minHeight: 0, height: r1(levels * 3 + 0.6), kind: area > 320 ? 'commercial' : 'residential', seed: w.id % 9973, bbox: [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)].map(r1), collidable: true });
}

// How built-up each part of the map is, and the houses too far from the lap to be more than a roof
const TOWN = 80;
const town = { x0: r1(minX), z0: r1(minZ), cell: TOWN, cols: Math.ceil((maxX - minX) / TOWN) + 1, rows: Math.ceil((maxZ - minZ) / TOWN) + 1 };
const counted = new Float32Array(town.cols * town.rows);
const roofs = [];
const detailed = new Set(buildings.map((b) => b.id));
for (const w of ways.values()) {
  if (!w.tags.building) continue;
  const outer = line(w).slice(0, -1);
  if (outer.length < 3 || !outer.every(inBounds)) continue;
  const cx = outer.reduce((a, p) => a + p[0], 0) / outer.length;
  const cz = outer.reduce((a, p) => a + p[1], 0) / outer.length;
  counted[Math.round((cz - minZ) / TOWN) * town.cols + Math.round((cx - minX) / TOWN)]++;
  // Turned to its longest wall
  let [ux, uz, longest] = [1, 0, 0];
  outer.forEach((a, i) => {
    const b = ring(outer, i + 1);
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l > longest) [ux, uz, longest] = [(b[0] - a[0]) / l, (b[1] - a[1]) / l, l];
  });
  const us = outer.map(([x, z]) => x * ux + z * uz);
  const vs = outer.map(([x, z]) => z * ux - x * uz);
  const [long, wide] = [Math.max(...us) - Math.min(...us), Math.max(...vs) - Math.min(...vs)];
  if (long * wide < 45) continue;
  // A house the widened road has pushed out must not come back as a box
  if (!detailed.has(`b${w.id}`) && Math.min(...outer.map((p) => toLap(...p))) < 235) continue;
  const levels = Number(w.tags['building:levels']) || (long * wide > 700 ? 4 : long * wide > 320 ? 3 : 2);
  // Places are halved so that they fit; the sign of the height says whether a detailed version exists
  roofs.push(cx / 2, cz / 2, long / 2, wide / 2, (levels * 3 + 0.6) * (detailed.has(`b${w.id}`) ? -1 : 1), Math.atan2(uz, ux) * 100);
}
town.density = [...counted].map((v) => Math.min(9, Math.round(v * 1.3))).join('');

// ---------------- Ground ----------------

const pack = (list) => Buffer.from(Int16Array.from(list, (v) => Math.round(Math.max(-3270, Math.min(3270, v)) * 10)).buffer).toString('base64');
/** Heights as the step from what the neighbours suggest, low bytes first and then high ones: that shrinks to half in transit. */
function packGrid(list, cols) {
  const h = Int16Array.from(list, (v) => Math.round(Math.max(-3270, Math.min(3270, v)) * 10));
  const out = Buffer.alloc(h.length * 2);
  for (let i = 0; i < h.length; i++) {
    const [west, north] = [i % cols ? h[i - 1] : 0, i >= cols ? h[i - cols] : 0];
    const guess = i % cols && i >= cols ? west + north - h[i - cols - 1] : west || north;
    const step = h[i] - guess;
    const zig = (step << 1) ^ (step >> 31);
    out[i] = zig & 255;
    out[h.length + i] = (zig >> 8) & 255;
  }
  return out.toString('base64');
}
function grid(x0, z0, cell, cols, rows, at) {
  const list = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) list.push(at(x0 + i * cell, z0 + j * cell));
  return { x0: r1(x0), z0: r1(z0), cell, cols, rows, heights: packGrid(list, cols) };
}
const wet = (at) => (x, z) => (inLake(x, z) ? -9 : at(x, z));
const near = grid(minX, minZ, 10, Math.floor((maxX - minX) / 10) + 1, Math.floor((maxZ - minZ) / 10) + 1, wet(natural));
const far = grid(-FAR, -FAR, 80, (FAR * 2) / 80 + 1, (FAR * 2) / 80 + 1, wet(beyond));
const [fujiX, fujiZ] = project(35.3606, 138.7274);
const atFuji = reader(10);
const fuji = grid(fujiX - 13000, fujiZ - 13000, 250, 105, 105, (x, z) => atFuji(x, z));

const structures = on('tunnel').map(([a, b]) => ({ kind: 'tunnel', from: route[a].s, to: route[b].s }));
for (const [a, b] of bridges.length ? on('bridge') : []) structures.push({ kind: 'lakeBridge', from: route[a].s, to: route[b].s });
const city = {
  version: 1, bounds, waterY: -2.2, routeLength, buildings, roads, water, parks: [], route, checkpoints, landmarks: [], barriers: [], streets: [],
  details: { trees: [], benches: [], crossings: [], signals: [], stops: [] },
  mountain: { near, far, fuji: { ...fuji, x: r1(fujiX), z: r1(fujiZ) }, seaLevel, structures, town, roofs: pack(roofs) },
  stats: { buildingCount: buildings.length, partCount: 0, trimmedBuildings: 0, suppressedBuildings: 0, roadCount: roads.length, waterCount: water.length, parkCount: 0, routeLengthM: routeLength, minRouteWidthM: TRACK.halfWidth * 2, checkpointCount: checkpoints.length, landmarkHeights: {} },
};
const out = path.join(ROOT, 'public', TRACK.out);
fs.writeFileSync(out, JSON.stringify(city));
fs.writeFileSync(path.join(ROOT, '.cache', `map-${ID}.svg`), svgMap(structures.map((o) => { const p = route[Math.round((o.at ?? o.from) / 8)]; return `<circle cx="${p.x}" cy="${p.z}" r="22" fill="#06f"/>`; }).join('')));
const climb = route.reduce((sum, p, i) => sum + Math.max(0, ring(route, i + 1).y - p.y), 0);
console.log(`[build-mountain] ${out}: ${(fs.statSync(out).size / 1024).toFixed(0)} KB, lap ${routeLength} m, heights ${Math.min(...y).toFixed(0)} to ${Math.max(...y).toFixed(0)} m, climbs ${climb.toFixed(0)} m, tightest bend ${(1 / Math.max(...curvature.map(Math.abs))).toFixed(0)} m`);
const dig = route.map((p) => p.y - natural(p.x, p.z));
console.log(`[build-mountain] road against the land: at most ${Math.max(...dig.filter((_, i) => !tunnelled.some(([a, b]) => i >= a && i <= b))).toFixed(0)} m above it, ${(-Math.min(...dig.filter((_, i) => !tunnelled.some(([a, b]) => i >= a - 6 && i <= b + 6)))).toFixed(0)} m below; every 25 points on the pass: ${dig.map((v, i) => [i, v]).filter(([i]) => i % 25 === 0 && onPass(pts[i])).map(([i, v]) => `${i}:${v.toFixed(0)}`).join(' ')}`);
console.log(`[build-mountain] ${buildings.length} buildings, ${roads.length} side roads, lake with ${water[0]?.outer.length / 2} points, streets ${[...new Set(names)].join(', ')}`);
// Where two parts of the lap come close to each other
{
  const close = [];
  for (let i = 0; i < n; i++) for (let j = i + 12; j < n; j++) {
    if (n - j + i < 12) continue;
    const d = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]);
    if (d < TRACK.halfWidth * 2 + 14) close.push(`${i}/${j} ${d.toFixed(0)} m apart, ${(y[i] - y[j]).toFixed(0)} m higher`);
  }
  console.log(`[build-mountain] ${close.length} close pairs: ${close.filter((_, k) => k % Math.ceil(close.length / 16 || 1) === 0).join('; ')}`);
}
for (const o of structures) {
  const p = route[Math.round((o.at ?? (o.from + o.to) / 2) / 8)];
  const side = (d) => (natural(p.x - p.tz * d, p.z + p.tx * d) - p.y).toFixed(0);
  console.log(`[build-mountain] ${o.kind} at ${o.at ?? o.from}: road ${p.y} m, ground left ${side(-25)} ${side(-12)}, right ${side(12)} ${side(25)}`);
}
