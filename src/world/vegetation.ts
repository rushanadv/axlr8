import * as THREE from 'three';
import { PLANT, Undergrowth, type Plant } from './undergrowth';
import type { CityData } from '../types';
import { DAYLIGHT_GLSL, LAYER_LEAF_CASTER, LAYER_NEAR_CASTER, castsShadow, patchDaylight, sunUniforms } from './atmosphere';
import { minDistToDrivableRoads, minDistToRoute, pointInRing } from './cityMesh';

/** Low planting is drawn by the main camera only: too small to matter in reflections. */
export const LAYER_MAIN_ONLY = 5;

/** Mirrors, reflections and the car's own reflection probe see the light version of every tree. */
export const LAYER_SECONDARY_VIEWS = 6;

export interface VegetationHandle {
  group: THREE.Group;
  /** Where the trunks and the shrubs stand. */
  trunks: Array<{ x: number; z: number }>;
  shrubs: Array<{ x: number; z: number }>;
  /** `fine` shows full crowns close to the eye; without it the lighter ones are used all the way. */
  update: (time: number, eye: THREE.Vector3, fine: boolean) => void;
  dispose: () => void;
}

export type Rand = () => number;
export function makeRand(seed: number): Rand {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** 2x2 atlas: leafy twigs, palm leaflets, bougainvillea, hedge. Alpha is the leaf cut-out. */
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
  const green = () => `hsl(${76 + rand() * 30}, ${24 + rand() * 18}%, ${13 + rand() * 17}%)`;
  // Leafy twigs in three layers: dark ones deep in the clump, brighter ones on top. Each branchlet fans out
  // from the middle and carries two rows of small leaflets, folded along the midrib so one half catches more light.
  for (let t = 0; t < 128; t++) {
    const depth = t / 128;
    const a = rand() * Math.PI * 2;
    const start = Math.sqrt(rand()) * H * 0.33;
    let x = H / 2 + Math.cos(a) * start;
    let y = H / 2 + Math.sin(a) * start;
    let dir = a + (rand() - 0.5) * 1.7;
    const hue = 78 + rand() * 26;
    const sat = 17 + rand() * 13;
    const light = 12 + depth * 13 + rand() * 6;
    const steps = 6 + Math.floor(rand() * 6);
    for (let k = 0; k < steps; k++) {
      const nx = x + Math.cos(dir) * 10;
      const ny = y + Math.sin(dir) * 10;
      if (Math.hypot(nx - H / 2, ny - H / 2) > H / 2 - 20) break;
      ctx.strokeStyle = '#453d28';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(nx, ny);
      ctx.stroke();
      for (const side of [-1, 1]) {
        const len = 12 + rand() * 6;
        const ang = dir + side * (0.8 + rand() * 0.45);
        const l = light + rand() * 5 + k * 0.7;
        leaf(nx, ny, len, 5, ang, `hsl(${hue}, ${sat}%, ${l}%)`);
        leaf(nx, ny, len, 2, ang - side * 0.13, `hsl(${hue - 6}, ${sat + 4}%, ${l + 6}%)`);
      }
      x = nx;
      y = ny;
      dir += (rand() - 0.5) * 0.5;
    }
  }
  // Half a palm frond: rib along the bottom edge, thin leaflets hanging off it
  for (let i = 0; i < 64; i++) {
    const px = H + 6 + (i / 64) * (H - 14);
    leaf(px, H - 8, H * (0.86 + rand() * 0.1), 6 + rand() * 2, -Math.PI / 2 + 0.20 + (rand() - 0.5) * 0.10, green());
  }
  ctx.fillStyle = '#6d7038';
  ctx.fillRect(H, H - 12, H, 8);
  spray(0, H, 150, 34, green);
  spray(0, H, 230, 27, () => `hsl(${318 + rand() * 22}, ${50 + rand() * 20}%, ${36 + rand() * 20}%)`);
  spray(H, H, 640, 26, green);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

const LEAF_VERT = /* glsl */ `
  attribute float aShade;
  uniform float uTime;
  uniform sampler2D uNoise;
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
    // Every tree has its own green, and boughs within it differ a little: new growth is yellower
    vTone = clamp(vTone * 0.75 + (textureLod(uNoise, wp.xz * 0.021 + wp.y * 0.017, 1.0).b - 0.5) * 0.9 + 0.1, 0.0, 1.0);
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
    vec3 albedo = t.rgb / max(t.a, 0.3) * mix(vec3(0.98, 1.10, 0.98), vec3(1.42, 1.34, 0.98), vTone);
    vec3 n = normalize(vNorm + (t.rgb - 0.12) * 0.8);
    vec3 v = normalize(cameraPosition - vPos);
    float vis = sunVisibility(vPos, uSunDir);
    float wrap = clamp(dot(n, uSunDir) * 0.62 + 0.38, 0.0, 1.0);
    float through = pow(max(dot(-v, uSunDir), 0.0), 3.0);
    vec3 col = albedo * uSunColor * vis * (wrap * 0.34 + vec3(0.85, 1.0, 0.38) * (0.06 + through * 0.30)) * vShade;
    col += albedo * skyIrradiance(n) * vShade * (0.55 + 0.45 * vShade) * 1.25;
    col += uSunColor * vis * pow(max(dot(reflect(-v, n), uSunDir), 0.0), 14.0) * 0.012;
    gl_FragColor = vec4(aerial(col, vPos), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export class CardBuilder {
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

  /** One side of a palm frond between two points on its rib; leaflet tips at c and d. */
  strip(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, t0: number, t1: number, shade: number, n: THREE.Vector3): void {
    const u = (t: number) => 0.506 + t * 0.488;
    const corners: Array<[THREE.Vector3, number, number]> = [[a, t0, 0], [b, t1, 0], [d, t1, 1], [a, t0, 0], [d, t1, 1], [c, t0, 1]];
    for (const [p, t, v] of corners) {
      this.pos.push(p.x, p.y, p.z);
      this.norm.push(n.x, n.y, n.z);
      this.uv.push(u(t), 0.51 + v * 0.47);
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

export function limb(points: THREE.Vector3[], r0: number, r1: number, sides: number, segments = 5): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points);
  const g = new THREE.TubeGeometry(curve, segments, 1, sides, false);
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

export function mergeWood(parts: THREE.BufferGeometry[], tint: (y: number) => [number, number, number] = () => [1, 1, 1]): THREE.BufferGeometry {
  const pos: number[] = [];
  const norm: number[] = [];
  const color: number[] = [];
  for (const part of parts) {
    const g = part.index ? part.toNonIndexed() : part;
    const p = g.attributes.position.array as Float32Array;
    for (let i = 0; i < p.length; i++) pos.push(p[i]);
    for (const n of g.attributes.normal.array as Float32Array) norm.push(n);
    for (let i = 1; i < p.length; i += 3) color.push(...tint(p[i]));
    part.dispose();
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  return out;
}

interface TreeForm {
  /** Height of the first fork, spread of the crown and height of its top (m). */
  fork: number;
  reach: number;
  top: number;
  trunk: number;
  limbs: number;
  /** 0 = flat umbrella, 1 = rounded dome. */
  dome: number;
  clusters: number;
}

export interface TreeGeo {
  wood: THREE.BufferGeometry;
  leaves: THREE.BufferGeometry;
  /** Same crown from fewer, larger cards, for trees in the distance and for shadows. */
  farLeaves: THREE.BufferGeometry;
  /** Fewer still, for the skyline, mirrors and reflections. */
  skylineLeaves: THREE.BufferGeometry;
  farWood: THREE.BufferGeometry;
}

/** Grows a broadleaf tree: limbs fork twice, and leaf masses gather where the twigs end. */
export function shadeTree(seed: number, form: TreeForm): TreeGeo {
  const rand = makeRand(seed);
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const lean = V((rand() - 0.5) * 0.7, 0, (rand() - 0.5) * 0.7);
  const fork = V(lean.x, form.fork, lean.z);
  const wood = [
    limb([V(0, -0.3, 0), V(lean.x * 0.1, 0.5, lean.z * 0.1), V(lean.x * 0.5, form.fork * 0.5, lean.z * 0.4), fork], form.trunk, form.trunk * 0.68, 10),
    limb([V(0, -0.3, 0), V(0, 0.12, 0), V(0, 0.6, 0)], form.trunk * 1.5, form.trunk * 0.92, 10), // root flare
  ];
  const farWood = [limb([V(0, -0.3, 0), V(lean.x * 0.5, form.fork * 0.5, lean.z * 0.4), fork], form.trunk * 1.1, form.trunk * 0.68, 6, 2)];
  const tips: Array<{ at: THREE.Vector3; size: number }> = [];
  const crownY = (r: number) => {
    const k = Math.min(1, r / form.reach);
    return form.top - (form.top - form.fork) * (form.dome * 0.62 * k * k + (1 - form.dome) * 0.16 * k * k);
  };
  for (let i = 0; i < form.limbs; i++) {
    const a = ((i + rand() * 0.55) / form.limbs) * Math.PI * 2;
    const r1 = form.reach * (0.40 + rand() * 0.16);
    const knee = V(fork.x + Math.cos(a) * r1, form.fork + (crownY(r1) - form.fork) * (0.50 + rand() * 0.14), fork.z + Math.sin(a) * r1);
    const mid = fork.clone().lerp(knee, 0.5).add(V((rand() - 0.5) * 0.5, 0.25 + rand() * 0.35, (rand() - 0.5) * 0.5));
    wood.push(limb([fork.clone().add(V(0, -0.35, 0)), mid, knee], form.trunk * 0.46, form.trunk * 0.24, 7));
    farWood.push(limb([fork, mid, knee], form.trunk * 0.46, form.trunk * 0.24, 4, 2));
    const forks = 3;
    for (let k = 0; k < forks; k++) {
      const a2 = a + (k - 1) * (0.52 + rand() * 0.25);
      const r2 = form.reach * (k === 1 ? 0.86 + rand() * 0.18 : 0.58 + rand() * 0.34);
      const tip = V(fork.x + Math.cos(a2) * r2, crownY(r2) - 0.7 - rand() * 0.9, fork.z + Math.sin(a2) * r2);
      const bend = knee.clone().lerp(tip, 0.55).add(V((rand() - 0.5) * 0.7, 0.15 + rand() * 0.3, (rand() - 0.5) * 0.7));
      wood.push(limb([knee, bend, tip], form.trunk * 0.22, 0.025, 5));
      farWood.push(limb([knee, bend, tip], form.trunk * 0.22, 0.04, 3, 1));
      tips.push({ at: tip, size: 1.2 + rand() * 0.65 });
      tips.push({ at: bend.clone().add(V((rand() - 0.5) * 1.2, 0.5 + rand() * 0.6, (rand() - 0.5) * 1.2)), size: 1.0 + rand() * 0.6 });
    }
  }
  // Fill the middle of the crown
  for (let i = 0; i < form.clusters; i++) {
    const a = rand() * Math.PI * 2;
    const r = Math.sqrt(rand()) * form.reach * 0.66;
    tips.push({ at: V(fork.x + Math.cos(a) * r, crownY(r) - 0.4 - rand() * 0.8, fork.z + Math.sin(a) * r), size: 1 + rand() * 0.7 });
  }

  const crown = V(fork.x, form.fork + (form.top - form.fork) * 0.25, fork.z);
  const grow = (perTip: number, cardSize: number) => {
    const r = makeRand(seed + 5);
    const cards = new CardBuilder();
    for (const tip of tips) {
      for (let k = 0; k < perTip; k++) {
        const d = V(r() * 2 - 1, r() * 2 - 1, r() * 2 - 1);
        if (d.lengthSq() > 1) d.normalize();
        const c = tip.at.clone().add(V(d.x * tip.size * 1.25, d.y * tip.size * 0.55, d.z * tip.size * 1.25));
        const yaw = r() * Math.PI * 2;
        const pitch = (r() - 0.5) * 1.9;
        const size = cardSize * (0.7 + r() * 0.6);
        const ax = V(Math.cos(yaw), 0, Math.sin(yaw)).multiplyScalar(size);
        const by = V(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).multiplyScalar(size);
        const face = ax.clone().cross(by).normalize();
        if (face.y < 0) face.negate();
        // Light each leaf mass as its own soft ball, and let the inside and underside of the crown fall into shade
        const out = Math.hypot(c.x - fork.x, c.z - fork.z) / form.reach;
        const deep = crownY(out * form.reach) - c.y;
        const shade = THREE.MathUtils.clamp(0.70 + d.y * 0.30 - Math.max(0, deep - 0.3) * 0.24 * (1.15 - 0.6 * Math.min(1, out)), 0.32, 1);
        cards.card(c, ax, by, 0, shade, (p) =>
          p.clone().sub(tip.at).multiplyScalar(0.55 / tip.size).add(p.clone().sub(crown).normalize().multiplyScalar(0.7)).add(face.clone().multiplyScalar(0.45)).normalize());
      }
    }
    return cards.build();
  };
  return { wood: mergeWood(wood), leaves: grow(11, 0.70), farLeaves: grow(4, 1.12), skylineLeaves: grow(2, 1.5), farWood: mergeWood(farWood) };
}

/** Royal palm: pale ringed trunk, smooth green crownshaft and arching fronds with hanging leaflets. */
function palmTree(seed: number): TreeGeo {
  const rand = makeRand(seed);
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const height = 8.4;
  const top = V(0.18, height + 1.1, 0.06);
  const wood = [
    limb([V(0, -0.3, 0), V(0.01, 0.4, 0), V(0.05, height * 0.55, 0), V(0.14, height, 0.05)], 0.25, 0.15, 10),
    limb([V(0.14, height - 0.05, 0.05), V(0.16, height + 0.4, 0.05), top], 0.165, 0.07, 10),
  ];
  const grow = (fronds: number, segments: number) => {
    const r = makeRand(seed + 3);
    const cards = new CardBuilder();
    for (let i = 0; i < fronds; i++) {
      const a = i * 2.39996 + r() * 0.35;
      const age = i / fronds; // young fronds stand up, old ones hang
      const length = 3.1 + r() * 0.7;
      const out = V(Math.cos(a), 0, Math.sin(a));
      const across = V(-out.z, 0, out.x);
      let pitch = 1.25 - age * 1.15;
      let from = top.clone();
      for (let k = 0; k < segments; k++) {
        const t0 = k / segments;
        const t1 = (k + 1) / segments;
        const dir = out.clone().multiplyScalar(Math.cos(pitch)).add(V(0, Math.sin(pitch), 0));
        const to = from.clone().addScaledVector(dir, length / segments);
        const up = across.clone().cross(dir).normalize();
        if (up.y < 0) up.negate();
        const width = (t: number) => 0.68 * Math.pow(Math.sin(Math.PI * (0.12 + t * 0.86)), 0.6);
        for (const side of [-1, 1]) {
          const droop = 0.55 + t0 * 0.5;
          const hang = (t: number) => across.clone().multiplyScalar(side * width(t) * Math.cos(droop)).addScaledVector(up, -width(t) * Math.sin(droop));
          cards.strip(from, to, from.clone().add(hang(t0)), to.clone().add(hang(t1)), t0, t1, 0.62 + 0.38 * (1 - age), up.clone().multiplyScalar(0.8).add(across.clone().multiplyScalar(side * 0.5)).normalize());
        }
        from = to;
        pitch -= (1.9 + age * 0.5) / segments;
      }
    }
    return cards.build();
  };
  const bark = (y: number): [number, number, number] => (y > height ? [0.62, 0.95, 0.42] : [1.25, 1.38, 1.5]);
  const farWood = [limb([V(0, -0.3, 0), V(0.05, height * 0.55, 0), top], 0.25, 0.09, 6, 4)];
  return { wood: mergeWood(wood, bark), leaves: grow(22, 6), farLeaves: grow(14, 3), skylineLeaves: grow(11, 2), farWood: mergeWood(farWood, bark) };
}

export function shrub(seed: number, tile: number): THREE.BufferGeometry {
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

/** Rough bark with lichen, and moss where the rain runs. */
export function barkMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: 0x75695a, roughness: 0.95, vertexColors: true });
  patchDaylight(mat, (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
      vec4 bark = texture2D(uNoise, vec2((vDayPos.x + vDayPos.z) * 1.6, vDayPos.y * 0.32));
      diffuseColor.rgb *= 0.50 + 0.60 * bark.g + 0.35 * bark.b;
      // Pale lichen in patches, and moss where the rain runs
      vec4 patches = texture2D(uNoise, vec2(vDayPos.x + vDayPos.z, vDayPos.y) * 0.05);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.34, 0.34, 0.29), smoothstep(0.55, 0.70, patches.b) * 0.55);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.10, 0.13, 0.045), smoothstep(0.50, 0.75, patches.a) * 0.45);
      diffuseColor.rgb *= 0.72 + 0.28 * smoothstep(0.0, 1.2, vObjPos.y);`,
    );
  });
  return mat;
}

/** Whether the open ground of the city is grass here: the same noise its material is painted with. */
function lawnAt(x: number, z: number): boolean {
  const { data, width, height } = (sunUniforms.uNoise.value as THREE.DataTexture).image as { data: Uint8Array; width: number; height: number };
  const [u, v] = [x * 0.0065 * width - 0.5, z * 0.0065 * height - 0.5];
  const [i, j] = [Math.floor(u), Math.floor(v)];
  const at = (p: number, q: number) => data[((((q % height) + height) % height) * width + (((p % width) + width) % width)) * 4 + 3] / 255;
  const [a, b] = [u - i, v - j];
  return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b > 0.47;
}

export function buildVegetation(data: CityData, atlas: THREE.Texture, keepOut: (x: number, z: number) => boolean, palmShare = 0): VegetationHandle {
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
  const barkMat = barkMaterial();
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

  const trees: THREE.Matrix4[][] = [[], [], [], []]; // two rain trees, one rounder street tree, palm
  const shrubs: THREE.Matrix4[][] = [[], []]; // bougainvillea, hedge

  const pick = () => (rand() < 0.62 ? (rand() < 0.5 ? 0 : 1) : 2);

  // Every tree the map knows about, where it stands
  const real = data.details.trees;
  for (let i = 0; i < real.length; i += 2) {
    const [x, z] = [real[i], real[i + 1]];
    if (keepOut(x, z) || inWater(x, z) || nearBuilding(x, z, 1.6)) continue;
    const s = 0.78 + rand() * rand() * 0.72;
    trees[palmShare > 0 && rand() < palmShare ? 3 : pick()].push(place(x, 0, z, rand() * 6.28, s, s * (0.88 + rand() * 0.28)));
  }
  const byRealTree = (x: number, z: number, gap: number) => {
    for (let i = 0; i < real.length; i += 2) if ((real[i] - x) ** 2 + (real[i + 1] - z) ** 2 < gap * gap) return true;
    return false;
  };

  // Avenue planting along the circuit, where the map has none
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
          if (rand() < 0.07 || keepOut(x, z)) continue;
          const block = Math.floor(p.s / 48) % 3;
          if (!p.bridge && block === 2) continue;
          shrubs[p.bridge || block === 0 ? 0 : 1].push(place(x, p.bridge ? 0.36 : 0.02, z, yaw, 0.8 + rand() * 0.5));
        }
      }
    }
    if (p.bridge) continue;
    for (const side of [0, 1]) {
      if (p.s < nextTree[side]) continue;
      const off = p.halfWidth + 4.2 + rand() * 0.6;
      const x = p.x + rx * (side ? 1 : -1) * off;
      const z = p.z + rz * (side ? 1 : -1) * off;
      if (keepOut(x, z) || inWater(x, z) || nearBuilding(x, z, 3.4) || byRealTree(x, z, 10) || minDistToRoute(x, z, data.route) < p.halfWidth + 3.4) continue;
      if (minDistToDrivableRoads(x, z, data.roads.filter((r) => !r.isRoute)) < 4.6) continue;
      const palms = /raffles|marina boulevard/i.test(p.street) || (palmShare > 0 && rand() < palmShare);
      nextTree[side] = p.s + (palms ? 10 : 14) + rand() * 6;
      const s = 0.86 + rand() * 0.44;
      if (palms) trees[3].push(place(x, 0, z, rand() * 6.28, s, s * (0.92 + rand() * 0.2)));
      else trees[pick()].push(place(x, 0, z, rand() * 6.28, s, s * (0.92 + rand() * 0.2)));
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
      if (minDistToRoute(x, z, data.route) < 17 || minDistToDrivableRoads(x, z, data.roads) < 6.5 || inWater(x, z) || nearBuilding(x, z, 2) || byRealTree(x, z, 7)) continue;
      const s = 0.72 + rand() * 0.55;
      trees[rand() < 0.76 ? pick() : 3].push(place(x, -0.05, z, rand() * 6.28, s, s * (0.9 + rand() * 0.25)));
      n++;
    }
  }

  // Courtyard and plaza trees on the open paving around the circuit
  const sideRoads = data.roads.filter((r) => !r.isRoute);
  for (const p of data.route) {
    if (p.bridge) continue;
    for (const side of [-1, 1]) {
      if (rand() < 0.42) continue;
      const off = p.halfWidth + 13 + rand() * 48;
      const x = p.x - p.tz * side * off + (rand() - 0.5) * 6;
      const z = p.z + p.tx * side * off + (rand() - 0.5) * 6;
      if (keepOut(x, z) || inWater(x, z) || nearBuilding(x, z, 4) || byRealTree(x, z, 8) || minDistToRoute(x, z, data.route) < p.halfWidth + 9 || minDistToDrivableRoads(x, z, sideRoads) < 7) continue;
      const s = 0.66 + rand() * 0.4;
      trees[rand() < 0.8 ? pick() : 3].push(place(x, -0.08, z, rand() * 6.28, s, s * (0.9 + rand() * 0.25)));
      for (let k = 0; k < 3; k++) {
        const a = rand() * 6.28;
        shrubs[1].push(place(x + Math.cos(a) * 1.6, -0.06, z + Math.sin(a) * 1.6, a, 0.6 + rand() * 0.3));
      }
    }
  }

  // What grows at ground level: grass and flowers on the verges and lawns, broad-leaved plants round the trees
  const low: Plant[] = [];
  const lawns = data.parks.filter((p) => p.outer.length >= 6);
  const blocked = (x: number, z: number) => keepOut(x, z) || inWater(x, z) || nearBuilding(x, z, 0.7) || minDistToDrivableRoads(x, z, sideRoads) < 4.2;
  for (const p of data.route) {
    if (p.bridge) continue;
    for (const side of [-1, 1]) {
      for (let k = 0; k < 15; k++) {
        const off = p.halfWidth + (k < 6 ? 2.5 + rand() * 2.2 : 3.4 + rand() * 20);
        const along = (rand() - 0.5) * 5;
        const x = p.x - p.tz * side * off + p.tx * along;
        const z = p.z + p.tx * side * off + p.tz * along;
        // Beyond the planted strip only where the ground is grass, not paving
        const onGrass = lawnAt(x, z) || lawns.some((l) => pointInRing(x, z, l.outer) && !l.holes?.some((h) => pointInRing(x, z, h)));
        if ((k >= 6 && !onGrass) || blocked(x, z) || minDistToRoute(x, z, data.route) < p.halfWidth + 2.2) continue;
        const pick = rand();
        const kind = k < 6 ? (pick < 0.42 ? PLANT.ginger : pick < 0.7 ? PLANT.fern : PLANT.grass) : pick < 0.74 ? PLANT.grass : pick < 0.88 ? PLANT.flowers : pick < 0.95 ? PLANT.thicket : PLANT.ginger;
        low.push({ x, y: -0.04, z, kind, size: kind === PLANT.thicket ? 0.5 + rand() * 0.4 : 0.7 + rand() * 0.55, yaw: rand() * 6.28 });
      }
    }
  }
  for (const m of trees.flat()) {
    const [tx, tz] = [m.elements[12], m.elements[14]];
    const away = minDistToRoute(tx, tz, data.route);
    if (away > 42) continue;
    for (let k = 0; k < 5; k++) {
      const a = rand() * 6.28;
      const r = 0.7 + rand() * 1.1;
      const [x, z] = [tx + Math.cos(a) * r, tz + Math.sin(a) * r];
      if (blocked(x, z) || minDistToRoute(x, z, data.route) < 10.5) continue;
      low.push({ x, y: -0.05, z, kind: rand() < 0.55 ? PLANT.ginger : PLANT.fern, size: 0.55 + rand() * 0.45, yaw: a });
    }
  }
  const undergrowth = new Undergrowth(low);
  group.add(undergrowth.group);
  disposables.push(undergrowth);

  // One InstancedMesh per kind and map cell, so off-screen planting is culled
  const lods: Array<{ near: THREE.Object3D; wood: THREE.Object3D; far: THREE.Object3D; farWood: THREE.Object3D; skyline: THREE.Object3D; centre: THREE.Vector3; radius: number }> = [];
  const hedges: THREE.InstancedMesh[] = [];
  const addCells = (matrices: THREE.Matrix4[], cell: number, build: (list: THREE.Matrix4[]) => void) => {
    const cells = new Map<string, THREE.Matrix4[]>();
    for (const m of matrices) {
      const key = `${Math.floor(m.elements[12] / cell)},${Math.floor(m.elements[14] / cell)}`;
      (cells.get(key) ?? cells.set(key, []).get(key)!).push(m);
    }
    for (const list of cells.values()) build(list);
  };
  const plant = (geo: THREE.BufferGeometry, mat: THREE.Material, list: THREE.Matrix4[], layer: number) => {
    const mesh = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((m, i) => mesh.setMatrixAt(i, m));
    mesh.computeBoundingSphere();
    castsShadow(mesh, layer);
    group.add(mesh);
    disposables.push(mesh);
    return mesh;
  };
  const kinds = [
    shadeTree(11, { fork: 3.7, reach: 7.0, top: 10.2, trunk: 0.44, limbs: 6, dome: 0.30, clusters: 16 }),
    shadeTree(87, { fork: 4.0, reach: 5.7, top: 11.2, trunk: 0.38, limbs: 5, dome: 0.6, clusters: 16 }),
    shadeTree(143, { fork: 3.6, reach: 4.0, top: 12.4, trunk: 0.31, limbs: 5, dome: 1, clusters: 20 }),
    palmTree(29),
  ];
  kinds.forEach((k, i) => {
    addCells(trees[i], 160, (list) => {
      const wood = plant(k.wood, barkMat, list, LAYER_NEAR_CASTER);
      const farWood = plant(k.farWood, barkMat, list, LAYER_NEAR_CASTER);
      const near = plant(k.leaves, leafMat, list, LAYER_MAIN_ONLY);
      near.layers.disable(0);
      const far = plant(k.farLeaves, leafMat, list, LAYER_LEAF_CASTER);
      const skyline = plant(k.skylineLeaves, leafMat, list, LAYER_SECONDARY_VIEWS);
      lods.push({ near, wood, far, farWood, skyline, centre: near.boundingSphere!.center, radius: near.boundingSphere!.radius });
    });
    disposables.push(k.wood, k.leaves, k.farLeaves, k.skylineLeaves, k.farWood);
  });
  [shrub(5, 2), shrub(9, 3)].forEach((g, i) => {
    addCells(shrubs[i], 230, (list) => {
      const mesh = plant(g, leafMat, list, LAYER_LEAF_CASTER);
      mesh.layers.disable(0);
      mesh.layers.enable(LAYER_MAIN_ONLY);
      hedges.push(mesh);
    });
    disposables.push(g);
  });
  const updateLod = (eye: THREE.Vector3, fine: boolean) => {
    const far = fine ? 190 : 90;
    for (const h of hedges) h.visible = h.boundingSphere!.center.distanceTo(eye) - h.boundingSphere!.radius < 380;
    for (const l of lods) {
      const away = l.centre.distanceTo(eye) - l.radius;
      l.near.visible = fine && away < 45;
      l.wood.visible = l.near.visible;
      l.farWood.visible = !l.near.visible;
      // The other two always exist for shadows and mirrors; only what the main camera sees is switched
      if (l.near.visible || away > far) l.far.layers.disable(0);
      else l.far.layers.enable(0);
      if (away > far) l.skyline.layers.enable(0);
      else l.skyline.layers.disable(0);
    }
  };
  updateLod(new THREE.Vector3(0, 1e4, 0), true); // the one-off city shadow bake uses the light version

  const spot = (m: THREE.Matrix4) => ({ x: m.elements[12], z: m.elements[14] });
  return {
    group,
    trunks: trees.flat().map(spot),
    shrubs: shrubs.flat().map(spot),
    update: (t, eye, fine) => {
      uTime.value = t;
      updateLod(eye, fine);
      undergrowth.update(t, eye, fine);
    },
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}
