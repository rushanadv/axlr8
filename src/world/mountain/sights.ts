import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { CityData, RoutePoint } from '../../types';
import { LAYER_CITY_CASTER, LAYER_NEAR_CASTER, castsShadow, patchDaylight } from '../atmosphere';
import { LAYER_MAIN_ONLY } from '../vegetation';
import { Ground, PAGODA, SHELF } from './ground';

const VERMILION = 0xa8260c;
const CHARCOAL = 0x17181a;
const PLASTER = 0xd9d2c2;
const STONE = 0x77746b;
const COPPER = 0x3a4a45;

interface Gate {
  p: RoutePoint;
  /** Half the distance between its posts. */
  half: number;
}

function gateSpots(data: CityData, ground: Ground): Gate[] {
  const { fuji } = data.mountain!;
  // Over the main street of the town, where it looks straight at Mt Fuji, as the real Kanadorii does
  let best: RoutePoint | null = null;
  let most = 0;
  for (const p of ground.circuit) {
    if (p.y! > -30 || ground.toTunnel(p.s) < 160) continue;
    const l = Math.hypot(fuji.x - p.x, fuji.z - p.z);
    const facing = (p.tx * (fuji.x - p.x) + p.tz * (fuji.z - p.z)) / l;
    if (facing > most) [best, most] = [p, facing];
  }
  return best ? [{ p: best, half: best.halfWidth + 2.3 }] : [];
}

interface Paint {
  geo: THREE.BufferGeometry;
  color: number;
}
const box = (w: number, h: number, d: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);

/** One mesh out of pieces of different colours. */
function painted(parts: Paint[]): THREE.BufferGeometry {
  const c = new THREE.Color();
  const all = parts.map(({ geo, color }) => {
    const g = geo.index ? geo.toNonIndexed() : geo;
    g.deleteAttribute('uv');
    const n = g.getAttribute('position').count;
    c.set(color);
    g.setAttribute('color', new THREE.Float32BufferAttribute(Float32Array.from({ length: n * 3 }, (_, i) => [c.r, c.g, c.b][i % 3]), 3));
    return g;
  });
  const out = mergeGeometries(all);
  for (const { geo } of parts) geo.dispose();
  return out;
}

/** A roof with hollow slopes and corners that sweep up, `w` half across the eaves and `t` half across the top. */
function sweptRoof(w: number, t: number, rise: number, y: number): THREE.BufferGeometry {
  const [rows, cols] = [6, 12];
  const pos: number[] = [];
  const at = (side: number, i: number, j: number, under = 0): [number, number, number] => {
    const k = j / rows;
    const u = (i / cols) * 2 - 1;
    const r = w + (t - w) * k;
    const lift = Math.abs(u) ** 3 * (1 - k) ** 2 * w * 0.16;
    const h = y + rise * k ** 1.55 + lift - under;
    const [x, z] = [u * r, r];
    return side === 0 ? [x, h, z] : side === 1 ? [z, h, -x] : side === 2 ? [-x, h, -z] : [-z, h, x];
  };
  for (let side = 0; side < 4; side++) {
    for (let i = 0; i < cols; i++) {
      for (let j = 0; j < rows; j++) pos.push(...at(side, i, j), ...at(side, i + 1, j), ...at(side, i + 1, j + 1), ...at(side, i, j), ...at(side, i + 1, j + 1), ...at(side, i, j + 1));
      // The edge of the eaves
      pos.push(...at(side, i, 0, 0.22), ...at(side, i + 1, 0, 0.22), ...at(side, i + 1, 0), ...at(side, i, 0, 0.22), ...at(side, i + 1, 0), ...at(side, i, 0));
    }
  }
  const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  return g;
}

function pagoda(): THREE.BufferGeometry {
  const parts: Paint[] = [];
  const add = (geo: THREE.BufferGeometry, color: number) => parts.push({ geo, color });
  add(box(9.4, 7, 9.4, 0, -2.9, 0), STONE);
  let y = 0.6;
  for (let f = 0; f < 5; f++) {
    const w = 2.75 - f * 0.27; // half the body
    const h = f ? 1.75 : 2.5;
    const eave = w + 1.75 - f * 0.06;
    add(box(w * 2 - 0.1, h, w * 2 - 0.1, 0, y + h / 2, 0), PLASTER);
    for (let i = 0; i < 4; i++) {
      const u = -w + (i * w * 2) / 3;
      for (const s of [-1, 1]) add(box(0.24, h, 0.24, u, y + h / 2, s * w), VERMILION), add(box(0.24, h, 0.24, s * w, y + h / 2, u), VERMILION);
    }
    // Doors, tie beams and the stepped brackets that carry the eaves
    for (const s of [-1, 1]) add(box(w * 0.6, h * 0.78, 0.1, 0, y + h * 0.42, s * w), 0x5a1608), add(box(0.1, h * 0.78, w * 0.6, s * w, y + h * 0.42, 0), 0x5a1608);
    for (const [k, t] of [[0.1, 0.16], [0.86, 0.2], [0.98, 0.42], [1.08, 0.7]] as const) add(box(w * 2 + t * 2, 0.17, w * 2 + t * 2, 0, y + h * k, 0), VERMILION);
    if (f) {
      // A gallery with a railing runs round every upper floor
      const g = w + 0.55;
      add(box(g * 2, 0.12, g * 2, 0, y - 0.02, 0), 0x6b1a09);
      for (const s of [-1, 1]) for (const rail of [0.3, 0.62]) add(box(g * 2, 0.07, 0.07, 0, y + rail, s * g), VERMILION), add(box(0.07, 0.07, g * 2, s * g, y + rail, 0), VERMILION);
    }
    add(sweptRoof(eave, w * (f === 4 ? 0.12 : 0.86), f === 4 ? 1.75 : 1.02, y + h * 1.12), COPPER);
    add(box(eave * 2 - 0.5, 0.08, eave * 2 - 0.5, 0, y + h * 1.12 + 0.02, 0), 0x4a1408);
    y += h * 1.12 + (f === 4 ? 1.7 : 1.0);
  }
  // The spire and its nine rings
  add(new THREE.CylinderGeometry(0.07, 0.1, 5, 8).translate(0, y + 2.4, 0), CHARCOAL);
  for (let i = 0; i < 9; i++) add(new THREE.TorusGeometry(0.42 - i * 0.022, 0.05, 6, 16).rotateX(Math.PI / 2).translate(0, y + 0.9 + i * 0.32, 0), CHARCOAL);
  return painted(parts);
}

/** A myojin torii: leaning posts, a curved lintel in two layers and a tie beam. */
function torii(half: number, high: number): THREE.BufferGeometry {
  const parts: Paint[] = [];
  const r = high * 0.042;
  for (const s of [-1, 1]) {
    parts.push({ geo: new THREE.CylinderGeometry(r, r * 1.12, high + 4, 18).translate(0, high / 2 - 2, 0).rotateZ(s * 0.03).translate(s * half, 0, 0), color: VERMILION });
    parts.push({ geo: new THREE.CylinderGeometry(r * 1.3, r * 1.4, high * 0.09, 18).translate(s * half, high * 0.03, 0), color: CHARCOAL });
  }
  const N = 16;
  const reach = half * 1.32;
  for (let i = 0; i < N; i++) {
    const x = (k: number) => -reach + (2 * reach * k) / N;
    const up = (k: number) => Math.abs((2 * k) / N - 1) ** 2.4 * high * 0.075;
    const tilt = Math.atan2(up(i + 1) - up(i), x(1) - x(0));
    const length = (x(1) - x(0)) / Math.cos(tilt) + 0.06;
    const mid = [(x(i) + x(i + 1)) / 2, high + (up(i) + up(i + 1)) / 2] as const;
    parts.push({ geo: new THREE.BoxGeometry(length, high * 0.055, r * 2.5).rotateZ(tilt).translate(mid[0], mid[1], 0), color: VERMILION });
    parts.push({ geo: new THREE.BoxGeometry(length, high * 0.04, r * 3.3).rotateZ(tilt).translate(mid[0], mid[1] + high * 0.046, 0), color: CHARCOAL });
  }
  parts.push({ geo: box(half * 2.34, high * 0.06, r * 1.3, 0, high * 0.82, 0), color: VERMILION });
  parts.push({ geo: box(high * 0.09, high * 0.13, r * 1.6, 0, high * 0.91, 0), color: CHARCOAL });
  return painted(parts);
}

function lantern(): THREE.BufferGeometry {
  const cyl = (a: number, b: number, h: number, y: number, n = 6) => ({ geo: new THREE.CylinderGeometry(a, b, h, n).translate(0, y, 0), color: STONE });
  return painted([cyl(0.36, 0.42, 0.3, 0.1), cyl(0.13, 0.16, 1.0, 0.72, 10), cyl(0.34, 0.2, 0.2, 1.3), cyl(0.22, 0.22, 0.07, 1.42), cyl(0.22, 0.22, 0.07, 1.8), cyl(0.12, 0.5, 0.26, 1.96), cyl(0.02, 0.1, 0.2, 2.18, 8)]);
}

/** Blue road signs as Japan has them, in both scripts. */
function roadSign(rows: Array<[string, string, string]>, shield: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  [c.width, c.height] = [768, 448];
  const g = c.getContext('2d')!;
  g.fillStyle = '#f2f4f5';
  g.beginPath();
  g.roundRect(0, 0, 768, 448, 34);
  g.fill();
  g.fillStyle = '#0b3f9c';
  g.beginPath();
  g.roundRect(10, 10, 748, 428, 27);
  g.fill();
  g.fillStyle = '#f2f4f5';
  g.textBaseline = 'middle';
  rows.forEach(([jp, en, far], i) => {
    const y = (448 / rows.length) * (i + 0.5);
    g.textAlign = 'left';
    g.font = '700 80px "Hiragino Sans", "Yu Gothic", "Noto Sans JP", sans-serif';
    g.fillText(jp, 46, y - 24, 440);
    g.font = '600 40px Overpass, "Helvetica Neue", Arial, sans-serif';
    g.fillText(en, 48, y + 46, 460);
    g.textAlign = 'right';
    g.font = '700 74px Overpass, "Helvetica Neue", Arial, sans-serif';
    g.fillText(far, 724, y);
  });
  if (shield) {
    // The rounded triangle of a national route
    g.beginPath();
    g.moveTo(560, 34);
    g.quadraticCurveTo(620, 20, 680, 34);
    g.quadraticCurveTo(674, 96, 620, 126);
    g.quadraticCurveTo(566, 96, 560, 34);
    g.fill();
    g.fillStyle = '#0b3f9c';
    g.textAlign = 'center';
    g.font = '700 46px Overpass, Arial, sans-serif';
    g.fillText(shield, 620, 68);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** The lit front of a vending machine: three shelves of bottles and cans, prices and a slot. */
export function shelves(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  [c.width, c.height] = [192, 340];
  const g = c.getContext('2d')!;
  g.fillStyle = '#e9eef0';
  g.fillRect(0, 0, 192, 340);
  g.fillStyle = '#cfe6f2';
  g.fillRect(10, 10, 172, 210);
  const colours = ['#b3201a', '#1d5fa8', '#1f7a3d', '#e2a21b', '#2b2b2e', '#d9682a', '#efe9dc', '#6a3a1e'];
  for (let row = 0; row < 3; row++) {
    for (let i = 0; i < 9; i++) {
      const tall = row < 2;
      g.fillStyle = colours[(i * 5 + row * 3) % 8];
      g.beginPath();
      g.roundRect(15 + i * 18.4, 20 + row * 70 + (tall ? 0 : 14), 13, tall ? 44 : 30, 4);
      g.fill();
      g.fillStyle = '#fff';
      g.fillRect(15 + i * 18.4, 20 + row * 70 + 20, 13, 8);
      g.fillStyle = '#d23a22';
      g.fillRect(17 + i * 18.4, 70 + row * 70, 9, 4);
    }
  }
  g.fillStyle = '#23272a';
  g.fillRect(24, 278, 144, 42);
  g.fillRect(132, 232, 40, 32);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** What makes the place Japan: the pagoda over the town, gates, lanterns, vending machines, snow poles and road signs. */
export function buildSights(data: CityData, ground: Ground): { group: THREE.Group; dispose: () => void } {
  const group = new THREE.Group();
  group.name = 'sights';
  const own: Array<{ dispose: () => void }> = [];
  const keep = <T extends { dispose: () => void }>(x: T): T => (own.push(x), x);
  const lap = ground.circuit;
  const material = (o: THREE.MeshStandardMaterialParameters) => {
    const m = keep(new THREE.MeshStandardMaterial(o));
    patchDaylight(m);
    return m;
  };
  const coat = material({ vertexColors: true, roughness: 0.72 });
  const glow = material({ color: 0x201a12, emissive: 0xffb45e, emissiveIntensity: 2.2 });
  const m = new THREE.Matrix4();
  const up = new THREE.Vector3(0, 1, 0);
  const stand = (geo: THREE.BufferGeometry, x: number, y: number, z: number, yaw: number, scale = 1) => {
    const mesh = new THREE.Mesh(keep(geo), coat);
    mesh.position.set(x, y, z);
    mesh.rotation.y = yaw;
    mesh.scale.setScalar(scale);
    mesh.updateMatrix();
    mesh.matrixAutoUpdate = false;
    castsShadow(mesh, LAYER_CITY_CASTER, LAYER_NEAR_CASTER);
    group.add(mesh);
  };
  /** The same thing many times over, cut into stretches of the lap so that only near ones are drawn. */
  const many = (geo: THREE.BufferGeometry, mat: THREE.Material, places: Array<{ m: THREE.Matrix4; s: number; tint?: number }>) => {
    keep(geo);
    const parts = new Map<number, typeof places>();
    for (const p of places) {
      const k = Math.floor(p.s / 700);
      (parts.get(k) ?? parts.set(k, []).get(k)!).push(p);
    }
    for (const list of parts.values()) {
      const mesh = keep(new THREE.InstancedMesh(geo, mat, list.length));
      list.forEach((p, i) => {
        mesh.setMatrixAt(i, p.m);
        if (p.tint !== undefined) mesh.setColorAt(i, new THREE.Color(p.tint));
      });
      mesh.computeBoundingSphere();
      mesh.layers.set(LAYER_MAIN_ONLY);
      mesh.layers.enable(LAYER_NEAR_CASTER);
      group.add(mesh);
    }
  };
  /** Beside the road at `d` from its middle, turned to face it. */
  const beside = (p: RoutePoint, d: number, lift = 0, face = 0) => {
    const [x, z] = [p.x - p.tz * d, p.z + p.tx * d];
    const yaw = Math.atan2(p.tz * Math.sign(d), -p.tx * Math.sign(d)) + face;
    return new THREE.Matrix4().makeRotationAxis(up, yaw).setPosition(x, ground.height(x, z) + lift, z);
  };

  stand(pagoda(), PAGODA.x, ground.height(PAGODA.x, PAGODA.z) + 1.4, PAGODA.z, 0.32, PAGODA.scale);

  const lanterns: Array<{ m: THREE.Matrix4; s: number }> = [];
  for (const g of gateSpots(data, ground)) {
    const { p } = g;
    stand(torii(g.half, 12.5), p.x, p.y! - 0.4, p.z, Math.atan2(-p.tz, p.tx) + Math.PI / 2);
    for (const q of lap) {
      const gap = Math.abs(q.s - p.s);
      if (gap < 130 && gap > 6 && Math.floor(q.s / 13) !== Math.floor((q.s - 2.7) / 13)) for (const side of [-1, 1]) lanterns.push({ m: beside(q, side * (q.halfWidth + 1.9)), s: q.s });
    }
  }
  // One more stands in the shallows, with the mountain behind it across the water
  {
    const { fuji } = data.mountain!;
    let best: { x: number; z: number; yaw: number } | null = null;
    let most = 0;
    for (const p of lap) {
      if (p.s < data.routeLength * 0.93) continue;
      const way = Math.atan2(fuji.z - p.z, fuji.x - p.x);
      const ahead = p.tx * Math.cos(way) + p.tz * Math.sin(way);
      const [x, z] = [p.x + Math.cos(way) * 105, p.z + Math.sin(way) * 105];
      if (ahead > most && ground.inLake(x, z) && ground.inLake(p.x + Math.cos(way) * 60, p.z + Math.sin(way) * 60)) [best, most] = [{ x, z, yaw: -way + Math.PI / 2 }, ahead];
    }
    if (best) stand(torii(5.2, 9.5), best.x, data.waterY - 0.3, best.z, best.yaw);
  }

  /** The car park and its way out stay clear. */
  const inFrontOfLot = (p: RoutePoint) => Math.abs(ground.lot.u(p.x, p.z) - 14) < 60 && Math.abs(ground.lot.v(p.x, p.z)) < 40;
  const machines: Array<{ m: THREE.Matrix4; s: number; tint: number }> = [];
  const poles: Array<{ m: THREE.Matrix4; s: number }> = [];
  let nextMachine = 300;
  let nextPole = 0;
  for (const p of lap) {
    if (p.bridge || ground.toTunnel(p.s) < 30) continue;
    const far = p.halfWidth + SHELF;
    if (p.s > nextMachine) {
      const side = Math.round(p.s) % 2 ? 1 : -1;
      const [x, z] = [p.x - p.tz * side * far, p.z + p.tx * side * far];
      if (!inFrontOfLot(p) && ground.town(x, z) > 0.2 && !ground.lakeside(p.s, side) && ground.toSideRoad(x, z) > 3) {
        for (let k = 0; k < 2 + (Math.round(p.s) % 3 ? 0 : 1); k++) {
          const q = { ...p, x: p.x + p.tx * k * 1.25, z: p.z + p.tz * k * 1.25 };
          machines.push({ m: beside(q, side * (far - 0.35), 0.1), s: p.s, tint: [0xd8dbdc, 0xb01713, 0x1b4f9e][(Math.round(p.s) + k) % 3] });
        }
        nextMachine = p.s + 210;
      }
    }
    // Snow poles show the edge of the road up on the pass
    if (p.y! > 34 && p.s > nextPole) {
      nextPole = p.s + 26;
      for (const side of [-1, 1]) poles.push({ m: beside(p, side * (p.halfWidth + 1.25)), s: p.s });
    }
  }
  many(lantern(), coat, lanterns);
  many(new THREE.CylinderGeometry(0.2, 0.2, 0.32, 6).translate(0, 1.61, 0), glow, lanterns);
  many(new THREE.BoxGeometry(1.08, 1.86, 0.74).translate(0, 0.93, 0), material({ color: 0xffffff, roughness: 0.38 }), machines);
  const front = material({ map: keep(shelves()), emissiveMap: keep(shelves()), emissive: 0xffffff, emissiveIntensity: 1.25, roughness: 0.2 });
  many(new THREE.PlaneGeometry(0.96, 1.7).translate(0, 0.97, 0.385), front, machines);
  const striped: Paint[] = [];
  for (let i = 0; i < 6; i++) striped.push({ geo: new THREE.CylinderGeometry(0.045, 0.045, 0.5, 8).translate(0, 0.25 + i * 0.5, 0), color: i % 2 ? 0xe8e6e0 : 0xc01a10 });
  many(painted(striped), coat, poles);

  // ---------------- Road signs ----------------
  const sign = (s: number, tex: THREE.Texture) => {
    const p = lap[Math.round((((s + data.routeLength) % data.routeLength) / data.routeLength) * lap.length) % lap.length];
    const d = -(p.halfWidth + 3.1); // on the left, as the traffic keeps left
    const [x, z] = [p.x - p.tz * d, p.z + p.tx * d];
    const y = ground.height(x, z);
    const yaw = Math.atan2(-p.tx, -p.tz) - 0.12;
    const face = new THREE.Mesh(keep(new THREE.PlaneGeometry(4.2, 2.45)), material({ map: keep(tex), roughness: 0.5 }));
    const back = new THREE.Mesh(keep(painted([{ geo: box(4.2, 2.45, 0.05, 0, 0, -0.04), color: 0x8c8f92 }, { geo: new THREE.CylinderGeometry(0.09, 0.1, 6.2, 10).translate(-1.2, -2, -0.14), color: 0x8c8f92 }, { geo: new THREE.CylinderGeometry(0.09, 0.1, 6.2, 10).translate(1.2, -2, -0.14), color: 0x8c8f92 }])), coat);
    for (const mesh of [face, back]) {
      mesh.matrix.makeRotationY(yaw).setPosition(x, Math.max(y, p.y! - 0.3) + 4.4, z);
      mesh.matrixAutoUpdate = false;
      castsShadow(mesh, LAYER_NEAR_CASTER);
      mesh.layers.disable(0);
      mesh.layers.enable(LAYER_MAIN_ONLY);
      group.add(mesh);
    }
  };
  const km = (from: number, to: number) => `${(Math.max(0, to - from) / 1000).toFixed(1)} km`;
  const long = data.mountain!.structures.filter((o) => o.kind === 'tunnel').reduce((a, b) => (b.to - b.from > a.to - a.from ? b : a));
  const top = lap.reduce((a, b) => (b.y! > a.y! ? b : a));
  const climb = lap.find((p) => p.s > top.s - 1500 && p.y! > 30) ?? top;
  const height = Math.round(top.y! + data.mountain!.seaLevel);
  sign(120, roadSign([['西湖', 'Lake Saiko', '7 km'], ['天上山', 'Mt Tenjo', km(120, top.s)]], '21'));
  sign(climb.s - 190, roadSign([['天上山峠', 'Mt Tenjo pass', km(climb.s - 190, top.s)], ['富士吉田', 'Fujiyoshida', km(climb.s - 190, long.from)]], ''));
  sign(top.s - 40, roadSign([['天上山峠', 'Mt Tenjo pass', `${height} m`]], ''));
  sign(long.from - 150, roadSign([['新倉トンネル', 'Arakura tunnel', `${((long.to - long.from) / 1000).toFixed(1)} km`], ['河口湖', 'Lake Kawaguchi', km(long.from - 150, long.to)]], '137'));
  sign(long.to + 420, roadSign([['河口湖', 'Lake Kawaguchi', '1 km'], ['大石', 'Oishi', km(long.to + 420, data.routeLength)]], ''));

  return { group, dispose: () => own.forEach((d) => d.dispose()) };
}
