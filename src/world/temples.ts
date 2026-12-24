import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { LandmarkAnchor } from '../types';

type Disposables = Array<{ dispose: () => void }>;

/** Collects coloured shapes and turns them into one mesh. The front of each building faces -Z. */
class Shapes {
  private readonly parts: THREE.BufferGeometry[] = [];

  add(geo: THREE.BufferGeometry, color: number, x = 0, y = 0, z = 0, ry = 0): void {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    g.deleteAttribute('uv');
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    const c = new THREE.Color(color);
    const n = g.attributes.position.count;
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.toArray(col, i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.parts.push(g);
    geo.dispose();
  }

  box(w: number, h: number, d: number, color: number, x: number, y: number, z: number): void {
    this.add(new THREE.BoxGeometry(w, h, d), color, x, y + h / 2, z);
  }

  mesh(name: string, roughness: number, disposables: Disposables): THREE.Mesh {
    const geo = mergeGeometries(this.parts)!;
    for (const p of this.parts) p.dispose();
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness, side: THREE.DoubleSide });
    disposables.push(geo, mat);
    const m = new THREE.Mesh(geo, mat);
    m.name = name;
    return m;
  }
}

/** Entrance tower of the Sri Mariamman Temple: tapering tiers packed with painted figures. */
export function buildGopuram(anchor: LandmarkAnchor, disposables: Disposables): THREE.Group {
  const s = new Shapes();
  const paint = [0x3f8fb0, 0xc9a13a, 0x5f9a58, 0xb8524a, 0xd9c7a2, 0x7a5aa0, 0xd98a5a, 0xe6e0d0];
  let seed = 7;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };

  // Doorway block
  s.box(3.1, 4.6, 5.2, 0xd8cfb8, -3.0, 0, 0);
  s.box(3.1, 4.6, 5.2, 0xd8cfb8, 3.0, 0, 0);
  s.box(9.1, 0.9, 5.2, 0xd8cfb8, 0, 4.0, 0);
  s.box(2.9, 4.0, 0.3, 0x3a2413, 0, 0, 1.2);
  s.box(9.7, 0.35, 5.8, 0xe9e2cf, 0, 4.9, 0);
  for (const x of [-4.2, -1.7, 1.7, 4.2]) s.box(0.42, 4.0, 0.3, 0xb9ae93, x, 0, -2.7);

  // Six tiers
  let y = 5.25;
  for (let t = 0; t < 6; t++) {
    const w = 8.6 - t * 0.98;
    const d = 5.0 - t * 0.46;
    const h = 1.42 - t * 0.06;
    s.box(w, h, d, [0xcdbb93, 0xbfc7b6, 0xd4b48a, 0xc3c0a4, 0xcfae92, 0xc9c4aa][t], 0, y, 0);
    s.box(w + 0.45, 0.16, d + 0.45, paint[t % paint.length], 0, y + h - 0.02, 0);
    // Figures stand shoulder to shoulder on every ledge, all four sides
    const put = (x: number, z: number, ry: number, scale: number) => {
      const c = paint[Math.floor(rnd() * paint.length)];
      s.add(new THREE.CapsuleGeometry(0.15 * scale, 0.42 * scale, 2, 6), c, x, y + 0.38 * scale, z, ry);
      s.add(new THREE.SphereGeometry(0.12 * scale, 6, 5), rnd() < 0.5 ? 0x4f8fa8 : 0xc9966a, x, y + 0.84 * scale, z);
      s.add(new THREE.ConeGeometry(0.11 * scale, 0.22 * scale, 5), 0xd0a63c, x, y + 1.02 * scale, z);
    };
    const nx = Math.round(w / 0.62);
    for (let i = 0; i <= nx; i++) for (const side of [-1, 1]) put(-w / 2 + (i / nx) * w, side * (d / 2 + 0.16), 0, 0.85 + rnd() * 0.35);
    const nz = Math.round(d / 0.7);
    for (let i = 1; i < nz; i++) for (const side of [-1, 1]) put(side * (w / 2 + 0.16), -d / 2 + (i / nz) * d, 0, 0.9 + rnd() * 0.25);
    // Little shrine in the middle of the front and back
    for (const side of [-1, 1]) {
      s.box(1.3 - t * 0.1, h * 0.95, 0.3, 0x4a7f95, 0, y, side * (d / 2 + 0.2));
      s.box(0.7, h * 0.7, 0.12, 0x2b1a10, 0, y, side * (d / 2 + 0.38));
    }
    y += h + 0.12;
  }

  // Barrel-vaulted crown with its row of gold finials
  const crown = new THREE.CylinderGeometry(1.15, 1.15, 3.5, 14);
  crown.rotateZ(Math.PI / 2);
  s.add(crown, 0x9d6f45, 0, y + 0.5, 0);
  for (const x of [-1.8, 1.8]) {
    const end = new THREE.CylinderGeometry(1.35, 1.35, 0.25, 14);
    end.rotateZ(Math.PI / 2);
    s.add(end, 0xd0a63c, x, y + 0.5, 0);
  }
  for (let i = -2; i <= 2; i++) {
    s.add(new THREE.SphereGeometry(0.2, 8, 6), 0xe0b23a, i * 0.72, y + 1.75, 0);
    s.add(new THREE.ConeGeometry(0.1, 0.55, 6), 0xe0b23a, i * 0.72, y + 2.1, 0);
  }

  // Boundary wall along the street, with the seated cows it is known for
  for (const side of [-1, 1]) {
    s.box(9.5, 2.9, 0.4, 0xe4dcc6, side * 9.3, 0, 0);
    s.box(9.5, 0.25, 0.7, 0x4a8a94, side * 9.3, 2.9, 0);
    for (let i = 0; i < 3; i++) {
      const x = side * (6 + i * 3.2);
      const body = new THREE.SphereGeometry(0.5, 8, 6);
      body.scale(1.5, 0.75, 0.8);
      s.add(body, 0xf0ece0, x, 3.5, 0);
      s.add(new THREE.SphereGeometry(0.27, 7, 6), 0xf0ece0, x + 0.8, 3.95, 0);
    }
  }

  const group = new THREE.Group();
  group.name = 'gopuram';
  group.position.set(anchor.x, 0, anchor.z);
  group.rotation.y = anchor.yaw;
  group.add(s.mesh('gopuramMesh', 0.8, disposables));
  return group;
}

/** Sweeping hipped roof: the slope eases out toward the eaves and the corners lift. */
function sweptRoof(w: number, d: number, topW: number, topD: number, h: number, lift: number): THREE.BufferGeometry {
  const steps = 6;
  const per = 10;
  const rows: THREE.Vector3[][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const hw = (w + (topW - w) * t) / 2;
    const hd = (d + (topD - d) * t) / 2;
    const y = h * Math.pow(t, 1.7);
    const row: THREE.Vector3[] = [];
    const corners = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]];
    for (let c = 0; c < 4; c++) {
      const a = corners[c];
      const b = corners[(c + 1) % 4];
      for (let k = 0; k < per; k++) {
        const u = k / per;
        const edge = Math.pow(Math.abs(u - 0.5) * 2, 5) * lift * (1 - t) ** 2;
        row.push(new THREE.Vector3(a[0] + (b[0] - a[0]) * u, y + edge, a[1] + (b[1] - a[1]) * u));
      }
    }
    rows.push(row);
  }
  const pos: number[] = [];
  const n = per * 4;
  const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  for (let i = 0; i < steps; i++) {
    for (let k = 0; k < n; k++) {
      const [a, b, c, e] = [rows[i][k], rows[i][(k + 1) % n], rows[i + 1][(k + 1) % n], rows[i + 1][k]];
      tri(a, e, c);
      tri(a, c, b);
    }
  }
  const top = rows[steps];
  const mid = new THREE.Vector3(0, h, 0);
  for (let k = 0; k < n; k++) tri(top[k], mid, top[(k + 1) % n]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  return geo;
}

/** Buddha Tooth Relic Temple: a red and white Tang-style hall under stacked, sweeping roofs. */
export function buildRelicTemple(anchor: LandmarkAnchor, disposables: Disposables): THREE.Group {
  const s = new Shapes();
  const red = 0x8c1f16;
  const wall = 0xe8dfcc;
  const tile = 0x4b4238;
  const gold = 0xc79a3a;
  s.box(34, 1.3, 68, 0xb7b0a2, 0, 0, 0);
  for (let i = 0; i < 4; i++) s.box(9 + i * 1.2, 1.3 - i * 0.32, 1.2, 0xc4beb0, 0, 0, -34.4 - i * 0.55);

  const storey = (w: number, d: number, y: number, h: number, zOff: number, eaves: number, roofH: number, last = false) => {
    s.box(w, h, d, wall, 0, y, zOff);
    // Red frame: posts and beams, with dark lattice windows between
    const post = (x: number, z: number) => s.box(0.55, h, 0.55, red, x, y, z);
    const nx = Math.max(2, Math.round(w / 4.2));
    const nz = Math.max(2, Math.round(d / 4.6));
    for (const side of [-1, 1]) {
      for (let i = 0; i <= nx; i++) post(-w / 2 + (i / nx) * w, zOff + side * (d / 2 + 0.12));
      for (let i = 0; i <= nz; i++) post(side * (w / 2 + 0.12), zOff - d / 2 + (i / nz) * d);
      for (let i = 0; i < nx; i++) {
        s.box((w / nx) * 0.62, h * 0.55, 0.1, 0x2c1a12, -w / 2 + ((i + 0.5) / nx) * w, y + h * 0.16, zOff + side * (d / 2 + 0.06));
        s.box((w / nx) * 0.62, 0.12, 0.16, red, -w / 2 + ((i + 0.5) / nx) * w, y + h * 0.44, zOff + side * (d / 2 + 0.08));
      }
      for (let i = 0; i < nz; i++) {
        s.box(0.1, h * 0.55, (d / nz) * 0.6, 0x2c1a12, side * (w / 2 + 0.06), y + h * 0.16, zOff - d / 2 + ((i + 0.5) / nz) * d);
        s.box(0.16, 0.12, (d / nz) * 0.6, red, side * (w / 2 + 0.08), y + h * 0.44, zOff - d / 2 + ((i + 0.5) / nz) * d);
      }
      s.box(w + 0.7, 0.5, 0.5, red, 0, y + h - 0.95, zOff + side * (d / 2 + 0.12));
      s.box(0.5, 0.5, d + 0.7, red, side * (w / 2 + 0.12), y + h - 0.95, zOff);
    }
    // Stepped brackets carry the eaves
    s.box(w + 1.1, 0.35, d + 1.1, wall, 0, y + h - 0.3, zOff);
    s.box(w + 2.1, 0.3, d + 2.1, red, 0, y + h, zOff);
    s.add(sweptRoof(w + eaves * 2, d + eaves * 2, last ? 0.8 : w * 0.84, last ? d * 0.62 : d * 0.9, roofH, 1.1), tile, 0, y + h + 0.25, zOff);
    if (last) {
      s.box(1, 0.8, d * 0.64, 0x37302a, 0, y + h + roofH + 0.1, zOff);
      for (const side of [-1, 1]) s.box(1.1, 1.9, 0.7, gold, 0, y + h + roofH + 0.1, zOff + side * d * 0.32);
    }
  };
  // Main hall steps up from the street end to the tall relic pavilion
  storey(29, 60, 1.3, 7.2, 1, 2.6, 2.4);
  storey(24, 52, 10.2, 4.6, 2, 2.3, 2.2);
  storey(19, 40, 16.4, 4.4, 3, 2.2, 2.2);
  storey(13, 24, 22.4, 3.8, 4, 2.2, 4.4, true);
  // Entrance porch and gate posts facing the street
  storey(13, 5, 1.3, 5.2, -31.6, 1.7, 2.6, true);
  for (const x of [-11, 11]) {
    s.box(1.1, 5, 1.1, red, x, 0, -36);
    s.add(sweptRoof(3, 3, 0.3, 0.3, 1.4, 0.35), tile, x, 5, -36);
  }

  const group = new THREE.Group();
  group.name = 'relicTemple';
  group.position.set(anchor.x, 0, anchor.z);
  group.rotation.y = anchor.yaw;
  group.add(s.mesh('relicTempleMesh', 0.72, disposables));
  return group;
}
