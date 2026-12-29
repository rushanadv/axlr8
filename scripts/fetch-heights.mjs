#!/usr/bin/env node
/**
 * Downloads ground heights for a mountain track from the Geospatial Information Authority of Japan
 * (https://maps.gsi.go.jp/development/ichiran.html#dem) and caches the tiles in .cache/heights/.
 *   node scripts/fetch-heights.mjs [track]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boxTiles } from './heights.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TRACKS = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'tracks.json'), 'utf8'));
const track = TRACKS[process.argv[2] ?? 'fuji'];
const { centerLat: lat, centerLon: lon, south, west, north, east } = track.bounds;
const dir = path.join(ROOT, '.cache', 'heights');
fs.mkdirSync(dir, { recursive: true });

// Fine tiles around the lap, coarser ones for the hills beyond, and Mt Fuji
const wanted = [
  ...boxTiles(14, Math.min(south - 0.004, lat - 0.016), Math.min(west - 0.004, lon - 0.02), Math.max(north + 0.004, lat + 0.016), Math.max(east + 0.004, lon + 0.02)),
  ...boxTiles(12, Math.min(south, lat) - 0.07, Math.min(west, lon) - 0.085, Math.max(north, lat) + 0.07, Math.max(east, lon) + 0.085),
  ...boxTiles(10, 35.24, 138.58, 35.48, 138.88),
];
let fetched = 0;
for (let i = 0; i < wanted.length; i += 6) {
  await Promise.all(wanted.slice(i, i + 6).map(async ([z, x, y]) => {
    const file = path.join(dir, `${z}-${x}-${y}.png`);
    if (fs.existsSync(file)) return;
    const res = await fetch(`https://cyberjapandata.gsi.go.jp/xyz/dem_png/${z}/${x}/${y}.png`, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`Height tile ${z}/${x}/${y}: HTTP ${res.status}`);
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    fetched++;
  }));
}
console.log(`[fetch-heights] ${wanted.length} tiles, ${fetched} downloaded`);
