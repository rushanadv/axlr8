import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { LOT } from '../../game/lot';
import { DAYLIGHT_GLSL, LAYER_CITY_CASTER, LAYER_NEAR_CASTER, castsShadow, patchDaylight, sunUniforms } from '../atmosphere';
import type { PlanarReflection } from '../../fx/planarReflection';
import type { Ground } from './ground';
import { shelves } from './sights';

/** What a surface is made of; the shader treats each in its own way. */
const FLOOR = 0;
const CONCRETE = 1;
const TIMBER = 2;
const PAINT = 3;
const ASPHALT = 4;
const LAMP = 5;

const { from, to, near, far, divide, rampFrom, high, clear, sill, columns } = LOT;
const CEILING = high + clear;
/** Where the lamps hang. */
const ROWS = [31.4, 40.2] as const;
const RAMP_ROW = 21.6;
/** The slats stop here, and the rest of that side is open to Mt Fuji. */
const SLATS_TO = -6;

const VERT = /* glsl */ `
  attribute vec3 color;
  attribute vec2 aKind; // what it is made of, and 1 where it is outside the building
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vP;
  varying vec3 vN;
  varying vec3 vTint;
  varying vec2 vKind;
  void main() {
    vP = vec3(position.x, position.y, -position.z);
    vN = vec3(normal.x, normal.y, -normal.z);
    vTint = color;
    vKind = aKind;
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorldPos = w.xyz;
    vNormal = mat3(modelMatrix) * normal;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

const FRAG = /* glsl */ `
  ${DAYLIGHT_GLSL}
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vP; // u along the road, height, v away from it
  varying vec3 vN;
  varying vec3 vTint;
  varying vec2 vKind;
  const int CARS = ${LOT.bays.length};
  uniform vec4 uCars[CARS];    // u, v, height, and 1 while it is in here
  uniform vec2 uCarWays[CARS]; // where its nose points
  uniform vec3 uCarTints[CARS];
  uniform vec2 uAxis;    // the direction of u in the world
  uniform sampler2D uMirror; // the deck seen from below its floor
  uniform mat4 uMirrorAt;
  uniform float uMirrorOn;
  uniform float uCutBelow;   // while that picture is taken: nothing under the floor

  const float FROM = ${from.toFixed(1)};
  const float TO = ${to.toFixed(1)};
  const float NEAR = ${near.toFixed(1)};
  const float FAR = ${far.toFixed(1)};
  const float DECK = ${high.toFixed(1)};
  const float TOP = ${CEILING.toFixed(1)};
  const vec3 LAMPS = vec3(0.86, 0.95, 1.0);

  float line(float at, float w) {
    float a = fwidth(at) * 0.75;
    return 1.0 - smoothstep(w - a, w + a, abs(at));
  }

  // Lamps in rows along the ceiling: 2.6 m of light, 2.2 m of gap
  float lampAt(float u, float soft) {
    float k = abs(fract(u / 4.8) - 0.5) * 4.8;
    return 1.0 - smoothstep(1.3 - soft, 1.3 + soft, k);
  }

  vec3 lampRow(vec3 p, vec3 n, float v, float top) {
    vec2 d = vec2(v - p.z, top - p.y);
    float r = max(length(d), 0.16);
    float facing = max((d.x * n.z + d.y * n.y) / r + 0.12, 0.0);
    float soft = clamp(r * 0.9, 0.2, 2.4);
    return LAMPS * facing * (0.62 + 0.5 * (lampAt(p.x, soft) - 0.55)) / (0.35 + r);
  }

  // Daylight that finds its way in through the three open sides, and what the sunlit floor throws back up
  vec3 inside(vec3 p, vec3 n) {
    vec3 sky = vec3(0.52, 0.62, 0.76);
    float df = FAR - p.z;
    float de = TO - p.x;
    float dn = p.z - NEAR;
    float slats = mix(1.0, 0.45, smoothstep(2.0, -3.0, p.x - ${SLATS_TO.toFixed(1)}));
    float e = slats * (0.5 + 0.5 * n.z) / (1.0 + df * df * 0.05)
            + 0.8 * (0.5 + 0.5 * n.x) / (1.0 + de * de * 0.05)
            + 0.7 * (0.5 - 0.5 * n.z) / (1.0 + dn * dn * 0.06);
    e *= mix(1.0, 0.55, max(-n.y, 0.0)) * mix(0.75, 1.0, smoothstep(0.0, 1.6, p.y - DECK + 1.0));
    vec3 light = sky * (e * 0.66 + 0.06);
    float patchOf = exp(-pow((df - 4.0) / 3.6, 2.0)) * slats;
    light += vec3(1.0, 0.66, 0.38) * patchOf * (0.10 + 0.34 * max(-n.y, 0.0) + 0.10 * max(n.z, 0.0));
    light += lampRow(p, n, ${ROWS[0].toFixed(1)}, TOP - 0.3) + lampRow(p, n, ${ROWS[1].toFixed(1)}, TOP - 0.3) + lampRow(p, n, ${RAMP_ROW.toFixed(1)}, TOP - 0.3);
    return light;
  }

  // Share of a slab of the car that a ray runs into, softened with distance
  float boxHit(vec3 o, vec3 d, vec3 c, vec3 h, out float t) {
    vec3 inv = 1.0 / (d + step(abs(d), vec3(1e-4)) * 1e-4);
    vec3 a = (c - h - o) * inv;
    vec3 b = (c + h - o) * inv;
    vec3 lo = min(a, b);
    vec3 hi = max(a, b);
    t = max(max(lo.x, lo.y), lo.z);
    float end = min(min(hi.x, hi.y), hi.z);
    return end > 0.0 ? smoothstep(-0.05, 0.4, end - max(t, 0.0)) : 0.0;
  }

  // What the polished floor sees: lamps, beams, the bright open sides, and the car
  vec3 mirrored(vec3 p, vec3 r, vec3 worldR, float rough) {
    float tc = (TOP - p.y) / max(r.y, 0.001);
    float tu = ((r.x > 0.0 ? TO : FROM) - p.x) / (abs(r.x) < 1e-4 ? 1e-4 : r.x);
    float tv = ((r.z > 0.0 ? FAR : NEAR) - p.z) / (abs(r.z) < 1e-4 ? 1e-4 : r.z);
    float t = min(tc, min(tu, tv));
    vec3 q = p + r * t;
    float soft = 0.05 + rough * t * 0.55;
    vec3 c;
    if (t == tc) {
      float beam = smoothstep(0.5 + soft, 0.1, abs(fract((q.x + 31.6) / 8.66 + 0.5) - 0.5) * 8.66);
      c = vec3(0.085, 0.09, 0.095) * (1.0 - 0.45 * beam);
      float dv = min(abs(q.z - ${ROWS[0].toFixed(1)}), min(abs(q.z - ${ROWS[1].toFixed(1)}), abs(q.z - ${RAMP_ROW.toFixed(1)})));
      float w = 0.075;
      c += LAMPS * 7.0 * (w / (w + soft)) * smoothstep(w + soft, max(w - soft, 0.0), dv) * lampAt(q.x, 0.1 + soft);
    } else {
      float h = q.y - DECK;
      float open = smoothstep(${sill.toFixed(2)} - soft, ${sill.toFixed(2)} + soft, h) * smoothstep(TOP - DECK - 0.25 + soft, TOP - DECK - 0.25 - soft, h);
      if (t == tu && r.x < 0.0) open = 0.0;
      vec3 sky = min(skyRadiance(normalize(vec3(worldR.x, max(worldR.y, 0.02), worldR.z))), vec3(1.7));
      vec3 view = mix(vec3(0.20, 0.23, 0.13), sky, smoothstep(0.02, 0.12, r.y));
      float bars = 1.0;
      if (t == tv && r.z > 0.0 && q.x < ${SLATS_TO.toFixed(1)}) bars = 0.42;
      if (t == tv) bars *= smoothstep(0.24 - soft * 0.5, 0.34 + soft, abs(fract((q.x + 31.6) / 8.66 + 0.5) - 0.5) * 8.66);
      c = mix(vec3(0.075, 0.08, 0.085), view * bars, open);
    }
    for (int i = 0; i < CARS; i++) {
      if (uCars[i].w < 0.5) continue;
      vec2 way = uCarWays[i];
      vec2 side = vec2(-way.y, way.x);
      vec2 off = p.xz - uCars[i].xy;
      vec3 o = vec3(dot(off, side), p.y - uCars[i].z, dot(off, way));
      vec3 d = vec3(dot(r.xz, side), r.y, dot(r.xz, way));
      float t1; float t2;
      float body = boxHit(o, d, vec3(0.0, 0.46, 0.0), vec3(0.94, 0.30, 2.2), t1);
      float roof = boxHit(o, d, vec3(0.0, 0.88, -0.25), vec3(0.62, 0.24, 0.95), t2);
      c = mix(c, vec3(0.03) + c * 0.10, roof * 0.95);
      c = mix(c, uCarTints[i] * 0.34 + c * 0.07, body * 0.95);
    }
    return c;
  }

  // The mirror image, drawn out toward the eye and blurred by how rough the floor is
  vec3 mirrorImage(vec3 at, vec2 shake, float rough, float dist) {
    vec4 h = uMirrorAt * vec4(at, 1.0);
    vec2 uv = h.xy / h.w + shake;
    float turn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.283;
    vec2 size = vec2(0.010, 0.026) * rough * 2.6;
    vec3 sum = vec3(0.0);
    for (int i = 0; i < 16; i++) {
      float a = turn + float(i) * 2.39996;
      float r = sqrt((float(i) + 0.5) / 16.0);
      sum += min(texture2D(uMirror, uv + vec2(cos(a), sin(a)) * r * size).rgb, vec3(2.6));
    }
    return sum / 16.0;
  }

  void main() {
    if (vWorldPos.y < uCutBelow) discard;
    int kind = int(vKind.x + 0.5);
    vec3 n = normalize(vNormal);
    vec3 v = normalize(cameraPosition - vWorldPos);
    vec3 p = vP;
    vec3 col;
    if (kind == ${LAMP}) {
      col = vTint * 7.0;
    } else {
      vec2 at = abs(vN.y) > 0.6 ? p.xz : abs(vN.x) > 0.6 ? p.zy : p.xy;
      vec4 fine = texture2D(uNoise, at * 0.9);
      vec4 wide = texture2D(uNoise, at * 0.061);
      vec3 albedo = vTint;
      float rough = 0.75;
      float gloss = 0.0;
      if (kind == ${FLOOR}) {
        // Polished concrete with a worn lane, joints, and white bays along the open side
        albedo *= 0.80 + 0.36 * wide.b + 0.10 * (fine.g - 0.5);
        float lane = exp(-pow((p.z - 34.8) / 3.4, 2.0)) * step(${divide.toFixed(1)}, p.z);
        float tyres = smoothstep(0.55, 0.0, abs(abs(p.z - 34.6 - 1.4 * sin(p.x * 0.11)) - 0.82)) * lane;
        albedo *= 1.0 - 0.20 * tyres * (0.5 + wide.a);
        float joint = max(line(fract(p.x / 4.33 + 0.5) * 4.33 - 2.165, 0.007), line(fract(p.z / 4.4) * 4.4 - 2.2, 0.007));
        albedo *= 1.0 - 0.45 * joint;
        rough = 0.11 + 0.17 * smoothstep(0.40, 0.68, wide.b) + 0.09 * tyres;
        float mark = 0.0;
        if (p.z > 42.2 && p.z < 47.3 && p.x > -20.0) mark = line(fract((p.x - ${LOT.bays[0]}) / ${LOT.bayWide}) * ${LOT.bayWide} - ${LOT.bayWide / 2}, 0.055) * smoothstep(42.2, 42.22, p.z);
        mark = max(mark, line(p.z - 47.25, 0.055) * step(-20.0, p.x) * step(p.x, 19.2));
        // A green walkway from the lift
        float walk = step(p.z, 28.7) * step(26.5, p.z) * step(-9.5, p.x);
        albedo = mix(albedo, vec3(0.045, 0.16, 0.10) * (0.8 + 0.4 * wide.b), walk * 0.9);
        if (p.z > 26.3 && p.x > -9.5) mark = max(mark, max(line(p.z - 28.7, 0.05), line(p.z - 26.5, 0.05)));
        // Ribs across the ramp give grip
        if (p.z < ${divide.toFixed(1)} && p.x > ${rampFrom.toFixed(1)}) {
          albedo *= 0.86 + 0.14 * smoothstep(0.1, 0.3, abs(fract(p.x * 5.0) - 0.5) / max(1.0, fwidth(p.x * 5.0) * 2.0));
          rough = 0.55;
        }
        albedo = mix(albedo, vec3(0.62, 0.62, 0.58) * (0.78 + 0.3 * wide.b), mark * (0.72 + 0.3 * fine.g));
        gloss = 1.0;
      } else if (kind == ${CONCRETE}) {
        // Boards left their grain, tie holes sit in rows, and rain has run down from the edges
        albedo *= 0.78 + 0.34 * wide.b + 0.14 * (fine.g - 0.5);
        if (abs(vN.y) < 0.5) {
          albedo *= 1.0 - 0.22 * line(fract(at.y / 0.9) * 0.9 - 0.45, 0.008);
          vec2 hole = vec2(fract(at.x / 1.8) * 1.8 - 0.9, fract(at.y / 0.9 + 0.5) * 0.9 - 0.45);
          albedo *= 1.0 - 0.5 * (1.0 - smoothstep(0.018, 0.03, length(hole)));
          float run = texture2D(uNoise, vec2(at.x * 0.7, at.y * 0.03)).g;
          albedo *= 1.0 - 0.25 * vKind.y * smoothstep(0.5, 0.75, run);
        }
      } else if (kind == ${TIMBER}) {
        float grain = texture2D(uNoise, vec2((p.x + p.z) * 3.1, p.y * 0.16)).g;
        albedo *= 0.62 + 0.7 * grain;
        rough = 0.6;
      } else if (kind == ${ASPHALT}) {
        albedo *= 0.75 + 0.5 * wide.b + 0.5 * (fine.r - 0.5) * exp(-length(cameraPosition - vWorldPos) * 0.05);
        rough = 0.85;
      } else {
        albedo *= 0.92 + 0.16 * wide.b;
        rough = 0.45;
      }

      float vis = sunVisibility(vWorldPos, n);
      if (vKind.y > 0.5) {
        col = daylight(albedo, n, v, rough, 0.04, vis, 1.0);
      } else {
        vec3 light = inside(p, vN);
        float touch = 1.0;
        if (kind == ${FLOOR}) {
          // Darker along the walls and under the car
          float edge = min(min(p.x - FROM, TO - p.x), min(FAR - p.z, p.z - NEAR));
          touch = mix(0.55, 1.0, smoothstep(0.0, 1.1, edge));
          for (int i = 0; i < CARS; i++) {
            vec2 q = p.xz - uCars[i].xy;
            if (uCars[i].w < 0.5 || dot(q, q) > 12.0) continue;
            q = vec2(dot(q, vec2(-uCarWays[i].y, uCarWays[i].x)), dot(q, uCarWays[i]));
            vec2 e = abs(q) - vec2(0.72, 1.95);
            float d = length(max(e, 0.0)) + min(max(e.x, e.y), 0.0);
            touch *= mix(0.07, 1.0, smoothstep(-0.25, 0.75, d));
          }
        }
        col = albedo * light * touch + uSunColor * max(dot(n, uSunDir), 0.0) * vis * albedo * 0.3183;
        if (gloss > 0.0) {
          vec3 up = normalize(vN + vec3(wide.g - 0.5, 0.0, wide.b - 0.5) * 0.02);
          vec3 lv = vec3(dot(v.xz, uAxis), v.y, dot(v.xz, vec2(uAxis.y, -uAxis.x)));
          vec3 r = reflect(-lv, up);
          r.y = max(r.y, 0.012);
          vec3 wr = vec3(uAxis.x * r.x + uAxis.y * r.z, r.y, uAxis.y * r.x - uAxis.x * r.z);
          float f = 0.045 + 0.72 * pow(1.0 - clamp(dot(lv, up), 0.0, 1.0), 4.2);
          vec3 seen = uMirrorOn > 0.5 && p.y > DECK - 0.03 ? mirrorImage(vWorldPos, (fine.gb - 0.5) * 0.004, rough, length(cameraPosition - vWorldPos)) : mirrored(p, r, wr, rough);
          col += seen * f * (1.0 - rough * 0.8);
          vec3 h = normalize(uSunDir + v);
          col += uSunColor * vis * pow(max(dot(n, h), 0.0), 220.0) * 0.5;
        }
      }
    }
    gl_FragColor = vec4(aerial(col, vWorldPos), 1.0);
  }
`;

interface Piece {
  geo: THREE.BufferGeometry;
  color: number;
  kind: number;
  out?: boolean;
}

const CONCRETE_GREY = 0x9a9891;
const CEDAR = 0x8a5a34;
const DARK = 0x25282a;
const STEEL = 0x8b9093;

/** A box between two corners, given as u, height, v. */
const block = (u0: number, u1: number, h0: number, h1: number, v0: number, v1: number) => new THREE.BoxGeometry(u1 - u0, h1 - h0, v1 - v0).translate((u0 + u1) / 2, (h0 + h1) / 2, -(v0 + v1) / 2);

function print(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  [c.width, c.height] = [w, h];
  const g = c.getContext('2d')!;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  draw(g);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
const LATIN = 'Overpass, "Helvetica Neue", Arial, sans-serif';
const KANJI = '"Hiragino Sans", "Yu Gothic", "Noto Sans JP", sans-serif';

export interface ParkedCar {
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** Its paint, 0xrrggbb. */
  tint: number;
}

export interface CarPark {
  group: THREE.Group;
  /** Follows the car, for its mirror image on the floor and the barrier at the way out. */
  /** Takes the picture that the floor mirrors, when the eye is on the deck. Returns whether it did. */
  reflect: (mirror: PlanarReflection, scene: THREE.Scene, camera: THREE.PerspectiveCamera) => boolean;
  /** The first of the cars is the one that is driven: the barrier lifts for it. */
  update: (cars: readonly ParkedCar[], dt: number) => void;
  dispose: () => void;
}

export function buildCarPark(ground: Ground): CarPark {
  const { lot } = ground;
  const group = new THREE.Group();
  group.name = 'car park';
  group.matrixAutoUpdate = false;
  group.matrix.makeBasis(new THREE.Vector3(lot.fx, 0, lot.fz), new THREE.Vector3(0, 1, 0), new THREE.Vector3(-lot.fz, 0, lot.fx)).setPosition(lot.x, lot.y, lot.z);
  const own: Array<{ dispose: () => void }> = [];
  const keep = <T extends { dispose: () => void }>(x: T): T => (own.push(x), x);

  const pieces: Piece[] = [];
  const add = (geo: THREE.BufferGeometry, color: number, kind: number, out = false) => pieces.push({ geo, color, kind, out });

  // ---------------- Floors ----------------
  add(new THREE.PlaneGeometry(to - from, far - divide).rotateX(-Math.PI / 2).translate((from + to) / 2, high, -(divide + far) / 2), 0x8d8f8c, FLOOR);
  add(new THREE.PlaneGeometry(rampFrom - from, divide - near).rotateX(-Math.PI / 2).translate((from + rampFrom) / 2, high, -(near + divide) / 2), 0x8d8f8c, FLOOR);
  const ramp = new THREE.PlaneGeometry(to - rampFrom, divide - near, 48, 1).rotateX(-Math.PI / 2).translate((rampFrom + to) / 2, 0, -(near + divide) / 2);
  {
    const p = ramp.getAttribute('position');
    for (let i = 0; i < p.count; i++) p.setY(i, lot.rise(Math.min(to, p.getX(i)), near + 1));
    ramp.computeVertexNormals();
  }
  add(ramp, 0x83857f, FLOOR);

  // The way out, laid over the verge as far as the road
  {
    const pos: number[] = [];
    const line = lot.wayOut();
    const left = (u: number) => {
      for (let i = 1; i < line.length; i++) if (u <= line[i][0]) return line[i - 1][1] + ((line[i][1] - line[i - 1][1]) * (u - line[i - 1][0])) / (line[i][0] - line[i - 1][0]);
      return line[line.length - 1][1];
    };
    const point = (u: number, k: number) => {
      const edge = (() => {
        let v = 10.6;
        for (let i = 0; i < 6; i++) {
          const [x, z] = lot.at(u, v);
          const r = ground.road(x, z);
          if (r) v += r.half - 0.1 - r.d;
        }
        return v;
      })();
      const start = u < to + 0.6 ? near + 0.1 : edge;
      const v = start + (Math.max(left(u), start) + 0.3 - start) * k;
      const [x, z] = lot.at(u, v);
      return [u, lot.floor(Math.max(u, to + 0.01), v, ground.road(x, z)?.y ?? lot.y) - lot.y + 0.012, -v];
    };
    const [N, M] = [34, 6];
    for (let i = 0; i < N; i++) {
      const [u0, u1] = [to + (i * 35) / N, to + ((i + 1) * 35) / N];
      for (let k = 0; k < M; k++) {
        const [a, b, c, d] = [point(u0, k / M), point(u1, k / M), point(u1, (k + 1) / M), point(u0, (k + 1) / M)];
        pos.push(...a, ...b, ...c, ...a, ...c, ...d);
      }
    }
    const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    add(g, 0x55575a, ASPHALT, true);
  }

  // ---------------- Structure ----------------
  add(block(from - 1.1, to + 1.6, CEILING, CEILING + 0.34, near - 1.1, far + 0.5), 0xa7a59d, CONCRETE);
  add(block(from - 1.2, to + 1.7, CEILING + 0.1, CEILING + 0.62, near - 1.25, near - 1.1), DARK, PAINT, true);
  add(block(from - 1.2, to + 1.7, CEILING + 0.1, CEILING + 0.5, far + 0.5, far + 0.62), DARK, PAINT, true);
  add(block(to + 1.6, to + 1.75, CEILING + 0.1, CEILING + 0.62, near - 1.25, far + 0.62), DARK, PAINT, true);
  add(block(from - 1.25, from - 1.1, CEILING + 0.1, CEILING + 0.62, near - 1.25, far + 0.62), DARK, PAINT, true);
  for (const u of columns) {
    add(block(u - 0.16, u + 0.16, CEILING - 0.52, CEILING, near, far), 0xb3b1a9, CONCRETE);
    for (const v of [near + 0.45, far - 0.45]) {
      add(block(u - 0.28, u + 0.28, v < 20 ? -1.2 : high, CEILING - 0.5, v - 0.28, v + 0.28), CONCRETE_GREY, CONCRETE);
      // Yellow and black at bumper height
      const foot = lot.rise(u, v);
      for (let k = 0; k < 6; k++) add(block(u - 0.29, u + 0.29, foot + 0.12 + k * 0.16, foot + 0.28 + k * 0.16, v - 0.29, v + 0.29), k % 2 ? 0x1c1c1c : 0xe0a400, PAINT);
    }
  }
  // Sides: board-marked concrete up to the parapets
  add(block(from, to, -1.4, high + sill, far - 0.06, far + 0.16), CONCRETE_GREY, CONCRETE, true);
  add(block(from, to, high, high + sill, far - 0.12, far - 0.06), 0xb7b5ad, CONCRETE);
  add(block(to - 0.1, to + 0.14, -1.4, high + sill, divide, far), CONCRETE_GREY, CONCRETE, true);
  add(block(to - 0.16, to - 0.1, high, high + sill, divide, far), 0xb7b5ad, CONCRETE);
  add(block(from - 0.2, from, -1.4, CEILING, near, far), CONCRETE_GREY, CONCRETE, true);
  add(block(from, from + 0.06, high, CEILING, near, far), 0xb7b5ad, CONCRETE);
  for (let u = from; u < to - 0.01; u += 2) {
    const h = Math.max(lot.rise(u, near + 1), lot.rise(u + 2 - 0.01, near + 1)) + sill;
    add(block(u, u + 2, -1.4, h, near - 0.16, near + 0.02), CONCRETE_GREY, CONCRETE, true);
    add(block(u, u + 2, h - sill - 0.6, h, near + 0.02, near + 0.08), 0xb7b5ad, CONCRETE);
    if (u >= -10) {
      const low = lot.rise(u + 2, near + 1) - 0.4;
      add(block(u, u + 2, low, high + sill, divide - 0.12, divide + 0.12), 0xb7b5ad, CONCRETE);
    }
  }
  // Steel rails along the tops
  for (const v of [far - 0.02, divide]) add(new THREE.CylinderGeometry(0.03, 0.03, v === divide ? 29.5 : to - from, 8).rotateZ(Math.PI / 2).translate(v === divide ? 5.2 : (from + to) / 2, high + sill + 0.09, -v), STEEL, PAINT);

  // Cedar slats: the low sun comes through them in stripes
  for (let u = from + 0.5; u < SLATS_TO; u += 0.48) add(block(u, u + 0.1, high + sill, CEILING, far - 0.12, far + 0.1), CEDAR, TIMBER);
  for (let u = from - 0.6; u < to + 1.2; u += 0.42) add(block(u, u + 0.09, u < rampFrom + 2 ? 1.1 : CEILING - 2.5, CEILING + 0.05, near - 0.62, near - 0.38), CEDAR, TIMBER, true);
  for (const h of [1.6, CEILING - 2.2, CEILING - 0.4]) add(block(from - 0.6, h < 2 ? rampFrom + 2 : to + 1.2, h, h + 0.09, near - 0.4, near - 0.3), DARK, PAINT, true);
  for (let v = divide + 0.4; v < far; v += 0.42) add(block(to + 0.3, to + 0.52, -0.4, high + 0.2, v, v + 0.09), CEDAR, TIMBER, true);

  // ---------------- Along the ceiling ----------------
  for (const v of [...ROWS, RAMP_ROW]) {
    add(block(from + 0.6, to - 0.4, CEILING - 0.22, CEILING - 0.16, v - 0.11, v + 0.11), STEEL, PAINT);
    for (let u = Math.ceil(from / 4.8) * 4.8; u < to - 1; u += 4.8) {
      const mid = u + 2.4;
      if (mid + 1.3 > to - 0.4 || mid - 1.3 < from + 0.6) continue;
      add(block(mid - 1.3, mid + 1.3, CEILING - 0.27, CEILING - 0.21, v - 0.045, v + 0.045), 0xdbf0ff, LAMP);
    }
  }
  for (const [v, r, c] of [[29.2, 0.085, 0xb01712], [29.55, 0.05, 0xb9bcbd], [33.8, 0.11, 0xc4c7c6]] as const) {
    add(new THREE.CylinderGeometry(r, r, to - from - 0.6, 10).rotateZ(Math.PI / 2).translate((from + to) / 2, CEILING - 0.66, -v), c, PAINT);
    for (let u = from + 3; u < to; u += 4.33) add(block(u - 0.02, u + 0.02, CEILING - 0.66, CEILING, v - 0.02, v + 0.02), STEEL, PAINT);
  }
  // Wheel stops, one pair to a bay
  for (let k = -2; k < LOT.bays.length + 1; k++) {
    const u = LOT.bays[0] + k * LOT.bayWide;
    for (const s of [-0.55, 0.55]) {
      add(block(u + s - 0.28, u + s + 0.28, high, high + 0.11, 46.3, 46.46), 0xb9b7ae, CONCRETE);
      add(block(u + s - 0.29, u + s - 0.16, high, high + 0.114, 46.29, 46.47), 0xe0a400, PAINT);
    }
  }

  // ---------------- Lift lobby, charger, extinguishers ----------------
  add(block(from + 0.06, from + 0.5, high, CEILING - 0.5, 29.2, 37.6), 0x5c6163, PAINT);
  add(block(from + 0.5, from + 0.54, high + 0.05, high + 2.5, 30.2, 33.4), 0x7a5a38, LAMP);
  for (const v of [30.2, 31.8, 33.4]) add(block(from + 0.5, from + 0.58, high, high + 2.55, v - 0.04, v + 0.04), DARK, PAINT);
  for (const h of [0.05, 2.5]) add(block(from + 0.5, from + 0.58, high + h, high + h + 0.07, 30.2, 33.4), DARK, PAINT);
  add(block(from + 0.52, from + 0.7, high + 1.02, high + 1.08, 31.62, 31.66), STEEL, PAINT);
  add(block(from + 0.5, from + 0.56, high + 0.1, high + 2.3, 35.0, 36.9), 0xaab0b2, PAINT);
  add(block(from + 0.555, from + 0.57, high + 0.1, high + 2.3, 35.94, 35.96), DARK, PAINT);
  add(block(from + 0.5, from + 0.55, high + 1.1, high + 1.3, 34.5, 34.62), 0xff8a3a, LAMP);
  add(block(-5.1, -4.75, high, high + 1.65, far - 1.35, far - 1.0), 0xdde0e0, PAINT);
  add(block(-5.06, -4.79, high + 1.12, high + 1.5, far - 1.37, far - 1.34), 0x3fe08a, LAMP);
  for (const u of [-6, 11.3]) {
    add(block(u + 0.34, u + 0.62, high + 0.3, high + 1.05, divide + 0.13, divide + 0.32), 0xb3130e, PAINT);
    add(block(u + 0.4, u + 0.56, high + 1.16, high + 1.24, divide + 0.13, divide + 0.2), 0xff2a18, LAMP);
  }
  // A round mirror for whoever turns into the ramp
  add(new THREE.SphereGeometry(0.52, 20, 10, 0, Math.PI * 2, 0, 0.8).rotateX(-Math.PI / 2).rotateY(Math.PI / 4).translate(from + 0.5, high + 2.35, -(near + 0.5)), 0xaebcc6, PAINT);
  add(new THREE.TorusGeometry(0.4, 0.05, 8, 24).rotateY(Math.PI / 4 + Math.PI).translate(from + 0.6, high + 2.35, -(near + 0.6)), 0xe86a00, PAINT);

  // White rail along the way out
  {
    const line = lot.wayOut();
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1], line[i]];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
      for (const h of [0.42, 0.78]) add(new THREE.CylinderGeometry(0.045, 0.045, l + 0.05, 8).rotateZ(Math.PI / 2).rotateY(turn).translate((a[0] + b[0]) / 2, h, -(a[1] + b[1]) / 2 - 0.35), 0xe9e9e4, PAINT, true);
      for (let t = 0; t < l; t += 2) add(new THREE.CylinderGeometry(0.05, 0.05, 1.3, 8).translate(a[0] + ((b[0] - a[0]) * t) / l, 0.2, -(a[1] + ((b[1] - a[1]) * t) / l) - 0.35), 0xe9e9e4, PAINT, true);
    }
  }

  const uniforms = {
    ...sunUniforms,
    uCars: { value: LOT.bays.map(() => new THREE.Vector4()) },
    uCarWays: { value: LOT.bays.map(() => new THREE.Vector2(0, -1)) },
    uCarTints: { value: LOT.bays.map(() => new THREE.Color()) },
    uAxis: { value: new THREE.Vector2(lot.fx, lot.fz) },
    uMirror: { value: null as THREE.Texture | null },
    uMirrorAt: { value: new THREE.Matrix4() },
    uMirrorOn: { value: 0 },
    uCutBelow: { value: -1e6 },
  };
  const surface = keep(new THREE.ShaderMaterial({ name: 'CarPark', uniforms, vertexShader: VERT, fragmentShader: FRAG }));
  const shade = new THREE.Color();
  const finish = (list: Piece[]) => {
    const geo = mergeGeometries(list.map(({ geo: g, color, kind, out }) => {
      const flat = g.index ? g.toNonIndexed() : g;
      flat.deleteAttribute('uv');
      const n = flat.getAttribute('position').count;
      shade.set(color);
      flat.setAttribute('color', new THREE.Float32BufferAttribute(Float32Array.from({ length: n * 3 }, (_, i) => [shade.r, shade.g, shade.b][i % 3]), 3));
      flat.setAttribute('aKind', new THREE.Float32BufferAttribute(Float32Array.from({ length: n * 2 }, (_, i) => (i % 2 ? (out ? 1 : 0) : kind)), 2));
      return flat;
    }));
    for (const { geo: g } of list) g.dispose();
    return keep(geo);
  };
  const stand = (mesh: THREE.Mesh, casts = true) => {
    mesh.updateMatrix();
    mesh.matrixAutoUpdate = false;
    if (casts) castsShadow(mesh, LAYER_CITY_CASTER, LAYER_NEAR_CASTER);
    group.add(mesh);
    return mesh;
  };
  stand(new THREE.Mesh(finish(pieces), surface));

  // ---------------- Signs and paint on the floor ----------------
  const sign = (tex: THREE.Texture, w: number, h: number, glow: number, at: THREE.Matrix4, flat = false) => {
    const mat = keep(new THREE.MeshStandardMaterial({ map: keep(tex), roughness: 0.6, transparent: flat, depthWrite: !flat, polygonOffset: flat, polygonOffsetFactor: -2, polygonOffsetUnits: -2, emissive: glow ? 0xffffff : 0, emissiveMap: glow ? tex : null, emissiveIntensity: glow }));
    patchDaylight(mat);
    const mesh = new THREE.Mesh(keep(new THREE.PlaneGeometry(w, h)), mat);
    mesh.applyMatrix4(at);
    stand(mesh, false);
  };
  const m4 = () => new THREE.Matrix4();
  /** Flat on the floor, its top toward (du, dv). */
  const laid = (u: number, v: number, du: number, dv: number, lift = 0.012) => {
    const along = (lot.rise(u + 1, v) - lot.rise(u - 1, v)) / 2;
    return m4().makeTranslation(u, (u > to ? 0.02 : lot.rise(u, v)) + lift, -v).multiply(m4().makeRotationZ(Math.atan(along))).multiply(m4().makeRotationY(Math.atan2(-du, dv))).multiply(m4().makeRotationX(-Math.PI / 2));
  };
  const parking = print(512, 640, (g) => {
    g.fillStyle = '#f4f6f7';
    g.fillRect(0, 0, 512, 640);
    g.fillStyle = '#0b4fae';
    g.fillRect(14, 14, 484, 612);
    g.fillStyle = '#fff';
    g.font = `800 430px ${LATIN}`;
    g.fillText('P', 256, 270);
    g.font = `700 74px ${KANJI}`;
    g.fillText('河口湖駐車場', 256, 520, 440);
    g.font = `600 44px ${LATIN}`;
    g.fillText('Lakeside car park', 256, 585, 430);
  });
  sign(parking, 2.4, 3, 0.35, m4().makeTranslation(-13, CEILING - 1.2, -(near - 0.72)));
  sign(parking, 1.9, 2.37, 0.35, m4().makeTranslation(to + 1.78, 4.4, -(divide + 2)).multiply(m4().makeRotationY(Math.PI / 2)));
  const wayOut = print(1024, 220, (g) => {
    g.fillStyle = '#0a6b3d';
    g.fillRect(0, 0, 1024, 220);
    g.fillStyle = '#f3fff7';
    g.font = `800 120px ${KANJI}`;
    g.fillText('出口', 330, 112);
    g.font = `700 104px ${LATIN}`;
    g.fillText('Exit', 610, 118);
    g.translate(1024, 0);
    g.scale(-1, 1);
    g.beginPath();
    g.moveTo(60, 110);
    g.lineTo(140, 45);
    g.lineTo(140, 85);
    g.lineTo(225, 85);
    g.lineTo(225, 135);
    g.lineTo(140, 135);
    g.lineTo(140, 175);
    g.fill();
  });
  // Seen over the bonnet from the bays: go right, along the lane
  sign(wayOut, 3.2, 0.69, 1.4, m4().makeTranslation(6.5, CEILING - 1.7, -(divide + 0.2)).multiply(m4().makeRotationY(Math.PI)));
  const arrow = print(256, 640, (g) => {
    g.fillStyle = 'rgba(226,226,214,0.82)';
    g.beginPath();
    g.moveTo(128, 20);
    g.lineTo(226, 250);
    g.lineTo(156, 250);
    g.lineTo(156, 620);
    g.lineTo(100, 620);
    g.lineTo(100, 250);
    g.lineTo(30, 250);
    g.fill();
  });
  for (const [u, v, du, dv] of [[-1, 35, -1, 0], [-14, 34.4, -1, 0], [-24.5, 27.5, -0.1, -1], [-15, 21.4, 1, 0], [-1, 21.4, 1, 0], [13, 21.4, 1, 0], [27, 20, 1, -0.25]] as const) sign(arrow, 1.0, 2.6, 0, laid(u, v, du, dv), true);
  for (let k = -2; k < LOT.bays.length + 1; k++) {
    const u = LOT.bays[0] + k * LOT.bayWide;
    sign(print(192, 128, (g) => {
      g.fillStyle = 'rgba(226,226,214,0.8)';
      g.font = `800 112px ${LATIN}`;
      g.fillText(String(206 - k), 96, 70);
    }), 0.9, 0.6, 0, laid(u, 39.6, 0, 1), true);
  }
  sign(print(640, 512, (g) => {
    g.fillStyle = 'rgba(20,92,60,0.92)';
    g.font = `800 430px ${LATIN}`;
    g.fillText('2F', 320, 280);
  }), 3.6, 2.9, 0, m4().makeTranslation(from + 0.075, high + 1.7, -42.8).multiply(m4().makeRotationY(Math.PI / 2)), true);

  // Two vending machines by the lift
  [0xb01713, 0xdadddd].forEach((color, i) => {
    const v = 39.2 + i * 1.25;
    const body = finish([{ geo: block(from + 0.1, from + 0.86, high, high + 1.86, v - 0.54, v + 0.54), color, kind: PAINT }]);
    stand(new THREE.Mesh(body, surface));
    sign(shelves(), 0.96, 1.7, 1.3, m4().makeTranslation(from + 0.875, high + 0.97, -v).multiply(m4().makeRotationY(Math.PI / 2)));
  });

  // The barrier at the foot of the ramp, which lifts for the car
  const post = finish([
    { geo: block(18.7, 19.1, -0.2, 1.15, divide - 0.75, divide - 0.35), color: 0xe0a400, kind: PAINT },
    { geo: block(18.78, 19.02, 1.15, 1.32, divide - 0.67, divide - 0.43), color: 0xff7a2a, kind: LAMP },
  ]);
  stand(new THREE.Mesh(post, surface));
  const bars: Piece[] = [];
  for (let i = 0; i < 10; i++) bars.push({ geo: new THREE.BoxGeometry(0.06, 0.11, 0.8).translate(0, 0, 0.4 + i * 0.8), color: i % 2 ? 0xc81e12 : 0xf0eee6, kind: PAINT });
  const arm = new THREE.Mesh(finish(bars), surface);
  arm.position.set(18.9, 1.0, -(divide - 0.6));
  castsShadow(arm, LAYER_NEAR_CASTER);
  group.add(arm);
  let lifted = 0;

  group.updateMatrixWorld(true);
  const deckY = lot.y + high;
  return {
    group,
    reflect: (mirror, scene, camera) => {
      const { x, y, z } = camera.position;
      const here = mirror.enabled && y > deckY + 0.1 && y < lot.y + CEILING && lot.contains(x, z);
      uniforms.uMirrorOn.value = here ? 1 : 0;
      if (!here) {
        uniforms.uMirror.value = null; // the lake may be about to use it
        return false;
      }
      const water = mirror.planeY;
      mirror.planeY = deckY;
      uniforms.uCutBelow.value = deckY + 0.004;
      uniforms.uMirror.value = null; // cannot be read while it is being drawn
      mirror.render(scene, camera);
      uniforms.uMirror.value = mirror.texture;
      uniforms.uMirrorAt.value.copy(mirror.reflectionMatrix);
      uniforms.uCutBelow.value = -1e6;
      mirror.planeY = water;
      return true;
    },
    update: (cars, dt) => {
      uniforms.uCars.value.forEach((slot, i) => {
        const car = cars[i];
        if (!car || !lot.contains(car.x, car.z)) {
          slot.w = 0;
          return;
        }
        slot.set(lot.u(car.x, car.z), lot.v(car.x, car.z), car.y - lot.y, 1);
        const [wx, wz] = [-Math.sin(car.yaw), -Math.cos(car.yaw)];
        uniforms.uCarWays.value[i].set(wx * lot.fx + wz * lot.fz, wx * lot.fz - wz * lot.fx);
        uniforms.uCarTints.value[i].set(car.tint);
      });
      const { x: u, y: v, w: here } = uniforms.uCars.value[0];
      const want = here && v < divide && u > -4 ? 1 : 0;
      lifted += (want - lifted) * (1 - Math.exp(-dt * 3.4));
      arm.rotation.x = -lifted * 1.45;
    },
    dispose: () => own.forEach((d) => d.dispose()),
  };
}
