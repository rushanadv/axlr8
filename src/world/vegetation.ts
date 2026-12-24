import * as THREE from 'three';
import type { CityData } from '../types';
import { DAYLIGHT_GLSL, LAYER_LEAF_CASTER, LAYER_NEAR_CASTER, castsShadow, patchDaylight, sunUniforms } from './atmosphere';
import { minDistToDrivableRoads, minDistToRoute, pointInRing } from './cityMesh';

/** Low planting is drawn by the main camera only: too small to matter in reflections. */
export const LAYER_MAIN_ONLY = 5;

export interface VegetationHandle {
  group: THREE.Group;
  update: (time: number) => void;
  dispose: () => void;
}

type Rand = () => number;
function makeRand(seed: number): Rand {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** 2x2 atlas: broadleaf spray, palm frond, bougainvillea, hedge. Alpha is the leaf cut-out. */
export function createLeafAtlas(): THREE.CanvasTexture {
  const S = 1024;
  const H = S / 2;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const rand = makeRand(4711);
  const leaf = (x: number, y: number, len: number, wid: number, ang: number, fill: string) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(ang);
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(len * 0.45, -wid, len, 0);
    ctx.quadraticCurveTo(len * 0.45, wid, 0, 0);
    ctx.fill();
    ctx.restore();
  };
  const spray = (ox: number, oy: number, count: number, size: number, hue: () => string) => {
    for (let i = 0; i < count; i++) {
      const a = rand() * Math.PI * 2;
      const r = Math.sqrt(rand()) * (H * 0.5 - size * 1.25);
      leaf(ox + H / 2 + Math.cos(a) * r, oy + H / 2 + Math.sin(a) * r, size * (0.7 + rand() * 0.5), size * 0.36, a + (rand() - 0.5) * 2.2, hue());
    }
  };
  const green = () => `hsl(${74 + rand() * 24}, ${30 + rand() * 18}%, ${17 + rand() * 18}%)`;
  spray(0, 0, 230, 50, green);
  // Palm frond, rib along +x
  for (let i = 0; i < 74; i++) {
    const t = i / 74;
    const len = 205 * Math.sin(Math.PI * Math.min(1, t * 0.86 + 0.12)) + 16;
    for (const side of [-1, 1]) leaf(H + 10 + t * (H - 30), H / 2, len, 8, side * (1.12 - t * 0.55), green());
  }
  ctx.fillStyle = '#7d8040';
  ctx.fillRect(H + 4, H / 2 - 4, H - 30, 8);
  spray(0, H, 150, 40, green);
  spray(0, H, 210, 32, () => `hsl(${318 + rand() * 22}, ${52 + rand() * 20}%, ${38 + rand() * 20}%)`);
  spray(H, H, 420, 36, green);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

const LEAF_VERT = /* glsl */ `
  attribute float aShade;
  uniform float uTime;
  varying vec2 vUv;
  varying vec3 vPos;
  varying vec3 vNorm;
  varying float vShade;
  varying float vTone;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vec3 root = instanceMatrix[3].xyz;
    vTone = fract(sin(dot(root.xz, vec2(12.98, 78.23))) * 43758.5);
    float sway = smoothstep(1.0, 9.0, position.y) * 0.10;
    wp.x += sin(uTime * 1.3 + root.x * 0.2 + position.y * 0.7) * sway;
    wp.z += cos(uTime * 1.1 + root.z * 0.2 + position.x * 0.9) * sway;
    vPos = wp.xyz;
    vNorm = normalize(mat3(instanceMatrix) * normal);
    vShade = aShade;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const LEAF_FRAG = /* glsl */ `
  ${DAYLIGHT_GLSL}
  uniform sampler2D uMap;
  varying vec2 vUv;
  varying vec3 vPos;
  varying vec3 vNorm;
  varying float vShade;
  varying float vTone;
  void main() {
    vec4 t = texture2D(uMap, vUv);
    // Keep distant canopies from thinning out as mipmaps average the cut-out away
    if (t.a < mix(0.42, 0.16, smoothstep(25.0, 140.0, distance(cameraPosition, vPos)))) discard;
    vec3 albedo = t.rgb / max(t.a, 0.3) * mix(vec3(0.80, 0.92, 0.72), vec3(1.16, 1.04, 0.84), vTone);
    vec3 n = normalize(vNorm);
    vec3 v = normalize(cameraPosition - vPos);
    float vis = sunVisibility(vPos, uSunDir);
    float wrap = clamp(dot(n, uSunDir) * 0.62 + 0.38, 0.0, 1.0);
    float through = pow(max(dot(-v, uSunDir), 0.0), 3.0);
    vec3 col = albedo * uSunColor * vis * (wrap * 0.30 + vec3(0.95, 1.0, 0.30) * through * 0.34) * vShade;
    col += albedo * skyIrradiance(n) * vShade * vShade * 0.95;
    col += uSunColor * vis * pow(max(dot(reflect(-v, n), uSunDir), 0.0), 14.0) * 0.012;
    gl_FragColor = vec4(aerial(col, vPos), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

class CardBuilder {
  pos: number[] = [];
  norm: number[] = [];
  uv: number[] = [];
  shade: number[] = [];

  /** Quad centred at c spanned by half-vectors a,b with one shading normal per corner. */
  card(c: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3, tile: number, shade: number, normalAt: (p: THREE.Vector3) => THREE.Vector3): void {
    const u0 = (tile % 2) * 0.5 + 0.006;
    const v0 = tile < 2 ? 0.506 : 0.006;
    const corners: Array<[number, number]> = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
    for (const [i, j] of corners) {
      const p = c.clone().addScaledVector(a, i).addScaledVector(b, j);
      const n = normalAt(p);
      this.pos.push(p.x, p.y, p.z);
      this.norm.push(n.x, n.y, n.z);
      this.uv.push(u0 + (i * 0.5 + 0.5) * 0.488, v0 + (j * 0.5 + 0.5) * 0.488);
      this.shade.push(shade);
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.norm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aShade', new THREE.Float32BufferAttribute(this.shade, 1));
    return g;
  }
}

function limb(points: THREE.Vector3[], r0: number, r1: number, sides: number): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points);
  const g = new THREE.TubeGeometry(curve, 5, 1, sides, false);
  const p = g.attributes.position as THREE.BufferAttribute;
  const uv = g.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const t = uv.getX(i);
    const c = curve.getPointAt(t);
    const r = r0 + (r1 - r0) * t;
    p.setXYZ(i, c.x + (p.getX(i) - c.x) * r, c.y + (p.getY(i) - c.y) * r, c.z + (p.getZ(i) - c.z) * r);
  }
  return g;
}

function mergeWood(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const norm: number[] = [];
  for (const part of parts) {
    const g = part.toNonIndexed();
    pos.push(...(g.attributes.position.array as Float32Array));
    norm.push(...(g.attributes.normal.array as Float32Array));
    part.dispose();
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  return out;
}

/** Rain tree: the umbrella-crowned shade tree that arches over most Singapore avenues. */
function rainTree(seed: number): { wood: THREE.BufferGeometry; leaves: THREE.BufferGeometry } {
  const rand = makeRand(seed);
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const wood = [limb([V(0, -0.3, 0), V(0.12, 1.8, 0.05), V(0, 3.7, 0)], 0.42, 0.27, 8)];
  const cards = new CardBuilder();
  const core = V(0, 4.6, 0);
  const normalAt = (p: THREE.Vector3) => p.clone().sub(core).multiply(V(0.75, 1.5, 0.75)).normalize();
  const arms = 7;
  for (let i = 0; i < arms; i++) {
    const a = (i / arms) * Math.PI * 2 + rand() * 0.5;
    const reach = 3.2 + rand() * 1.5;
    const top = 6.6 + rand() * 1.5;
    const end = V(Math.cos(a) * reach, top, Math.sin(a) * reach);
    wood.push(limb([V(0, 3.4, 0), V(end.x * 0.42, 4.9, end.z * 0.42), end], 0.2, 0.05, 5));
    for (let k = 0; k < 13; k++) {
      const c = end.clone().add(V((rand() - 0.5) * 4.0, (rand() - 0.42) * 1.7, (rand() - 0.5) * 4.0));
      const yaw = rand() * Math.PI * 2;
      const tilt = (rand() - 0.5) * 1.3;
      const size = 1.05 + rand() * 0.5;
      const ax = V(Math.cos(yaw), 0, Math.sin(yaw)).multiplyScalar(size);
      const by = V(-Math.sin(yaw) * Math.cos(tilt), Math.sin(tilt) + 0.35, Math.cos(yaw) * Math.cos(tilt)).normalize().multiplyScalar(size);
      cards.card(c, ax, by, 0, THREE.MathUtils.clamp(0.48 + (c.y - 5.6) * 0.21, 0.42, 1), normalAt);
    }
  }
  return { wood: mergeWood(wood), leaves: cards.build() };
}

function palmTree(seed: number): { wood: THREE.BufferGeometry; leaves: THREE.BufferGeometry } {
  const rand = makeRand(seed);
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const top = V(0.35, 8.6, 0.1);
  const wood = [limb([V(0, -0.3, 0), V(0.05, 3, 0), V(0.2, 6, 0.05), top], 0.24, 0.15, 7)];
  const cards = new CardBuilder();
  const fronds = 17;
  for (let i = 0; i < fronds; i++) {
    const a = (i / fronds) * Math.PI * 2 * 2.62 + rand() * 0.3;
    const lift = 0.95 - (i / fronds) * 1.15;
    const dir = V(Math.cos(a), 0, Math.sin(a));
    const side = V(-dir.z, 0, dir.x);
    // Two hinged cards per frond so it droops
    let from = top.clone();
    for (let k = 0; k < 2; k++) {
      const slope = lift - k * 0.85;
      const along = dir.clone().multiplyScalar(Math.cos(slope)).add(V(0, Math.sin(slope), 0)).multiplyScalar(0.98);
      const c = from.clone().add(along);
      const n0 = V(dir.x * 0.4, 1, dir.z * 0.4).normalize();
      const start = cards.uv.length;
      cards.card(c, along, side.clone().multiplyScalar(0.95), 1, 0.72 + 0.28 * Math.max(0, lift), () => n0);
      for (let q = start; q < cards.uv.length; q += 2) cards.uv[q] = 0.506 + ((cards.uv[q] - 0.506) + k * 0.488) * 0.5;
      from = c.add(along);
    }
  }
  return { wood: mergeWood(wood), leaves: cards.build() };
}

function shrub(seed: number, tile: number): THREE.BufferGeometry {
  const rand = makeRand(seed);
  const cards = new CardBuilder();
  const core = new THREE.Vector3(0, -0.1, 0);
  for (let i = 0; i < 16; i++) {
    const yaw = rand() * Math.PI;
    const c = new THREE.Vector3((rand() - 0.5) * 1.7, 0.42 + rand() * 0.3, (rand() - 0.5) * 0.6);
    const s = 0.42 + rand() * 0.16;
    cards.card(
      c,
      new THREE.Vector3(Math.cos(yaw) * s, 0, Math.sin(yaw) * s),
      new THREE.Vector3((rand() - 0.5) * s, s, (rand() - 0.5) * s),
      tile,
      0.55 + c.y * 0.55,
      (p) => p.clone().sub(core).normalize(),
    );
  }
  return cards.build();
}

export function buildVegetation(data: CityData, atlas: THREE.Texture): VegetationHandle {
  const group = new THREE.Group();
  group.name = 'vegetation';
  const disposables: Array<{ dispose: () => void }> = [];
  const rand = makeRand(133791);
  const uTime = { value: 0 };

  const leafMat = new THREE.ShaderMaterial({
    uniforms: { ...sunUniforms, uTime, uMap: { value: atlas } },
    vertexShader: LEAF_VERT,
    fragmentShader: LEAF_FRAG,
    side: THREE.DoubleSide,
  });
  const barkMat = new THREE.MeshStandardMaterial({ color: 0x6d5c48, roughness: 0.95 });
  patchDaylight(barkMat);
  disposables.push(leafMat, barkMat);

  const nearBuilding = (x: number, z: number, pad: number) =>
    data.buildings.some(
      (b) => x > b.bbox[0] - pad && x < b.bbox[2] + pad && z > b.bbox[1] - pad && z < b.bbox[3] + pad &&
        [[0, 0], [pad, 0], [-pad, 0], [0, pad], [0, -pad]].some(([ox, oz]) => pointInRing(x + ox, z + oz, b.outer)),
    );
  const inWater = (x: number, z: number) => data.water.some((w) => pointInRing(x, z, w.outer));

  const dummy = new THREE.Object3D();
  const place = (x: number, y: number, z: number, yaw: number, s: number, sy = s) => {
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(s, sy, s);
    dummy.updateMatrix();
    return dummy.matrix.clone();
  };

  const trees: THREE.Matrix4[][] = [[], [], []]; // two rain tree variants, palm
  const shrubs: THREE.Matrix4[][] = [[], []]; // bougainvillea, hedge

  // Avenue planting along the circuit
  let nextTree = [6, 13];
  let nextShrub = 0;
  for (const p of data.route) {
    const rx = -p.tz;
    const rz = p.tx;
    const yaw = Math.atan2(-p.tz, p.tx);
    if (p.s >= nextShrub) {
      nextShrub = p.s + 1;
      for (const side of [-1, 1]) {
        for (let k = 0; k < 4; k++) {
          const along = k * 2;
          const off = p.halfWidth + (p.bridge ? 1.95 : 2.75);
          const x = p.x + rx * side * off + p.tx * along;
          const z = p.z + rz * side * off + p.tz * along;
          if (!p.bridge && (inWater(x, z) || nearBuilding(x, z, 0.8) || minDistToDrivableRoads(x, z, data.roads.filter((r) => !r.isRoute)) < 4.5)) continue;
          if (minDistToRoute(x, z, data.route) < p.halfWidth + 1.4) continue;
          const block = Math.floor(p.s / 48) % 3;
          if (!p.bridge && block === 2) continue;
          shrubs[p.bridge || block === 0 ? 0 : 1].push(place(x, p.bridge ? 0.36 : 0.02, z, yaw, 0.95 + rand() * 0.25));
        }
      }
    }
    if (p.bridge) continue;
    for (const side of [0, 1]) {
      if (p.s < nextTree[side]) continue;
      const off = p.halfWidth + 4.2 + rand() * 0.6;
      const x = p.x + rx * (side ? 1 : -1) * off;
      const z = p.z + rz * (side ? 1 : -1) * off;
      if (inWater(x, z) || nearBuilding(x, z, 2.4) || minDistToRoute(x, z, data.route) < p.halfWidth + 3.4) continue;
      if (minDistToDrivableRoads(x, z, data.roads.filter((r) => !r.isRoute)) < 4.6) continue;
      const palms = /raffles|marina boulevard/i.test(p.street);
      nextTree[side] = p.s + (palms ? 11 : 15) + rand() * 4;
      if (palms) trees[2].push(place(x, 0, z, rand() * 6.28, 0.95 + rand() * 0.2));
      else trees[rand() < 0.5 ? 0 : 1].push(place(x, 0, z, rand() * 6.28, 0.92 + rand() * 0.28));
    }
  }

  // Parks
  for (const poly of data.parks) {
    const ring = poly.outer;
    if (ring.length < 6) continue;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, area = 0;
    for (let i = 0; i < ring.length; i += 2) {
      minX = Math.min(minX, ring[i]);
      maxX = Math.max(maxX, ring[i]);
      minZ = Math.min(minZ, ring[i + 1]);
      maxZ = Math.max(maxZ, ring[i + 1]);
      const j = (i + 2) % ring.length;
      area += ring[i] * ring[j + 1] - ring[j] * ring[i + 1];
    }
    const target = Math.min(60, Math.max(3, Math.floor(Math.abs(area) / 2 / 240)));
    for (let n = 0, tries = 0; n < target && tries < target * 4; tries++) {
      const x = minX + rand() * (maxX - minX);
      const z = minZ + rand() * (maxZ - minZ);
      if (!pointInRing(x, z, ring) || poly.holes?.some((h) => pointInRing(x, z, h))) continue;
      if (minDistToRoute(x, z, data.route) < 14 || minDistToDrivableRoads(x, z, data.roads) < 6.5 || inWater(x, z) || nearBuilding(x, z, 2)) continue;
      const kind = rand() < 0.72 ? (rand() < 0.5 ? 0 : 1) : 2;
      trees[kind].push(place(x, -0.05, z, rand() * 6.28, 0.85 + rand() * 0.5));
      n++;
    }
  }

  // One InstancedMesh per kind and map cell, so off-screen planting is culled
  const addCells = (matrices: THREE.Matrix4[], cell: number, parts: Array<[THREE.BufferGeometry, THREE.Material, number]>, mainOnly = false) => {
    const cells = new Map<string, THREE.Matrix4[]>();
    for (const m of matrices) {
      const key = `${Math.floor(m.elements[12] / cell)},${Math.floor(m.elements[14] / cell)}`;
      (cells.get(key) ?? cells.set(key, []).get(key)!).push(m);
    }
    for (const list of cells.values()) {
      for (const [geo, mat, layer] of parts) {
        const mesh = new THREE.InstancedMesh(geo, mat, list.length);
        list.forEach((m, i) => mesh.setMatrixAt(i, m));
        mesh.computeBoundingSphere();
        castsShadow(mesh, layer);
        if (mainOnly) {
          mesh.layers.disable(0);
          mesh.layers.enable(LAYER_MAIN_ONLY);
        }
        group.add(mesh);
        disposables.push(mesh);
      }
    }
  };
  const kinds = [rainTree(11), rainTree(87), palmTree(29)];
  kinds.forEach((k, i) => {
    addCells(trees[i], 230, [[k.wood, barkMat, LAYER_NEAR_CASTER], [k.leaves, leafMat, LAYER_LEAF_CASTER]]);
    disposables.push(k.wood, k.leaves);
  });
  [shrub(5, 2), shrub(9, 3)].forEach((g, i) => {
    addCells(shrubs[i], 230, [[g, leafMat, LAYER_LEAF_CASTER]], true);
    disposables.push(g);
  });

  return {
    group,
    update: (t) => {
      uTime.value = t;
    },
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}
