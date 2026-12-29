/**
 * Shared by the scripts that pack a car: reading a model file, throwing away what nobody can see, and writing the
 * small file the game loads.
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import * as THREE from 'three';
import { MeshoptEncoder } from 'meshoptimizer/encoder';
import { MeshoptSimplifier } from 'meshoptimizer/simplifier';

await Promise.all([MeshoptEncoder.ready, MeshoptSimplifier.ready]);

const TYPES = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

/** A .glb file as loose triangles, each piece in the place its node puts it. */
export function readModel(from) {
  const file = fs.readFileSync(from);
  const jsonLength = file.readUInt32LE(12);
  const gltf = JSON.parse(file.subarray(20, 20 + jsonLength).toString());
  const bin = file.subarray(28 + jsonLength);
  const read = (i) => {
    const a = gltf.accessors[i];
    const v = gltf.bufferViews[a.bufferView];
    const T = TYPES[a.componentType];
    const width = WIDTH[a.type];
    const at = bin.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const stride = v.byteStride ?? width * T.BYTES_PER_ELEMENT;
    if (stride === width * T.BYTES_PER_ELEMENT) return new T(bin.buffer.slice(at, at + a.count * stride));
    const out = new T(a.count * width);
    for (let k = 0; k < a.count; k++) out.set(new T(bin.buffer.slice(at + k * stride, at + k * stride + width * T.BYTES_PER_ELEMENT)), k * width);
    return out;
  };
  const pieces = [];
  const walk = (id, parent) => {
    const node = gltf.nodes[id];
    const local = node.matrix
      ? new THREE.Matrix4().fromArray(node.matrix)
      : new THREE.Matrix4().compose(
          new THREE.Vector3(...(node.translation ?? [0, 0, 0])),
          new THREE.Quaternion(...(node.rotation ?? [0, 0, 0, 1])),
          new THREE.Vector3(...(node.scale ?? [1, 1, 1])),
        );
    const world = parent.clone().multiply(local);
    for (const p of node.mesh === undefined ? [] : gltf.meshes[node.mesh].primitives) {
      // Skinned parts are saved in the pose we want, so their own node does not move them
      const place = node.skin === undefined ? world : new THREE.Matrix4();
      const turn = new THREE.Matrix3().getNormalMatrix(place);
      const pos = read(p.attributes.POSITION);
      const nor = read(p.attributes.NORMAL);
      const v = new THREE.Vector3();
      for (let k = 0; k < pos.length; k += 3) {
        v.fromArray(pos, k).applyMatrix4(place).toArray(pos, k);
        v.fromArray(nor, k).applyMatrix3(turn).normalize().toArray(nor, k);
      }
      pieces.push({
        node: id,
        name: node.name ?? '',
        material: gltf.materials[p.material],
        pos,
        nor,
        uv: p.attributes.TEXCOORD_0 === undefined ? null : read(p.attributes.TEXCOORD_0),
        index: p.indices === undefined ? Uint32Array.from({ length: pos.length / 3 }, (_, k) => k) : Uint32Array.from(read(p.indices)),
      });
    }
    for (const child of node.children ?? []) walk(child, world);
  };
  for (const root of gltf.scenes[gltf.scene ?? 0].nodes) walk(root, new THREE.Matrix4());
  const image = (texture) => {
    const v = gltf.bufferViews[gltf.images[gltf.textures[texture].source].bufferView];
    return readPng(bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength));
  };
  return { pieces, image };
}

/** Eight-bit PNGs only, which is all these models use. */
function readPng(data) {
  let at = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  let palette = null;
  const chunks = [];
  while (at < data.length) {
    const length = data.readUInt32BE(at);
    const type = data.toString('latin1', at + 4, at + 8);
    const body = data.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[body[9]];
      if (body[8] !== 8 || !channels || body[12]) throw new Error('This kind of PNG is not supported');
    } else if (type === 'PLTE') palette = body;
    else if (type === 'IDAT') chunks.push(body);
    at += length + 12;
  }
  const raw = zlib.inflateSync(Buffer.concat(chunks));
  const row = width * channels;
  const out = new Uint8Array(row * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (row + 1)];
    for (let x = 0; x < row; x++) {
      const left = x >= channels ? out[y * row + x - channels] : 0;
      const up = y ? out[(y - 1) * row + x] : 0;
      const corner = y && x >= channels ? out[(y - 1) * row + x - channels] : 0;
      let add = 0;
      if (filter === 1) add = left;
      else if (filter === 2) add = up;
      else if (filter === 3) add = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        add = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[y * row + x] = raw[y * (row + 1) + 1 + x] + add;
    }
  }
  return (u, v) => {
    const x = Math.min(width - 1, Math.floor((u - Math.floor(u)) * width));
    const y = Math.min(height - 1, Math.floor((v - Math.floor(v)) * height));
    const at = palette ? out[y * row + x] * 3 : y * row + x * channels;
    return Array.from((palette ?? out).subarray(at, at + (palette ? 3 : channels)), (b) => b / 255);
  };
}

/** Joins corners that share a place, a direction and a colour. */
function weld(part) {
  const seen = new Map();
  const out = { pos: [], nor: [], col: [], index: new Uint32Array(part.pos.length / 3) };
  for (let k = 0; k < out.index.length; k++) {
    let key = '';
    for (let c = 0; c < 3; c++) key += `${Math.round(part.pos[k * 3 + c] * 1e4)},${Math.round(part.nor[k * 3 + c] * 12)},`;
    for (let c = 0; c < 4; c++) key += `${Math.round(part.col[k * 4 + c] * 24)},`;
    let to = seen.get(key);
    if (to === undefined) {
      seen.set(key, (to = out.pos.length / 3));
      for (let c = 0; c < 3; c++) out.pos.push(part.pos[k * 3 + c]), out.nor.push(part.nor[k * 3 + c]);
      for (let c = 0; c < 4; c++) out.col.push(part.col[k * 4 + c]);
    }
    out.index[k] = to;
  }
  return out;
}

/** The triangles somebody standing around the car could see. Glass is looked through. */
export function keepVisible(parts, { views = 90, pixel = 0.0034, side = 0, floor = -0.06 } = {}) {
  const solid = parts.filter((p) => !p.clear);
  const size = Math.ceil(5.6 / pixel);
  const depth = new Float32Array(size * size);
  const owner = new Int32Array(size * size);
  const count = solid.reduce((n, p) => n + p.pos.length / 9, 0);
  const seen = new Uint8Array(count);
  const x = new Float32Array(count * 3);
  const y = new Float32Array(count * 3);
  const z = new Float32Array(count * 3);
  for (let v = 0; v < views; v++) {
    // Evenly spread over the sky, and down to just under the horizon
    const up = floor + (1 - floor) * ((v + 0.5) / views);
    const turn = v * 2.399963;
    const flat = Math.sqrt(1 - up * up);
    const eye = [side ? Math.abs(flat * Math.cos(turn)) * side : flat * Math.cos(turn), up, flat * Math.sin(turn)];
    if (side && Math.abs(eye[0]) < 0.35) continue;
    const right = new THREE.Vector3(eye[2], 0, -eye[0]).normalize();
    const top = new THREE.Vector3(...eye).cross(right);
    depth.fill(-Infinity);
    owner.fill(-1);
    let at = 0;
    for (const p of solid) for (let k = 0; k < p.pos.length; k += 3, at++) {
      const [a, b, c] = [p.pos[k], p.pos[k + 1] - 0.5, p.pos[k + 2]];
      x[at] = (a * right.x + b * right.y + c * right.z) / pixel + size / 2;
      y[at] = (a * top.x + b * top.y + c * top.z) / pixel + size / 2;
      z[at] = a * eye[0] + b * eye[1] + c * eye[2];
    }
    for (let t = 0; t < count; t++) {
      const [a, b, c] = [t * 3, t * 3 + 1, t * 3 + 2];
      const area = (x[b] - x[a]) * (y[c] - y[a]) - (x[c] - x[a]) * (y[b] - y[a]);
      if (Math.abs(area) < 1e-9) continue;
      const x0 = Math.max(0, Math.ceil(Math.min(x[a], x[b], x[c]) - 0.5));
      const x1 = Math.min(size - 1, Math.floor(Math.max(x[a], x[b], x[c]) - 0.5));
      const y0 = Math.max(0, Math.ceil(Math.min(y[a], y[b], y[c]) - 0.5));
      const y1 = Math.min(size - 1, Math.floor(Math.max(y[a], y[b], y[c]) - 0.5));
      for (let py = y0; py <= y1; py++) for (let px = x0; px <= x1; px++) {
        const u = ((x[b] - px - 0.5) * (y[c] - py - 0.5) - (x[c] - px - 0.5) * (y[b] - py - 0.5)) / area;
        const w = ((x[c] - px - 0.5) * (y[a] - py - 0.5) - (x[a] - px - 0.5) * (y[c] - py - 0.5)) / area;
        if (u < 0 || w < 0 || u + w > 1) continue;
        const d = u * z[a] + w * z[b] + (1 - u - w) * z[c];
        const i = py * size + px;
        if (d > depth[i]) (depth[i] = d), (owner[i] = t);
      }
    }
    for (const t of owner) if (t >= 0) seen[t] = 1;
  }
  // Triangles too thin to catch a pixel stay if one next to them was seen
  let first = 0;
  return parts.map((p) => {
    if (p.clear) return p;
    const n = p.pos.length / 9;
    const key = (k) => `${Math.round(p.pos[k * 3] * 5e3)},${Math.round(p.pos[k * 3 + 1] * 5e3)},${Math.round(p.pos[k * 3 + 2] * 5e3)}`;
    const near = new Set();
    for (let t = 0; t < n; t++) if (seen[first + t]) for (let c = 0; c < 3; c++) near.add(key(t * 3 + c));
    const keep = [];
    for (let t = 0; t < n; t++) if (near.has(key(t * 3)) || near.has(key(t * 3 + 1)) || near.has(key(t * 3 + 2))) keep.push(t);
    first += n;
    const pick = (from, width) => {
      const out = new Float32Array(keep.length * 3 * width);
      keep.forEach((t, i) => out.set(from.subarray(t * 3 * width, (t + 1) * 3 * width), i * 3 * width));
      return out;
    };
    return { ...p, pos: pick(p.pos, 3), nor: pick(p.nor, 3), col: pick(p.col, 4) };
  });
}

/** Gathers finished parts by mesh, with only as many triangles as their curves need. `error` is in metres. */
export function simplify(parts) {
  const out = new Map();
  for (const part of parts) {
    if (!part.pos.length) continue;
    const m = weld(part);
    let { index } = m;
    if (part.error > 0) {
      const attributes = new Float32Array((m.pos.length / 3) * 6);
      for (let k = 0; k < m.pos.length / 3; k++) attributes.set([...m.nor.slice(k * 3, k * 3 + 3), ...m.col.slice(k * 4, k * 4 + 3)], k * 6);
      // Shiny skin shows the slightest bend in its reflections, so there the directions count for more
      const [n, c] = [part.error * (part.strict || part.mesh === 'paint' ? 14 : 3.5), part.error * 4];
      [index] = MeshoptSimplifier.simplifyWithAttributes(index, new Float32Array(m.pos), 3, attributes, 6, [n, n, n, c, c, c], null, 0, part.error, ['ErrorAbsolute', 'Prune']);
    }
    const to = out.get(part.mesh) ?? { P: [], N: [], C: [], I: [] };
    out.set(part.mesh, to);
    const base = to.P.length / 3;
    for (const v of m.pos) to.P.push(v);
    for (const v of m.nor) to.N.push(v);
    for (const v of m.col) to.C.push(v);
    for (const k of index) to.I.push(base + k);
  }
  return out;
}

/** Writes the meshes out: 16-bit positions, 8-bit normals and colours, meshopt compression. */
export function writeCar(to, out, place = (_name, corner) => corner) {
  const buffers = [];
  let offset = 0;
  let raw = 0;
  const doc = {
    asset: { version: '2.0', generator: 'axlr8' },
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
    doc.nodes.push({ name, mesh: doc.meshes.length - 1, translation: place(name, lo), scale: [size, size, size] });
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
  console.log(`${total} triangles, ${(fs.statSync(to).size / 1024).toFixed(0)} KB`);
}
