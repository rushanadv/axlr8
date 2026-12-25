/** The scale model on the landing page: plain WebGL2, so that the page does not load the game's engine. */

export interface ModelData {
  /** x, z, height and half width of the road every 8 m. Every length in the file is in half metres. */
  route: number[];
  buildings: Array<{ h: number; m?: number; r: number[][]; f: number[] }>;
  water: { points: number[]; faces: number[] };
  waterY: number;
  parks: { points: number[]; faces: number[] };
  roads: number[][];
  trees: number[];
  landmarks: Array<{ key: string; x: number; z: number; yaw: number; points?: Array<{ x: number; z: number; height?: number; yaw?: number }> }>;
  ground?: { x0: number; z0: number; cell: number; cols: number; rows: number; h: number[] };
}

export interface Place {
  x: number;
  y: number;
  z: number;
  /** Direction of travel. */
  tx: number;
  tz: number;
}

type Vec = [number, number, number];

const HAZE: Vec = [0.906, 0.929, 0.925];
const CARD: Vec = [0.93, 0.935, 0.915];
const GREEN: Vec = [0.35, 0.52, 0.31];
const FLOATS = 14;
/** What a vertex belongs to: decides how it is shaded and whether it can fold away. */
const PLAIN = 0;
const WALL = 1;
const ROUTE = 2;
const WATER = 3;
const CAR = 4;

const VERT = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec3 aColor;
layout(location=3) in vec4 aBody; // middle x and z, height of the foot, radius: or, on the lap, metres along and across
layout(location=4) in float aKind;
uniform mat4 uView, uLight;
uniform vec3 uCar, uEye;
uniform vec4 uTurn; // the car's sideways and forward axes
uniform float uRise;
out vec3 vWorld, vNormal, vColor;
out vec4 vShade;
out vec3 vBody;
flat out float vKind;
void main() {
  vec3 p = aPos;
  vec3 n = aNormal;
  float foot = p.y;
  if (aKind == 4.0) {
    p = uCar + vec3(uTurn.xy * aPos.x + uTurn.zw * aPos.z, aPos.y).xzy;
    n = vec3(uTurn.xy * aNormal.x + uTurn.zw * aNormal.z, aNormal.y).xzy;
    foot = uCar.y;
  } else if (aKind != 2.0 && aBody.w > 0.0) {
    foot = aBody.z;
    // Stands up as the car comes near, and lies down where it would hide the car
    float up = uRise * smoothstep(880.0, 560.0, distance(aBody.xy, uCar.xz) - aBody.w);
    vec2 line = uCar.xz - uEye.xz;
    float along = clamp(dot(aBody.xy - uEye.xz, line) / dot(line, line), 0.0, 1.0);
    float off = distance(aBody.xy, uEye.xz + line * along) - aBody.w * 0.8;
    up *= mix(1.0, 0.07, smoothstep(40.0, 10.0, off) * step(0.001, along));
    p.y = foot + (p.y - foot) * max(up, 0.004);
    if (aBody.w < 8.0) p.xz = mix(aBody.xy, p.xz, smoothstep(0.05, 0.4, up)); // a tree goes altogether
  }
  vWorld = p;
  vNormal = n;
  vColor = aColor;
  vKind = aKind;
  vBody = vec3(aBody.xy, p.y - foot);
  vShade = uLight * vec4(p + n * 0.9, 1.0);
  gl_Position = uView * vec4(p, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
precision highp sampler2DShadow;
in vec3 vWorld, vNormal, vColor;
in vec4 vShade;
in vec3 vBody;
flat in float vKind;
uniform sampler2DShadow uShadow;
uniform vec3 uSun, uEye, uCar, uHaze;
uniform float uTime, uDone, uTexel;
out vec4 color;
float line(float d, float w) { float a = fwidth(d); return 1.0 - smoothstep(w - a, w + a, abs(d)); }
void main() {
  vec3 n = normalize(vNormal);
  vec3 base = vColor * vColor;
  vec3 view = normalize(uEye - vWorld);
  if (vKind == 1.0 && abs(n.y) < 0.5) {
    // Storeys, scored into the card, and the dirt that gathers at the foot of a wall
    float f = vBody.z / 3.6;
    float fine = fwidth(f);
    base *= 1.0 - 0.20 * (1.0 - smoothstep(0.10, 0.10 + fine, abs(fract(f) - 0.5))) * (1.0 - smoothstep(0.25, 0.7, fine)) ;
    base *= mix(0.66, 1.0, smoothstep(0.0, 16.0, vBody.z));
  }
  if (vKind == 2.0) {
    float s = vBody.x, across = vBody.y;
    float edge = line(abs(across) - 0.90, 0.026);
    float dash = line(abs(across) - 0.30, 0.016) * step(0.5, fract(s / 24.0));
    float ahead = step(uDone, s);
    base = mix(vec3(0.026, 0.028, 0.030), vec3(0.0, 0.148, 0.050), 1.0 - ahead);
    base = mix(base, vec3(0.9), max(edge, dash));
    float start = step(s, 7.0) * step(0.5, fract((floor(s / 3.5) + floor((across + 1.0) * 5.0)) * 0.5));
    base = mix(base, vec3(0.9), start);
  }
  float lit = max(dot(n, uSun), 0.0);
  float shade = 0.0;
  vec3 q = vShade.xyz * 0.5 + 0.5;
  if (max(abs(q.x - 0.5), abs(q.y - 0.5)) < 0.495) {
    for (int i = 0; i < 9; i++) shade += texture(uShadow, vec3(q.xy + vec2(i % 3 - 1, i / 3 - 1) * uTexel * 1.25, q.z - 0.0012));
    shade /= 9.0;
  } else shade = 1.0;
  vec3 light = mix(vec3(0.26, 0.27, 0.28), vec3(0.40, 0.46, 0.52), n.y * 0.5 + 0.5) + vec3(0.80, 0.70, 0.56) * lit * shade;
  vec3 c = base * light;
  if (vKind == 3.0) {
    vec2 w = vWorld.xz * 0.055;
    n = normalize(vec3(sin(w.x * 1.7 + w.y + uTime * 0.9) + sin(w.y * 2.9 - uTime * 0.7), 26.0, cos(w.y * 2.1 - w.x + uTime * 0.8)));
    float glance = pow(1.0 - max(dot(n, view), 0.0), 3.0);
    c = mix(c, uHaze * uHaze, 0.12 + 0.6 * glance);
    c += vec3(1.0, 0.94, 0.8) * pow(max(dot(reflect(-uSun, n), view), 0.0), 90.0) * 0.5 * shade;
  }
  if (vKind == 4.0) c += pow(max(dot(reflect(-uSun, n), view), 0.0), 30.0) * 0.35 + base * 0.12;
  c = mix(c, uHaze * uHaze, smoothstep(380.0, 900.0, distance(vWorld.xz, uCar.xz)));
  color = vec4(sqrt(min(c, 1.0)), 1.0);
}`;

const DEPTH = `#version 300 es
precision mediump float;
void main() {}`;

function mul(a: Float32Array, b: Float32Array): Float32Array {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vec): Vec => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
function look(eye: Vec, at: Vec): Float32Array {
  const z = unit(sub(eye, at));
  const x = unit(cross([0, 1, 0], z));
  const y = cross(z, x);
  return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]);
}

/** Collects triangles. */
class Mesh {
  readonly v: number[] = [];
  body: [number, number, number, number] = [0, 0, 0, 0];
  kind = PLAIN;
  color: Vec = CARD;

  point(p: Vec, n: Vec): void {
    this.v.push(...p, ...n, ...this.color, ...this.body, this.kind);
  }
  tri(a: Vec, b: Vec, c: Vec, toward?: Vec): void {
    let n = unit(cross(sub(b, a), sub(c, a)));
    if (toward && dot(n, toward) < 0) n = [-n[0], -n[1], -n[2]];
    for (const p of [a, b, c]) this.point(p, n);
  }
  quad(a: Vec, b: Vec, c: Vec, d: Vec, toward?: Vec): void {
    this.tri(a, b, c, toward);
    this.tri(a, c, d, toward);
  }
  /** A box standing at (x, z), turned by `yaw`; `lean` shifts its top. */
  box(x: number, z: number, y0: number, y1: number, w: number, d: number, yaw: number, lean = 0): void {
    const [c, s] = [Math.cos(yaw), Math.sin(yaw)];
    const at = (u: number, v: number, y: number): Vec => [x + u * c + v * s, y, z - u * s + v * c];
    const [p, q] = [w / 2, d / 2];
    const ring = (y: number, o: number) => [at(-p, -q + o, y), at(p, -q + o, y), at(p, q + o, y), at(-p, q + o, y)];
    const [lo, hi] = [ring(y0, lean), ring(y1, 0)];
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      this.quad(lo[i], lo[j], hi[j], hi[i], [(lo[i][0] + lo[j][0]) / 2 - x, 0, (lo[i][2] + lo[j][2]) / 2 - z]);
    }
    this.quad(hi[0], hi[1], hi[2], hi[3], [0, 1, 0]);
  }
}

function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function build(d: ModelData): Float32Array {
  const m = new Mesh();
  const rand = random(5);
  const g = d.ground;
  const heightAt = (x: number, z: number): number => {
    if (!g) return 0;
    const u = Math.max(0, Math.min(g.cols - 1.001, (x - g.x0) / g.cell));
    const v = Math.max(0, Math.min(g.rows - 1.001, (z - g.z0) / g.cell));
    const [i, j] = [Math.floor(u), Math.floor(v)];
    const h = (p: number, q: number) => g.h[q * g.cols + p] / 2;
    return (h(i, j) * (1 - u + i) + h(i + 1, j) * (u - i)) * (1 - v + j) + (h(i, j + 1) * (1 - u + i) + h(i + 1, j + 1) * (u - i)) * (v - j);
  };

  // The board it all stands on, or the hills
  if (g) {
    const at = (i: number, j: number): Vec => [g.x0 + i * g.cell, g.h[j * g.cols + i] / 2, g.z0 + j * g.cell];
    const slope = (i: number, j: number): Vec => {
      const h = (p: number, q: number) => g.h[Math.max(0, Math.min(g.rows - 1, q)) * g.cols + Math.max(0, Math.min(g.cols - 1, p))] / 2;
      return unit([h(i - 1, j) - h(i + 1, j), g.cell * 2, h(i, j - 1) - h(i, j + 1)]);
    };
    for (let j = 0; j + 1 < g.rows; j++) {
      for (let i = 0; i + 1 < g.cols; i++) {
        for (const [p, q] of [[i, j], [i, j + 1], [i + 1, j + 1], [i, j], [i + 1, j + 1], [i + 1, j]]) {
          const n = slope(p, q);
          const t = Math.min(1, (1 - n[1]) * 5);
          m.color = [0.64 - 0.16 * t, 0.70 - 0.13 * t, 0.56 - 0.16 * t];
          m.point(at(p, q), n);
        }
      }
    }
  } else {
    m.color = [0.83, 0.845, 0.815];
    m.quad([-3000, 0, -3000], [-3000, 0, 3000], [3000, 0, 3000], [3000, 0, -3000], [0, 1, 0]);
  }

  const flat = (a: { points: number[]; faces: number[] }, y: number) => {
    for (const f of a.faces) m.point([a.points[f * 2] / 2, y, a.points[f * 2 + 1] / 2], [0, 1, 0]);
  };
  m.color = [0.60, 0.70, 0.51];
  flat(d.parks, 0.25);
  m.kind = WATER;
  m.color = [0.30, 0.50, 0.56];
  flat(d.water, g ? d.waterY / 2 + 0.8 : 0.5);
  m.kind = PLAIN;

  // Side streets
  m.color = g ? [0.60, 0.61, 0.59] : [0.70, 0.715, 0.70];
  for (const r of d.roads) {
    const w = r[0] / 4;
    for (let i = 1; i + 3 < r.length; i += 2) {
      const [ax, az, bx, bz] = [r[i] / 2, r[i + 1] / 2, r[i + 2] / 2, r[i + 3] / 2];
      const l = Math.hypot(bx - ax, bz - az);
      if (l < 0.1) continue;
      const [nx, nz] = [(-(bz - az) / l) * w, ((bx - ax) / l) * w];
      const steps = g ? Math.ceil(l / 8) : 1;
      for (let k = 0; k < steps; k++) {
        const p = (t: number, side: number): Vec => {
          const [x, z] = [ax + (bx - ax) * t + nx * side, az + (bz - az) * t + nz * side];
          return [x, heightAt(x, z) + (g ? 1 : 0.75), z];
        };
        m.quad(p(k / steps, -1), p(k / steps, 1), p((k + 1) / steps, 1), p((k + 1) / steps, -1), [0, 1, 0]);
      }
    }
  }

  // The lap
  const n = d.route.length / 4;
  const R = (i: number) => {
    const k = ((i % n) + n) % n;
    return { x: d.route[k * 4] / 2, z: d.route[k * 4 + 1] / 2, y: d.route[k * 4 + 2] / 2 + 1.1, w: d.route[k * 4 + 3] / 2 };
  };
  const rim = (i: number) => {
    const [a, b, c] = [R(i - 1), R(i), R(i + 1)];
    const l = Math.hypot(c.x - a.x, c.z - a.z) || 1;
    const [nx, nz] = [(-(c.z - a.z) / l) * b.w, ((c.x - a.x) / l) * b.w];
    return { l: [b.x - nx, b.y, b.z - nz] as Vec, r: [b.x + nx, b.y, b.z + nz] as Vec };
  };
  for (let i = 0; i < n; i++) {
    const [a, b] = [rim(i), rim(i + 1)];
    m.kind = ROUTE;
    const put = (p: Vec, s: number, side: number) => {
      m.body = [s, side, 0, 0];
      m.point(p, [0, 1, 0]);
    };
    const [s, e] = [i * 8, i * 8 + 8];
    put(a.l, s, -1);
    put(a.r, s, 1);
    put(b.r, e, 1);
    put(a.l, s, -1);
    put(b.r, e, 1);
    put(b.l, e, -1);
    m.kind = PLAIN;
    m.body = [0, 0, 0, 0];
    m.color = [0.78, 0.79, 0.77];
    const drop = g ? 9 : 1.2;
    for (const side of ['l', 'r'] as const) {
      const [p, q] = [a[side], b[side]];
      m.quad(p, q, [q[0], q[1] - drop, q[2]], [p[0], p[1] - drop, p[2]], sub(p, side === 'l' ? a.r : a.l));
    }
  }

  // Buildings
  m.kind = WALL;
  for (const b of d.buildings) {
    const o = b.r[0];
    let [cx, cz] = [0, 0];
    for (let i = 0; i < o.length; i += 2) [cx, cz] = [cx + o[i] / o.length, cz + o[i + 1] / o.length];
    let far = 0;
    for (let i = 0; i < o.length; i += 2) far = Math.max(far, Math.hypot(o[i] / 2 - cx, o[i + 1] / 2 - cz));
    const y = heightAt(cx, cz);
    m.body = [cx, cz, y, far];
    const tone = 0.95 + rand() * 0.07;
    m.color = [CARD[0] * tone, CARD[1] * tone, CARD[2] * (tone - 0.01)];
    const top = y + b.h / 2;
    const low = b.m ? y + b.m / 2 : g ? y - 5 : 0;
    let turn = 0;
    for (let i = 0; i < o.length; i += 2) turn += o[i] * o[(i + 3) % o.length] - o[(i + 2) % o.length] * o[i + 1];
    b.r.forEach((ring, hole) => {
      for (let i = 0; i < ring.length; i += 2) {
        const [ax, az, bx, bz] = [ring[i] / 2, ring[i + 1] / 2, ring[(i + 2) % ring.length] / 2, ring[(i + 3) % ring.length] / 2];
        const out = hole ? undefined : ([(bz - az) * Math.sign(turn), 0, -(bx - ax) * Math.sign(turn)] as Vec);
        m.quad([ax, low, az], [bx, low, bz], [bx, top, bz], [ax, top, az], out);
      }
    });
    const all = b.r.flat();
    for (const f of b.f) m.point([all[f * 2] / 2, top, all[f * 2 + 1] / 2], [0, 1, 0]);
  }

  for (const l of d.landmarks) landmark(m, l);

  // Trees: rounded in the city, cedars on the hills
  m.kind = PLAIN;
  const tree = (x: number, z: number, h: number, w: number, sides: number, belly: number) => {
    const y = heightAt(x, z);
    m.body = [x, z, y, w];
    const t = 0.82 + rand() * 0.3;
    m.color = [GREEN[0] * t, GREEN[1] * t, GREEN[2] * t];
    const spin = rand() * 6;
    const ring = Array.from({ length: sides }, (_, i): Vec => {
      const a = spin + (i / sides) * Math.PI * 2;
      return [Math.cos(a), 0, Math.sin(a)];
    });
    const rows: Array<[number, number, number]> = belly
      ? [[h * 0.22, w * 0.35, -0.5], [h * 0.52, w, 0.1], [h * 0.84, w * 0.62, 0.8], [h, 0, 1]]
      : [[0, w, 0.25], [h, 0, 0.6]];
    for (let r = 0; r + 1 < rows.length; r++) {
      for (let i = 0; i < sides; i++) {
        const [a, b] = [ring[i], ring[(i + 1) % sides]];
        const at = (v: Vec, k: number) => m.point([x + v[0] * rows[k][1], y + rows[k][0], z + v[2] * rows[k][1]], unit([v[0], rows[k][2] * 1.4, v[2]]));
        at(a, r);
        at(b, r);
        at(b, r + 1);
        if (rows[r + 1][1] === 0) continue;
        at(a, r);
        at(b, r + 1);
        at(a, r + 1);
      }
    }
  };
  for (let i = 0; i < d.trees.length; i += 2) tree(d.trees[i] / 2, d.trees[i + 1] / 2, 9 + rand() * 5, 4.2 + rand() * 1.8, 7, 1);
  if (g) {
    const homes = d.buildings.map((b) => {
      const [xs, zs] = [b.r[0].filter((_, i) => i % 2 === 0), b.r[0].filter((_, i) => i % 2 === 1)];
      return [Math.min(...xs) / 2 - 4, Math.max(...xs) / 2 + 4, Math.min(...zs) / 2 - 4, Math.max(...zs) / 2 + 4];
    });
    for (let k = 0; k < 6500; k++) {
      const p = R(Math.floor(rand() * n));
      const a = rand() * 6.283;
      const r = 18 + 330 * rand() ** 1.5;
      const [x, z] = [p.x + Math.cos(a) * r, p.z + Math.sin(a) * r];
      const y = heightAt(x, z);
      if (y < d.waterY / 2 + 2.5 || homes.some((h) => x > h[0] && x < h[1] && z > h[2] && z < h[3])) continue;
      let clear = true;
      for (let i = 0; clear && i < n; i++) clear = Math.hypot(d.route[i * 4] / 2 - x, d.route[i * 4 + 1] / 2 - z) > d.route[i * 4 + 3] / 2 + 6;
      if (clear) tree(x, z, 12 + rand() * 11, 3.4 + rand() * 1.8, 5, 0);
    }
  }

  car(m);
  return new Float32Array(m.v);
}

/** The buildings OpenStreetMap outlines cannot describe. */
function landmark(m: Mesh, l: ModelData['landmarks'][number]): void {
  m.kind = PLAIN;
  m.color = [0.97, 0.975, 0.96];
  const shell = (x: number, z: number, r: number, h: number, long: number, yaw: number) => {
    m.body = [x, z, 0, r * long];
    const [N, K] = [14, 5];
    const at = (i: number, k: number): Vec => {
      const a = (i / N) * Math.PI * 2;
      const b = (k / K) * Math.PI * 0.5;
      const [u, v] = [Math.cos(a) * Math.cos(b) * r * long, Math.sin(a) * Math.cos(b) * r];
      return [x + u * Math.cos(yaw) + v * Math.sin(yaw), Math.sin(b) * h, z - u * Math.sin(yaw) + v * Math.cos(yaw)];
    };
    for (let k = 0; k < K; k++) for (let i = 0; i < N; i++) m.quad(at(i, k), at(i + 1, k), at(i + 1, k + 1), at(i, k + 1), sub(at(i, k), [x, -4, z]));
  };
  if (l.key === 'mbs' && l.points) {
    m.kind = WALL;
    for (const p of l.points) {
      m.body = [p.x, p.z, 0, 40];
      m.box(p.x, p.z, 0, 194, 64, 15, p.yaw ?? 0, 13);
      m.box(p.x, p.z, 0, 194, 64, 15, p.yaw ?? 0, -13);
    }
    m.kind = PLAIN;
    const [a, , c] = l.points;
    for (let i = 0; i < 14; i++) {
      const t = -0.16 + (i / 13) * 1.38;
      const bow = 4 * (t - 0.5) ** 2 * -16;
      const mid = l.points[1];
      const [x, z] = [a.x + (c.x - a.x) * t, a.z + (c.z - a.z) * t];
      const pull = Math.max(0, 1 + bow / 16);
      const [ox, oz] = [(mid.x - (a.x + c.x) / 2) * pull, (mid.z - (a.z + c.z) / 2) * pull];
      m.body = [mid.x, mid.z, 0, 130];
      m.box(x + ox, z + oz, 194, 202, 30, i < 1 || i > 12 ? 20 : 36, Math.atan2(-(c.z - a.z), c.x - a.x));
    }
  } else if (l.key === 'flyer') {
    m.body = [l.x, l.z, 0, 75];
    const [N, r] = [48, 75];
    const [c, s] = [Math.cos(l.yaw), Math.sin(l.yaw)];
    const at = (a: number, q: number, w: number): Vec => [l.x + Math.cos(a) * q * c + w * s, 88 + Math.sin(a) * q, l.z - Math.cos(a) * q * s + w * c];
    for (let i = 0; i < N; i++) {
      const [a, b] = [(i / N) * 6.2832, ((i + 1) / N) * 6.2832];
      for (const w of [-3, 3]) m.quad(at(a, r - 3, w), at(b, r - 3, w), at(b, r + 3, w), at(a, r + 3, w), [s * w, 0, c * w]);
      m.quad(at(a, r + 3, -3), at(b, r + 3, -3), at(b, r + 3, 3), at(a, r + 3, 3), sub(at(a, r, 0), at(0, 0, 0)));
      if (i % 4 === 0) m.quad(at(a, 0, -0.7), at(a, r, -0.7), at(a, r, 0.7), at(a, 0, 0.7));
      if (i % 2 === 0) for (const u of [-1.6, 1.6]) m.quad(at(a, r + 4, u - 1.6), at(a, r + 8, u - 1.6), at(a, r + 8, u + 1.6), at(a, r + 4, u + 1.6));
    }
    for (const w of [-22, 22]) m.box(l.x + s * w, l.z + c * w, 0, 88, 5, 4, l.yaw);
  } else if (l.key === 'artscience') {
    m.body = [l.x, l.z, 0, 40];
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * 6.2832;
      const h = 34 + 20 * Math.sin(a * 0.5) ** 2;
      const at = (q: number, y: number, w: number): Vec => [l.x + Math.cos(a) * q - Math.sin(a) * w, y, l.z + Math.sin(a) * q + Math.cos(a) * w];
      const [p, q, u, v] = [at(9, 7, -4), at(9, 7, 4), at(38, h, 6), at(38, h, -6)];
      m.quad(p, q, u, v, [0, 1, 0]);
      m.quad(at(15, 4, -4), at(15, 4, 4), u, v, [0, -1, 0]);
    }
  } else if (l.key === 'esplanade' && l.points) {
    for (const p of l.points) shell(p.x, p.z, 34, 34, 1.35, l.yaw);
  } else if (l.key === 'supertrees' && l.points) {
    m.color = [0.55, 0.42, 0.50];
    for (const p of l.points) {
      m.body = [p.x, p.z, 0, 12];
      const h = p.height ?? 40;
      m.box(p.x, p.z, 0, h * 0.8, 4, 4, 0);
      for (let i = 0; i < 9; i++) {
        const [a, b] = [(i / 9) * 6.2832, ((i + 1) / 9) * 6.2832];
        m.tri([p.x, h * 0.68, p.z], [p.x + Math.cos(a) * 14, h, p.z + Math.sin(a) * 14], [p.x + Math.cos(b) * 14, h, p.z + Math.sin(b) * 14], [0, 1, 0]);
      }
    }
  }
}

/** A coupe in a dozen cuts, three times life size so that it can be seen. Its nose points down +z here. */
function car(m: Mesh): void {
  m.kind = CAR;
  m.body = [0, 0, 0, 0];
  const S = 3.1;
  // Height of the shoulder and half width along the body, tail to nose
  const cuts: Array<[number, number, number]> = [[-2.2, 0.62, 0.84], [-2.05, 0.98, 0.95], [-1.1, 0.96, 1.0], [0.6, 0.84, 0.95], [1.6, 0.76, 0.95], [2.1, 0.56, 0.84], [2.24, 0.42, 0.70]];
  const strip = (list: typeof cuts, floor: number, inset: number) => {
    for (let i = 0; i + 1 < list.length; i++) {
      const [a, b] = [list[i], list[i + 1]];
      const p = (c: (typeof cuts)[number], side: number, top: boolean): Vec => [side * c[2] * (top ? inset : 1) * S, (top ? c[1] : floor) * S, c[0] * S];
      for (const s of [-1, 1]) m.quad(p(a, s, false), p(b, s, false), p(b, s, true), p(a, s, true), [s, 0.2, 0]);
      m.quad(p(a, -1, true), p(b, -1, true), p(b, 1, true), p(a, 1, true), [0, 1, 0]);
    }
    for (const [c, way] of [[list[0], -1], [list[list.length - 1], 1]] as const) {
      const [w, z] = [c[2] * S, c[0] * S];
      m.quad([-w, floor * S, z], [w, floor * S, z], [w * inset, c[1] * S, z], [-w * inset, c[1] * S, z], [0, 0, way]);
    }
  };
  m.color = [-1, -1, -1]; // the paint, filled in when the car is chosen
  strip(cuts, 0.2, 0.9);
  m.color = [0.13, 0.15, 0.17];
  strip([[-1.55, 0.97, 0.80], [-0.75, 1.28, 0.74], [0.0, 1.30, 0.72], [0.95, 0.84, 0.82]], 0.8, 0.86);
  m.color = [-1, -1, -1];
  m.quad([-0.6 * S, 1.31 * S, -0.75 * S], [0.6 * S, 1.31 * S, -0.75 * S], [0.58 * S, 1.33 * S, 0], [-0.58 * S, 1.33 * S, 0], [0, 1, 0]);
  m.color = [0.98, 0.98, 0.94];
  for (const s of [-1, 1]) m.quad([s * 0.45 * S, 0.66 * S, 2.0 * S], [s * 0.8 * S, 0.66 * S, 1.95 * S], [s * 0.8 * S, 0.80 * S, 1.6 * S], [s * 0.5 * S, 0.80 * S, 1.7 * S], [0, 1, 0]);
  m.color = [0.95, 0.12, 0.08];
  m.quad([-0.75 * S, 0.70 * S, -2.23 * S], [0.75 * S, 0.70 * S, -2.23 * S], [0.75 * S, 0.80 * S, -2.17 * S], [-0.75 * S, 0.80 * S, -2.17 * S], [0, 0, -1]);
  m.color = [0.1, 0.1, 0.11];
  for (const s of [-1, 1]) for (const z of [-1.3, 1.35]) m.box(s * 0.86 * S, z * S, 0, 0.66 * S, 0.26 * S, 0.68 * S, 0);
}

const PAINT: Record<string, Vec> = { gt: [0.86, 0.12, 0.09], wedge: [0.17, 0.18, 0.20] };

export class Model {
  private readonly gl: WebGL2RenderingContext;
  private readonly draw: WebGLProgram;
  private readonly cast: WebGLProgram;
  private readonly at = new Map<string, WebGLUniformLocation | null>();
  private readonly shadow: WebGLTexture;
  private readonly target: WebGLFramebuffer;
  private readonly size: number;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private count = 0;
  private vertices: Float32Array | null = null;
  private paintSpots: number[] = [];
  private paint = 'gt';

  /** Throws where WebGL2 is missing; the page then keeps its photograph. */
  constructor(private readonly canvas: HTMLCanvasElement, phone: boolean) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    this.size = phone ? 1024 : 2048;
    this.draw = this.program(FRAG);
    this.cast = this.program(DEPTH);
    this.shadow = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.shadow);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, this.size, this.size, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    for (const [k, v] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE],
      [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL],
    ]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    this.target = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadow, 0);
    gl.drawBuffers([gl.NONE]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.enable(gl.DEPTH_TEST);
  }

  private program(frag: string): WebGLProgram {
    const { gl } = this;
    const p = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, frag]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'program');
    return p;
  }

  load(data: ModelData): void {
    const { gl } = this;
    if (this.vbo) gl.deleteBuffer(this.vbo);
    if (this.vao) gl.deleteVertexArray(this.vao);
    this.vertices = build(data);
    this.paintSpots = [];
    for (let i = 6; i < this.vertices.length; i += FLOATS) if (this.vertices[i] < 0) this.paintSpots.push(i);
    this.count = this.vertices.length / FLOATS;
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    this.vbo = gl.createBuffer();
    this.setPaint(this.paint);
    let at = 0;
    [3, 3, 3, 4, 1].forEach((n, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, n, gl.FLOAT, false, FLOATS * 4, at * 4);
      at += n;
    });
  }

  setPaint(car: string): void {
    this.paint = car;
    if (!this.vertices) return;
    for (const i of this.paintSpots) this.vertices.set(PAINT[car] ?? PAINT.gt, i);
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.vertices, gl.STATIC_DRAW);
  }

  private set(p: WebGLProgram, name: string, v: Float32Array | number[] | number): void {
    const { gl } = this;
    const key = (p === this.draw ? 'd' : 'c') + name;
    if (!this.at.has(key)) this.at.set(key, gl.getUniformLocation(p, name));
    const at = this.at.get(key)!;
    if (!at) return;
    if (typeof v === 'number') gl.uniform1f(at, v);
    else if (v.length === 16) gl.uniformMatrix4fv(at, false, v);
    else if (v.length === 4) gl.uniform4fv(at, v);
    else gl.uniform3fv(at, v);
  }

  /**
   * One picture. `yaw` is where the camera looks along, in the same terms as the car's direction;
   * `rise` folds the whole model flat at 0; `shift` moves the car off the middle, in screen halves.
   */
  render(car: Place, camera: { tx: number; tz: number; y: number }, done: number, time: number, rise: number, shift: [number, number]): void {
    const { gl, canvas } = this;
    if (!this.count) return;
    const scale = Math.min(devicePixelRatio, 1.75);
    const [w, h] = [Math.round(canvas.clientWidth * scale), Math.round(canvas.clientHeight * scale)];
    if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
    const aspect = w / h;
    const back = aspect < 1 ? 330 : 285;
    const eye: Vec = [car.x - camera.tx * back, camera.y + back * 0.50, car.z - camera.tz * back];
    const f = 1 / Math.tan((aspect < 1 ? 36 : 31) * (Math.PI / 360));
    const [near, far] = [40, 2200];
    const lens = new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, -shift[0], -shift[1], (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0]);
    const view = mul(lens, look(eye, [car.x + camera.tx * 34, camera.y, car.z + camera.tz * 34]));

    const sun = unit([-0.62, 0.70, 0.36]);
    const reach = 430;
    // Moved in whole texels, or the shadows would shimmer
    const side = unit(cross([0, 1, 0], sun));
    const up = cross(sun, side);
    const texel = (reach * 2) / this.size;
    const middle: Vec = [car.x + camera.tx * 170, camera.y, car.z + camera.tz * 170];
    const [a, b, c] = [Math.round(dot(middle, side) / texel) * texel, Math.round(dot(middle, up) / texel) * texel, dot(middle, sun)];
    const light = new Float32Array([
      side[0] / reach, up[0] / reach, -sun[0] / 700, 0,
      side[1] / reach, up[1] / reach, -sun[1] / 700, 0,
      side[2] / reach, up[2] / reach, -sun[2] / 700, 0,
      -a / reach, -b / reach, c / 700, 1,
    ]);

    gl.bindVertexArray(this.vao);
    gl.bindTexture(gl.TEXTURE_2D, this.shadow);
    for (const p of [this.cast, this.draw]) {
      const casting = p === this.cast;
      gl.useProgram(p);
      gl.bindFramebuffer(gl.FRAMEBUFFER, casting ? this.target : null);
      gl.viewport(0, 0, casting ? this.size : w, casting ? this.size : h);
      this.set(p, 'uView', casting ? light : view);
      this.set(p, 'uLight', light);
      this.set(p, 'uCar', [car.x, car.y, car.z]);
      this.set(p, 'uTurn', [-car.tz, car.tx, car.tx, car.tz]);
      this.set(p, 'uEye', eye);
      this.set(p, 'uRise', rise);
      this.set(p, 'uSun', sun);
      this.set(p, 'uHaze', HAZE);
      this.set(p, 'uTime', time);
      this.set(p, 'uDone', done);
      this.set(p, 'uTexel', 1 / this.size);
      gl.clearColor(...HAZE, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, this.count);
    }
  }
}
