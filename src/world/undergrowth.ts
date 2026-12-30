import * as THREE from 'three';
import { DAYLIGHT_GLSL, sunUniforms } from './atmosphere';
import { Crowd, type Stand, View, makeStand } from './crowd';
import { makeRand } from './rand';
import { LAYER_MAIN_ONLY } from './vegetation';

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

export const DISSOLVE_GLSL = /* glsl */ `
  float grain(vec2 p) {
    return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
  }
`;

/** Shared by crowns, cards and undergrowth, so a tree keeps its colour as it changes over. */
export const FOLIAGE_GLSL = /* glsl */ `
  vec3 foliage(vec3 albedo, vec3 n, vec3 pos, float vis, float shade) {
    vec3 v = normalize(cameraPosition - pos);
    float wrap = clamp(dot(n, uSunDir) * 0.62 + 0.38, 0.0, 1.0);
    float through = pow(max(dot(-v, uSunDir), 0.0), 3.0);
    vec3 col = albedo * uSunColor * vis * (wrap * 0.34 + vec3(0.95, 0.98, 0.42) * (0.05 + through * 0.30)) * shade;
    col += albedo * skyIrradiance(n) * shade * (0.5 + 0.5 * shade) * 1.15;
    return aerial(col, pos);
  }
`;

/** A clump of pampas grass: arching blades and pale plumes. */
function pampas(seed: number, share = 1): THREE.BufferGeometry {
  const r = makeRand(seed);
  const pos: number[] = [];
  const nor: number[] = [];
  const col: number[] = [];
  const blade = (a: number, len: number, lean: number, w: number, c0: number[], c1: number[], tipWide = 0.1) => {
    const out = V(Math.cos(a), 0, Math.sin(a));
    const side = V(-out.z, 0, out.x);
    const at = (t: number) => out.clone().multiplyScalar(0.10 + lean * t * t * len).add(V(0, len * t * (1 - 0.32 * lean * t), 0));
    const steps = 3;
    for (let k = 0; k < steps; k++) {
      const [t0, t1] = [k / steps, (k + 1) / steps];
      const [p, q] = [at(t0), at(t1)];
      const w0 = w * (1 - t0 * (1 - tipWide));
      const w1 = w * (1 - t1 * (1 - tipWide));
      const c = [p.clone().addScaledVector(side, -w0), p.clone().addScaledVector(side, w0), q.clone().addScaledVector(side, w1), q.clone().addScaledVector(side, -w1)];
      for (const i of [0, 1, 2, 0, 2, 3]) {
        pos.push(c[i].x, c[i].y, c[i].z);
        const n = out.clone().multiplyScalar(0.5).add(V(0, 0.85, 0)).normalize();
        nor.push(n.x, n.y, n.z);
        const t = i < 2 ? t0 : t1;
        col.push(...c0.map((v, j) => v + (c1[j] - v) * t));
      }
    }
  };
  for (let i = 0; i < 26 * share; i++) blade(r() * 6.28, 0.9 + r() * 0.7, 0.45 + r() * 0.5, 0.022 / share, [0.055, 0.075, 0.025], [0.20, 0.19, 0.075]);
  for (let i = 0; i < 8 * share; i++) {
    const a = r() * 6.28;
    const len = 1.6 + r() * 0.5;
    const lean = 0.16 + r() * 0.14;
    blade(a, len, lean, 0.009, [0.12, 0.12, 0.05], [0.30, 0.26, 0.15], 1);
    // The plume on top nods over
    const top = V(Math.cos(a), 0, Math.sin(a)).multiplyScalar(0.1 + lean * len).add(V(0, len * (1 - 0.32 * lean), 0));
    for (let k = 0; k < 2; k++) {
      const turn = a + k * 1.57 + r() * 0.4;
      const side = V(-Math.sin(turn), 0, Math.cos(turn)).multiplyScalar(0.032 / share);
      const tip = top.clone().add(V(Math.cos(a) * 0.24, 0.27, Math.sin(a) * 0.24));
      const mid = top.clone().lerp(tip, 0.45);
      for (const p of [top, mid.clone().add(side), tip, top, tip, mid.clone().sub(side)]) {
        pos.push(p.x, p.y, p.z);
        nor.push(Math.cos(a) * 0.4, 0.9, Math.sin(a) * 0.4);
        col.push(0.40, 0.33, 0.22);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}

/** Low growth: a mound of dwarf bamboo or fern fronds. */
function bush(seed: number, fronds: number, len: number, w: number, dark: number[], light: number[], share = 1): THREE.BufferGeometry {
  const r = makeRand(seed);
  const pos: number[] = [];
  const nor: number[] = [];
  const col: number[] = [];
  for (let i = 0; i < fronds * share; i++) {
    const a = i * 2.39996 + r() * 0.5;
    const base = V((r() - 0.5) * 0.9, r() * 0.35, (r() - 0.5) * 0.9);
    const out = V(Math.cos(a), 0, Math.sin(a));
    const side = V(-out.z, 0, out.x);
    const l = len * (0.6 + r() * 0.6);
    const rise = 0.35 + r() * 0.75;
    const at = (t: number) => base.clone().addScaledVector(out, l * t).add(V(0, l * (rise * t - 0.75 * t * t) + 0.08, 0));
    const wide = (t: number) => (w / share) * Math.sin(Math.PI * (0.12 + 0.88 * t)) * (0.8 + r() * 0.3);
    let [p, wp] = [at(0), wide(0)];
    for (let k = 1; k <= 3; k++) {
      const q = at(k / 3);
      const wq = k === 3 ? 0.004 : wide(k / 3);
      const c = [p.clone().addScaledVector(side, -wp), p.clone().addScaledVector(side, wp), q.clone().addScaledVector(side, wq), q.clone().addScaledVector(side, -wq)];
      const tone = r() * 0.3;
      for (const m of [0, 1, 2, 0, 2, 3]) {
        pos.push(c[m].x, c[m].y, c[m].z);
        const n = out.clone().multiplyScalar(0.45).add(V(0, 0.9, 0)).normalize();
        nor.push(n.x, n.y, n.z);
        const t = Math.min(1, ((m < 2 ? k - 1 : k) / 3) * 0.7 + tone);
        col.push(...dark.map((v, j) => v + (light[j] - v) * t));
      }
      [p, wp] = [q, wq];
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}

const LOW_VERT = /* glsl */ `
  attribute vec3 color;
  uniform float uTime;
  uniform vec3 uEye;
  uniform vec2 uFrom; // comes in over these metres
  uniform vec2 uTo;   // and goes out over these
  varying vec3 vPos;
  varying vec3 vNorm;
  varying vec3 vCol;
  varying float vLow;
  varying float vShow;
  void main() {
    vec3 root = instanceMatrix[3].xyz;
    float d = distance(uEye, root);
    vShow = d < uFrom.y ? (d - uFrom.x) / (uFrom.y - uFrom.x) : 2.0 - (d - uTo.x) / (uTo.y - uTo.x);
    vec4 wp = instanceMatrix * vec4(position, 1.0);
    float bend = min(position.y * position.y, 4.0) * 0.05;
    wp.x += (sin(uTime * 1.9 + root.x * 0.35 + root.z * 0.1) + 0.4 * sin(uTime * 4.3 + root.z)) * bend;
    wp.z += cos(uTime * 1.6 + root.z * 0.3) * bend * 0.7;
    vPos = wp.xyz;
    vNorm = normalize(mat3(instanceMatrix) * normal);
    float own = fract(sin(dot(root.xz, vec2(12.98, 78.23))) * 43758.5);
    // Petals keep their colour; leaves vary from plant to plant
    vCol = color * mix(vec3(0.75, 0.85, 0.8), vec3(1.25, 1.12, 0.9), own);
    vLow = smoothstep(-0.05, 0.6, position.y);
    gl_Position = vShow <= 0.0 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * viewMatrix * wp;
  }
`;

const LOW_FRAG = /* glsl */ `
  ${DAYLIGHT_GLSL}
  ${DISSOLVE_GLSL}
  ${FOLIAGE_GLSL}
  varying vec3 vPos;
  varying vec3 vNorm;
  varying vec3 vCol;
  varying float vLow;
  varying float vShow;
  void main() {
    if (vShow < 1.0 ? vShow < grain(gl_FragCoord.xy) : vShow < 2.0 && 2.0 - vShow > grain(gl_FragCoord.xy + 0.5)) discard;
    float vis = sunVisibility(vPos + vec3(0.0, 0.15, 0.0), uSunDir);
    gl_FragColor = vec4(foliage(vCol, normalize(vNorm), vPos, vis, 0.35 + 0.65 * vLow), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** A tuft of verge grass, wide and low, with a few seed heads. With `petals` it is a patch of wild flowers. */
function tuft(seed: number, petals?: number[][], share = 1): THREE.BufferGeometry {
  const r = makeRand(seed);
  const pos: number[] = [];
  const nor: number[] = [];
  const col: number[] = [];
  const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, lean: THREE.Vector3, low: number[], high: number[]) => {
    [a, b, c].forEach((p, i) => {
      pos.push(p.x, p.y, p.z);
      nor.push(lean.x * 0.4, 0.9, lean.z * 0.4);
      col.push(...(i === 2 ? high : low));
    });
  };
  for (let i = 0; i < 34 * share; i++) {
    const a = r() * 6.28;
    const out = V(Math.cos(a), 0, Math.sin(a));
    const side = V(-out.z, 0, out.x);
    const root = V((r() - 0.5) * 1.5, 0, (r() - 0.5) * 1.5);
    const high = 0.2 + r() * r() * 0.42;
    const w = (0.011 + r() * 0.011) / share;
    const mid = root.clone().addScaledVector(out, high * 0.16).add(V(0, high * 0.62, 0));
    const tip = root.clone().addScaledVector(out, high * (0.4 + r() * 0.4)).add(V(0, high, 0));
    const dry = r();
    const [c0, c1, c2] = [[0.035, 0.058, 0.016], [0.085 + dry * 0.05, 0.135, 0.032], [0.17 + dry * 0.13, 0.215, 0.062]];
    tri(root.clone().addScaledVector(side, -w), root.clone().addScaledVector(side, w), mid, out, c0, c1);
    tri(mid.clone().addScaledVector(side, -w * 0.8), mid.clone().addScaledVector(side, w * 0.8), tip, out, c1, c2);
  }
  if (petals) {
    for (let i = 0; i < 11 * share; i++) {
      const at = V((r() - 0.5) * 1.5, 0.26 + r() * 0.24, (r() - 0.5) * 1.5);
      const c = petals[Math.floor(r() * petals.length)];
      const size = (0.032 + r() * 0.022) / Math.sqrt(share);
      const turn = r() * 6.28;
      for (let k = 0; k < 3; k++) {
        const [a, b] = [turn + k * 2.09, turn + k * 2.09 + 1.5];
        tri(at, at.clone().add(V(Math.cos(b) * size, 0.014, Math.sin(b) * size)), at.clone().add(V(Math.cos(a) * size, 0.014, Math.sin(a) * size)), V(0, 0, 0), c, c);
      }
      tri(at.clone().add(V(-0.004, -at.y, 0)), at.clone().add(V(0.004, -at.y, 0)), at, V(0, 0, 0), [0.05, 0.08, 0.02], [0.1, 0.15, 0.04]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}

/** A shrub or sapling as tall as a person: many small leaves over a dark middle. */
function thicket(seed: number, share = 1): THREE.BufferGeometry {
  const r = makeRand(seed);
  const pos: number[] = [];
  const nor: number[] = [];
  const col: number[] = [];
  for (let i = 0; i < 130 * share; i++) {
    const a = r() * 6.28;
    const h = Math.pow(r(), 0.8);
    const wide = 0.95 * Math.sin(Math.PI * (0.16 + 0.80 * h));
    const far = wide * Math.sqrt(0.25 + 0.75 * r());
    const c = V(Math.cos(a) * far, 0.1 + h * 2.1, Math.sin(a) * far);
    const out = V(Math.cos(a) * 0.8, h * 1.3 - 0.1, Math.sin(a) * 0.8).normalize();
    const u = V(r() - 0.5, r() - 0.5, r() - 0.5).normalize().multiplyScalar((0.13 + r() * 0.09) / Math.sqrt(share));
    const w = out.clone().add(V(r() - 0.5, r() - 0.2, r() - 0.5)).cross(u).normalize().multiplyScalar((0.055 + r() * 0.03) / Math.sqrt(share));
    const light = Math.min(1, (far / Math.max(wide, 0.2)) * 0.55 + h * 0.45) * (0.65 + r() * 0.45);
    const tone = [0.018 + 0.115 * light, 0.032 + 0.150 * light, 0.012 + 0.030 * light];
    const [p0, p1, p2, p3] = [c.clone().sub(u), c.clone().add(w), c.clone().add(u), c.clone().sub(w)];
    for (const p of [p0, p1, p2, p0, p2, p3]) {
      pos.push(p.x, p.y, p.z);
      nor.push(out.x, out.y, out.z);
      col.push(...tone);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}

/** Every kind of plant, with all its leaves or, for further away, a share of them that are wider to make up for it. */
const plants = (share: number) => [
  pampas(5, share),
  bush(8, 26, 0.95, 0.055, [0.030, 0.055, 0.018], [0.145, 0.185, 0.060], share),
  bush(21, 18, 1.1, 0.12, [0.032, 0.060, 0.016], [0.150, 0.170, 0.050], share),
  tuft(31, undefined, share),
  tuft(47, [[0.62, 0.60, 0.55], [0.62, 0.42, 0.05], [0.42, 0.24, 0.55]], share),
  bush(63, 15, 1.5, 0.17, [0.018, 0.048, 0.014], [0.085, 0.180, 0.045], share),
  thicket(71, share),
];

/** Side of a patch that is passed over as a whole (m), and how far away a plant loses most of its leaves. */
const PATCH = 40;
const THIN = [24, 34];

/** Everything that grows below the trees, which fades out with distance. */
export class Undergrowth {
  readonly group = new THREE.Group();
  private readonly stands = new Map<number, Stand[]>();
  private readonly uTime = { value: 0 };
  private readonly uEye = { value: new THREE.Vector3() };
  private readonly thin = { value: new THREE.Vector2(THIN[0], THIN[1]) };
  private readonly end = { value: new THREE.Vector2() };
  private readonly mats = [this.material({ value: new THREE.Vector2(-2, -1) }, this.thin), this.material(this.thin, this.end)];
  private readonly shapes = [plants(1), plants(0.4)];
  private readonly crowds = this.shapes.map((list, i) => list.map((geo) => new Crowd(i ? 4096 : 1024, [{ geo, mat: this.mats[i], layer: LAYER_MAIN_ONLY }])));
  private readonly view = new View();

  constructor() {
    this.group.name = 'undergrowth';
    for (const c of this.crowds.flat()) this.group.add(...c.meshes);
    // Nothing here ever moves: three.js need not work out its place every frame
    this.group.updateMatrixWorld = () => undefined;
  }

  private material(from: { value: THREE.Vector2 }, to: { value: THREE.Vector2 }): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: { ...sunUniforms, uTime: this.uTime, uEye: this.uEye, uFrom: from, uTo: to },
      vertexShader: LOW_VERT,
      fragmentShader: LOW_FRAG,
      side: THREE.DoubleSide,
    });
  }

  /** Plants one square of the map. Six numbers each: x, y, z, kind, size, turn. */
  plant(id: number, list: Float32Array): void {
    const patches = new Map<string, number[]>();
    for (let i = 0; i < list.length; i += 6) {
      const key = `${Math.floor(list[i] / PATCH)},${Math.floor(list[i + 2] / PATCH)}`;
      (patches.get(key) ?? patches.set(key, []).get(key)!).push(i);
    }
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const [p, s, up] = [V(0, 0, 0), V(1, 1, 1), V(0, 1, 0)];
    this.stands.set(
      id,
      [...patches.values()].map((patch) => {
        const at = new Float32Array(patch.length * 16);
        patch.forEach((i, k) => m.compose(p.set(list[i], list[i + 1], list[i + 2]), q.setFromAxisAngle(up, list[i + 5]), s.setScalar(list[i + 4])).toArray(at, k * 16));
        return makeStand(Uint8Array.from(patch, (i) => list[i + 3]), at);
      }),
    );
  }

  clear(id: number): void {
    this.stands.delete(id);
  }

  update(time: number, camera: THREE.Camera, fine: boolean): void {
    const eye = camera.position;
    const reach = fine ? 100 : 48;
    this.uTime.value = time;
    this.uEye.value.copy(eye);
    this.end.value.set(reach * 0.75, reach);
    this.view.aim(camera);
    const [close, far] = this.crowds;
    for (const c of this.crowds) for (const crowd of c) crowd.empty();
    const p = V(0, 0, 0);
    // Closest first, so that what stands behind them need not be painted
    const near: Array<{ s: Stand; d: number }> = [];
    for (const list of this.stands.values()) {
      for (const s of list) {
        const d = s.centre.distanceTo(eye);
        if (d - s.radius < reach && this.view.holds(s.centre, s.radius + 3)) near.push({ s, d });
      }
    }
    near.sort((a, b) => a.d - b.d);
    for (const { s } of near) {
      for (let k = 0; k < s.kind.length; k++) {
        const d = p.fromArray(s.at, k * 16 + 12).distanceTo(eye);
        if (d > reach || !this.view.holds(p, 3)) continue;
        if (d < THIN[1]) close[s.kind[k]].add(s, k);
        if (d > THIN[0]) far[s.kind[k]].add(s, k);
      }
    }
    for (const c of this.crowds) for (const crowd of c) crowd.show();
  }

  dispose(): void {
    this.stands.clear();
    for (const c of this.crowds.flat()) c.dispose();
    for (const s of this.shapes.flat()) s.dispose();
    for (const m of this.mats) m.dispose();
  }
}
