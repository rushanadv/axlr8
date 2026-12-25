import * as THREE from 'three';
import type { CityData } from '../../types';
import { DAYLIGHT_GLSL, LAYER_LEAF_CASTER, LAYER_NEAR_CASTER, sunUniforms } from '../atmosphere';
import { CardBuilder, LAYER_MAIN_ONLY, barkMaterial, limb, makeRand, mergeWood, shadeTree, type Rand } from '../vegetation';
import { DISSOLVE_GLSL, FOLIAGE_GLSL, PLANT, Undergrowth, type Plant } from '../undergrowth';
import { Ground, SHELF } from './ground';

/**
 * Three versions of every tree: full crowns up close, light ones further out, and beyond that a picture of the
 * tree on a card. Each tree changes over by itself at its own distance, dissolving from one into the other.
 */
const NEAR = 48;
const FAR = 150;
const CELL = 72;
const CARD_CELL = 288;
/** Trees further from the road than this are never seen closer than their card. */
const MODEL_REACH = 170;

export interface Forest {
  group: THREE.Group;
  trunks: Array<{ x: number; z: number }>;
  /** The cards, which are all a reflection needs. */
  models: THREE.Object3D;
  update: (time: number, camera: THREE.PerspectiveCamera, fine: boolean) => void;
  dispose: () => void;
}

interface Tree {
  x: number;
  y: number;
  z: number;
  kind: number;
  yaw: number;
  size: number;
  tall: number;
  tint: THREE.Color;
}

const CROWN_VERT = /* glsl */ `
  attribute float aShade;
  uniform float uTime;
  uniform vec3 uEye;
  uniform vec2 uFrom; // comes in over these metres
  uniform vec2 uTo;   // and goes out over these
  varying vec2 vUv;
  varying vec3 vPos;
  varying vec3 vNorm;
  varying vec3 vTint;
  varying float vShade;
  varying float vShow;
  void main() {
    vec4 wp = instanceMatrix * vec4(position, 1.0);
    vec3 root = instanceMatrix[3].xyz;
    float d = distance(uEye, root);
    vShow = d < uFrom.y ? (d - uFrom.x) / (uFrom.y - uFrom.x) : 2.0 - (d - uTo.x) / (uTo.y - uTo.x);
    float sway = smoothstep(1.0, 12.0, position.y) * 0.11;
    wp.x += sin(uTime * 1.3 + root.x * 0.2 + position.y * 0.6) * sway;
    wp.z += cos(uTime * 1.1 + root.z * 0.2 + position.x * 0.9) * sway;
    vUv = uv;
    vPos = wp.xyz;
    vNorm = normalize(mat3(instanceMatrix) * normal);
    vShade = aShade;
    vTint = vec3(1.0);
    #ifdef USE_INSTANCING_COLOR
      vTint = instanceColor;
    #endif
    gl_Position = vShow <= 0.0 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * viewMatrix * wp;
  }
`;

const CROWN_FRAG = /* glsl */ `
  ${DAYLIGHT_GLSL}
  ${DISSOLVE_GLSL}
  ${FOLIAGE_GLSL}
  uniform sampler2D uMap;
  varying vec2 vUv;
  varying vec3 vPos;
  varying vec3 vNorm;
  varying vec3 vTint;
  varying float vShade;
  varying float vShow;
  void main() {
    if (vShow < 1.0 ? vShow < grain(gl_FragCoord.xy) : vShow < 2.0 && 2.0 - vShow > grain(gl_FragCoord.xy + 0.5)) discard;
    vec4 t = texture2D(uMap, vUv);
    if (t.a < mix(0.42, 0.16, smoothstep(25.0, 140.0, distance(cameraPosition, vPos)))) discard;
    vec3 leaf = t.rgb / max(t.a, 0.3);
    vec3 albedo = leaf * vTint;
    vec3 n = normalize(vNorm + (t.rgb - 0.12) * 0.8);
    float vis = sunVisibility(vPos, uSunDir);
    gl_FragColor = vec4(foliage(albedo, n, vPos, vis, vShade), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const CARD_VERT = /* glsl */ `
  attribute vec4 aRoot; // position, height
  attribute vec4 aLook; // tint, kind
  attribute float aWide; // width as a share of the height
  uniform vec3 uEye;
  uniform vec2 uFrom;
  uniform float uKinds;
  varying vec2 vUv;
  varying vec3 vPos;
  varying vec3 vRoot;
  varying vec3 vTint;
  varying vec3 vRight;
  varying float vShow;
  void main() {
    vec3 root = aRoot.xyz;
    float d = distance(uEye, root);
    vShow = uFrom.y > 0.0 ? (d - uFrom.x) / (uFrom.y - uFrom.x) : 1.0;
    vec3 to = cameraPosition - root;
    vRight = normalize(vec3(to.z, 0.0, -to.x) + 1e-5);
    // Leans back a little when seen from above, so that it does not turn into a line
    vec3 up = normalize(vec3(0.0, 1.0, 0.0) - normalize(vec3(to.x, 0.0, to.z) + 1e-5) * clamp(to.y / length(to), 0.0, 0.8) * 0.7);
    vec3 wp = root + (vRight * position.x * aWide + up * position.y) * aRoot.w;
    vUv = vec2((aLook.w + uv.x) / uKinds, uv.y);
    vPos = wp;
    vRoot = root;
    vTint = aLook.rgb;
    gl_Position = vShow <= 0.0 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * viewMatrix * vec4(wp, 1.0);
  }
`;

const CARD_FRAG = /* glsl */ `
  ${DAYLIGHT_GLSL}
  ${DISSOLVE_GLSL}
  ${FOLIAGE_GLSL}
  uniform sampler2D uColor;
  uniform sampler2D uNormal;
  uniform float uShadows;
  varying vec2 vUv;
  varying vec3 vPos;
  varying vec3 vRoot;
  varying vec3 vTint;
  varying vec3 vRight;
  varying float vShow;
  void main() {
    if (vShow < 1.0 && vShow < grain(gl_FragCoord.xy)) discard;
    vec4 t = texture2D(uColor, vUv);
    if (t.a < mix(0.40, 0.20, smoothstep(150.0, 700.0, distance(cameraPosition, vPos)))) discard;
    vec4 m = texture2D(uNormal, vUv);
    vec3 k = m.xyz / max(m.a, 0.05) * 2.0 - 1.0;
    vec3 n = normalize(vRight * k.x + vec3(0.0, k.y, 0.0) + cross(vRight, vec3(0.0, 1.0, 0.0)) * k.z);
    vec4 c = t / max(t.a, 0.05);
    // The shadow map holds the tree itself: ask a little way out toward the sun
    float vis = uShadows > 0.5 ? sunVisibility(vPos + uSunDir * 5.0, uSunDir) : 1.0;
    vis = min(vis, 0.35 + 0.65 * smoothstep(-0.35, 0.25, dot(n, uSunDir)));
    gl_FragColor = vec4(foliage(c.rgb * vTint, n, vPos, vis, 0.85), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

interface Shape {
  wood: THREE.BufferGeometry;
  leaves: THREE.BufferGeometry;
  farWood: THREE.BufferGeometry;
  farLeaves: THREE.BufferGeometry;
  /** Height and half the width the card has to cover (m). */
  high: number;
  wide: number;
}

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** Japanese cedar: a straight pole and a narrow crown of drooping boughs in rings. */
function cedar(seed: number, high: number, bare: number, wide: number): Shape {
  const boughs = (rings: number, perRing: number, size: number) => {
    const r = makeRand(seed);
    const cards = new CardBuilder();
    for (let i = 0; i < rings; i++) {
      // Closer together toward the top, where the boughs are short
      const t = 1 - Math.pow(1 - (i + r() * 0.6) / rings, 1.55);
      const y = bare + (high - bare) * t;
      const reach = wide * Math.pow(1 - t, 0.9) * (0.8 + r() * 0.4) + 0.12;
      const turn = r() * 6.28;
      for (let k = 0; k < perRing; k++) {
        if (r() < 0.08) continue;
        const a = turn + ((k + r() * 0.5) / perRing) * Math.PI * 2;
        const out = V(Math.cos(a), 0, Math.sin(a));
        const side = V(-out.z, 0, out.x);
        const len = reach * (0.8 + r() * 0.4);
        const droop = 0.30 + r() * 0.3 - t * 0.35;
        const along = out.clone().multiplyScalar(Math.cos(droop)).add(V(0, -Math.sin(droop), 0));
        const c = V(0, y, 0).addScaledVector(along, len * 0.56);
        const half = Math.max(0.3, len * 0.5) * size;
        const lift = side.clone().multiplyScalar(Math.max(0.3, len * 0.42) * size).add(V(0, (r() - 0.5) * 0.7, 0));
        const shade = 0.58 + 0.42 * t;
        const normal = (p: THREE.Vector3) => {
          const flat = Math.hypot(p.x, p.z);
          return V(p.x, 0.35 + flat * 0.45, p.z).normalize();
        };
        cards.card(c, along.clone().multiplyScalar(half), lift, 0, shade, normal);
        // A second card hanging from the bough fills it out from the side
        cards.card(c.clone().add(V(0, -0.18 * size, 0)), along.clone().multiplyScalar(half), V(0, (0.25 + 0.3 * (1 - t)) * size + len * 0.12, 0).addScaledVector(side, (r() - 0.5) * 0.7), 0, shade * 0.86, normal);
      }
    }
    // The leader at the very top
    for (const turn of [0, 1.05, 2.1]) {
      const flat = V(Math.cos(turn), 0, Math.sin(turn)).multiplyScalar(wide * 0.2);
      for (const [at, tall, w] of [[0.80, 0.11, 1.25], [0.92, 0.09, 0.7]]) {
        cards.card(V(0, high * at, 0), flat.clone().multiplyScalar(w), V(0, high * tall, 0), 0, 0.95, (p) => V(p.x, 0.6, p.z).normalize());
      }
    }
    return cards.build();
  };
  const bark = (): [number, number, number] => [0.95, 0.68, 0.52];
  return {
    wood: mergeWood([limb([V(0, -0.8, 0), V(0.05, high * 0.4, 0), V(0, high * 0.96, 0)], high * 0.0165, 0.03, 9), limb([V(0, -0.8, 0), V(0, 0.1, 0), V(0, 0.9, 0)], high * 0.026, high * 0.0165, 9)], bark),
    leaves: boughs(26, 7, 1.0),
    farWood: mergeWood([limb([V(0, -0.8, 0), V(0.05, high * 0.4, 0), V(0, high * 0.9, 0)], high * 0.017, 0.04, 5, 2)], bark),
    farLeaves: boughs(13, 5, 1.38),
    high: high + 0.6,
    wide: wide * 1.3,
  };
}

function broadleaf(seed: number, form: Parameters<typeof shadeTree>[1]): Shape {
  const g = shadeTree(seed, form);
  g.farLeaves.dispose();
  return { wood: g.wood, leaves: g.leaves, farWood: g.farWood, farLeaves: g.skylineLeaves, high: form.top + 1.6, wide: form.reach * 1.35 };
}

const GREENS = [0x8fa062, 0x9fae66, 0xb4b468, 0x7f9560, 0xa6a25c].map((c) => new THREE.Color(c).multiplyScalar(3.4));
const CEDARS = [0x6c8558, 0x5f7a52, 0x788a56, 0x86905a].map((c) => new THREE.Color(c).multiplyScalar(3.1));
const AUTUMN = [0xe0672a, 0xe88e30, 0xd24526, 0xeab43c, 0xc97a32].map((c) => new THREE.Color(c).multiplyScalar(3.6));

/** Takes the picture of every kind of tree that is shown from far away: its colours, and which way its leaves face. */
function photograph(renderer: THREE.WebGLRenderer, shapes: Shape[], leafAtlas: THREE.Texture): THREE.WebGLRenderTarget {
  const W = 256;
  const H = 512;
  const target = new THREE.WebGLRenderTarget(W * shapes.length, H, { count: 2, type: THREE.UnsignedByteType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, colorSpace: THREE.NoColorSpace });
  for (const t of target.textures) t.anisotropy = 4;
  const make = (leaves: boolean) =>
    new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      side: THREE.DoubleSide,
      uniforms: { uMap: { value: leafAtlas } },
      vertexShader: /* glsl */ `
        in vec3 position;
        in vec3 normal;
        ${leaves ? 'in vec2 uv;\nin float aShade;' : 'in vec3 color;'}
        uniform mat4 projectionMatrix, viewMatrix;
        out vec3 vN;
        out vec3 vC;
        out vec2 vUv;
        void main() {
          vN = normal;
          vUv = ${leaves ? 'uv' : 'vec2(0.0)'};
          vC = ${leaves ? 'vec3(aShade)' : 'color * vec3(0.045, 0.036, 0.028)'};
          gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform sampler2D uMap;
        in vec3 vN;
        in vec3 vC;
        in vec2 vUv;
        layout(location = 0) out vec4 oColor;
        layout(location = 1) out vec4 oNormal;
        void main() {
          vec3 c = vC;
          vec3 n = normalize(vN);
          ${leaves ? 'vec4 t = texture(uMap, vUv);\nif (t.a < 0.35) discard;\nc = t.rgb / max(t.a, 0.3) * vC;\nn = normalize(n + (t.rgb - 0.12) * 0.8);' : ''}
          oColor = vec4(c, 1.0);
          oNormal = vec4(n * 0.5 + 0.5, 1.0);
        }`,
    });
  const [leaf, wood] = [make(true), make(false)];
  const scene = new THREE.Scene();
  const before = { target: renderer.getRenderTarget(), clear: renderer.getClearColor(new THREE.Color()), alpha: renderer.getClearAlpha(), auto: renderer.autoClear };
  renderer.setClearColor(0x000000, 0);
  renderer.setRenderTarget(target);
  renderer.clear();
  renderer.autoClear = false;
  shapes.forEach((s, i) => {
    const cam = new THREE.OrthographicCamera(-s.wide, s.wide, s.high, 0, 0.1, 80);
    cam.position.set(0, 0, 40);
    const parts = [new THREE.Mesh(s.wood, wood), new THREE.Mesh(s.leaves, leaf)];
    scene.add(...parts);
    target.viewport.set(i * W, 0, W, H);
    renderer.setRenderTarget(target);
    renderer.render(scene, cam);
    scene.remove(...parts);
  });
  renderer.setRenderTarget(before.target);
  renderer.setClearColor(before.clear, before.alpha);
  renderer.autoClear = before.auto;
  leaf.dispose();
  wood.dispose();
  return target;
}

export function buildForest(data: CityData, ground: Ground, leafAtlas: THREE.Texture, renderer: THREE.WebGLRenderer): Forest {
  const group = new THREE.Group();
  group.name = 'forest';
  const models = new THREE.Group();
  models.name = 'trees';
  group.add(models);
  const own: Array<{ dispose: () => void }> = [];
  const rand = makeRand(24061);

  const shapes: Shape[] = [
    cedar(3, 21, 3.4, 3.6),
    cedar(17, 16, 1.2, 3.9),
    broadleaf(11, { fork: 3.7, reach: 5.6, top: 11.4, trunk: 0.30, limbs: 6, dome: 0.7, clusters: 16 }),
    broadleaf(87, { fork: 4.4, reach: 4.3, top: 13.2, trunk: 0.26, limbs: 5, dome: 1, clusters: 18 }),
    broadleaf(143, { fork: 2.3, reach: 4.2, top: 7.4, trunk: 0.18, limbs: 5, dome: 0.55, clusters: 12 }),
  ];

  // ---------------- Where they stand ----------------

  const { near } = data.mountain!;
  const [x0, z0] = [near.x0, near.z0];
  const [x1, z1] = [x0 + (near.cols - 1) * near.cell, z0 + (near.rows - 1) * near.cell];
  const noise = (() => {
    const size = 64;
    const table = Float32Array.from({ length: size * size }, makeRand(9917) as Rand);
    return (x: number, z: number, scale: number) => {
      const u = x / scale + 1000;
      const v = z / scale + 1000;
      const [i, j] = [Math.floor(u), Math.floor(v)];
      const s = (t: number) => t * t * (3 - 2 * t);
      const [a, b] = [s(u - i), s(v - j)];
      const at = (p: number, q: number) => table[(q % size) * size + (p % size)];
      return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
    };
  })();
  // One byte per 2 m square: houses, side roads and water keep trees out
  const cols = Math.ceil((x1 - x0) / 2);
  const rows = Math.ceil((z1 - z0) / 2);
  const taken = new Uint8Array(cols * rows);
  const claim = (ax: number, az: number, bx: number, bz: number) => {
    for (let j = Math.max(0, Math.floor((az - z0) / 2)); j <= Math.min(rows - 1, Math.floor((bz - z0) / 2)); j++) {
      taken.fill(1, j * cols + Math.max(0, Math.floor((ax - x0) / 2)), j * cols + Math.min(cols, Math.floor((bx - x0) / 2) + 1));
    }
  };
  for (const b of data.buildings) claim(b.bbox[0] - 3.5, b.bbox[1] - 3.5, b.bbox[2] + 3.5, b.bbox[3] + 3.5);
  for (const s of ground.claimed) claim(s.x - s.r, s.z - s.r, s.x + s.r, s.z + s.r);
  for (const r of ground.sideRoads) r.x.forEach((x, i) => claim(x - r.half - 2.4, r.z[i] - r.half - 2.4, x + r.half + 2.4, r.z[i] + r.half + 2.4));
  const free = (x: number, z: number) => !taken[Math.floor((z - z0) / 2) * cols + Math.floor((x - x0) / 2)];

  const trees: Tree[] = [];
  const low: Plant[] = [];
  const PITCH = 6.2;
  for (let gz = z0 + 4; gz < z1 - 4; gz += PITCH) {
    for (let gx = x0 + 4; gx < x1 - 4; gx += PITCH) {
      const x = gx + (rand() - 0.5) * PITCH * 0.9;
      const z = gz + (rand() - 0.5) * PITCH * 0.9;
      if (!free(x, z)) continue;
      const r = ground.road(x, z);
      const out = r ? r.d - r.half : 99;
      const s = r?.s ?? 0;
      const buried = r !== null && ground.cover(s) !== null;
      if (!buried && out < SHELF + 2.2) continue;
      if (!buried && out < 22 && ground.toStructure(s) < 13 && ground.toStructure(s) > 0) continue; // tunnel mouths
      if (!buried && out < 60 && ground.toStructure(s) < 9) continue; // the way over the bridges
      const y = ground.surface(x, z);
      if (y < -1.4) continue; // the lake and its beach
      const wood = noise(x, z, 64) * 0.65 + noise(x, z, 23) * 0.35;
      // Meadows: open ground with pampas grass, and gaps on the downhill side where you can see out
      const falls = r ? Math.max(0, r.y - y) : 0;
      let open = wood < 0.33 ? 1 : 0;
      if (out < 30 && falls > 2.0 && noise(s, 7, 90) > 0.42) open = 1;
      if (open) {
        if (rand() < 0.03) open = 0;
        else continue;
      }
      const damp = rand();
      if (damp < 0.12) continue;
      // Cedars were planted in stands; everything else seeded itself
      const planted = noise(x + 400, z, 110) > 0.54;
      let kind: number;
      const pick = rand();
      if (planted) kind = pick < 0.8 ? 0 : pick < 0.93 ? 1 : 3;
      else kind = pick < 0.10 ? 1 : pick < 0.45 ? 2 : pick < 0.76 ? 3 : 4;
      if (out < SHELF + 5 && kind !== 4 && rand() < 0.35) kind = 4; // small trees at the edge of the wood
      const autumn = kind >= 2 && rand() < (kind === 4 ? 0.62 : 0.16) * (0.5 + noise(x, z, 45));
      const list = autumn ? AUTUMN : kind < 2 ? CEDARS : GREENS;
      const tint = list[Math.floor(rand() * list.length)].clone().multiplyScalar(0.82 + rand() * 0.36);
      const size = (kind < 2 ? 0.8 : 0.72) + rand() * 0.45;
      trees.push({ x, y: y - 0.15, z, kind, yaw: rand() * 6.28, size, tall: size * (0.9 + rand() * 0.25), tint });
    }
  }

  // Undergrowth along the verge
  for (const p of ground.circuit) {
    for (const side of [-1, 1]) {
      for (let k = 0; k < 24; k++) {
        const out = SHELF + 0.35 + rand() * rand() * (k > 18 ? 34 : k > 6 ? 11 : 22) + (k > 18 ? 1.6 : 0);
        const d = side * (p.halfWidth + out);
        const x = p.x - p.tz * d + p.tx * rand() * 2.7;
        const z = p.z + p.tx * d + p.tz * rand() * 2.7;
        if (x < x0 + 4 || x > x1 - 4 || z < z0 + 4 || z > z1 - 4 || !free(x, z)) continue;
        const r = ground.road(x, z);
        if (!r || r.d < r.half + SHELF + 0.25) continue;
        const buried = ground.cover(r.s) !== null;
        if (!buried && ground.toStructure(r.s) < 5) continue;
        const y = ground.surface(x, z);
        if (y < -1.7) continue;
        const meadow = noise(x, z, 64) * 0.65 + noise(x, z, 23) * 0.35 < 0.42 || noise(p.s, 7, 90) > 0.42;
        if (k > 18) {
          // Thickets fill the edge of the wood; open slopes keep their view
          if (meadow || rand() < 0.35) continue;
          low.push({ x, y: y - 0.1, z, kind: PLANT.thicket, size: 0.7 + rand() * 0.85, yaw: rand() * 6.28 });
          continue;
        }
        const pick = rand();
        const kind = k > 6 ? (pick < 0.86 ? PLANT.grass : pick < 0.95 ? PLANT.flowers : PLANT.fern) : pick < (meadow ? 0.6 : 0.1) ? PLANT.pampas : rand() < 0.55 ? PLANT.bamboo : PLANT.fern;
        low.push({ x, y: y - 0.05, z, kind, size: 0.75 + rand() * 0.6, yaw: rand() * 6.28 });
      }
    }
  }

  // ---------------- Models ----------------

  const uTime = { value: 0 };
  const uEye = { value: new THREE.Vector3() };
  const nearTo = { value: new THREE.Vector2(NEAR - 6, NEAR + 6) };
  const farTo = { value: new THREE.Vector2(FAR - 12, FAR + 12) };
  const crown = (from: { value: THREE.Vector2 }, to: { value: THREE.Vector2 }) =>
    new THREE.ShaderMaterial({
      uniforms: { ...sunUniforms, uTime, uEye, uFrom: from, uTo: to, uMap: { value: leafAtlas } },
      vertexShader: CROWN_VERT,
      fragmentShader: CROWN_FRAG,
      side: THREE.DoubleSide,
    });
  const start = { value: new THREE.Vector2(-2, -1) };
  const nearCrown = crown(start, nearTo);
  const farCrown = crown(nearTo, farTo);
  const bark = barkMaterial();
  own.push(nearCrown, farCrown, bark);

  interface Cell {
    all: THREE.Group;
    centre: THREE.Vector3;
    radius: number;
    near: THREE.Object3D[];
    far: THREE.Object3D[];
    farLeaves: THREE.Object3D;
  }
  const cells: Cell[] = [];
  const matrix = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const up = V(0, 1, 0);
  const placed = (t: { x: number; y: number; z: number; yaw: number }, sx: number, sy: number) =>
    matrix.compose(V(t.x, t.y, t.z), quat.setFromAxisAngle(up, t.yaw), V(sx, sy, sx));
  const byCell = <T extends { x: number; z: number; kind: number }>(list: T[], cell: number, perKind: boolean) => {
    const map = new Map<string, T[]>();
    for (const t of list) {
      const key = `${perKind ? t.kind : 0},${Math.floor(t.x / cell)},${Math.floor(t.z / cell)}`;
      (map.get(key) ?? map.set(key, []).get(key)!).push(t);
    }
    return [...map.values()];
  };

  const close = trees.filter((t) => {
    const r = ground.road(t.x, t.z);
    if (r) return true;
    // Between 96 m and the reach of the models only a coarse check is needed
    for (let a = 0; a < 8; a++) if (ground.road(t.x + Math.cos(a * 0.785) * (MODEL_REACH - 96), t.z + Math.sin(a * 0.785) * (MODEL_REACH - 96))) return true;
    return false;
  });
  for (const list of byCell(close, CELL, true)) {
    const shape = shapes[list[0].kind];
    const at = new THREE.InstancedBufferAttribute(new Float32Array(list.length * 16), 16);
    const tint = new THREE.InstancedBufferAttribute(new Float32Array(list.length * 3), 3);
    list.forEach((t, i) => {
      placed(t, t.size, t.tall).toArray(at.array, i * 16);
      t.tint.toArray(tint.array, i * 3);
    });
    const all = new THREE.Group();
    models.add(all);
    const make = (geo: THREE.BufferGeometry, mat: THREE.Material, coloured: boolean, ...layers: number[]) => {
      const mesh = new THREE.InstancedMesh(geo, mat, 0);
      mesh.instanceMatrix = at;
      mesh.count = list.length;
      if (coloured) mesh.instanceColor = tint;
      mesh.computeBoundingSphere();
      mesh.layers.set(layers[0]);
      for (const l of layers) mesh.layers.enable(l);
      all.add(mesh);
      return mesh;
    };
    const farLeaves = make(shape.farLeaves, farCrown, true, 0, LAYER_LEAF_CASTER);
    const cell: Cell = {
      all,
      centre: farLeaves.boundingSphere!.center,
      radius: farLeaves.boundingSphere!.radius,
      near: [make(shape.wood, bark, false, LAYER_MAIN_ONLY, LAYER_NEAR_CASTER), make(shape.leaves, nearCrown, true, LAYER_MAIN_ONLY)],
      far: [make(shape.farWood, bark, false, LAYER_MAIN_ONLY), farLeaves],
      farLeaves,
    };
    cells.push(cell);
  }

  // Thousands of meshes that never move: keep three.js from working out their places every frame
  models.updateMatrixWorld(true);
  models.updateMatrixWorld = () => undefined;

  // ---------------- Cards ----------------

  const picture = photograph(renderer, shapes, leafAtlas);
  own.push(picture);
  const cardFrom = { value: new THREE.Vector2(FAR - 12, FAR + 12) };
  const cardMat = new THREE.ShaderMaterial({
    uniforms: { ...sunUniforms, uEye, uFrom: cardFrom, uKinds: { value: shapes.length }, uColor: { value: null }, uNormal: { value: null }, uShadows: { value: 1 } },
    vertexShader: CARD_VERT,
    fragmentShader: CARD_FRAG,
    side: THREE.DoubleSide,
  });
  [cardMat.uniforms.uColor.value, cardMat.uniforms.uNormal.value] = picture.textures;
  own.push(cardMat);
  const quad = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);
  own.push(quad);
  const cards = new THREE.Group();
  group.add(cards);
  for (const list of byCell(trees, CARD_CELL, false)) {
    const root = new Float32Array(list.length * 4);
    const look = new Float32Array(list.length * 4);
    const shapeOf = new Float32Array(list.length);
    const box = new THREE.Box3();
    list.forEach((t, i) => {
      const s = shapes[t.kind];
      root.set([t.x, t.y, t.z, s.high * t.tall], i * 4);
      look.set([t.tint.r, t.tint.g, t.tint.b, t.kind], i * 4);
      shapeOf[i] = (s.wide * 2 * t.size) / (s.high * t.tall);
      box.expandByPoint(V(t.x - 8, t.y, t.z - 8)).expandByPoint(V(t.x + 8, t.y + 28, t.z + 8));
    });
    const g = new THREE.InstancedBufferGeometry();
    g.index = quad.index;
    g.setAttribute('position', quad.getAttribute('position'));
    g.setAttribute('uv', quad.getAttribute('uv'));
    g.setAttribute('aRoot', new THREE.InstancedBufferAttribute(root, 4));
    g.setAttribute('aLook', new THREE.InstancedBufferAttribute(look, 4));
    g.setAttribute('aWide', new THREE.InstancedBufferAttribute(shapeOf, 1));
    g.instanceCount = list.length;
    g.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    const mesh = new THREE.Mesh(g, cardMat);
    mesh.matrixAutoUpdate = false;
    cards.add(mesh);
    own.push(g);
  }

  // ---------------- Undergrowth ----------------

  const undergrowth = new Undergrowth(low);
  group.add(undergrowth.group);
  own.push(undergrowth);
  own.push(...shapes.flatMap((s) => [s.wood, s.leaves, s.farWood, s.farLeaves]));

  const show = (o: THREE.Object3D, layer: number, on: boolean) => (on ? o.layers.enable(layer) : o.layers.disable(layer));
  return {
    group,
    models,
    trunks: close.filter((t) => (ground.road(t.x, t.z)?.d ?? 99) < 30).map((t) => ({ x: t.x, z: t.z })),
    update: (time, camera, fine) => {
      uTime.value = time;
      uEye.value.copy(camera.position);
      const [n, f] = fine ? [NEAR, FAR] : [16, 80];
      nearTo.value.set(n - 6, n + 6);
      farTo.value.set(f - 12, f + 12);
      cardFrom.value.copy(farTo.value);
      for (const c of cells) {
        const away = c.centre.distanceTo(camera.position) - c.radius;
        const past = c.centre.distanceTo(camera.position) + c.radius;
        c.all.visible = away < f + 12;
        if (!c.all.visible) continue;
        for (const o of c.near) o.visible = away < n + 6;
        c.far[0].visible = past > n - 6;
        // The light crowns also cast the shadows beside the car, so they are only hidden from the camera
        show(c.farLeaves, 0, past > n - 6);
      }
      undergrowth.update(time, camera.position, fine);
    },
    dispose: () => own.forEach((d) => d.dispose()),
  };
}
