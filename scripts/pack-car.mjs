/**
 * Turns a heavy showroom model into one the game can draw: hidden and empty parts go, curves keep only the
 * triangles they need, everything opaque shares one mesh, and the wheels are cut out so that they can turn.
 *
 *   node scripts/pack-car.mjs model.glb public/cars/apex.glb
 */
import fs from 'node:fs';
import { MeshoptEncoder } from 'meshoptimizer/encoder';
import { MeshoptSimplifier } from 'meshoptimizer/simplifier';

const [, , from, to] = process.argv;
await Promise.all([MeshoptEncoder.ready, MeshoptSimplifier.ready]);

const file = fs.readFileSync(from);
const jsonLength = file.readUInt32LE(12);
const gltf = JSON.parse(file.subarray(20, 20 + jsonLength).toString());
const bin = file.subarray(28 + jsonLength);
const TYPES = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
function read(i) {
  const a = gltf.accessors[i];
  const v = gltf.bufferViews[a.bufferView];
  const T = TYPES[a.componentType];
  const n = a.count * (a.type === 'VEC3' ? 3 : 1);
  const at = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
  return new T(bin.buffer.slice(bin.byteOffset + at, bin.byteOffset + at + n * T.BYTES_PER_ELEMENT));
}

// Which mesh each material ends up in. Colours are linear; the last number is how metallic it is.
const LAMP = { 18: [1, 0.35, 0.02, 0.4], 20: [1, 1, 1, 1], 21: [1, 0.96, 0.85, 1], 25: [1, 0.02, 0.03, 0] };
const RUBBER = 28;
const BLANK = new Set([11, 17]); // screens and mesh whose pictures are missing; left dark
const SKIP = new Set([19, 23, 24, 29, 31]); // clear covers and decals whose pictures are missing
const GREEN = new Set([6, 12, 13, 14, 15, 16]); // red, yellow and blue trim: the car is one colour
const WING = 27; // gets the body's paint
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, k) => a + k);
// Loose lamps, plate and wheel linings that cut through the skin: the game draws its own
const DROP = new Set([...range(98, 107), ...range(113, 122), ...range(139, 147), 158, 160, 162, 164]);
// The model's tyres stand outside its arches, so each wheel moves in by `tuck`
const AXLES = [
  { name: 'front', first: 174, x: -0.95, y: 0.355, z: 1.28, tuck: 0.105 },
  { name: 'rear', first: 248, x: -0.98, y: 0.375, z: -1.235, tuck: 0.12 },
];

const out = new Map();
function add(name, i, error, colour, origin) {
  const p = gltf.meshes[0].primitives[i];
  const pos = read(p.attributes.POSITION);
  const nor = read(p.attributes.NORMAL);
  const idx = p.indices === undefined ? Uint32Array.from({ length: pos.length / 3 }, (_, k) => k) : Uint32Array.from(read(p.indices));
  // Weld: same place, same direction
  const seen = new Map();
  const remap = new Uint32Array(pos.length / 3);
  const P = [];
  const N = [];
  for (let k = 0; k < remap.length; k++) {
    const key = [0, 1, 2].map((c) => `${Math.round(pos[k * 3 + c] * 1e4)},${Math.round(nor[k * 3 + c] * 12)}`).join();
    let to = seen.get(key);
    if (to === undefined) {
      seen.set(key, (to = P.length / 3));
      P.push(...pos.subarray(k * 3, k * 3 + 3));
      N.push(...nor.subarray(k * 3, k * 3 + 3));
    }
    remap[k] = to;
  }
  let tris = idx.map((k) => remap[k]);
  if (error > 0) [tris] = MeshoptSimplifier.simplifyWithAttributes(tris, new Float32Array(P), 3, new Float32Array(N), 3, [0.004, 0.004, 0.004], null, 0, error, ['ErrorAbsolute', 'Prune']);
  const m = out.get(name) ?? { P: [], N: [], C: [], I: [] };
  out.set(name, m);
  const base = m.P.length / 3;
  for (let k = 0; k < P.length; k += 3) {
    // The game's cars point towards -z
    m.P.push(-(P[k] - origin.x), P[k + 1] - origin.y, -(P[k + 2] - origin.z));
    m.N.push(-N[k], N[k + 1], -N[k + 2]);
    m.C.push(...colour);
  }
  for (const k of tris) m.I.push(base + k);
}

const NONE = { x: 0, y: 0, z: 0 };
gltf.meshes[0].primitives.forEach((p, i) => {
  const id = p.material;
  if (SKIP.has(id) || DROP.has(i)) return;
  const mat = gltf.materials[id].pbrMetallicRoughness;
  const metal = mat.metallicFactor > 0.8 ? 1 : mat.metallicFactor > 0.35 ? 0.35 : 0;
  const colour = id === RUBBER || BLANK.has(id) ? [0.012, 0.012, 0.013, 0] : GREEN.has(id) ? [0.006, 0.2, 0.09, 0] : [...mat.baseColorFactor.slice(0, 3), metal];
  if (i >= 174 && i < 322) {
    const axle = AXLES.find((a) => i >= a.first && i < a.first + 37);
    if (!axle) return; // the right-hand wheels are the left ones turned round
    const part = i - axle.first;
    const still = part === 32 || part === 33 || part >= 34; // caliper, duct and suspension arms
    add(`${still ? 'upright' : 'wheel'}-${axle.name}`, i, id === RUBBER ? 0.0008 : 0.0011, colour, axle);
    return;
  }
  if (id === 0 || id === WING) add('paint', i, id === WING ? 0.0002 : 0.0011, [1, 1, 1, 1], NONE);
  else if (id === 8 || id === 9) add('glass', i, 0.0012, [1, 1, 1, 1], NONE);
  else if (LAMP[id]) add('lamps', i, 0.0012, LAMP[id], NONE);
  else add('solid', i, 0.0014, colour, NONE);
});

// ---- Write it out: 16-bit positions, 8-bit normals and colours, meshopt compression ---------------
const buffers = [];
let offset = 0;
let raw = 0;
const doc = {
  asset: { version: '2.0', generator: 'axlr8 pack-car' },
  extensionsUsed: ['KHR_mesh_quantization', 'EXT_meshopt_compression'],
  extensionsRequired: ['KHR_mesh_quantization', 'EXT_meshopt_compression'],
  scene: 0,
  scenes: [{ nodes: [] }],
  nodes: [],
  meshes: [],
  materials: [],
  accessors: [],
  bufferViews: [],
  buffers: [],
};
function view(data, count, stride, mode, target) {
  const packed = mode === 'TRIANGLES' ? MeshoptEncoder.encodeGltfBuffer(data, count, stride, 'TRIANGLES') : MeshoptEncoder.encodeGltfBuffer(data, count, stride, 'ATTRIBUTES');
  doc.bufferViews.push({ buffer: 1, byteOffset: raw, byteLength: count * stride, ...(target === 34962 ? { byteStride: stride } : {}), target, extensions: { EXT_meshopt_compression: { buffer: 0, byteOffset: offset, byteLength: packed.length, byteStride: stride, mode, count } } });
  raw += Math.ceil((count * stride) / 4) * 4;
  const padded = Buffer.alloc(Math.ceil(packed.length / 4) * 4);
  padded.set(packed);
  buffers.push(padded);
  offset += padded.length;
  return doc.bufferViews.length - 1;
}
let total = 0;
for (const [name, m] of out) {
  const tris = Uint32Array.from(m.I);
  const [order, used] = MeshoptEncoder.reorderMesh(tris, true, true);
  const pick = new Uint32Array(used);
  order.forEach((to, k) => to !== 0xffffffff && (pick[to] = k));
  let lo = [Infinity, Infinity, Infinity];
  let hi = [-Infinity, -Infinity, -Infinity];
  for (const k of pick) for (let c = 0; c < 3; c++) {
    lo[c] = Math.min(lo[c], m.P[k * 3 + c]);
    hi[c] = Math.max(hi[c], m.P[k * 3 + c]);
  }
  const size = Math.max(...hi.map((v, c) => v - lo[c]));
  const pos = new Uint16Array(used * 4);
  const nor = new Int8Array(used * 4);
  const col = new Uint8Array(used * 4);
  pick.forEach((k, v) => {
    const len = Math.hypot(...m.N.slice(k * 3, k * 3 + 3)) || 1;
    for (let c = 0; c < 3; c++) {
      pos[v * 4 + c] = Math.round(((m.P[k * 3 + c] - lo[c]) / size) * 65535);
      nor[v * 4 + c] = Math.round((m.N[k * 3 + c] / len) * 127);
    }
    for (let c = 0; c < 4; c++) col[v * 4 + c] = Math.round(m.C[k * 4 + c] * 255);
  });
  const small = used < 65536;
  const index = small ? Uint16Array.from(tris) : tris;
  const bytes = (a) => new Uint8Array(a.buffer);
  const acc = (o) => doc.accessors.push(o) - 1;
  const max = [0, 1, 2].map((c) => Math.round(((hi[c] - lo[c]) / size) * 65535));
  const attributes = {
    POSITION: acc({ bufferView: view(bytes(pos), used, 8, 'ATTRIBUTES', 34962), componentType: 5123, normalized: true, count: used, type: 'VEC3', min: [0, 0, 0], max }),
    NORMAL: acc({ bufferView: view(bytes(nor), used, 4, 'ATTRIBUTES', 34962), componentType: 5120, normalized: true, count: used, type: 'VEC3' }),
    COLOR_0: acc({ bufferView: view(bytes(col), used, 4, 'ATTRIBUTES', 34962), componentType: 5121, normalized: true, count: used, type: 'VEC4' }),
  };
  const indices = acc({ bufferView: view(bytes(index), index.length, small ? 2 : 4, 'TRIANGLES', 34963), componentType: small ? 5123 : 5125, count: index.length, type: 'SCALAR' });
  const glass = name === 'glass';
  doc.materials.push({ name, ...(glass ? { alphaMode: 'BLEND' } : {}), pbrMetallicRoughness: { baseColorFactor: glass ? [0.02, 0.03, 0.04, 0.7] : [1, 1, 1, 1], metallicFactor: 0.2, roughnessFactor: glass ? 0.05 : 0.45 } });
  doc.meshes.push({ name, primitives: [{ attributes, indices, material: doc.materials.length - 1 }] });
  const axle = AXLES.find((a) => name.endsWith(a.name));
  doc.nodes.push({ name, mesh: doc.meshes.length - 1, translation: axle ? [lo[0] - axle.x - axle.tuck, lo[1] + axle.y, lo[2] - axle.z] : lo, scale: [size, size, size] });
  doc.scenes[0].nodes.push(doc.nodes.length - 1);
  total += index.length / 3;
  console.log(name.padEnd(14), String(index.length / 3).padStart(7), 'triangles', String(used).padStart(7), 'vertices');
}
doc.buffers.push({ byteLength: offset }, { byteLength: raw, extensions: { EXT_meshopt_compression: { fallback: true } } });
let json = Buffer.from(JSON.stringify(doc));
json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
const body = Buffer.concat(buffers);
const head = Buffer.alloc(20);
head.writeUInt32LE(0x46546c67, 0);
head.writeUInt32LE(2, 4);
head.writeUInt32LE(28 + json.length + body.length, 8);
head.writeUInt32LE(json.length, 12);
head.writeUInt32LE(0x4e4f534a, 16);
const mid = Buffer.alloc(8);
mid.writeUInt32LE(body.length, 0);
mid.writeUInt32LE(0x004e4942, 4);
fs.writeFileSync(to, Buffer.concat([head, json, mid, body]));
console.log(`${total} triangles, ${(fs.statSync(from).size / 1e6).toFixed(1)} MB to ${(fs.statSync(to).size / 1024).toFixed(0)} KB`);
