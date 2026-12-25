/** Reads the height tiles that fetch-heights.mjs saves. */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const tileX = (lon, z) => ((lon + 180) / 360) * 2 ** z;
const tileY = (lat, z) => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** z;

export function boxTiles(z, south, west, north, east) {
  const out = [];
  for (let y = Math.floor(tileY(north, z)); y <= Math.floor(tileY(south, z)); y++) {
    for (let x = Math.floor(tileX(west, z)); x <= Math.floor(tileX(east, z)); x++) out.push([z, x, y]);
  }
  return out;
}

/** The pixels of an 8-bit RGB or RGBA PNG without interlacing. */
function readPng(file) {
  const b = fs.readFileSync(file);
  const width = b.readUInt32BE(16);
  const height = b.readUInt32BE(20);
  const [depth, type, , , interlace] = b.subarray(24, 29);
  const step = { 2: 3, 6: 4 }[type];
  if (depth !== 8 || !step || interlace) throw new Error(`${file}: unsupported PNG (depth ${depth}, type ${type})`);
  const parts = [];
  for (let at = 8; at < b.length; ) {
    const size = b.readUInt32BE(at);
    if (b.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(b.subarray(at + 8, at + 8 + size));
    at += size + 12;
  }
  const raw = zlib.inflateSync(Buffer.concat(parts));
  const row = width * step;
  const px = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (row + 1)];
    for (let i = 0; i < row; i++) {
      const left = i >= step ? px[y * row + i - step] : 0;
      const up = y ? px[(y - 1) * row + i] : 0;
      const corner = y && i >= step ? px[(y - 1) * row + i - step] : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner;
        const [a, c, d] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        guess = a <= c && a <= d ? left : c <= d ? up : corner;
      }
      px[y * row + i] = raw[y * (row + 1) + 1 + i] + guess;
    }
  }
  return { width, px, step };
}

/** Height in metres above the sea at any point the cached tiles of zoom z cover; 0 at sea. */
export function heightReader(dir, z) {
  const tiles = new Map();
  const tile = (x, y) => {
    const key = `${z}-${x}-${y}`;
    if (!tiles.has(key)) {
      const { width, px, step } = readPng(path.join(dir, `${key}.png`));
      const h = new Float32Array(width * width);
      for (let i = 0; i < h.length; i++) {
        const v = px[i * step] * 65536 + px[i * step + 1] * 256 + px[i * step + 2];
        h[i] = v === 0x800000 ? NaN : (v > 0x800000 ? v - 0x1000000 : v) * 0.01;
      }
      tiles.set(key, h);
    }
    return tiles.get(key);
  };
  const pixel = (x, y) => tile(x >> 8, y >> 8)[(y & 255) * 256 + (x & 255)];
  return (lat, lon) => {
    const x = tileX(lon, z) * 256 - 0.5;
    const y = tileY(lat, z) * 256 - 0.5;
    const i = Math.floor(x);
    const j = Math.floor(y);
    let sum = 0;
    let weight = 0;
    for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const h = pixel(i + a, j + b);
      const w = Math.abs(1 - a - (x - i)) * Math.abs(1 - b - (y - j));
      if (!Number.isNaN(h)) {
        sum += h * w;
        weight += w;
      }
    }
    return weight > 0 ? sum / weight : 0;
  };
}
