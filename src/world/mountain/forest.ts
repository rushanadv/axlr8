import * as THREE from 'three';
import { DAYLIGHT_GLSL, LAYER_BAKE_LEAF, LAYER_LEAF_CASTER, LAYER_NEAR_CASTER, SUN_DIR, sunUniforms } from '../atmosphere';
import { CardBuilder, LAYER_MAIN_ONLY, LAYER_SECONDARY_VIEWS, barkMaterial, limb, mergeWood, shadeTree } from '../vegetation';
import { Crowd, type CrowdPart, type Stand, View, makeStand } from '../crowd';
import { DISSOLVE_GLSL, FOLIAGE_GLSL, Undergrowth } from '../undergrowth';
import { makeRand } from '../rand';
import { TREE } from './scatter';

/**
 * Three versions of every tree: full crowns up close, light ones further out, and beyond that a picture of the
 * tree on a card. Each tree changes over by itself at its own distance, dissolving from one into the other.
 */
const NEAR = 48;
const FAR = 150;
const CELL = 48;
/** How many trees of one kind can be shown as models at once. */
const CROWD = 1024;
const CARD_CELL = 240;

export interface Forest {
  group: THREE.Group;
  /** The models, which the lake can do without: it mirrors the cards. */
  models: THREE.Object3D;
  /** Plants one square of the map in steps short enough to fit between two frames; the last one shows it. */
  plant: (id: number, trees: Float32Array, low: Float32Array) => Array<() => void>;
  clear: (id: number) => void;
  update: (time: number, camera: THREE.PerspectiveCamera, fine: boolean) => void;
  dispose: () => void;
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

export function buildForest(leafAtlas: THREE.Texture, renderer: THREE.WebGLRenderer): Forest {
  const group = new THREE.Group();
  group.name = 'forest';
  const models = new THREE.Group();
  models.name = 'trees';
  group.add(models);
  const own: Array<{ dispose: () => void }> = [];

  const shapes: Shape[] = [
    cedar(3, 21, 3.4, 3.6),
    cedar(17, 16, 1.2, 3.9),
    broadleaf(11, { fork: 3.7, reach: 5.6, top: 11.4, trunk: 0.30, limbs: 6, dome: 0.7, clusters: 16 }),
    broadleaf(87, { fork: 4.4, reach: 4.3, top: 13.2, trunk: 0.26, limbs: 5, dome: 1, clusters: 18 }),
    broadleaf(143, { fork: 2.3, reach: 4.2, top: 7.4, trunk: 0.18, limbs: 5, dome: 0.55, clusters: 12 }),
  ];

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

  const matrix = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const [place, turn] = [new THREE.Vector3(), new THREE.Vector3()];
  const up = V(0, 1, 0);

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
  const undergrowth = new Undergrowth();
  group.add(undergrowth.group);
  own.push(undergrowth);
  own.push(...shapes.flatMap((s) => [s.wood, s.leaves, s.farWood, s.farLeaves]));

  // Thousands of meshes that never move: keep three.js from working out their places every frame
  models.updateMatrixWorld = () => undefined;

  const wood = (geo: THREE.BufferGeometry, layer: number): CrowdPart => ({ geo, mat: bark, layer });
  const leaves = (geo: THREE.BufferGeometry, mat: THREE.Material, layer: number): CrowdPart => ({ geo, mat, layer, tinted: true });
  const crowds = shapes.map((s) => ({
    near: new Crowd(CROWD, [wood(s.wood, LAYER_MAIN_ONLY), leaves(s.leaves, nearCrown, LAYER_MAIN_ONLY)]),
    far: new Crowd(CROWD, [wood(s.farWood, LAYER_MAIN_ONLY), leaves(s.farLeaves, farCrown, LAYER_MAIN_ONLY)]),
    // Around the car whether in view or not: what throws shadows beside it, and what its paint mirrors
    shade: new Crowd(CROWD, [wood(s.farWood, LAYER_NEAR_CASTER), leaves(s.farLeaves, farCrown, LAYER_LEAF_CASTER)]),
    mirrored: new Crowd(CROWD, [leaves(s.farLeaves, farCrown, LAYER_SECONDARY_VIEWS)]),
  }));
  for (const c of crowds) {
    for (const crowd of Object.values(c)) {
      models.add(...crowd.meshes);
      own.push(crowd);
    }
  }
  const reach = shapes.map((s) => Math.hypot(s.high / 2, s.wide) + 2);
  const view = new View();
  const middle = new THREE.Vector3();
  const ahead = new THREE.Vector3();
  const across = new THREE.Vector3();
  const along = new THREE.Vector3();
  const shown: Array<{ stand: Stand; k: number; d: number }> = [];

  /** Decides for every tree around how it is shown. */
  const gather = (camera: THREE.PerspectiveCamera, n: number, f: number) => {
    view.aim(camera);
    across.crossVectors(up, SUN_DIR).normalize();
    along.crossVectors(SUN_DIR, across);
    // The middle of the sharp shadow map
    ahead.set(0, 0, -1).transformDirection(camera.matrixWorld).setY(0).normalize().multiplyScalar(33).add(camera.position);
    for (const c of crowds) for (const crowd of Object.values(c)) crowd.empty();
    shown.length = 0;
    const eye = camera.position;
    for (const plot of plots.values()) {
      for (const s of plot.stands) {
        if (s.centre.distanceTo(eye) - s.radius > f + 12) continue;
        for (let k = 0; k < s.kind.length; k++) {
          place.fromArray(s.at, k * 16 + 12);
          const d = place.distanceTo(eye);
          if (d > f + 12) continue;
          const kind = s.kind[k];
          const c = crowds[kind];
          const tall = Math.hypot(s.at[k * 16 + 4], s.at[k * 16 + 5], s.at[k * 16 + 6]);
          const round = reach[kind] * Math.max(1, tall);
          middle.copy(place);
          middle.y += (shapes[kind].high * tall) / 2;
          if (d > n - 6) c.mirrored.add(s, k);
          if (view.holds(middle, round)) shown.push({ stand: s, k, d });
          place.subVectors(middle, ahead);
          if (Math.max(Math.abs(place.dot(across)), Math.abs(place.dot(along))) < 58 + round) c.shade.add(s, k);
        }
      }
    }
    // Closest first, so that what stands behind them need not be painted
    shown.sort((a, b) => a.d - b.d);
    for (const { stand, k, d } of shown) {
      const c = crowds[stand.kind[k]];
      if (d < n + 6) c.near.add(stand, k);
      if (d > n - 6) c.far.add(stand, k);
    }
    for (const c of crowds) for (const crowd of Object.values(c)) crowd.show();
  };

  interface Plot {
    models: THREE.Group;
    cards: THREE.Group;
    stands: Stand[];
    own: Array<{ dispose: () => void }>;
  }
  const plots = new Map<number, Plot>();

  const plant = (id: number, trees: Float32Array, low: Float32Array): Array<() => void> => {
    const plot: Plot = { models: new THREE.Group(), cards: new THREE.Group(), stands: [], own: [] };
    plots.set(id, plot);
    const alive = () => plots.get(id) === plot;
    const group = (cell: number, perKind: boolean, closeOnly: boolean) => {
      const map = new Map<number, number[]>();
      for (let i = 0; i < trees.length; i += TREE) {
        if (closeOnly && !trees[i + 10]) continue;
        const key = ((perKind ? trees[i + 3] : 0) * 2048 + Math.floor(trees[i] / cell) + 1024) * 2048 + Math.floor(trees[i + 2] / cell) + 1024;
        (map.get(key) ?? map.set(key, []).get(key)!).push(i);
      }
      return [...map.values()];
    };
    const matrices = (list: number[]) => {
      const at = new THREE.InstancedBufferAttribute(new Float32Array(list.length * 16), 16);
      list.forEach((i, k) => {
        matrix.compose(place.set(trees[i], trees[i + 1], trees[i + 2]), quat.setFromAxisAngle(up, trees[i + 4]), turn.set(trees[i + 5], trees[i + 6], trees[i + 5])).toArray(at.array, k * 16);
      });
      return at;
    };
    models.add(plot.models);
    cards.add(plot.cards);
    const steps: Array<() => void> = [];
    // Cards first: they are what is seen when a square comes into range
    for (const list of group(CARD_CELL, false, false)) {
      steps.push(() => {
        const root = new Float32Array(list.length * 4);
        const look = new Float32Array(list.length * 4);
        const wide = new Float32Array(list.length);
        const box = new THREE.Box3();
        list.forEach((i, k) => {
          const s = shapes[trees[i + 3]];
          root.set([trees[i], trees[i + 1], trees[i + 2], s.high * trees[i + 6]], k * 4);
          look.set([trees[i + 7], trees[i + 8], trees[i + 9], trees[i + 3]], k * 4);
          wide[k] = (s.wide * 2 * trees[i + 5]) / (s.high * trees[i + 6]);
          box.expandByPoint(place.set(trees[i] - 8, trees[i + 1], trees[i + 2] - 8)).expandByPoint(place.set(trees[i] + 8, trees[i + 1] + 28, trees[i + 2] + 8));
        });
        const g = new THREE.InstancedBufferGeometry();
        g.index = quad.index;
        g.setAttribute('position', quad.getAttribute('position'));
        g.setAttribute('uv', quad.getAttribute('uv'));
        g.setAttribute('aRoot', new THREE.InstancedBufferAttribute(root, 4));
        g.setAttribute('aLook', new THREE.InstancedBufferAttribute(look, 4));
        g.setAttribute('aWide', new THREE.InstancedBufferAttribute(wide, 1));
        g.instanceCount = list.length;
        g.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
        const m = new THREE.Mesh(g, cardMat);
        m.matrixAutoUpdate = false;
        plot.cards.add(m);
        plot.own.push(g);
      });
    }
    // Light crowns that only the wide shadow map sees
    for (const list of group(1e6, true, false)) {
      steps.push(() => {
        const m = new THREE.InstancedMesh(shapes[trees[list[0] + 3]].farLeaves, farCrown, 0);
        m.instanceMatrix = matrices(list);
        m.count = list.length;
        m.computeBoundingSphere();
        m.layers.set(LAYER_BAKE_LEAF);
        plot.models.add(m);
        plot.own.push(m);
      });
    }
    steps.push(() => {
      for (const list of group(CELL, false, true)) {
        plot.stands.push(makeStand(Uint8Array.from(list, (i) => trees[i + 3]), matrices(list).array as Float32Array, Float32Array.from(list.flatMap((i) => [trees[i + 7], trees[i + 8], trees[i + 9]]))));
      }
    });
    steps.push(() => undergrowth.plant(id, low));
    return steps.map((s) => () => void (alive() && s()));
  };

  const clear = (id: number) => {
    const plot = plots.get(id);
    if (!plot) return;
    plots.delete(id);
    models.remove(plot.models);
    cards.remove(plot.cards);
    undergrowth.clear(id);
    for (const o of plot.own) o.dispose();
  };

  return {
    group,
    models,
    plant,
    clear,
    update: (time, camera, fine) => {
      uTime.value = time;
      uEye.value.copy(camera.position);
      const [n, f] = fine ? [NEAR, FAR] : [16, 80];
      nearTo.value.set(n - 6, n + 6);
      farTo.value.set(f - 12, f + 12);
      cardFrom.value.copy(farTo.value);
      gather(camera, n, f);
      undergrowth.update(time, camera, fine);
    },
    dispose: () => {
      for (const id of [...plots.keys()]) clear(id);
      own.forEach((d) => d.dispose());
    },
  };
}
