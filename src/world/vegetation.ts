import * as THREE from 'three';
import { DAYLIGHT_GLSL, LAYER_LEAF_CASTER, LAYER_NEAR_CASTER, castsShadow, patchDaylight, sunUniforms } from './atmosphere';
import { makeRand } from './rand';

/** Low planting is drawn by the main camera only: too small to matter in reflections. */
export const LAYER_MAIN_ONLY = 5;

/** Mirrors, reflections and the car's own reflection probe see the light version of every tree. */
export const LAYER_SECONDARY_VIEWS = 6;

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

