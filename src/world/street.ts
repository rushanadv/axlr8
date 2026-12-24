import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { LAYER_NEAR_CASTER, patchDaylight } from './atmosphere';
import { LAYER_MAIN_ONLY } from './vegetation';
import { minDistToDrivableRoads, minDistToRoute, pointInRing, type ShopFront } from './cityMesh';
import type { CityBarrier, CityData, CityRoad, RoutePoint } from '../types';

/** Everything on the pavement that makes a street look used: signs, signals, shelters, cars and people. */
export interface StreetHandle {
  group: THREE.Group;
  /** Solid things (parked cars, bus shelters) as closed outlines for the collision grid. */
  colliders: CityBarrier[];
  /** True where planting would grow through something. */
  keepOut: (x: number, z: number) => boolean;
  update: (dt: number, elapsed: number, eye: THREE.Vector3, look: THREE.Vector3, carX: number, carZ: number) => void;
  dispose: () => void;
}

export interface LampPost {
  x: number;
  z: number;
  /** Unit vector from the post toward the road. */
  inX: number;
  inZ: number;
}

type RGB = [number, number, number];
interface PartStyle {
  tint?: number; // 1 = takes the paint colour of the instance
  gloss?: number;
  glow?: number;
  leg?: number; // -1 / 1: swings while walking
}

const GREY: RGB = [0.3, 0.31, 0.32];
const DARK: RGB = [0.022, 0.023, 0.025];
const WHITE: RGB = [0.8, 0.8, 0.78];

/** Tags a geometry with its colour and finish so that every street object can share one material. */
function part(geo: THREE.BufferGeometry, color: RGB, style: PartStyle = {}): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (g !== geo) geo.dispose();
  const n = g.getAttribute('position').count;
  const col = new Float32Array(n * 3);
  const look = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    col.set(color, i * 3);
    look.set([style.tint ?? 0, style.gloss ?? 0, style.glow ?? 0, style.leg ?? 0], i * 4);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aLook', new THREE.BufferAttribute(look, 4));
  g.deleteAttribute('uv');
  return g;
}

const box = (w: number, h: number, d: number, x = 0, y = 0, z = 0) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
const rod = (r: number, h: number, x: number, y: number, z: number, seg = 8) => new THREE.CylinderGeometry(r, r, h, seg).translate(x, y, z);

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(parts)!;
  parts.forEach((p) => p.dispose());
  return g;
}

/** Side profile (z forward-negative, y up) pulled out to a width, with softened edges. */
function profile(points: Array<[number, number]>, width: number, bevel: number): THREE.BufferGeometry {
  const s = new THREE.Shape(points.map(([z, y]) => new THREE.Vector2(z, y)));
  return new THREE.ExtrudeGeometry(s, { depth: width - bevel * 2, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 2, curveSegments: 4 })
    .translate(0, 0, -(width - bevel * 2) / 2)
    .rotateY(-Math.PI / 2);
}

function wheels(zs: number[], half: number, r: number): THREE.BufferGeometry[] {
  return zs.flatMap((z) =>
    [-1, 1].flatMap((side) => [
      part(new THREE.CylinderGeometry(r, r, 0.22, 14).rotateZ(Math.PI / 2).translate(side * (half - 0.1), r, z), DARK),
      part(new THREE.CylinderGeometry(r * 0.62, r * 0.62, 0.02, 10).rotateZ(Math.PI / 2).translate(side * (half + 0.015), r, z), [0.36, 0.37, 0.38], { gloss: 0.7 }),
    ]),
  );
}

type VehicleKind = 'sedan' | 'suv' | 'van' | 'taxi' | 'bus';

function vehicle(kind: VehicleKind): THREE.BufferGeometry {
  const paint: PartStyle = { tint: 1, gloss: 0.85 };
  const glass: PartStyle = { gloss: 1 };
  if (kind === 'bus') {
    const p = [
      part(profile([[-5.9, 0.4], [5.9, 0.4], [5.9, 4.25], [-5.6, 4.25], [-5.9, 3.6]], 2.5, 0.08), [1, 1, 1], paint),
      part(box(2.54, 0.95, 11.1, 0, 1.75, 0.1), DARK, glass),
      part(box(2.54, 0.85, 11.3, 0, 3.35, 0), DARK, glass),
      part(box(2.3, 1.25, 0.1, 0, 1.75, -5.96), DARK, glass),
      part(box(2.3, 0.95, 0.1, 0, 3.4, -5.93), DARK, glass),
      part(box(1.5, 0.28, 0.06, 0, 2.62, -5.99), [0.9, 0.5, 0.08], { glow: 0.8 }),
      ...wheels([-3.6, 3.2], 1.25, 0.48),
    ];
    for (const s of [-1, 1]) {
      p.push(part(box(0.3, 0.16, 0.06, s * 0.95, 0.85, -5.99), WHITE, { glow: 0.5 }), part(box(0.18, 0.4, 0.06, s * 1.05, 1.1, 5.99), [0.4, 0.02, 0.015], { glow: 0.5 }));
    }
    return merge(p);
  }
  const shapes = {
    sedan: {
      body: [[-2.28, 0.3], [2.25, 0.3], [2.28, 0.72], [2.16, 0.98], [1.35, 1.0], [-0.95, 0.95], [-2.0, 0.78], [-2.28, 0.6]],
      glass: [[-1.0, 0.92], [1.62, 0.96], [0.98, 1.4], [0.55, 1.44], [-0.22, 1.42]],
      roof: [[-0.2, 1.4], [0.96, 1.39], [0.55, 1.47], [0.1, 1.475]],
      w: 1.78, z: [-1.4, 1.35], r: 0.33,
    },
    suv: {
      body: [[-2.2, 0.36], [2.15, 0.36], [2.2, 0.85], [2.12, 1.1], [-1.0, 1.08], [-1.95, 0.98], [-2.2, 0.75]],
      glass: [[-1.05, 1.05], [2.02, 1.08], [1.75, 1.62], [-0.3, 1.63]],
      roof: [[-0.28, 1.61], [1.76, 1.6], [1.6, 1.69], [-0.1, 1.7]],
      w: 1.86, z: [-1.35, 1.35], r: 0.37,
    },
    van: {
      body: [[-2.35, 0.36], [2.35, 0.36], [2.35, 1.95], [2.25, 2.02], [-0.95, 2.02], [-1.75, 1.2], [-2.3, 1.0]],
      glass: [[-1.7, 1.24], [-0.35, 1.24], [-0.35, 1.84], [-1.06, 1.84]],
      roof: [[-0.9, 2.0], [2.2, 2.0], [2.2, 2.04], [-0.8, 2.04]],
      w: 1.82, z: [-1.45, 1.45], r: 0.33,
    },
  } as const;
  const d = shapes[kind === 'taxi' ? 'sedan' : kind];
  const pts = (l: ReadonlyArray<readonly [number, number]>) => l.map(([a, b]) => [a, b] as [number, number]);
  const wide = kind === 'van' ? d.w + 0.02 : d.w - 0.3;
  const p = [
    part(profile(pts(d.body), d.w, 0.07), [1, 1, 1], paint),
    part(profile(pts(d.glass), wide, 0.03), DARK, glass),
    part(profile(pts(d.roof), d.w - 0.36, 0.05), [1, 1, 1], paint),
    part(box(d.w - 0.1, 0.18, 4.2, 0, 0.32, 0), DARK),
    part(box(0.5, 0.12, 0.03, 0, 0.55, 2.36 - (kind === 'suv' ? 0.12 : 0)), WHITE),
    ...wheels([...d.z], d.w / 2, d.r),
  ];
  const nose = d.body[d.body.length - 1];
  for (const s of [-1, 1]) {
    p.push(
      part(box(0.38, 0.12, 0.12, s * (d.w / 2 - 0.27), nose[1] + 0.02, nose[0] - 0.01), WHITE, { gloss: 1, glow: 0.35 }),
      part(box(0.34, 0.13, 0.08, s * (d.w / 2 - 0.25), kind === 'van' ? 1.05 : 0.82, (kind === 'van' ? 2.38 : kind === 'suv' ? 2.23 : 2.29)), [0.35, 0.015, 0.012], { gloss: 0.9, glow: 0.3 }),
      part(box(0.18, 0.12, 0.1, s * (d.w / 2 + 0.06), kind === 'sedan' || kind === 'taxi' ? 1.0 : 1.18, kind === 'van' ? -1.25 : -0.72), [1, 1, 1], paint),
    );
  }
  if (kind === 'taxi') p.push(part(box(0.62, 0.16, 0.2, 0, 1.56, 0.2), [0.7, 0.72, 0.68], { glow: 0.5 }));
  return merge(p);
}

/** A person about 1.7 m tall. Clothes take the instance colour; the legs swing in the vertex shader. */
function person(umbrella: boolean): THREE.BufferGeometry {
  const skin: RGB = [0.42, 0.26, 0.17];
  const p = [
    part(new THREE.CapsuleGeometry(0.16, 0.34, 2, 8).scale(1.12, 1, 0.72).translate(0, 1.18, 0), [1, 1, 1], { tint: 1 }),
    part(new THREE.CapsuleGeometry(0.15, 0.06, 2, 9).scale(1.05, 1, 0.8).translate(0, 0.9, 0), [0.05, 0.055, 0.075]),
    part(rod(0.05, 0.12, 0, 1.47, 0, 7), skin),
    part(new THREE.SphereGeometry(0.105, 8, 6).scale(0.92, 1.15, 1).translate(0, 1.6, 0), skin),
    part(new THREE.SphereGeometry(0.112, 8, 4, 0, Math.PI * 2, 0, 1.75).scale(0.95, 1.1, 1.02).rotateX(0.35).translate(0, 1.625, 0.012), [0.014, 0.011, 0.01]),
  ];
  for (const s of [-1, 1]) {
    p.push(
      part(new THREE.CapsuleGeometry(0.066, 0.68, 1, 6).translate(s * 0.085, 0.46, 0), [0.05, 0.055, 0.075], { leg: s }),
      part(box(0.09, 0.07, 0.24, s * 0.085, 0.035, -0.04), DARK, { leg: s }),
      part(new THREE.CapsuleGeometry(0.045, 0.44, 1, 5).rotateZ(s * 0.1).translate(s * 0.235, 1.12, 0), skin),
      part(new THREE.CapsuleGeometry(0.056, 0.14, 1, 5).rotateZ(s * 0.12).translate(s * 0.215, 1.3, 0), [1, 1, 1], { tint: 1 }),
    );
  }
  if (umbrella) {
    p.push(part(rod(0.012, 0.95, 0.2, 1.62, -0.08, 5), GREY));
    p.push(part(new THREE.ConeGeometry(0.56, 0.24, 9, 1, true).translate(0.2, 2.12, -0.08), [1, 1, 1], { tint: 1 }));
  }
  return merge(p);
}

function makeRand(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/** Packs lettered panels into one texture. */
class SignAtlas {
  readonly canvas = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D;
  private x = 0;
  private y = 0;
  private row = 0;
  constructor(readonly size = 2048) {
    this.canvas.width = this.canvas.height = size;
    this.ctx = this.canvas.getContext('2d')!;
  }
  add(w: number, h: number, draw: (c: CanvasRenderingContext2D, w: number, h: number) => void): [number, number, number, number] {
    if (this.x + w > this.size) {
      this.x = 0;
      this.y += this.row + 4;
      this.row = 0;
    }
    if (this.y + h > this.size) return [0, 0, 0.001, 0.001]; // full: a plain panel rather than a wrong one
    const c = this.ctx;
    c.save();
    c.translate(this.x, this.y);
    c.beginPath();
    c.rect(0, 0, w, h);
    c.clip();
    draw(c, w, h);
    c.restore();
    const r: [number, number, number, number] = [(this.x + 1) / this.size, 1 - (this.y + h - 1) / this.size, (this.x + w - 1) / this.size, 1 - (this.y + 1) / this.size];
    this.x += w + 4;
    this.row = Math.max(this.row, h);
    return r;
  }
}

const FONT = '"Helvetica Neue", Arial, sans-serif';
function fitText(c: CanvasRenderingContext2D, text: string, x: number, y: number, max: number, px: number, weight = 700) {
  c.font = `${weight} ${px}px ${FONT}`;
  const w = c.measureText(text).width;
  if (w > max) c.font = `${weight} ${Math.floor((px * max) / w)}px ${FONT}`;
  c.fillText(text, x, y);
}

const SHOPS: Array<[string, string, string]> = [
  ['KOPI & TOAST', '#5b1f14', '#f3e3c3'], ['Bakehouse', '#efe6d6', '#4a2f1c'], ['PHARMACY', '#f2f4f2', '#14703f'], ['Noodle Bar', '#a81f1a', '#fff3d6'],
  ['Books', '#1d2b3a', '#e9e2d0'], ['OPTICAL', '#e8ebee', '#1c3f7a'], ['Florist', '#2d4a35', '#f1ead9'], ['CLINIC', '#f4f5f4', '#b3261e'],
  ['Tailor', '#222022', '#c9a86a'], ['MINIMART', '#d8761c', '#ffffff'], ['Tea Room', '#3d4a3c', '#efe3c2'], ['LAUNDRY', '#2d6c8f', '#ffffff'],
  ['Barber', '#17181a', '#ececea'], ['DUMPLINGS', '#7a1c22', '#f6dfa8'], ['Coffee', '#23211f', '#f0ebe2'], ['Juice', '#e5e0c8', '#c2521b'],
];

interface Junction {
  s: number;
  name: string;
  side: number; // +1 the side street leaves to the right
}

function findJunctions(data: CityData): Junction[] {
  const found: Junction[] = [];
  for (const r of data.roads) {
    if (!r.drivable || r.isRoute || r.elevated || r.highway === 'service') continue;
    const n = r.points.length;
    for (const [k, inner] of [[0, 2], [n - 2, n - 4]]) {
      const x = r.points[k];
      const z = r.points[k + 1];
      let best = data.route[0];
      let bd = Infinity;
      for (const p of data.route) {
        const d = Math.hypot(p.x - x, p.z - z);
        if (d < bd) [bd, best] = [d, p];
      }
      if (bd > best.halfWidth + 5 || best.bridge) continue;
      const side = (r.points[inner] - best.x) * -best.tz + (r.points[inner + 1] - best.z) * best.tx >= 0 ? 1 : -1;
      found.push({ s: best.s, name: r.name ?? '', side });
    }
  }
  found.sort((a, b) => a.s - b.s);
  const out: Junction[] = [];
  for (const j of found) {
    const last = out[out.length - 1];
    if (last && j.s - last.s < 55) {
      if (!last.name && j.name) Object.assign(last, { name: j.name, side: j.side });
    } else out.push({ ...j });
  }
  return out;
}

/** Follows roads end to end so that moving cars do not blink out at every OSM way boundary. */
function chainRoads(roads: CityRoad[]): Array<{ pts: number[]; road: CityRoad }> {
  const left = roads.map((road) => {
    let pts = road.points.slice();
    if (road.oneway === -1) {
      const rev: number[] = [];
      for (let i = pts.length - 2; i >= 0; i -= 2) rev.push(pts[i], pts[i + 1]);
      pts = rev;
    }
    return { pts, road };
  });
  const out: Array<{ pts: number[]; road: CityRoad }> = [];
  while (left.length) {
    const c = left.pop()!;
    for (let grew = true; grew; ) {
      grew = false;
      for (let i = 0; i < left.length; i++) {
        const o = left[i];
        const [ax, az] = [c.pts[c.pts.length - 2], c.pts[c.pts.length - 1]];
        const [bx, bz] = [o.pts[o.pts.length - 2], o.pts[o.pts.length - 1]];
        if (Math.hypot(o.pts[0] - ax, o.pts[1] - az) < 1.5) c.pts.push(...o.pts.slice(2));
        else if (Math.hypot(bx - c.pts[0], bz - c.pts[1]) < 1.5) c.pts = [...o.pts, ...c.pts.slice(2)];
        else continue;
        left.splice(i, 1);
        grew = true;
        break;
      }
    }
    out.push(c);
  }
  return out;
}

interface Placed {
  m: THREE.Matrix4;
  paint: RGB;
}

export function buildStreet(data: CityData, fronts: ShopFront[], lamps: LampPost[], bannerText: string): StreetHandle {
  const group = new THREE.Group();
  group.name = 'streetLife';
  const disposables: Array<{ dispose: () => void }> = [];
  const rand = makeRand(90210);
  const route = data.route;
  const length = data.routeLength;
  const colliders: CityBarrier[] = [];
  const keep: Array<[number, number, number]> = [];
  const sideRoads = data.roads.filter((r) => !r.isRoute);

  const at = (s: number): RoutePoint => {
    const w = ((s % length) + length) % length;
    let lo = 0;
    let hi = route.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (route[mid].s <= w) lo = mid;
      else hi = mid - 1;
    }
    const a = route[lo];
    const b = route[(lo + 1) % route.length];
    const span = (lo + 1 === route.length ? length : b.s) - a.s;
    const t = span > 0 ? (w - a.s) / span : 0;
    const tx = a.tx + (b.tx - a.tx) * t;
    const tz = a.tz + (b.tz - a.tz) * t;
    const l = Math.hypot(tx, tz) || 1;
    return { ...a, x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, tx: tx / l, tz: tz / l, halfWidth: a.halfWidth + (b.halfWidth - a.halfWidth) * t, s: w };
  };
  /** Point beside the road: off metres outside the kerb on the given side (+1 right). */
  const beside = (p: RoutePoint, side: number, off: number): [number, number] => {
    const d = side * (p.halfWidth + off);
    return [p.x - p.tz * d, p.z + p.tx * d];
  };
  const inBuilding = (x: number, z: number, pad: number) =>
    data.buildings.some(
      (b) => b.minHeight < 4 && x > b.bbox[0] - pad && x < b.bbox[2] + pad && z > b.bbox[1] - pad && z < b.bbox[3] + pad &&
        [[0, 0], [pad, 0], [-pad, 0], [0, pad], [0, -pad]].some(([ox, oz]) => pointInRing(x + ox, z + oz, b.outer)),
    );
  const inWater = (x: number, z: number) => data.water.some((w) => pointInRing(x, z, w.outer));
  const free = (x: number, z: number, pad: number) =>
    !inWater(x, z) && !inBuilding(x, z, pad) && minDistToDrivableRoads(x, z, sideRoads) > pad + 4 && minDistToRoute(x, z, route) > 8.5;

  const dummy = new THREE.Object3D();
  const pose = (x: number, y: number, z: number, yaw: number, sx = 1, sy = 1, sz = 1) => {
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    return dummy.matrix.clone();
  };
  /** Yaw that turns a model's -z toward a direction. */
  const face = (dx: number, dz: number) => Math.atan2(-dx, -dz);

  // --- One material for every solid object -------------------------------------------------------
  const uTime = { value: 0 };
  const solid = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide });
  patchDaylight(solid, (shader) => {
    shader.uniforms.uTime = uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', 'attribute vec4 aLook;\nattribute vec4 aPaint;\nuniform float uTime;\nvarying vec3 vLook;\n#include <common>')
      .replace('#include <color_vertex>', '#include <color_vertex>\nvColor.rgb = mix(vColor.rgb, vColor.rgb * aPaint.rgb, aLook.x);\nvLook = aLook.xyz;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        float stride = sin(uTime * 7.0 + aPaint.w * 6.283) * aLook.w * step(0.001, aPaint.w);
        transformed.z += stride * 0.34 * max(0.86 - position.y, 0.0);
        transformed.y += abs(stride) * 0.05 * max(0.86 - position.y, 0.0);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', 'varying vec3 vLook;\n#include <common>')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(0.82, 0.12, vLook.y);')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += diffuseColor.rgb * vLook.z * 2.2;');
  });
  disposables.push(solid);

  const instanced = (geo: THREE.BufferGeometry, list: Placed[], shadow = true) => {
    const g = geo.clone();
    const paint = new Float32Array(list.length * 4);
    const mesh = new THREE.InstancedMesh(g, solid, list.length);
    list.forEach((p, i) => {
      mesh.setMatrixAt(i, p.m);
      paint.set(p.paint, i * 4);
    });
    g.setAttribute('aPaint', new THREE.InstancedBufferAttribute(paint, 4));
    mesh.computeBoundingSphere();
    mesh.layers.set(LAYER_MAIN_ONLY); // too small to matter in reflections
    if (shadow) mesh.layers.enable(LAYER_NEAR_CASTER);
    group.add(mesh);
    disposables.push(g, mesh);
    return mesh;
  };
  /** Fixed objects, split into map cells so that those off screen are skipped. */
  const fixed: Array<{ mesh: THREE.InstancedMesh; reach: number }> = [];
  const scatter = (geo: THREE.BufferGeometry, list: Placed[], reach = 260, cell = 330) => {
    const cells = new Map<string, Placed[]>();
    for (const p of list) {
      const key = `${Math.floor(p.m.elements[12] / cell)},${Math.floor(p.m.elements[14] / cell)}`;
      (cells.get(key) ?? cells.set(key, []).get(key)!).push(p);
    }
    for (const c of cells.values()) fixed.push({ mesh: instanced(geo, c), reach });
    geo.dispose();
  };

  // --- Lettered panels --------------------------------------------------------------------------
  const atlas = new SignAtlas();
  const banner = atlas.add(128, 400, (c, w, h) => {
    c.fillStyle = '#1b4a5a';
    c.fillRect(0, 0, w, h);
    c.fillStyle = '#e8b64c';
    c.fillRect(0, h - 54, w, 54);
    c.fillStyle = '#f5f1e6';
    c.translate(w / 2 + 3, (h - 54) / 2);
    c.rotate(-Math.PI / 2);
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    fitText(c, bannerText, 0, 0, h - 90, 62, 700);
  });
  const quads = { pos: [] as number[], nor: [] as number[], uv: [] as number[] };
  const panel = (x: number, y: number, z: number, rx: number, rz: number, w: number, h: number, r: [number, number, number, number]) => {
    // (rx, rz) runs along the text as its reader sees it
    const c = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [x + (rx * a * w) / 2, y + (b * h) / 2, z + (rz * a * w) / 2]);
    const t = [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]];
    for (const k of [0, 1, 2, 0, 2, 3]) {
      quads.pos.push(...c[k]);
      quads.uv.push(...t[k]);
      quads.nor.push(-rz, 0, rx);
    }
  };

  const junctions = findJunctions(data);
  const nearJunction = (s: number, d: number) => junctions.some((j) => Math.abs(((s - j.s + length * 1.5) % length) - length / 2) < d);

  const poles: Placed[] = [];
  const masts: Placed[] = [];
  const signals: Placed[] = [];
  const bollards: Placed[] = [];
  const beams: Placed[] = [];
  const boards: Placed[] = [];
  const paintQuads: number[] = [];
  const plain: RGB = [1, 1, 1];

  for (const j of junctions) {
    // Zebra crossing and stop line on the approach
    const c = at(j.s - 14);
    if (!c.bridge && Math.abs(c.curvature) < 0.02) {
      const quad = (across: number, along: number, w: number, l: number) => {
        const p: number[][] = [[-w, -l], [w, -l], [w, l], [-w, l]].map(([a, b]) => [
          c.x - c.tz * (across + a / 2) + c.tx * (along + b / 2), 0.045, c.z + c.tx * (across + a / 2) + c.tz * (along + b / 2),
        ]);
        for (const k of [0, 1, 2, 0, 2, 3]) paintQuads.push(...p[k]);
      };
      for (let a = -c.halfWidth + 1.4; a <= c.halfWidth - 1.3; a += 1.1) quad(a, 0, 0.55, 3.2);
      quad(0, -3.4, c.halfWidth * 2 - 2.2, 0.32);
    }
    // Signals: a pole each side with a mast arm reaching over the road, green for the race
    const p = at(j.s - 17.2);
    const back = face(-p.tx, -p.tz);
    for (const side of [-1, 1]) {
      const [x, z] = beside(p, side, 1.25);
      if (inWater(x, z) || inBuilding(x, z, 0.4) || p.bridge) continue;
      keep.push([x, z, 4.5]);
      const inX = p.tz * side;
      const inZ = -p.tx * side;
      poles.push({ m: pose(x, 0, z, 0, 1, 6.3, 1), paint: plain });
      masts.push({ m: pose(x, 6.1, z, face(inX, inZ), 1, 1, 4.6), paint: plain });
      signals.push({ m: pose(x + inX * 4.4, 5.35, z + inZ * 4.4, back), paint: plain });
      signals.push({ m: pose(x + inX * 0.32, 2.6, z + inZ * 0.32, back), paint: plain });
      for (let b = 0; b < 4; b++) {
        const q = at(j.s - 15.6 + b * 1.1);
        const [bx, bz] = beside(q, side, 0.55);
        bollards.push({ m: pose(bx, 0.16, bz, 0), paint: plain });
      }
    }
    // Street name plate for the road that leaves here
    if (j.name) {
      const q = at(j.s - 21);
      const [x, z] = beside(q, j.side, 1.7);
      if (!inWater(x, z) && !inBuilding(x, z, 0.3)) {
        const r = atlas.add(500, 104, (cx, w, h) => {
          cx.fillStyle = '#0d5a34';
          cx.fillRect(0, 0, w, h);
          cx.strokeStyle = '#f2f4f0';
          cx.lineWidth = 5;
          cx.strokeRect(6, 6, w - 12, h - 12);
          cx.fillStyle = '#f7f8f5';
          cx.textAlign = 'center';
          cx.textBaseline = 'middle';
          fitText(cx, j.name, w / 2, h / 2 + 3, w - 44, 58, 600);
        });
        poles.push({ m: pose(x, 0, z, 0, 0.55, 3.1, 0.55), paint: plain });
        panel(x - q.tx * 0.07, 2.85, z - q.tz * 0.07, -q.tz, q.tx, 2.1, 0.44, r);
        boards.push({ m: pose(x, 2.85, z, face(q.tx, q.tz), 2.14, 0.48, 0.05), paint: plain });
        keep.push([x, z, 2.6]);
      }
    }
  }

  // Direction gantries: the street this road becomes, and the turning coming up
  let lastGantry = -1e4;
  for (const j of junctions) {
    const s = j.s - 105;
    const p = at(s);
    if (!j.name || j.s - lastGantry < 380 || p.bridge || Math.abs(p.curvature) > 0.008 || nearJunction(s, 32)) continue;
    const ends = [-1, 1].map((side) => beside(p, side, 1.35));
    if (ends.some(([x, z]) => inWater(x, z) || inBuilding(x, z, 0.6))) continue;
    lastGantry = j.s;
    let next = '';
    for (let d = 40; d < 1500 && !next; d += 20) if (at(s + d).street !== p.street) next = at(s + d).street;
    const r = atlas.add(600, 200, (c) => {
      const w = 900;
      const h = 300;
      c.scale(2 / 3, 2 / 3);
      c.fillStyle = '#0b5c36';
      c.fillRect(0, 0, w, h);
      c.strokeStyle = '#f4f6f2';
      c.lineWidth = 7;
      c.strokeRect(9, 9, w - 18, h - 18);
      c.fillStyle = '#fafbf8';
      c.textBaseline = 'middle';
      c.textAlign = 'left';
      const arrow = (x: number, y: number, a: number) => {
        c.save();
        c.translate(x, y);
        c.rotate(a);
        c.fillRect(-7, -10, 14, 48);
        c.beginPath();
        c.moveTo(0, -46);
        c.lineTo(28, -6);
        c.lineTo(-28, -6);
        c.fill();
        c.restore();
      };
      arrow(76, 92, 0);
      arrow(76, 212, (j.side * Math.PI) / 2);
      fitText(c, next || p.street, 150, 92, w - 185, 82, 600);
      fitText(c, j.name, 150, 212, w - 185, 82, 600);
    });
    const yaw = face(-p.tx, -p.tz);
    for (const [x, z] of ends) {
      poles.push({ m: pose(x, 0, z, 0, 1.7, 7.7, 1.7), paint: plain });
      keep.push([x, z, 5]);
    }
    const span = p.halfWidth * 2 + 2.7;
    for (const y of [6.35, 7.55]) beams.push({ m: pose(p.x, y, p.z, yaw, span, 0.16, 0.16), paint: plain });
    const off = -2.4;
    const cx = p.x - p.tz * off - p.tx * 0.2;
    const cz = p.z + p.tx * off - p.tz * 0.2;
    boards.push({ m: pose(cx, 6.95, cz, yaw, 6.1, 2.06, 0.1), paint: plain });
    panel(cx - p.tx * 0.09, 6.95, cz - p.tz * 0.09, -p.tz, p.tx, 6, 2, r);
  }

  // --- Bus shelters, benches and bins -----------------------------------------------------------
  const shelters: Placed[] = [];
  const benches: Placed[] = [];
  const bins: Placed[] = [];
  let shelterAt = 60;
  for (let s = 40; s < length - 40; s += 8) {
    const p = at(s);
    if (p.bridge) continue;
    if (s >= shelterAt && Math.abs(p.curvature) < 0.006 && !nearJunction(s, 38)) {
      const [x, z] = beside(p, -1, 3.35);
      const ends = [-5, 0, 5].map((k) => [x + p.tx * k, z + p.tz * k]);
      if (ends.every(([a, b]) => free(a, b, 1.7))) {
        shelterAt = s + 330;
        // Open side faces the road; the road is on the shelter's right as cars pass on the left
        const yaw = face(-p.tz, p.tx);
        shelters.push({ m: pose(x, 0.02, z, yaw), paint: rand() < 0.5 ? [0.06, 0.2, 0.16] : [0.3, 0.09, 0.05] });
        keep.push([x, z, 7.5], [x + p.tx * 5, z + p.tz * 5, 4], [x - p.tx * 5, z - p.tz * 5, 4]);
        const ring: number[] = [];
        for (const [a, b] of [[-4.4, 0.2], [4.4, 0.2], [4.4, 1.1], [-4.4, 1.1]]) ring.push(x + p.tx * a + p.tz * b, z + p.tz * a - p.tx * b);
        colliders.push({ points: ring, kind: 'edge', closed: true });
        const [bx, bz] = beside(p, -1, 1.7);
        bins.push({ m: pose(bx + p.tx * 5.6, 0.16, bz + p.tz * 5.6, yaw), paint: plain });
      }
    }
    // Seats fill the stretches that have no hedge
    if (Math.floor(s / 48) % 3 === 2 && s % 16 === 8) {
      for (const side of [-1, 1]) {
        const [x, z] = beside(p, side, 3);
        if (rand() < 0.35 || !free(x, z, 1) || keep.some(([a, b, r]) => Math.hypot(a - x, b - z) < r)) continue;
        benches.push({ m: pose(x, 0.02, z, face(p.tz * side, -p.tx * side)), paint: plain });
        keep.push([x, z, 2.2]);
        if (rand() < 0.4) bins.push({ m: pose(x + p.tx * 1.7, 0.02, z + p.tz * 1.7, 0), paint: plain });
      }
    }
  }

  // --- Shop signs and awnings on the real ground-floor bays ---------------------------------------
  const shopRects = SHOPS.map(([name, bg, fg]) =>
    atlas.add(400, 88, (c, w, h) => {
      c.fillStyle = bg;
      c.fillRect(0, 0, w, h);
      c.fillStyle = fg;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      fitText(c, name, w / 2, h / 2 + 3, w - 50, 52, name === name.toUpperCase() ? 700 : 500);
    }),
  );
  const awnings: Placed[] = [];
  const cloth: RGB[] = [[0.36, 0.07, 0.05], [0.06, 0.16, 0.12], [0.55, 0.5, 0.4], [0.05, 0.09, 0.16], [0.5, 0.27, 0.06], [0.2, 0.2, 0.2]];
  let shop = 0;
  for (const f of fronts) {
    if (inBuilding(f.x + f.nx * 0.9, f.z + f.nz * 0.9, 0)) continue;
    // A shop is two bays wide now and then missing: blank bays are lobbies and offices
    const h = Math.abs(Math.sin(f.seed * 71.3 + f.x * 3.1 + f.z * 5.7) * 9973) % 1;
    if (h > 0.62) continue;
    const k = (shop++ * 5 + Math.floor(h * 3)) % SHOPS.length;
    const w = Math.min(f.w * 0.84, 4.1);
    panel(f.x + f.nx * 0.45, f.signY, f.z + f.nz * 0.45, f.nz, -f.nx, w, w * 0.21, shopRects[k]);
    boards.push({ m: pose(f.x + f.nx * 0.35, f.signY, f.z + f.nz * 0.35, face(f.nx, f.nz), w + 0.08, w * 0.21 + 0.08, 0.16), paint: plain });
    if (f.awning && (h * 37) % 1 < 0.55) awnings.push({ m: pose(f.x, 3.55, f.z, face(f.nx, f.nz), f.w * 0.9, 1, 1), paint: cloth[Math.floor(((h * 91) % 1) * cloth.length)] });
  }
  lamps.forEach((l, i) => {
    if (i % 2) return;
    for (const flip of [-1, 1]) panel(l.x - l.inX * 0.62, 5.1, l.z - l.inZ * 0.62, l.inX * flip, l.inZ * flip, 0.82, 2.5, banner);
  });

  // --- Parked cars --------------------------------------------------------------------------------
  const palette: RGB[] = [[0.62, 0.63, 0.63], [0.62, 0.63, 0.63], [0.3, 0.31, 0.33], [0.02, 0.021, 0.024], [0.02, 0.021, 0.024], [0.1, 0.11, 0.12], [0.22, 0.025, 0.02], [0.03, 0.07, 0.17], [0.32, 0.27, 0.2]];
  const paintFor = (kind: VehicleKind): RGB =>
    kind === 'taxi' ? (rand() < 0.5 ? [0.03, 0.12, 0.36] : [0.62, 0.4, 0.03]) : kind === 'van' ? [0.66, 0.66, 0.64] : kind === 'bus' ? [0.2, 0.42, 0.06] : palette[Math.floor(rand() * palette.length)];
  const anyKind = (): VehicleKind => {
    const r = rand();
    return r < 0.42 ? 'sedan' : r < 0.74 ? 'suv' : r < 0.87 ? 'taxi' : 'van';
  };
  const parked = new Map<VehicleKind, Placed[]>();
  let parkedCount = 0;
  for (const r of sideRoads) {
    if (!r.drivable || r.elevated || r.bridge || /trunk|motorway|link|primary/.test(r.highway) || r.width < 6) continue;
    const others = sideRoads.filter((o) => o !== r);
    for (let i = 0; i + 3 < r.points.length; i += 2) {
      const [ax, az, bx, bz] = r.points.slice(i, i + 4);
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 16) continue;
      const tx = (bx - ax) / len;
      const tz = (bz - az) / len;
      for (let d = 9; d < len - 9 && parkedCount < 280; d += 5.9) {
        if (rand() < 0.42) continue;
        const x = ax + tx * d + tz * (r.width / 2 - 1.05);
        const z = az + tz * d - tx * (r.width / 2 - 1.05);
        const away = minDistToRoute(x, z, route);
        if (away < 15 || away > 130 || minDistToDrivableRoads(x, z, others) < 6.5 || inWater(x, z) || inBuilding(x, z, 1)) continue;
        const kind = anyKind();
        (parked.get(kind) ?? parked.set(kind, []).get(kind)!).push({ m: pose(x, 0.02, z, face(tx, tz) + (rand() - 0.5) * 0.03), paint: paintFor(kind) });
        const ring: number[] = [];
        for (const [a, b] of [[-2.25, -0.9], [2.25, -0.9], [2.25, 0.9], [-2.25, 0.9]]) ring.push(x + tx * a - tz * b, z + tz * a + tx * b);
        colliders.push({ points: ring, kind: 'edge', closed: true });
        parkedCount++;
      }
    }
  }
  for (const [kind, list] of parked) scatter(vehicle(kind), list, 330);

  // --- Small furniture geometry ---------------------------------------------------------------------
  const steel: PartStyle = { gloss: 0.45 };
  if (poles.length) scatter(merge([part(new THREE.CylinderGeometry(0.07, 0.1, 1, 9).translate(0, 0.5, 0), GREY, steel)]), poles, 520);
  if (masts.length) scatter(merge([part(box(0.1, 0.12, 1, 0, 0, -0.5), GREY, steel)]), masts, 520);
  if (beams.length) scatter(merge([part(box(1, 1, 1), GREY, steel)]), beams, 520);
  if (boards.length) scatter(merge([part(box(1, 1, 1), [0.2, 0.2, 0.2], { gloss: 0.3 })]), boards, 520);
  scatter(
    merge([
      part(box(0.36, 1.05, 0.2), DARK),
      ...[[0.33, [0.09, 0.008, 0.006], 0], [0, [0.1, 0.05, 0.005], 0], [-0.33, [0.05, 0.95, 0.42], 1.3]].flatMap(([y, c, glow]) => [
        part(new THREE.CircleGeometry(0.115, 16).rotateY(Math.PI).translate(0, y as number, -0.105), c as RGB, { glow: glow as number }),
        part(new THREE.CylinderGeometry(0.135, 0.135, 0.16, 12, 1, true, -Math.PI / 2, Math.PI).rotateX(Math.PI / 2).translate(0, y as number, -0.18), DARK),
      ]),
    ]),
    signals,
  );
  scatter(merge([part(rod(0.055, 0.85, 0, 0.42, 0, 10), GREY, steel), part(rod(0.058, 0.1, 0, 0.7, 0, 10), [0.7, 0.69, 0.62])]), bollards);
  if (awnings.length) {
    scatter(
      merge([
        part(new THREE.PlaneGeometry(1, 1.5).rotateX(Math.PI / 2 - 0.42).translate(0, -0.05, -0.72), [1, 1, 1], { tint: 1 }),
        part(box(1, 0.24, 0.02, 0, -0.47, -1.41), [0.85, 0.85, 0.85], { tint: 1 }),
      ]),
      awnings,
    );
  }
  if (benches.length) {
    const wood: RGB = [0.24, 0.13, 0.065];
    const p = [-0.17, 0, 0.17].map((z) => part(box(1.8, 0.045, 0.14, 0, 0.45, z), wood));
    p.push(...[0.62, 0.79].map((y) => part(box(1.8, 0.13, 0.035, 0, y, 0.27), wood)));
    for (const x of [-0.72, 0.72]) p.push(part(box(0.07, 0.44, 0.44, x, 0.22, 0), DARK), part(box(0.06, 0.5, 0.05, x, 0.64, 0.3), DARK));
    scatter(merge(p), benches);
  }
  if (bins.length) scatter(merge([part(rod(0.27, 0.86, 0, 0.43, 0, 14), [0.05, 0.16, 0.1]), part(rod(0.29, 0.09, 0, 0.9, 0, 14), GREY, steel)]), bins);
  if (shelters.length) {
    const p = [
      part(box(9.6, 0.14, 2.6, 0, 2.72, 0.05), [0.72, 0.72, 0.7]),
      part(box(9.7, 0.24, 0.08, 0, 2.7, -1.28), [1, 1, 1], { tint: 1 }),
      part(box(5.6, 1.75, 0.03, -1.4, 1.35, 0.86), [0.1, 0.13, 0.14], { gloss: 1 }),
      part(box(5.6, 0.07, 0.42, -1.4, 0.48, 0.42), [0.42, 0.43, 0.43], steel),
      part(box(1.35, 2.0, 0.16, 3.35, 1.3, 0.86), [0.06, 0.06, 0.065]),
      part(box(1.17, 1.72, 0.18, 3.35, 1.33, 0.86), [0.72, 0.6, 0.38], { glow: 0.12 }),
      part(box(1.17, 0.7, 0.19, 3.35, 0.9, 0.86), [1, 1, 1], { tint: 1 }),
    ];
    for (const x of [-4.4, -1.4, 1.6, 4.4]) p.push(part(rod(0.06, 2.66, x, 1.33, 0.95, 9), GREY, steel));
    scatter(merge(p), shelters);
  }

  // --- Painted crossings ------------------------------------------------------------------------------
  if (paintQuads.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(paintQuads, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(paintQuads.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
    const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7, transparent: true, side: THREE.DoubleSide, depthWrite: false });
    patchDaylight(m, (shader) => {
      shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\ngl_Position.z -= 4.0e-5 * gl_Position.w;');
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <color_fragment>',
        `float wear = texture2D(uNoise, vDayPos.xz * 0.71).r * 0.55 + texture2D(uNoise, vDayPos.xz * 0.29).r * 0.45;
        diffuseColor = vec4(vec3(0.60, 0.59, 0.56) * (0.78 + 0.3 * wear), smoothstep(0.12, 0.42, wear * 0.7 + texture2D(uNoise, vDayPos.xz * 0.02).b * 0.4) * 0.92);`,
      );
    });
    const mesh = new THREE.Mesh(g, m);
    mesh.renderOrder = 3;
    group.add(mesh);
    disposables.push(g, m);
  }

  // --- Sign faces -------------------------------------------------------------------------------------
  {
    const tex = new THREE.CanvasTexture(atlas.canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(quads.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(quads.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(quads.uv, 2));
    const m = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55 });
    patchDaylight(m);
    group.add(new THREE.Mesh(g, m));
    disposables.push(tex, g, m);
  }

  // --- Moving traffic: the expressway above, and streets the circuit never touches ----------------------
  interface Mover {
    pts: number[];
    cum: number[];
    s: number;
    v: number;
    y: number;
    off: number;
    paint: RGB;
    mesh: THREE.InstancedMesh;
  }
  const movers: Mover[] = [];
  {
    const tracks: Array<{ pts: number[]; v: number; y: number; off: number; gap: number }> = [];
    for (const c of chainRoads(data.roads.filter((r) => r.elevated))) {
      const w = Math.max(5.5, c.road.width / 2);
      const y = Math.max(12.5, c.road.elevation ?? 14) + 0.02;
      for (const off of [-w * 0.45, w * 0.45]) tracks.push({ pts: c.pts, v: 21 + rand() * 4, y, off, gap: 58 });
    }
    const quiet = data.roads.filter((r) => {
      if (!r.drivable || r.isRoute || r.elevated || r.highway === 'service') return false;
      for (let i = 0; i < r.points.length; i += 2) if (minDistToRoute(r.points[i], r.points[i + 1], route) < 26) return false;
      return true;
    });
    for (const c of chainRoads(quiet)) {
      const q = c.road.width / 4;
      tracks.push({ pts: c.pts, v: 9 + rand() * 4, y: 0.02, off: -q, gap: 75 });
      if (!c.road.oneway) {
        const rev: number[] = [];
        for (let i = c.pts.length - 2; i >= 0; i -= 2) rev.push(c.pts[i], c.pts[i + 1]);
        tracks.push({ pts: rev, v: 9 + rand() * 4, y: 0.02, off: -q, gap: 75 });
      }
    }
    const wanted = new Map<VehicleKind, Array<Omit<Mover, 'paint' | 'mesh'>>>();
    for (const t of tracks) {
      const cum = [0];
      for (let i = 2; i < t.pts.length; i += 2) cum.push(cum[cum.length - 1] + Math.hypot(t.pts[i] - t.pts[i - 2], t.pts[i + 1] - t.pts[i - 1]));
      const total = cum[cum.length - 1];
      if (total < 110) continue;
      for (let s = rand() * t.gap; s < total - 8; s += t.gap * (0.7 + rand() * 0.9)) {
        const kind = rand() < 0.08 && t.y < 1 ? 'bus' : anyKind();
        (wanted.get(kind) ?? wanted.set(kind, []).get(kind)!).push({ pts: t.pts, cum, s, v: t.v, y: t.y, off: t.off });
      }
    }
    for (const [kind, list] of wanted) {
      const use = list.slice(0, 90);
      const geo = vehicle(kind);
      const mesh = instanced(geo, use.map(() => ({ m: new THREE.Matrix4(), paint: plain })));
      geo.dispose();
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      use.forEach((m) => movers.push({ ...m, paint: paintFor(kind), mesh }));
    }
  }

  // --- People ------------------------------------------------------------------------------------------
  interface Walker {
    s: number;
    from: number;
    to: number;
    v: number;
    side: number;
    off: number;
    shy: number; // how far they have stepped back from the road
    x: number; // where they were last drawn, to skip the distant ones cheaply
    z: number;
    paint: RGB;
    phase: number;
    size: number;
    mesh: THREE.InstancedMesh;
  }
  const walkers: Walker[] = [];
  {
    // Stretches of pavement between bridges and junctions
    const runs: Array<[number, number, number]> = [];
    for (const side of [-1, 1]) {
      let start = -1;
      for (let s = 0; s <= length; s += 6) {
        const p = at(s);
        const [x, z] = beside(p, side, 1.2);
        const ok = s < length - 6 && !p.bridge && Math.abs(p.curvature) < 0.012 && !inWater(x, z) && minDistToDrivableRoads(x, z, sideRoads) > 6 && !inBuilding(x, z, 0.5);
        if (ok && start < 0) start = s;
        if (!ok && start >= 0) {
          if (s - start > 24) runs.push([start, s - 6, side]);
          start = -1;
        }
      }
    }
    const lists: Array<Array<Omit<Walker, 'paint' | 'mesh'>>> = [[], []];
    for (const [from, to, side] of runs) {
      const mid = at((from + to) / 2);
      for (let k = 0; k < (to - from) / 21; k++) {
        const s = from + rand() * (to - from);
        lists[rand() < 0.14 ? 1 : 0].push({ s, from, to, v: (rand() < 0.5 ? -1 : 1) * (1.05 + rand() * 0.5), side, off: 0.75 + rand() * 0.55, shy: 0, x: mid.x, z: mid.z, phase: 0.01 + rand() * 0.98, size: 0.93 + rand() * 0.14 });
      }
    }
    const clothes: RGB[] = [[0.6, 0.6, 0.58], [0.05, 0.08, 0.16], [0.03, 0.03, 0.035], [0.36, 0.07, 0.06], [0.12, 0.24, 0.3], [0.45, 0.36, 0.2], [0.13, 0.2, 0.12], [0.5, 0.4, 0.42]];
    lists.forEach((list, i) => {
      if (!list.length) return;
      const geo = person(i === 1);
      const mesh = instanced(geo, list.map(() => ({ m: new THREE.Matrix4(), paint: plain })));
      geo.dispose();
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      list.forEach((w) => walkers.push({ ...w, paint: clothes[Math.floor(rand() * clothes.length)], mesh }));
    });
  }

  const moving = [...new Set([...movers, ...walkers].map((m) => m.mesh))];
  // Only what is near and ahead of the eye goes to the GPU, packed at the front of each batch
  const show = (mesh: THREE.InstancedMesh, m: THREE.Matrix4, paint: RGB, phase: number) => {
    mesh.setMatrixAt(mesh.count, m);
    (mesh.geometry.getAttribute('aPaint') as THREE.BufferAttribute).setXYZW(mesh.count, paint[0], paint[1], paint[2], phase);
    mesh.count++;
  };
  const from = new THREE.Vector3();
  let lookX = 0;
  let lookZ = 0;
  const unseen = (x: number, z: number, reach: number) => {
    const dx = x - from.x;
    const dz = z - from.z;
    return dx * dx + dz * dz > reach * reach || dx * lookX + dz * lookZ < -14;
  };

  const update = (dt: number, elapsed: number, eye: THREE.Vector3, look: THREE.Vector3, carX: number, carZ: number) => {
    uTime.value = elapsed;
    from.copy(eye);
    const flat = Math.hypot(look.x, look.z) || 1;
    lookX = look.x / flat;
    lookZ = look.z / flat;
    for (const m of moving) m.count = 0;
    for (const f of fixed) {
      const b = f.mesh.boundingSphere!;
      f.mesh.visible = b.center.distanceTo(eye) - b.radius < f.reach;
    }
    for (const m of movers) {
      const total = m.cum[m.cum.length - 1];
      m.s = (m.s + m.v * dt) % total;
      let i = 0;
      while (m.cum[i + 1] < m.s) i++;
      const len = m.cum[i + 1] - m.cum[i] || 1;
      const t = (m.s - m.cum[i]) / len;
      const [ax, az, bx, bz] = [m.pts[i * 2], m.pts[i * 2 + 1], m.pts[i * 2 + 2], m.pts[i * 2 + 3]];
      let tx = (bx - ax) / len;
      let tz = (bz - az) / len;
      const x = ax + (bx - ax) * t - tz * m.off;
      const z = az + (bz - az) * t + tx * m.off;
      if (unseen(x, z, 520)) continue;
      // Turn through each bend instead of snapping at the vertex
      const near = Math.min(6, len / 2);
      const k = t * len < near ? -1 : (1 - t) * len < near ? 1 : 0;
      const j = i + k;
      if (k !== 0 && j >= 0 && j + 1 < m.cum.length) {
        const l2 = m.cum[j + 1] - m.cum[j] || 1;
        const w = 0.5 * (1 - (k < 0 ? t * len : (1 - t) * len) / near);
        tx += ((m.pts[j * 2 + 2] - m.pts[j * 2]) / l2 - tx) * w;
        tz += ((m.pts[j * 2 + 3] - m.pts[j * 2 + 1]) / l2 - tz) * w;
      }
      const grow = Math.min(1, m.s / 5, (total - m.s) / 5);
      show(m.mesh, pose(x, m.y, z, face(tx, tz), grow, grow, grow), m.paint, 0);
    }
    for (const w of walkers) {
      w.s += w.v * dt;
      if (w.s > w.to || w.s < w.from) {
        w.s = Math.max(w.from, Math.min(w.to, w.s));
        w.v = -w.v;
      }
      // Even at a stroll nobody covers more than the length of their own stretch
      const reach = 170 + (w.to - w.from);
      if ((w.x - eye.x) ** 2 + (w.z - eye.z) ** 2 > reach * reach) continue;
      const p = at(w.s);
      const [x0, z0] = beside(p, w.side, w.off);
      if (unseen(x0, z0, 170)) continue;
      // Step well back from the kerb when the car comes near, then drift out again
      const gap = Math.hypot(x0 - carX, z0 - carZ);
      const want = gap < 17 ? 2.4 : 0;
      w.shy += (want - w.shy) * (1 - Math.exp(-dt * (want > 0 ? 6 : 0.8)));
      let [x, z] = beside(p, w.side, w.off + w.shy);
      const d = Math.hypot(x - carX, z - carZ);
      if (d < 2.6) {
        x = carX + ((x - carX) / (d || 1)) * 2.6;
        z = carZ + ((z - carZ) / (d || 1)) * 2.6;
      }
      const dir = Math.sign(w.v);
      show(w.mesh, pose(x, w.off + w.shy < 2.1 ? 0.16 : 0.0, z, face(p.tx * dir, p.tz * dir), w.size, w.size, w.size), w.paint, w.phase);
    }
    for (const m of moving) {
      m.instanceMatrix.needsUpdate = true;
      m.geometry.getAttribute('aPaint').needsUpdate = true;
    }
  };
  update(0, 0, new THREE.Vector3(0, 50, 0), new THREE.Vector3(0, 0, -1), 1e5, 1e5);

  return {
    group,
    colliders,
    keepOut: (x, z) => keep.some(([a, b, r]) => (a - x) ** 2 + (b - z) ** 2 < r * r),
    update,
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}
