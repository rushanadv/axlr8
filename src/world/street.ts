import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { LAYER_NEAR_CASTER, patchDaylight } from './atmosphere';
import { LAYER_MAIN_ONLY } from './vegetation';
import { minDistToDrivableRoads, minDistToRoute, pointInRing, type ShopFront } from './cityMesh';
import type { CityData, RoutePoint } from '../types';

/** Everything on the pavement that makes a street look used: signs, signals, crossings, shelters and seats. */
export interface StreetHandle {
  group: THREE.Group;
  /** True where planting would grow through something. */
  keepOut: (x: number, z: number) => boolean;
  /** Leaves out whatever is too far from the eye to make out. */
  update: (eye: THREE.Vector3) => void;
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
}

const GREY: RGB = [0.3, 0.31, 0.32];
const DARK: RGB = [0.022, 0.023, 0.025];

/** Tags a geometry with its colour and finish so that every street object can share one material. */
function part(geo: THREE.BufferGeometry, color: RGB, style: PartStyle = {}): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (g !== geo) geo.dispose();
  const n = g.getAttribute('position').count;
  const col = new Float32Array(n * 3);
  const look = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    col.set(color, i * 3);
    look.set([style.tint ?? 0, style.gloss ?? 0, style.glow ?? 0], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aLook', new THREE.BufferAttribute(look, 3));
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
    !inWater(x, z) && !inBuilding(x, z, pad) && minDistToDrivableRoads(x, z, sideRoads) > pad + 4 && minDistToRoute(x, z, route) > 10.5;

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
  const solid = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide });
  patchDaylight(solid, (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', 'attribute vec3 aLook;\nattribute vec3 aPaint;\nvarying vec3 vLook;\n#include <common>')
      .replace('#include <color_vertex>', '#include <color_vertex>\nvColor.rgb = mix(vColor.rgb, vColor.rgb * aPaint, aLook.x);\nvLook = aLook;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', 'varying vec3 vLook;\n#include <common>')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(0.82, 0.12, vLook.y);')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += diffuseColor.rgb * vLook.z * 2.2;');
  });
  disposables.push(solid);

  const instanced = (geo: THREE.BufferGeometry, list: Placed[], shadow = true) => {
    const g = geo.clone();
    const paint = new Float32Array(list.length * 3);
    const mesh = new THREE.InstancedMesh(g, solid, list.length);
    list.forEach((p, i) => {
      mesh.setMatrixAt(i, p.m);
      paint.set(p.paint, i * 3);
    });
    g.setAttribute('aPaint', new THREE.InstancedBufferAttribute(paint, 3));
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
  const beams: Placed[] = [];
  const boards: Placed[] = [];
  const paintQuads: number[] = [];
  const plain: RGB = [1, 1, 1];

  // Crossings where they are on the ground, each with a stop line on the approach
  for (const s of data.details.crossings) {
    const c = at(s);
    if (c.bridge || Math.abs(c.curvature) > 0.02) continue;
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
  for (const s of data.details.signals) {
    const p = at(s);
    if (p.bridge) continue;
    const back = face(-p.tx, -p.tz);
    for (const side of [-1, 1]) {
      const [x, z] = beside(p, side, 1.25);
      if (inWater(x, z) || inBuilding(x, z, 0.3)) continue;
      keep.push([x, z, 4.5]);
      const inX = p.tz * side;
      const inZ = -p.tx * side;
      poles.push({ m: pose(x, 0, z, 0, 1, 6.3, 1), paint: plain });
      masts.push({ m: pose(x, 6.1, z, face(inX, inZ), 1, 1, 6.2), paint: plain });
      signals.push({ m: pose(x + inX * 6, 5.35, z + inZ * 6, back), paint: plain });
      signals.push({ m: pose(x + inX * 0.32, 2.75, z + inZ * 0.32, back), paint: plain });
    }
  }

  for (const j of junctions) {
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
  for (const stop of data.details.stops) {
    const p = at(stop.s);
    if (p.bridge) continue;
    const [x, z] = beside(p, stop.side, 3.35);
    const ends = [-4.6, 0, 4.6].map((k) => [x + p.tx * k, z + p.tz * k]);
    if (!ends.every(([a, b]) => !inWater(a, b) && !inBuilding(a, b, 1.2) && minDistToDrivableRoads(a, b, sideRoads) > 4.5)) continue;
    // The open side faces the road
    const yaw = face(p.tz * stop.side, -p.tx * stop.side);
    shelters.push({ m: pose(x, 0.02, z, yaw), paint: rand() < 0.5 ? [0.06, 0.2, 0.16] : [0.3, 0.09, 0.05] });
    keep.push([x, z, 7.5], [x + p.tx * 5, z + p.tz * 5, 4], [x - p.tx * 5, z - p.tz * 5, 4]);
    const [bx, bz] = beside(p, stop.side, 1.7);
    bins.push({ m: pose(bx + p.tx * 5.6, 0.16, bz + p.tz * 5.6, yaw), paint: plain });
    if (stop.name) {
      // The stop's own name, on a plate at the end that oncoming drivers see
      const r = atlas.add(420, 84, (c, w, h) => {
        c.fillStyle = '#24303a';
        c.fillRect(0, 0, w, h);
        c.fillStyle = '#f4f3ee';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        fitText(c, stop.name, w / 2, h / 2 + 3, w - 36, 46, 600);
      });
      const [px, pz] = [x - p.tx * 5.1, z - p.tz * 5.1];
      panel(px, 2.45, pz, -p.tz, p.tx, 2.1, 0.42, r);
      boards.push({ m: pose(px + p.tx * 0.05, 2.45, pz + p.tz * 0.05, face(p.tx, p.tz), 2.16, 0.48, 0.05), paint: plain });
    }
  }
  const seat = (x: number, z: number) => {
    if (inWater(x, z) || inBuilding(x, z, 0.6) || keep.some(([a, b, r]) => Math.hypot(a - x, b - z) < r)) return;
    let near = route[0];
    for (const q of route) if (Math.hypot(q.x - x, q.z - z) < Math.hypot(near.x - x, near.z - z)) near = q;
    benches.push({ m: pose(x, 0.02, z, face(near.x - x, near.z - z)), paint: plain });
    keep.push([x, z, 2.2]);
  };
  for (let i = 0; i < data.details.benches.length; i += 2) seat(data.details.benches[i], data.details.benches[i + 1]);
  // Seats fill the stretches that have no hedge
  for (let s = 40; s < length - 40; s += 16) {
    const p = at(s);
    if (p.bridge || Math.floor(s / 48) % 3 !== 2) continue;
    for (const side of [-1, 1]) {
      const [x, z] = beside(p, side, 3);
      if (rand() < 0.35 || !free(x, z, 1)) continue;
      seat(x, z);
      if (rand() < 0.4) bins.push({ m: pose(x + p.tx * 1.7, 0.02, z + p.tz * 1.7, 0), paint: plain });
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

  const update = (eye: THREE.Vector3) => {
    for (const f of fixed) {
      const b = f.mesh.boundingSphere!;
      f.mesh.visible = b.center.distanceTo(eye) - b.radius < f.reach;
    }
  };

  return {
    group,
    keepOut: (x, z) => keep.some(([a, b, r]) => (a - x) ** 2 + (b - z) ** 2 < r * r),
    update,
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}
