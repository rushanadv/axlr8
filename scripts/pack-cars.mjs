/**
 * Packs the three cars that come from other artists' models (see the credits in the README) for the game.
 *
 *   node scripts/pack-cars.mjs kestrel concept-004.glb
 *   node scripts/pack-cars.mjs vandal v12-goblin.glb
 *   node scripts/pack-cars.mjs razor selva.glb
 */
import * as THREE from 'three';
import { keepVisible, readModel, simplify, writeCar } from './car-file.mjs';

const [, , id, from, to = `public/cars/${id}.glb`] = process.argv;

// Colours are linear; the last number is how metallic the part is
const RUBBER = [0.012, 0.012, 0.013, 0];
const BLACK = [0.008, 0.008, 0.009, 0.25];
const TRIM = [0.016, 0.016, 0.018, 0.08];
const DARK_METAL = [0.05, 0.052, 0.056, 0.8];
const BRIGHT = [0.62, 0.62, 0.64, 1];
const DISC = [0.3, 0.3, 0.31, 0.9];
const PAINT = [1, 1, 1, 1];
const WHITE_LAMP = [1, 1, 1, 1];
const RED_LAMP = [1, 0.02, 0.03, 0];

/** Loose triangles in the game's space: metres, on the ground, pointing towards -z. */
function loose(piece, { scale = 1, x = 0, y = 0, turn = false }, colour) {
  const n = piece.index.length;
  const out = { pos: new Float32Array(n * 3), nor: new Float32Array(n * 3), col: new Float32Array(n * 4) };
  const s = turn ? -1 : 1;
  piece.index.forEach((k, i) => {
    out.pos.set([s * (piece.pos[k * 3] - x) * scale, (piece.pos[k * 3 + 1] - y) * scale, s * piece.pos[k * 3 + 2] * scale], i * 3);
    out.nor.set([s * piece.nor[k * 3], piece.nor[k * 3 + 1], s * piece.nor[k * 3 + 2]], i * 3);
    out.col.set(colour, i * 4);
  });
  return out;
}

function box(part) {
  const b = new THREE.Box3();
  const v = new THREE.Vector3();
  for (let k = 0; k < part.pos.length; k += 3) b.expandByPoint(v.fromArray(part.pos, k));
  return b;
}

/** Only the triangles for which `test` holds, given their middle. */
function filter(part, test) {
  const keep = [];
  for (let k = 0; k < part.pos.length; k += 9) {
    const at = [0, 1, 2].map((c) => (part.pos[k + c] + part.pos[k + 3 + c] + part.pos[k + 6 + c]) / 3);
    if (test(...at)) keep.push(k / 9);
  }
  const pick = (a, w) => Float32Array.from(keep.flatMap((t) => Array.from(a.subarray(t * 3 * w, (t + 1) * 3 * w))));
  return { ...part, pos: pick(part.pos, 3), nor: pick(part.nor, 3), col: pick(part.col, 4) };
}

function move(part, dx, dy, dz, scale = 1) {
  for (let k = 0; k < part.pos.length; k += 3) {
    part.pos[k] = part.pos[k] * scale + dx;
    part.pos[k + 1] = part.pos[k + 1] * scale + dy;
    part.pos[k + 2] = part.pos[k + 2] * scale + dz;
  }
  return part;
}

// ---- Kestrel: a clean, finished model. Mostly a matter of leaving out what is under the skin -------
function kestrel({ pieces }) {
  const COLOURS = {
    metal_1: DARK_METAL, metal: DARK_METAL, 'metal_1.001': BRIGHT, 'metal_1.002': BRIGHT, 'metal_dark.001': DARK_METAL,
    'chrome.002': BRIGHT, Material: [0.4, 0.42, 0.45, 1],
    rims: [0.018, 0.018, 0.02, 0.85], chrome: BRIGHT, rubber_tires: RUBBER, tire_protector: RUBBER, brakeCalipers: [0.55, 0.012, 0.012, 0.3],
    plastic_shiny: BLACK, plastic_smooth: BLACK, plastic_2: BLACK, 'light001.001': [0.02, 0.05, 0.06, 0],
    floormat: [0.02, 0.02, 0.021, 0], 'Material.031': [0.03, 0.028, 0.027, 0], 'Material.032': [0.05, 0.012, 0.01, 0],
  };
  const DROP = new Set(['Material.008', 'bolt_metal', 'bolt_metal_threads', 'blocker.001']);
  const STRUTS = new Set(['metal', 'metal_1', 'metal_1.001', 'plastic_smooth.001', 'chrome']); // for its doors and flaps
  const LAMPS = { 'Material.006': WHITE_LAMP, taillight_chrome: RED_LAMP };
  const place = { turn: true };
  const parts = [];
  const wheels = [];
  for (const p of pieces) {
    const name = p.material.name;
    if (DROP.has(name)) continue;
    const colour = name === 'body' ? PAINT : LAMPS[name] ?? COLOURS[name] ?? TRIM;
    if (p.node < 860 && STRUTS.has(name)) continue;
    const part = loose(p, place, colour);
    const b = box(part);
    if (b.max.z - b.min.z > 6 || b.max.y > 2 || b.min.y < -1) continue; // loose parts, left far away from the car
    if (/^(rim_|tire_|Mesh6|Mesh7)/.test(p.name) && p.node >= 860) {
      const c = b.getCenter(new THREE.Vector3());
      if (c.x < 0) continue; // the left wheels are the right ones turned round
      const still = name === 'brakeCalipers';
      const end = c.z < 0 ? 'front' : 'rear';
      wheels.push({ ...part, col: name === 'metal_1' ? part.col.map((_, i) => DISC[i % 4]) : part.col, mesh: `${still ? 'upright' : 'wheel'}-${end}`, error: /tires|protector/.test(name) ? 0.0022 : 0.0014 });
      continue;
    }
    const mesh = name === 'body' ? 'paint' : name === 'glass' ? 'glass' : LAMPS[name] ? 'lamps' : 'solid';
    if (name === 'taillight_cover') continue;
    const inside = Math.max(Math.abs(b.min.x), Math.abs(b.max.x)) < 0.8 && b.min.z > -1.4 && b.max.z < 1.9 && b.max.y < 1.12;
    parts.push({ ...part, mesh, clear: mesh === 'glass', error: mesh === 'paint' ? 0 : mesh === 'glass' ? 0.0003 : inside ? 0.004 : 0.0009, strict: !inside });
  }
  return { parts: [...parts, ...kestrelExtras(parts)], wheels };
}

// ---- Vandal: its colours are in pictures, so every triangle takes the colour of the spot it covers --
function vandal({ pieces, image }) {
  const place = { scale: 38, x: 0.1023, y: -0.35495 };
  const [diffuse, shine, shade] = [3, 4, 5].map(image);
  const parts = [];
  const wheels = [];
  for (const p of pieces) {
    const name = p.material.name;
    if (name === 'clearcoat' || name === 'car_shadow') continue;
    const wheel = /^car_(wheel|brake)_(\w\w)/.exec(p.name);
    if (wheel && wheel[2][1] === 'L') continue;
    const part = loose(p, place, RUBBER);
    if (name === 'car_glass') {
      // The covers over its lamps stay out: this glass is nearly black, because there is no cabin behind the windows
      parts.push({ ...filter(part, (_x, _y, z) => z > -1.5 && z < 1.7), col: part.col.fill(1), mesh: 'glass', clear: true, error: 0.001 });
      continue;
    }
    const count = p.index.length / 3;
    const kind = new Array(count).fill('solid');
    if (name === 'car_body') for (let t = 0; t < count; t++) {
      const [a, b, c] = [0, 1, 2].map((k) => p.index[t * 3 + k] * 2);
      const sum = [0, 0, 0, 0, 0, 0];
      const spots = [[1, 1, 1], [4, 1, 1], [1, 4, 1], [1, 1, 4]];
      for (const s of spots) {
        const n = s[0] + s[1] + s[2];
        const [u, v] = [0, 1].map((k) => (p.uv[a + k] * s[0] + p.uv[b + k] * s[1] + p.uv[c + k] * s[2]) / n);
        diffuse(u, v).slice(0, 3).forEach((x, k) => (sum[k] += x ** 2.2 / spots.length));
        shine(u, v).slice(0, 3).forEach((x, k) => (sum[k + 3] += x ** 2.2 / spots.length));
      }
      const [r, g, bl, sr, sg, sb] = sum;
      const metal = Math.max(sr, sg, sb) > 0.12 ? 1 : 0;
      if (sg > 0.12 && sg > sr * 2 && sg > sb * 2) kind[t] = 'paint';
      const lit = r > 0.12 && g < r * 0.75 && bl < r * 0.3;
      const [mx, my, mz] = [0, 1, 2].map((k) => (part.pos[t * 9 + k] + part.pos[t * 9 + 3 + k] + part.pos[t * 9 + 6 + k]) / 3);
      const cluster = !wheel && Math.abs(mx) > 0.3 && Math.abs(mz) > 1.45;
      if (lit && cluster) kind[t] = 'lamps';
      // Its maker's badges and number plate become plain black
      const badge = kind[t] === 'solid' && !(wheel && wheel[1] === 'brake') && (lit || Math.max(r, g, bl) > 0.3);
      const colour = kind[t] === 'paint' ? PAINT : kind[t] === 'lamps' ? (mz > 0 ? RED_LAMP : WHITE_LAMP) : badge ? BLACK : wheel && wheel[1] === 'wheel' ? [0.11, 0.11, 0.118, 0.9] : metal ? [Math.min(sr, 0.6), Math.min(sg, 0.6), Math.min(sb, 0.6), 0.9] : [Math.min(r, 0.4) + 0.007, Math.min(g, 0.4) + 0.007, Math.min(bl, 0.4) + 0.008, 0.15];
      for (let k = 0; k < 3; k++) {
        const uv = p.index[t * 3 + k] * 2;
        const dark = kind[t] === 'lamps' ? 1 : 0.25 + 0.75 * shade(p.uv[uv], p.uv[uv + 1])[0];
        part.col.set([colour[0] * dark, colour[1] * dark, colour[2] * dark, colour[3]], (t * 3 + k) * 4);
      }
    }
    if (wheel) {
      wheels.push({ ...part, mesh: `${wheel[1] === 'wheel' ? 'wheel' : 'upright'}-${wheel[2][0] === 'F' ? 'front' : 'rear'}`, error: 0.0012 });
      continue;
    }
    for (const mesh of ['paint', 'solid', 'lamps']) {
      let t = -1;
      const some = filter(part, () => kind[++t] === mesh);
      parts.push({ ...some, mesh, error: mesh === 'paint' ? 0.00035 : 0.0007 });
    }
  }
  return { parts, wheels };
}

// ---- Razor: a soft, round car, cut into flat faces -------------------------------------------------
const smooth = (x, a, b) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a || 1e-6)));
  return t * t * (3 - 2 * t);
};
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const within = (x, a, b, edge) => smooth(x, a - edge, a + edge) * (1 - smooth(x, b - edge, b + edge));

/** How far the top of the car moves at one spot, given how high it is there now. Flat faces, each over its own stretch. */
function lift(a, z, now) {
  const to = (height, down, up, firm) => clamp(height - now, -down, up) * firm;
  const out = smooth(a, 0.5, 0.64);
  const bonnet = Math.min(0.635 + 0.2 * (z + 1.5), 0.46 + 0.62 * (z + 1.9));
  const wing = Math.min(0.75 + 0.3 * (z + 1.21), 0.757 - 0.22 * (z + 1.12));
  const deck = 0.865 - 0.05 * (z - 1.4) - 0.42 * Math.max(0, a - 0.8);
  const cabin = Math.min(0.98 + 0.42 * (z + 0.5), 1.062, 1.062 - 0.2 * (z - 0.6)) - 0.05 * a;
  return (
    to(bonnet, 0.05, 0.03, (1 - out) * within(z, -1.7, -1.25, 0.16)) +
    to(wing, 0.06, 0.05, out * within(z, -1.72, -0.82, 0.16)) +
    to(deck, 0.05, 0.03, out * within(z, 1.2, 1.7, 0.3)) +
    to(cabin, 0.09, 0, (1 - smooth(a, 0.54, 0.74)) * within(z, -0.85, 1.0, 0.2))
  );
}
const CELL = 0.01;
/** How high the skin is at each spot, without its small details. */
function outline(parts) {
  const [w, h] = [130, 480];
  const map = new Float32Array(w * h);
  for (const p of parts) for (let k = 0; k < p.pos.length; k += 9) {
    const c = [0, 3, 6].map((i) => [Math.abs(p.pos[k + i]) / CELL, (p.pos[k + i + 2] + 2.4) / CELL, p.pos[k + i + 1]]);
    const steps = Math.ceil(Math.max(Math.hypot(c[1][0] - c[0][0], c[1][1] - c[0][1]), Math.hypot(c[2][0] - c[0][0], c[2][1] - c[0][1]), 1) * 1.5);
    for (let i = 0; i <= steps; i++) for (let j = 0; j <= steps - i; j++) {
      const [u, v] = [i / steps, j / steps];
      const at = [0, 1, 2].map((x) => c[0][x] * (1 - u - v) + c[1][x] * u + c[2][x] * v);
      const cell = Math.round(at[1]) * w + Math.round(at[0]);
      if (at[0] >= 0 && at[0] < w - 0.5 && cell < map.length) map[cell] = Math.max(map[cell], at[2]);
    }
  }
  // Only where the skin lies fairly level does it say anything about the shape; its edges take after what is beside them
  let value = new Float32Array(w * h);
  let sure = new Float32Array(w * h);
  for (let j = 1; j < h - 1; j++) for (let i = 0; i < w - 1; i++) {
    const near = [0, i ? -1 : 0, 1, -w, w].map((d) => map[j * w + i + d]);
    if (Math.min(...near) > 0 && Math.max(...near) - Math.min(...near) < 0.03) (value[j * w + i] = map[j * w + i]), (sure[j * w + i] = 1);
  }
  const blur = (from, sigma) => {
    const r = Math.ceil(sigma * 2.5);
    const kernel = Array.from({ length: r * 2 + 1 }, (_, k) => Math.exp(-((k - r) ** 2) / (2 * sigma * sigma)));
    const pass = (src, step) => {
      const out = new Float32Array(w * h);
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        let sum = 0;
        for (let k = -r; k <= r; k++) {
          // The car is the same on both sides of its middle
          const [x, y] = step ? [i, j + k] : [Math.abs(i + k), j];
          if (x < w && y >= 0 && y < h) sum += kernel[k + r] * src[y * w + x];
        }
        out[j * w + i] = sum;
      }
      return out;
    };
    return pass(pass(from, 0), 1);
  };
  const result = new Float32Array(w * h);
  for (const sigma of [16, 7]) {
    const [v, n] = [blur(value.map((x, i) => x * sure[i]), sigma), blur(sure, sigma)];
    const full = 2 * Math.PI * sigma * sigma;
    for (let i = 0; i < result.length; i++) {
      const trust = smooth(n[i] / full, 0.05, 0.4);
      if (n[i] > 1e-4) result[i] = result[i] ? result[i] + (v[i] / n[i] - result[i]) * trust : v[i] / n[i];
    }
  }
  return (x, z) => {
    const [fx, fz] = [clamp(x / CELL, 0, w - 1.01), clamp((z + 2.4) / CELL, 0, h - 1.01)];
    const [ix, iz] = [Math.floor(fx), Math.floor(fz)];
    const at = (i, j) => result[(iz + j) * w + ix + i];
    const [u, v] = [fx - ix, fz - iz];
    return (at(0, 0) * (1 - u) + at(1, 0) * u) * (1 - v) + (at(0, 1) * (1 - u) + at(1, 1) * u) * v;
  };
}

/** Moves the whole car, layer upon layer, so that its outline becomes the flat one. */
function reshaper(skin) {
  const top = outline(skin);
  return (p) => {
    const side = Math.sign(p[0]) || 1;
    const v = [Math.abs(p[0]), p[1], p[2]];
    // The fin on the roof keeps its height over the glass beside it, and the skin's rim follows the skin next to it
    const a = clamp(v[0], 0.16, v[2] < 0 ? 0.93 : 0.95);
    const height = top(a, v[2]);
    v[1] += lift(a, v[2], height) * smooth(p[1], 0.34, Math.max(height - 0.02, 0.46));
    // Longer, lower nose, and a wider stance
    const nose = smooth(-v[2], 1.55, 2.12);
    v[2] -= 0.12 * nose;
    v[1] -= 0.05 * nose * smooth(v[1], 0.2, 0.5);
    v[0] *= 1 + 0.035 * smooth(v[0], 0.45, 0.9);
    return [side * v[0], v[1], v[2]];
  };
}

/** Cuts long edges in half until none is longer than `limit`, the same way on both sides of every edge. */
function refine(part, limit) {
  const [pos, nor] = [[], []];
  const add = (P, N) => (pos.push(...P.flat()), nor.push(...N.flat()));
  const mid = (a, b) => a.map((x, i) => (x + b[i]) / 2);
  const cut = (P, N) => {
    const long = [0, 1, 2].map((i) => Math.hypot(...P[i].map((x, c) => x - P[(i + 1) % 3][c])));
    const i = long.indexOf(Math.max(...long));
    if (long[i] <= limit) return add(P, N);
    const [a, b, c] = [i, (i + 1) % 3, (i + 2) % 3];
    const [m, n] = [mid(P[a], P[b]), mid(N[a], N[b])];
    cut([P[a], m, P[c]], [N[a], n, N[c]]);
    cut([m, P[b], P[c]], [n, N[b], N[c]]);
  };
  for (let k = 0; k < part.pos.length; k += 9) {
    const take = (from) => [0, 3, 6].map((i) => Array.from(from.subarray(k + i, k + i + 3)));
    cut(take(part.pos), take(part.nor));
  }
  return { ...part, pos: Float32Array.from(pos), nor: Float32Array.from(nor), col: Float32Array.from({ length: (pos.length / 3) * 4 }, (_, i) => part.col[i % 4]) };
}

/** New normals for a changed shape: smooth over curves, hard where faces meet at more than `degrees`. */
function facet(part, degrees) {
  const limit = Math.cos((degrees * Math.PI) / 180);
  const faces = new Map();
  const n = part.pos.length / 3;
  const face = new Float32Array(n);
  const keys = new Array(n);
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  for (let k = 0; k < n; k += 3) {
    a.fromArray(part.pos, k * 3);
    b.fromArray(part.pos, k * 3 + 3).sub(a);
    c.fromArray(part.pos, k * 3 + 6).sub(a);
    b.cross(c);
    // Some of the model's triangles face the wrong way; its own normals know which way is out
    c.fromArray(part.nor, k * 3);
    if (b.dot(c) < 0) b.negate();
    for (let i = 0; i < 3; i++) {
      keys[k + i] = [0, 1, 2].map((x) => Math.round(part.pos[(k + i) * 3 + x] * 4e3)).join();
      const at = faces.get(keys[k + i]) ?? [];
      faces.set(keys[k + i], at);
      at.push(b.x, b.y, b.z);
    }
    face.set([b.x, b.y, b.z], k);
  }
  for (let k = 0; k < n; k++) {
    const own = Math.floor(k / 3) * 3;
    const size = Math.hypot(face[own], face[own + 1], face[own + 2]);
    if (size < 1e-12) continue;
    const sum = [0, 0, 0];
    const near = faces.get(keys[k]);
    for (let i = 0; i < near.length; i += 3) {
      const l = Math.hypot(near[i], near[i + 1], near[i + 2]);
      if (near[i] * face[own] + near[i + 1] * face[own + 1] + near[i + 2] * face[own + 2] > limit * l * size) for (let x = 0; x < 3; x++) sum[x] += near[i + x];
    }
    const l = Math.hypot(...sum) || 1;
    part.nor.set(sum.map((x) => x / l), k * 3);
  }
  return part;
}

/** A flat plate with a given outline, from a list of [x, y, z] corners, `thick` along `along`. */
function plate(corners, along, colour, mesh = 'solid') {
  const top = corners.map((p) => new THREE.Vector3(...p));
  const low = top.map((p) => p.clone().add(new THREE.Vector3(...along)));
  const pos = [];
  const tri = (...p) => p.forEach((v) => pos.push(v.x, v.y, v.z));
  for (let i = 1; i < top.length - 1; i++) {
    tri(top[0], top[i], top[i + 1]);
    tri(low[0], low[i + 1], low[i]);
  }
  top.forEach((p, i) => {
    const j = (i + 1) % top.length;
    tri(p, low[i], low[j]);
    tri(p, low[j], top[j]);
  });
  const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.computeVertexNormals();
  const count = pos.length / 3;
  return { pos: new Float32Array(pos), nor: new Float32Array(geo.getAttribute('normal').array), col: Float32Array.from({ length: count * 4 }, (_, k) => colour[k % 4]), mesh, error: 0 };
}
const mirrored = (corners, along, colour, mesh) => [1, -1].map((s) => plate(corners.map(([x, y, z]) => [x * s, y, z]), [along[0] * s, along[1], along[2]], colour, mesh));
/** Fits pieces onto bodywork that is already there: `end` is 1 for the tail, -1 for the nose. */
function fitter(parts, end) {
  const caster = new THREE.Raycaster();
  const skins = parts.filter((p) => p.mesh === 'paint' || p.mesh === 'solid').map((p) => {
    const g = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(Float32Array.from(p.pos), 3));
    return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  });
  const depth = (x, y) => {
    caster.set(new THREE.Vector3(x, y, end * 4), new THREE.Vector3(0, 0, -end));
    return caster.intersectObjects(skins)[0]?.point.z ?? NaN;
  };
  const made = (pos, colour, mesh, crease) => {
    const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.computeVertexNormals();
    return facet({ pos: Float32Array.from(pos), nor: new Float32Array(geo.getAttribute('normal').array), col: Float32Array.from({ length: (pos.length / 3) * 4 }, (_, k) => colour[k % 4]), mesh, error: 0 }, crease);
  };
  /** A panel lying on the body between two heights, `out` proud of it, from `left(y)` to `right(y)`. */
  const panel = (y0, y1, left, right, out, colour, mesh = 'solid') => {
    const [cols, rows] = [18, Math.max(2, Math.round((y1 - y0) / 0.035))];
    const at = (i, j) => {
      const y = y0 + ((y1 - y0) * j) / rows;
      const x = left(y) + ((right(y) - left(y)) * i) / cols;
      return [x, y, depth(x, y) + end * out];
    };
    const pos = [];
    const quad = (a, b, c, d) => (end > 0 ? pos.push(...a, ...b, ...c, ...a, ...c, ...d) : pos.push(...a, ...c, ...b, ...a, ...d, ...c));
    const sunk = ([x, y, z]) => [x, y, z - end * (out + 0.02)];
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) quad(at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1));
    for (let i = 0; i < cols; i++) {
      quad(sunk(at(i, 0)), sunk(at(i + 1, 0)), at(i + 1, 0), at(i, 0));
      quad(at(i, rows), at(i + 1, rows), sunk(at(i + 1, rows)), sunk(at(i, rows)));
    }
    for (let j = 0; j < rows; j++) {
      quad(sunk(at(0, j)), at(0, j), at(0, j + 1), sunk(at(0, j + 1)));
      quad(at(cols, j), sunk(at(cols, j)), sunk(at(cols, j + 1)), at(cols, j + 1));
    }
    if (pos.some(Number.isNaN)) throw new Error(`A panel at ${y0} runs off the body`);
    return made(pos, colour, mesh, 30);
  };
  /** An exhaust: a bright rolled lip around a dark pipe. */
  const pipe = (x, y, r, out = 0.05) => {
    const z = depth(x, y);
    const N = 22;
    const ring = [[r * 0.98, -0.03], [r, out - 0.008], [r * 0.95, out], [r * 0.86, out - 0.006], [r * 0.84, -0.02], [0, -0.02]];
    const lists = [[], []];
    for (let k = 0; k + 1 < ring.length; k++) for (let i = 0; i < N; i++) {
      const p = ([q, d], t) => [x + Math.cos((t / N) * 2 * Math.PI) * q, y + Math.sin((t / N) * 2 * Math.PI) * q, z + end * d];
      const [a, b, c, d] = [p(ring[k], i), p(ring[k], i + 1), p(ring[k + 1], i + 1), p(ring[k + 1], i)];
      lists[k < 3 ? 0 : 1].push(...a, ...b, ...c, ...a, ...c, ...d);
    }
    return [made(lists[0], [0.42, 0.4, 0.38, 1], 'solid', 40), made(lists[1], BLACK, 'solid', 40)];
  };
  return { depth, panel, pipe };
}

/** What the concept car was drawn without: a light bar, a lower bumper, exhausts, vents and a diffuser. */
function kestrelExtras(parts) {
  const GLOSS = [0.006, 0.006, 0.007, 0.35];
  const out = [];
  const tail = fitter(parts, 1);
  const even = (w) => [() => -w, () => w];
  const taper = (w, y0, k) => [(y) => -w - (y - y0) * k, (y) => w + (y - y0) * k];
  out.push(tail.panel(0.655, 0.765, ...taper(0.86, 0.71, -0.5), 0.004, GLOSS));
  out.push(tail.panel(0.7, 0.722, ...even(0.84), 0.011, RED_LAMP, 'lamps'));
  for (const side of [-1, 1]) for (const k of [0, 1, 2]) {
    const x = side * (0.6 + k * 0.085);
    out.push(tail.panel(0.672, 0.692, () => x - 0.033, () => x + 0.033, 0.011, RED_LAMP, 'lamps'));
  }
  out.push(tail.panel(0.29, 0.47, ...taper(0.74, 0.29, 0.5), 0.006, TRIM));
  // Slats in both corners of the bumper, and a mesh panel between the pipes
  for (const side of [-1, 1]) for (const k of [0, 1, 2, 3]) out.push(tail.panel(0.325 + k * 0.034, 0.341 + k * 0.034, () => (side < 0 ? -0.74 : 0.5), () => (side < 0 ? -0.5 : 0.74), 0.018, GLOSS));
  out.push(tail.panel(0.31, 0.45, ...taper(0.4, 0.31, 0.3), 0.01, BLACK));
  for (const x of [-0.26, -0.13, 0.13, 0.26]) out.push(...tail.pipe(x, 0.38, 0.056, 0.055));
  for (const x of [0, 0.2, 0.4, 0.6]) out.push(...(x ? mirrored([[x, 0.3, 1.94], [x, 0.13, 1.99], [x, 0.11, 1.5], [x, 0.22, 1.5]], [0.011, 0, 0], BLACK) : []));
  const nose = fitter(parts, -1);
  out.push(nose.panel(0.215, 0.345, ...taper(0.5, 0.215, -0.55), 0.004, BLACK));
  for (const k of [0, 1, 2]) out.push(nose.panel(0.24 + k * 0.034, 0.25 + k * 0.034, ...taper(0.47, 0.215, -0.55), 0.012, TRIM));
  for (const side of [-1, 1]) {
    const [near, far] = [(y) => 0.6 + (y - 0.22) * 0.35, (y) => 0.86 - (y - 0.22) * 0.1];
    out.push(nose.panel(0.22, 0.4, (y) => (side < 0 ? -far(y) : near(y)), (y) => (side < 0 ? -near(y) : far(y)), 0.004, BLACK));
    out.push(nose.panel(0.3, 0.315, (y) => (side < 0 ? -far(y) : near(y)), (y) => (side < 0 ? -near(y) : far(y)), 0.02, PAINT, 'paint'));
  }
  return out;
}

/** Four pipes in the middle of the tail. */
function razorPipes(parts) {
  const tail = fitter(parts, 1);
  return [-0.17, -0.06, 0.06, 0.17].flatMap((x) => tail.pipe(x, 0.44, 0.05, 0.06));
}


function razorExtras() {
  const out = [];
  // Splitter, in one piece from wheel to wheel
  out.push(...mirrored([[0, 0.1, -2.27], [0.5, 0.1, -2.25], [0.88, 0.1, -2.02], [0.97, 0.1, -1.68], [0.6, 0.1, -1.6], [0, 0.1, -1.6]], [0, -0.016, 0], BLACK));
  // Sills
  out.push(...mirrored([[0.99, 0.12, -0.78], [1.035, 0.12, -0.6], [1.045, 0.12, 0.8], [0.9, 0.12, 1.05], [0.8, 0.12, -0.78]], [0, -0.022, 0], BLACK));
  // Rear wing: two planes on two swan necks, between endplates
  const wing = (z, y, chord, angle, thick, colour, mesh) => {
    const pos = [];
    const W = 0.93;
    const N = 14;
    const ring = Array.from({ length: N }, (_, i) => {
      const t = (i / N) * Math.PI * 2;
      const u = Math.cos(t);
      const h = Math.sin(t) * thick * (0.62 + 0.38 * -u) - 0.018 * (1 - u * u);
      return [y + h * Math.cos(angle) + u * chord * 0.5 * Math.sin(angle), z + u * chord * 0.5 * Math.cos(angle) - h * Math.sin(angle)];
    });
    for (let i = 0; i < N; i++) {
      const [a, b] = [ring[i], ring[(i + 1) % N]];
      pos.push(-W, ...a, W, ...a, W, ...b, -W, ...a, W, ...b, -W, ...b);
    }
    const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.computeVertexNormals();
    const nor = new Float32Array(geo.getAttribute('normal').array);
    const part = { pos: new Float32Array(pos), nor, col: Float32Array.from({ length: (pos.length / 3) * 4 }, (_, k) => colour[k % 4]), mesh, error: 0 };
    return facet(part, 40);
  };
  out.push(wing(1.98, 1.13, 0.34, 0.16, 0.021, BLACK, 'solid'), wing(2.19, 1.185, 0.13, 0.42, 0.012, PAINT, 'paint'));
  out.push(...mirrored([[0.93, 1.21, 2.27], [0.93, 1.16, 1.78], [0.93, 1.07, 1.78], [0.93, 0.98, 2.02], [0.93, 1.03, 2.27]], [0.014, 0, 0], PAINT, 'paint'));
  out.push(...mirrored([[0.42, 1.13, 1.93], [0.42, 1.13, 2.03], [0.42, 0.93, 1.96], [0.42, 0.7, 1.88], [0.42, 0.7, 1.66], [0.42, 0.9, 1.8]], [0.02, 0, 0], BLACK));
  // Diffuser fins
  for (const x of [0.12, 0.34, 0.56]) out.push(...mirrored([[x, 0.27, 2.08], [x, 0.11, 2.13], [x, 0.09, 1.72], [x, 0.2, 1.72]], [0.012, 0, 0], BLACK));
  return out;
}

function razor({ pieces }) {
  const COLOURS = {
    plastic_black: TRIM, chrome: DARK_METAL, black_black: BLACK, metal: DARK_METAL, black_gloss: BLACK, brake_disk: DISC, 'tyre.001': RUBBER,
    leather: [0.022, 0.021, 0.022, 0], stich: [0.4, 0.2, 0.01, 0], emission_red: RED_LAMP, emission_white: WHITE_LAMP,
  };
  // The left front wheel, the badges and plate, small lamps the game draws itself, and two grilles of 230,000 triangles
  const DROP = new Set([18, 19, 53, 54, 55, 57, 58, 60, 61, 62, 64, 39, 40, 41, 43, 44, 46, 47, 48, 50, 14, 15, 16, 90, 105, 106, 107, 123, 120, 10, 112, 22]);
  const INSIDE = new Set([77, 78, 79, 80, 94, 110, 113, 114, 116, 117, 118, 119, 121, 126, 130, 134]);
  const WHEELS = new Set([96, 97, 99, 100, 101, 103]);
  const place = { turn: true };
  const skin = pieces.filter((p) => !DROP.has(p.node) && [4, 109, 128, 125].includes(p.node)).map((p) => loose(p, place, PAINT));
  const reshape = reshaper(skin);
  const parts = [];
  const wheels = [];
  for (const p of pieces) {
    if (DROP.has(p.node)) continue;
    const name = p.material.name;
    const colour = name === 'paint' ? PAINT : p.node === 111 ? BLACK : COLOURS[name] ?? TRIM;
    let part = loose(p, place, name === 'glass' ? PAINT : colour);
    if (WHEELS.has(p.node)) {
      part = filter(part, (x) => x > 0);
      if (p.node === 96) for (let k = 0; k < part.col.length; k += 4) part.col.set([0.085, 0.085, 0.09, 0.9], k); // its rims
      const mesh = p.node === 101 || p.node === 100 ? 'upright' : 'wheel';
      const error = name === 'tyre.001' ? 0.0025 : 0.0022;
      const rear = { ...part, mesh: `${mesh}-rear`, error };
      const front = { ...part, pos: Float32Array.from(part.pos), mesh: `${mesh}-front`, error };
      wheels.push(rear, move(front, 0, 0, -1.209 - 1.469 * 0.957, 0.957));
      continue;
    }
    const inside = INSIDE.has(p.node);
    if (name !== 'paint' && name !== 'glass' && p.node !== 30) part = filter(part, (x, y, z) => !(Math.abs(x) < 0.05 && y > 0.69 && y < 0.8 && z > 2.02)); // the badge on its tail
    if (!inside) part = refine(part, name === 'paint' || name === 'glass' ? 0.025 : 0.05);
    for (let k = 0; k < part.pos.length; k += 3) part.pos.set(reshape(part.pos.subarray(k, k + 3)), k);
    if (!inside) part = facet(part, name === 'paint' || name === 'glass' ? 17 : 50);
    const mesh = name === 'paint' ? 'paint' : name === 'glass' ? 'glass' : p.node === 30 || p.node === 24 ? 'lamps' : 'solid';
    parts.push({ ...part, node: p.node, mesh, clear: mesh === 'glass', error: mesh === 'paint' ? 0.0008 : inside ? 0.005 : 0.0018 });
  }
  return { parts: [...parts, ...razorExtras(), ...razorPipes(parts)], wheels };
}

const { parts, wheels } = { kestrel, vandal, razor }[id](readModel(from));
const seen = [...keepVisible(parts), ...['front', 'rear'].flatMap((end) => keepVisible(wheels.filter((w) => w.mesh.endsWith(end)), { side: 1, views: 60, floor: -0.35 }))];
const meshes = simplify(seen);
if (process.env.LIST) for (const p of seen) console.log(p.node, p.mesh, p.pos.length / 9);
const size = new THREE.Box3();
for (const m of meshes.values()) for (let k = 0; k < m.P.length; k += 3) size.expandByPoint(new THREE.Vector3(m.P[k], m.P[k + 1], m.P[k + 2]));
for (const [name, m] of meshes) if (name.startsWith('wheel')) {
  const b = new THREE.Box3().setFromArray(m.P);
  const [c, s] = [b.getCenter(new THREE.Vector3()), b.getSize(new THREE.Vector3())];
  console.log(name, 'x', c.x.toFixed(3), 'y', c.y.toFixed(3), 'z', c.z.toFixed(3), 'radius', (s.z / 2).toFixed(3), 'width', s.x.toFixed(3));
}
console.log('from', size.min.toArray().map((v) => v.toFixed(2)).join(' '), 'to', size.max.toArray().map((v) => v.toFixed(2)).join(' '));
writeCar(to, meshes);
