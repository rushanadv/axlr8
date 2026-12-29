import * as THREE from 'three';
import earcut from 'earcut';
import type { CityBuilding } from '../../types';
import { makeRand } from '../rand';
import { Ground, SHELF } from './ground';
import { Solids } from './solids';

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** What a face is made of, as the whole part of `aInfo.x`; the fraction varies its colour from house to house. */
const PLASTER = 0;
const TIMBER = 1;
const TILES = 2;
const PLAIN = 3;
const HEDGE = 4;

function pointInRing(x: number, z: number, ring: number[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    if (ring[i + 1] > z !== ring[j + 1] > z && x < ((ring[j] - ring[i]) * (z - ring[i + 1])) / (ring[j + 1] - ring[i + 1]) + ring[i]) inside = !inside;
  }
  return inside;
}

/** Smallest upright rectangle round a footprint, turned to suit it: middle, half-sizes and direction of the long side. */
function fitted(outer: number[]): { x: number; z: number; long: number; short: number; dir: [number, number]; fill: number } {
  let best = { x: 0, z: 0, long: 1, short: 1, dir: [1, 0] as [number, number], fill: 0 };
  let least = Infinity;
  let area = 0;
  const n = outer.length;
  for (let i = 0; i < n; i += 2) {
    const [ax, az, bx, bz] = [outer[i], outer[i + 1], outer[(i + 2) % n], outer[(i + 3) % n]];
    area += (ax * bz - bx * az) / 2;
    const l = Math.hypot(bx - ax, bz - az);
    if (l < 0.5) continue;
    const [ux, uz] = [(bx - ax) / l, (bz - az) / l];
    let [u0, u1, v0, v1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let k = 0; k < n; k += 2) {
      const u = outer[k] * ux + outer[k + 1] * uz;
      const v = -outer[k] * uz + outer[k + 1] * ux;
      u0 = Math.min(u0, u);
      u1 = Math.max(u1, u);
      v0 = Math.min(v0, v);
      v1 = Math.max(v1, v);
    }
    const size = (u1 - u0) * (v1 - v0);
    if (size >= least) continue;
    least = size;
    const [u, v] = [(u0 + u1) / 2, (v0 + v1) / 2];
    const wide = u1 - u0 >= v1 - v0;
    best = { x: u * ux - v * uz, z: u * uz + v * ux, long: Math.max(u1 - u0, v1 - v0) / 2, short: Math.min(u1 - u0, v1 - v0) / 2, dir: wide ? [ux, uz] : [-uz, ux], fill: 0 };
  }
  best.fill = Math.abs(area) / least;
  return best;
}

/** A hedge or a low plastered wall round the plot, where the ground is level enough and no road is in the way. */
function garden(at: (l: number, s: number, y: number) => THREE.Vector3, f: ReturnType<typeof fitted>, floor: number, rand: () => number, ground: Ground, out: Solids): void {
  const hedge = rand() < 0.6;
  const [l, s] = [f.long + 2.7, f.short + 2.7];
  const gate = Math.floor(rand() * 4);
  const corners = [at(-l, -s, 0), at(l, -s, 0), at(l, s, 0), at(-l, s, 0)];
  corners.forEach((p, i) => {
    const q = corners[(i + 1) % 4];
    const steps = Math.max(2, Math.round(p.distanceTo(q) / 2.4));
    for (let k = 0; k < steps; k++) {
      if (i === gate && Math.abs(k - (steps - 1) / 2) < 0.8) continue;
      const [a, b] = [p.clone().lerp(q, k / steps), p.clone().lerp(q, (k + 1) / steps)];
      const c = a.clone().lerp(b, 0.5);
      const y = ground.height(c.x, c.z);
      const road = ground.road(c.x, c.z);
      if (Math.abs(y - floor) > 1.8 || (road && road.d < road.half + SHELF + 1.6)) continue;
      if (ground.toSideRoad(c.x, c.z) < 2.6) continue;
      const along = b.clone().sub(a).multiplyScalar(0.5);
      const across = V(-along.z, 0, along.x).normalize();
      c.y = y - 0.35;
      if (hedge) out.box(c, along, across.multiplyScalar(0.36), 1.35 + rand() * 0.22, [HEDGE, 0]);
      else {
        out.box(c, along, across.clone().multiplyScalar(0.1), 1.45, [PLASTER + 0.2, -9]);
        out.box(c.setY(y + 1.1), along, across.multiplyScalar(0.22), 0.12, [TILES + 0.1, 0]);
      }
    }
  });
}

/** One house or hotel on its real footprint. */
export function house(b: CityBuilding, ground: Ground, out: Solids): void {
  const rand = makeRand(b.seed * 7 + 13);
  const own = rand() * 0.98;
  const f = fitted(b.outer);
  const spots: number[] = [];
  for (let i = 0; i < b.outer.length; i += 2) spots.push(ground.height(b.outer[i], b.outer[i + 1]));
  const lowest = Math.min(...spots) - 0.6;
  const floor = spots.reduce((s, v) => s + v, 0) / spots.length + 0.35;
  const L = V(f.dir[0], 0, f.dir[1]);
  const S = V(-f.dir[1], 0, f.dir[0]);
  const at = (l: number, s: number, y: number) => V(f.x, y, f.z).addScaledVector(L, l).addScaledVector(S, s);
  const big = f.long * f.short * 4 > 330 || f.fill < 0.72;

  if (!big) {
    // A house: stone footing, plaster or timber walls, and a tiled roof with deep eaves
    const kind = (rand() < 0.5 ? TIMBER : PLASTER) + own;
    const top = floor + b.height - 0.6;
    const ring = [at(-f.long, -f.short, 0), at(f.long, -f.short, 0), at(f.long, f.short, 0), at(-f.long, f.short, 0)];
    out.prism(ring, lowest, floor, [PLAIN + 0.3, 0], false);
    for (let i = 0; i < 4; i++) {
      const [p, q] = [ring[i], ring[(i + 1) % 4]];
      out.quad(V(p.x, floor, p.z), V(p.x, top, p.z), V(q.x, top, q.z), V(q.x, floor, q.z), [kind, 0], [kind, top - floor], [kind, top - floor], [kind, 0]);
    }
    const eave = 0.75;
    const rise = f.short * 0.52;
    const drop = eave * 0.52;
    const hip = rand() < 0.55 ? Math.min(f.long * 0.6, f.short * 0.9) : 0;
    const tile = [TILES + rand() * 0.98, 0];
    const [l, s] = [f.long + eave, f.short + eave];
    const c = [at(-l, -s, top - drop), at(l, -s, top - drop), at(l, s, top - drop), at(-l, s, top - drop)];
    const [r0, r1] = [at(-l + (hip ? hip + eave : 0), 0, top + rise), at(l - (hip ? hip + eave : 0), 0, top + rise)];
    out.quad(c[1], c[0], r0, r1, tile);
    out.quad(c[3], c[2], r1, r0, tile);
    if (hip) {
      out.triangle(c[0], c[3], r0, tile);
      out.triangle(c[2], c[1], r1, tile);
    } else {
      for (const e of [-1, 1]) {
        const g = [at(e * f.long, -f.short, top), at(e * f.long, f.short, top), at(e * f.long, 0, top + rise)];
        if (e > 0) out.triangle(g[0], g[2], g[1], [kind, 6]);
        else out.triangle(g[0], g[1], g[2], [kind, 6]);
      }
    }
    if (b.height > 4.6) {
      // A second, narrower roof over the ground floor
      const y = floor + 2.75;
      for (const e of [-1, 1]) {
        const [a0, a1] = [at(-f.long - 0.3, e * f.short, y + 0.42), at(f.long + 0.3, e * f.short, y + 0.42)];
        const [b0, b1] = [at(-f.long - 0.3, e * (f.short + 1.05), y), at(f.long + 0.3, e * (f.short + 1.05), y)];
        if (e > 0) {
          out.quad(b0, b1, a1, a0, tile);
          out.quad(a0, a1, b1, b0, [PLAIN + 0.9, 0]);
        } else {
          out.quad(b1, b0, a0, a1, tile);
          out.quad(a1, a0, b0, b1, [PLAIN + 0.9, 0]);
        }
      }
    }
    garden(at, f, floor, rand, ground, out);
    // Underside of the eaves, and the ridge
    out.quad(c[0], c[1], c[2], c[3], [PLAIN + 0.9, 0]);
    out.box(at(0, 0, top + rise - 0.06), L.clone().multiplyScalar(f.long + (hip ? -hip : eave)), S.clone().multiplyScalar(0.16), 0.24, tile);
    return;
  }

  // Inns and hotels: the true outline, floor by floor, under a flat roof
  const ring: THREE.Vector3[] = [];
  for (let i = 0; i < b.outer.length; i += 2) ring.push(V(b.outer[i], 0, b.outer[i + 1]));
  let turn = 0;
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length];
    turn += p.x * q.z - q.x * p.z;
  });
  if (turn < 0) ring.reverse();
  const top = floor + b.height;
  const kind = PLASTER + own * 0.6;
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length];
    out.quad(V(p.x, lowest, p.z), V(p.x, floor, p.z), V(q.x, floor, q.z), V(q.x, lowest, q.z), [PLAIN + 0.3, 0]);
    out.quad(V(p.x, floor, p.z), V(p.x, top, p.z), V(q.x, top, q.z), V(q.x, floor, q.z), [kind, 0], [kind, top - floor], [kind, top - floor], [kind, 0]);
    // Balconies along the longer sides, one to a floor
    const run = Math.hypot(q.x - p.x, q.z - p.z);
    if (run > 9) {
      const l = q.clone().sub(p).setY(0).normalize();
      const s = V(-l.z, 0, l.x);
      const mid = p.clone().lerp(q, 0.5);
      if (pointInRing(mid.x + s.x * 0.5, mid.z + s.z * 0.5, b.outer)) s.negate();
      for (let y = floor + 3; y < top - 1.5; y += 3) {
        const c = mid.clone().addScaledVector(s, 0.55).setY(y - 0.12);
        out.box(c, l.clone().multiplyScalar(run / 2 - 0.6), s.clone().multiplyScalar(0.55), 0.16, [PLAIN + 0.05, 0]);
        out.box(c.clone().addScaledVector(s, 0.5), l.clone().multiplyScalar(run / 2 - 0.6), s.clone().multiplyScalar(0.03), 1.05, [PLAIN + (own > 0.5 ? 0.85 : 0.2), 0]);
      }
    }
    out.quad(V(p.x, top, p.z), V(p.x, top + 0.7, p.z), V(q.x, top + 0.7, q.z), V(q.x, top, q.z), [PLAIN + 0.1, 0]);
    out.quad(V(q.x, top, q.z), V(q.x, top + 0.7, q.z), V(p.x, top + 0.7, p.z), V(p.x, top, p.z), [PLAIN + 0.1, 0]);
  });
  const flat = ring.flatMap((p) => [p.x, p.z]);
  const tris = earcut(flat);
  for (let i = 0; i < tris.length; i += 3) {
    const [p, q, r] = [ring[tris[i]], ring[tris[i + 1]], ring[tris[i + 2]]].map((c) => V(c.x, top + 0.1, c.z));
    if ((q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x) < 0) out.triangle(p, q, r, [PLAIN + 0.5, 0]);
    else out.triangle(p, r, q, [PLAIN + 0.5, 0]);
  }
}

