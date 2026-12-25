import * as THREE from 'three';
import earcut from 'earcut';
import type { CityBuilding, CityData, RoutePoint } from '../../types';
import { LAYER_CITY_CASTER, LAYER_NEAR_CASTER, castsShadow, patchDaylight } from '../atmosphere';
import { pointInRing } from '../cityMesh';
import { LAYER_MAIN_ONLY, makeRand } from '../vegetation';
import { Ground, SHELF } from './ground';
import { Solids } from './solids';

export interface Village {
  group: THREE.Group;
  posts: Array<{ x: number; z: number }>;
  dispose: () => void;
}

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** What a face is made of, as the whole part of `aInfo.x`; the fraction varies its colour from house to house. */
const PLASTER = 0;
const TIMBER = 1;
const TILES = 2;
const PLAIN = 3;
const HEDGE = 4;

function houseMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82 });
  patchDaylight(mat, (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aInfo;\nvarying vec2 vInfo;\nvarying vec3 vFlat;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvInfo = aInfo;\nvFlat = normal;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vInfo;\nvarying vec3 vFlat;\nfloat vGlass = 0.0;\nfloat vLamp = 0.0;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 fn = normalize(vFlat);
        float kind = floor(vInfo.x + 0.001);
        float own = fract(vInfo.x + 0.001);
        vec2 along = normalize(vec2(fn.z, -fn.x) + 1e-5);
        vec4 grime = texture2D(uNoise, vDayPos.xz * 0.07 + vDayPos.y * 0.05);
        if (kind < 1.5) {
          vec2 face = vec2(dot(vDayPos.xz, along), vInfo.y); // vInfo.y: height above the ground floor
          vec2 fw = fwidth(face);
          vec3 wall = kind < 0.5
            ? mix(vec3(0.56, 0.53, 0.46), vec3(0.42, 0.36, 0.28), own) * (0.80 + 0.3 * grime.b)
            : mix(vec3(0.115, 0.070, 0.042), vec3(0.20, 0.15, 0.105), own) * (0.7 + 0.5 * texture2D(uNoise, vec2(face.x * 0.9, face.y * 0.05)).g);
          float slat = abs(fract(face.x / 0.45) - 0.5) * 0.45;
          if (kind > 0.5) wall *= 1.0 - 0.45 * (1.0 - smoothstep(0.012, 0.012 + fw.x, slat)) * min(1.0, 0.024 / fw.x);
          wall *= 0.72 + 0.28 * smoothstep(-0.2, 1.1, face.y);
          // A dark beam at every floor, and posts between the bays of timber houses
          float beam = abs(fract(face.y / 3.0) - 0.965) * 3.0;
          wall = mix(wall, vec3(0.070, 0.048, 0.032), (1.0 - smoothstep(0.075, 0.075 + fw.y, beam)) * 0.8);
          float post = abs(fract(face.x / 2.7) - 0.5) * 2.7;
          wall = mix(wall, vec3(0.060, 0.042, 0.030), smoothstep(1.28 - fw.x, 1.28, post) * step(0.5, kind) * 0.8);
          // Sliding windows in dark frames, one row to a floor
          vec2 bay = vec2(face.x / 2.7, face.y / 3.0);
          vec2 at = (fract(bay) - vec2(0.5, 0.52)) * vec2(2.7, 3.0);
          float r = fract(sin(dot(floor(bay), vec2(12.99, 78.23)) + own * 40.0) * 43758.5);
          vec2 halfSize = r > 0.62 ? vec2(0.86, 0.95) : vec2(0.70, 0.62);
          vec2 d = abs(at) - halfSize;
          float px = max(fw.x, fw.y);
          float frame = 1.0 - smoothstep(-px, px, max(d.x, d.y));
          float glass = 1.0 - smoothstep(-px, px, max(d.x, d.y) + 0.07);
          glass *= smoothstep(0.02, 0.02 + px, abs(at.x));
          float has = step(0.22, r) * step(0.0, face.y);
          wall = mix(wall, vec3(0.045, 0.040, 0.036), frame * has);
          vec3 pane = r > 0.8 ? vec3(0.34, 0.33, 0.29) : vec3(0.030, 0.036, 0.042); // paper screens drawn behind some
          wall = mix(wall, pane, glass * has);
          vGlass = glass * has * step(r, 0.8);
          vLamp = glass * has * step(0.8, r) * step(r, 0.9);
          diffuseColor.rgb = wall;
        } else if (kind < 2.5) {
          // Rows of glazed tiles running down the slope
          vec2 down = normalize(fn.xz + 1e-5);
          vec2 tile = vec2(dot(vDayPos.xz, vec2(down.y, -down.x)) / 0.27, dot(vDayPos.xz, down) / 0.25);
          vec2 fw = fwidth(tile);
          float fade = 1.0 - smoothstep(0.25, 0.7, max(fw.x, fw.y));
          float rib = 0.62 + 0.55 * abs(fract(tile.x) - 0.5) * 2.0;
          float lip = 1.0 - 0.5 * smoothstep(0.78, 0.98, fract(tile.y));
          vec3 clay = own < 0.62 ? mix(vec3(0.062, 0.066, 0.072), vec3(0.100, 0.102, 0.106), own) : own < 0.85 ? vec3(0.120, 0.062, 0.040) : vec3(0.050, 0.070, 0.082);
          diffuseColor.rgb = clay * mix(0.88, rib * lip, fade) * (0.7 + 0.6 * grime.g);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.060, 0.072, 0.026), smoothstep(0.55, 0.75, grime.a) * 0.5);
        } else if (kind > 3.5) {
          vec4 leaf = texture2D(uNoise, vec2(vDayPos.x + vDayPos.z, vDayPos.y) * 0.9);
          diffuseColor.rgb = mix(vec3(0.018, 0.034, 0.010), vec3(0.085, 0.120, 0.032), leaf.g * 0.8 + fn.y * 0.35) * (0.5 + leaf.r);
        } else {
          diffuseColor.rgb = mix(vec3(0.27, 0.26, 0.24), vec3(0.11, 0.10, 0.09), own) * (0.7 + 0.5 * grime.b);
        }`,
      )
      .replace(
        'outgoingLight = aerial(outgoingLight, vDayPos);',
        `{
          // Panes mirror the sky and the hill across the way; lamps are on behind a few paper screens
          vec3 look = normalize(vDayPos - cameraPosition);
          vec3 back = reflect(look, normalize(vFlat));
          float fres = 0.10 + 0.90 * pow(1.0 - abs(dot(look, normalize(vFlat))), 5.0);
          vec3 seen = mix(vec3(0.07, 0.10, 0.06), skyRadiance(normalize(vec3(back.x, abs(back.y) + 0.03, back.z))), smoothstep(0.02, 0.16, back.y + 0.05 * sin(back.x * 23.0 + back.z * 17.0)));
          outgoingLight += seen * fres * vGlass + vec3(0.55, 0.32, 0.13) * vLamp;
        }
        outgoingLight = aerial(outgoingLight, vDayPos);`,
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(floor(vInfo.x + 0.001) == 2.0 ? 0.5 : roughnessFactor, 0.12, vGlass);');
  });
  return mat;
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
      if (ground.sideRoads.some((r) => r.x.some((x, n) => Math.hypot(x - c.x, r.z[n] - c.z) < r.half + 2.6))) continue;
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

function house(b: CityBuilding, ground: Ground, out: Solids): void {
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

/** Yellow warning boards, as they stand on the outside of bends in Japan. */
function chevronPrint(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#d9a406';
  g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#141210';
  g.beginPath();
  for (const [x, y] of [[30, 14], [66, 14], [104, 64], [66, 114], [30, 114], [68, 64]]) g.lineTo(x, y);
  g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export function buildVillage(data: CityData, ground: Ground): Village {
  const group = new THREE.Group();
  group.name = 'village';
  const own: Array<{ dispose: () => void }> = [];
  const keep = <T extends { dispose: () => void }>(x: T): T => {
    own.push(x);
    return x;
  };
  const posts: Village['posts'] = [];
  const lap = ground.circuit;

  // ---------------- Houses ----------------
  const walls = keep(houseMaterial());
  const blocks = new Map<string, Solids>();
  for (const b of data.buildings) {
    const key = `${Math.floor(b.bbox[0] / 260)},${Math.floor(b.bbox[1] / 260)}`;
    house(b, ground, blocks.get(key) ?? blocks.set(key, new Solids()).get(key)!);
  }
  for (const s of blocks.values()) {
    const mesh = new THREE.Mesh(keep(s.build()), walls);
    mesh.matrixAutoUpdate = false;
    castsShadow(mesh, LAYER_CITY_CASTER, LAYER_NEAR_CASTER);
    group.add(mesh);
  }

  // ---------------- Power line ----------------
  const beside = (p: RoutePoint, d: number) => V(p.x - p.tz * d, 0, p.z + p.tx * d);
  const poles: THREE.Vector3[][] = [[]];
  let next = 60;
  for (const p of lap) {
    if (p.s < next) continue;
    // Along the outer side of the lap, broken off wherever something crosses over
    const c = beside(p, p.halfWidth + SHELF + 1.4);
    const near = ground.road(c.x, c.z);
    if (ground.toStructure(p.s) < 26 || !near || near.d < p.halfWidth + SHELF + 1) {
      if (poles[poles.length - 1].length) poles.push([]);
      next = p.s + 6;
      continue;
    }
    c.y = ground.height(c.x, c.z);
    poles[poles.length - 1].push(c);
    ground.claimed.push({ x: c.x, z: c.z, r: 3.2 });
    posts.push({ x: c.x, z: c.z });
    next = p.s + 34;
  }
  const HIGH = 10.6;
  const all = poles.flat();
  const concrete = keep(new THREE.MeshStandardMaterial({ color: 0x8f8a80, roughness: 0.9 }));
  patchDaylight(concrete);
  const poleGeo = keep(new THREE.CylinderGeometry(0.11, 0.18, HIGH + 1.2, 8).translate(0, HIGH / 2 - 0.6, 0));
  const armGeo = keep(new THREE.BoxGeometry(1.9, 0.1, 0.1));
  const canGeo = keep(new THREE.CylinderGeometry(0.26, 0.26, 0.8, 10));
  const pole = keep(new THREE.InstancedMesh(poleGeo, concrete, all.length));
  const arms = keep(new THREE.InstancedMesh(armGeo, concrete, all.length * 2));
  const cans = keep(new THREE.InstancedMesh(canGeo, concrete, Math.ceil(all.length / 3)));
  const m = new THREE.Matrix4();
  const wire: number[] = [];
  let i = 0;
  for (const run of poles) {
    run.forEach((c, k) => {
      const to = run[k + 1] ?? run[k - 1] ?? c;
      const yaw = Math.atan2(to.x - c.x, to.z - c.z);
      m.makeRotationY(yaw).setPosition(c.x, c.y, c.z);
      pole.setMatrixAt(i, m);
      for (const [j, h] of [HIGH - 0.35, HIGH - 1.25].entries()) {
        m.makeRotationY(yaw).setPosition(c.x, c.y + h, c.z);
        arms.setMatrixAt(i * 2 + j, m);
      }
      if (i % 3 === 0) {
        m.makeTranslation(c.x + Math.cos(yaw) * 0.42, c.y + HIGH - 2.4, c.z - Math.sin(yaw) * 0.42);
        cans.setMatrixAt(i / 3, m);
      }
      const q = run[k + 1];
      if (q) {
        const [ox, oz] = [Math.cos(yaw), -Math.sin(yaw)];
        for (const [side, h] of [[-0.85, HIGH - 0.2], [0, HIGH - 0.2], [0.85, HIGH - 0.2], [-0.7, HIGH - 1.1], [0.7, HIGH - 1.1], [0.1, HIGH - 3.6]] as const) {
          const n = 8;
          for (let t = 0; t < n; t++) {
            for (const u of [t / n, (t + 1) / n]) {
              wire.push(c.x + (q.x - c.x) * u + ox * side, c.y + (q.y - c.y) * u + h - 4 * 0.75 * u * (1 - u), c.z + (q.z - c.z) * u + oz * side);
            }
          }
        }
      }
      i++;
    });
  }
  for (const mesh of [pole, arms, cans]) {
    mesh.computeBoundingSphere();
    castsShadow(mesh, LAYER_NEAR_CASTER);
    mesh.layers.disable(0);
    mesh.layers.enable(LAYER_MAIN_ONLY);
    group.add(mesh);
  }
  const wires = new THREE.LineSegments(keep(new THREE.BufferGeometry()), keep(new THREE.LineBasicMaterial({ color: 0x15171a, transparent: true, opacity: 0.55 })));
  wires.geometry.setAttribute('position', new THREE.Float32BufferAttribute(wire, 3));
  wires.layers.set(LAYER_MAIN_ONLY);
  group.add(wires);

  // ---------------- Bend signs and mirrors ----------------
  const boards: THREE.Matrix4[] = [];
  const legs: THREE.Matrix4[] = [];
  const mirrors: THREE.Matrix4[] = [];
  let nextBoard = 0;
  let bending = false;
  for (const p of lap) {
    const sharp = Math.abs(p.curvature) > 0.017;
    if (!sharp) {
      if (Math.abs(p.curvature) < 0.01) bending = false;
      continue;
    }
    if (p.s < nextBoard || ground.toStructure(p.s) < 6) continue;
    nextBoard = p.s + 9;
    const side = p.curvature > 0 ? -1 : 1; // on the outside of the bend
    const c = beside(p, side * (p.halfWidth + 1.75));
    c.y = p.y! + 1.42;
    // Facing the cars that come toward it
    const x = V(-p.tz, 0, p.tx);
    const face = V(-p.tx, 0, -p.tz).addScaledVector(x, -side * 0.75).normalize();
    const right = V(0, 1, 0).cross(face);
    const flip = side < 0 ? 1 : -1; // points the way the road goes
    m.makeBasis(right.clone().multiplyScalar(flip), V(0, 1, 0), face.clone().multiplyScalar(flip)).setPosition(c);
    boards.push(m.clone());
    legs.push(new THREE.Matrix4().makeTranslation(c.x - face.x * 0.05, p.y! - 0.3, c.z - face.z * 0.05));
    if (!bending && Math.abs(p.curvature) > 0.03) {
      bending = true;
      const at = beside(p, side * (p.halfWidth + 1.9));
      m.makeBasis(right, V(0, 1, 0), face).setPosition(at.x + p.tx * 4.5, p.y! + 2.9, at.z + p.tz * 4.5);
      mirrors.push(m.clone());
      legs.push(new THREE.Matrix4().makeScale(1.3, 1.7, 1.3).setPosition(at.x + p.tx * 4.5 - face.x * 0.12, p.y! - 0.3, at.z + p.tz * 4.5 - face.z * 0.12));
    }
  }
  const print = keep(new THREE.MeshStandardMaterial({ map: keep(chevronPrint()), roughness: 0.5, side: THREE.DoubleSide }));
  const steel = keep(new THREE.MeshStandardMaterial({ color: 0x9a9d9f, roughness: 0.5, metalness: 0.4 }));
  const orange = keep(new THREE.MeshStandardMaterial({ color: 0xc8510f, roughness: 0.55 }));
  const glass = keep(new THREE.MeshStandardMaterial({ color: 0xdfe6ea, roughness: 0.04, metalness: 1 }));
  for (const mat of [print, steel, orange, glass]) patchDaylight(mat);
  const put = (geo: THREE.BufferGeometry, mat: THREE.Material, list: THREE.Matrix4[]) => {
    if (!list.length) return;
    const mesh = keep(new THREE.InstancedMesh(keep(geo), mat, list.length));
    list.forEach((x, k) => mesh.setMatrixAt(k, x));
    mesh.computeBoundingSphere();
    mesh.layers.set(LAYER_MAIN_ONLY);
    mesh.layers.enable(LAYER_NEAR_CASTER);
    group.add(mesh);
  };
  put(new THREE.PlaneGeometry(0.62, 0.62), print, boards);
  put(new THREE.CylinderGeometry(0.035, 0.035, 2.05, 6).translate(0, 1.02, 0), steel, legs);
  put(new THREE.SphereGeometry(0.62, 20, 8, 0, Math.PI * 2, 0, 0.62).rotateX(Math.PI / 2).translate(0, 0, -0.5), glass, mirrors);
  put(new THREE.TorusGeometry(0.38, 0.045, 8, 24), orange, mirrors);

  return { group, posts, dispose: () => own.forEach((d) => d.dispose()) };
}
