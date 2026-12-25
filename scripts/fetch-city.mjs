#!/usr/bin/env node
/**
 * Fetches OSM data for one track (default marina-bay) from the Overpass API once and
 * caches it in .cache/. Skips the download if the cache exists unless --force.
 *   node scripts/fetch-city.mjs [track]     tracks are defined in data/tracks.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CACHE_DIR = path.join(ROOT, '.cache');
const TRACKS = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'tracks.json'), 'utf8'));
const TRACK_ID = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'marina-bay';
const TRACK = TRACKS[TRACK_ID];
if (!TRACK) {
  console.error(`[fetch-city] Unknown track "${TRACK_ID}". Known: ${Object.keys(TRACKS).join(', ')}`);
  process.exit(1);
}
const OUT_FILE = path.join(CACHE_DIR, TRACK.raw);
const DETAILS_FILE = OUT_FILE.replace(/\.json$/, '-details.json');

// Slight padding so ways/relations crossing the edge keep full geometry.
const PAD = 0.0016;
const FETCH_BBOX = {
  south: +(TRACK.bounds.south - PAD).toFixed(4),
  west: +(TRACK.bounds.west - PAD).toFixed(4),
  north: +(TRACK.bounds.north + PAD).toFixed(4),
  east: +(TRACK.bounds.east + PAD).toFixed(4),
};

const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

const USER_AGENT = 'axlr8-city-builder/1.0';
const FORCE = process.argv.includes('--force');

function buildQuery(b) {
  const bbox = `${b.south},${b.west},${b.north},${b.east}`;
  return `
[out:json][timeout:60][bbox:${bbox}];
(
  way["building"];
  relation["building"];
  way["building:part"];
  relation["building:part"];
  way["highway"];
  way["natural"="water"];
  relation["natural"="water"];
  way["natural"="coastline"];
  way["waterway"~"river|canal|riverbank"];
  relation["waterway"~"river|canal|riverbank"];
  way["leisure"~"park|garden"];
  relation["leisure"~"park|garden"];
  way["landuse"~"grass|forest|park"];
  relation["landuse"~"grass|forest|park"];
  node["man_made"="tower"];
  way["man_made"="tower"];
  node["tourism"~"attraction|artwork|viewpoint"];
  way["tourism"~"attraction|artwork|theme_park"];
  relation["tourism"~"attraction|artwork"];
  node["attraction"];
  way["attraction"];
  way["bridge"];
);
out body;
>;
out skel qt;
`.trim();
}

/** Single points along the streets: trees, signals, bus stops, crossings and seats. */
function buildDetailsQuery(b) {
  return `
[out:json][timeout:50][bbox:${b.south},${b.west},${b.north},${b.east}];
(
  node["natural"="tree"];
  way["natural"="tree_row"];
  node["highway"~"^(traffic_signals|bus_stop|crossing)$"];
  node["amenity"~"^(bench|waste_basket)$"];
);
out geom;
`.trim();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchFromEndpoint(endpoint, query, attemptTimeoutMs, atLeast) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), attemptTimeoutMs);
  try {
    const body = new URLSearchParams({ data: query }).toString();
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'User-Agent': USER_AGENT,
        'Accept': 'application/json',
      },
      body,
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const snippet = text.replace(/\s+/g, ' ').slice(0, 180);
      const err = new Error(`HTTP ${res.status} ${res.statusText}: ${snippet}`);
      err.status = res.status;
      throw err;
    }
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`Invalid JSON response (${text.slice(0, 120).replace(/\s+/g, ' ')})`);
    }
    if (!Array.isArray(json.elements) || json.elements.length < atLeast) {
      throw new Error(`Unexpectedly small elements array (${json.elements?.length ?? 0})`);
    }
    if (json.remark && /timeout|out of memory|error/i.test(json.remark)) {
      throw new Error(`Overpass remark error: ${json.remark}`);
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

async function download(outFile, query, atLeast = 100) {
  if (!FORCE && fs.existsSync(outFile)) {
    const stat = fs.statSync(outFile);
    if (stat.size > 10000) {
      try {
        const existing = JSON.parse(fs.readFileSync(outFile, 'utf8'));
        if (Array.isArray(existing.elements) && existing.elements.length > 100) {
          console.log(
            `[fetch-city] ${path.basename(outFile)} exists (${(stat.size / 1024 / 1024).toFixed(2)} MB, ${existing.elements.length} elements). Skipping download (pass --force to refresh).`
          );
          return;
        }
      } catch {
        console.warn('[fetch-city] Existing cache unreadable; re-downloading.');
      }
    }
  }

  fs.mkdirSync(CACHE_DIR, { recursive: true });

  let lastErr = null;
  const maxRounds = 3;

  for (let round = 0; round < maxRounds; round++) {
    for (let i = 0; i < ENDPOINTS.length; i++) {
      const endpoint = ENDPOINTS[i];
      const timeoutMs = 65000 + round * 15000;
      console.log(`[fetch-city] Round ${round + 1}/${maxRounds} -> ${endpoint}`);
      try {
        const started = Date.now();
        const data = await fetchFromEndpoint(endpoint, query, timeoutMs, atLeast);
        const elapsed = ((Date.now() - started) / 1000).toFixed(1);
        const payload = {
          ...data,
          _axlr8_meta: {
            fetchedAt: new Date().toISOString(),
            endpoint,
            bbox: FETCH_BBOX,
          },
        };
        const tmpFile = `${outFile}.tmp`;
        fs.writeFileSync(tmpFile, JSON.stringify(payload));
        fs.renameSync(tmpFile, outFile);
        const sizeMb = (fs.statSync(outFile).size / 1024 / 1024).toFixed(2);
        console.log(
          `[fetch-city] Saved ${outFile} (${sizeMb} MB, ${data.elements.length} elements) in ${elapsed}s`
        );
        return;
      } catch (err) {
        lastErr = err;
        console.warn(`[fetch-city] Failed ${endpoint}: ${err.message}`);
        const baseDelay = err.status === 429 ? 4000 : 1500;
        const waitMs = Math.min(18000, baseDelay * Math.pow(2, round)) + Math.floor(Math.random() * 600);
        await sleep(waitMs);
      }
    }
  }

  console.error(`[fetch-city] All Overpass endpoints failed. Last error: ${lastErr?.message}`);
  process.exit(1);
}

await download(OUT_FILE, buildQuery(FETCH_BBOX));
// Mountain roads have few signals or benches to map
if (!TRACK.mountain) await download(DETAILS_FILE, buildDetailsQuery(FETCH_BBOX));
