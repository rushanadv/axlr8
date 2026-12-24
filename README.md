# axlr8 — Singapore Night Circuit

An arcade street-racing game set in a neon, rain-soaked Marina Bay built from real OpenStreetMap data. Opens straight from a link in the browser with zero install, zero API keys, and zero backend.

## Controls

| Action | Keyboard | Touch |
| --- | --- | --- |
| Accelerate / Brake | `W` / `S` or `↑` / `↓` | `GAS` / `BRK` |
| Steer | `A` / `D` or `←` / `→` | `←` / `→` |
| Handbrake / Drift (charges boost) | `Space` | `DRIFT` |
| Boost | `Shift` | `BOOST` |
| Reset to last checkpoint | `R` | `RST` |
| Pause | `Esc` | `PAUSE` |
| Mute / Unmute audio | `M` | `SND` |
| Hide / Show HUD | `H` | — |

- Press `Enter` or `Space` on the intro map to skip, on the title screen to start, or on the results screen to retry immediately.
- Append `?intro=1` to replay the 2-second flat-map-to-neon intro animation for recording.
- Append `?quality=low` to force Low quality mode, or `?touch=1` to preview touch controls on desktop.
- Respects `prefers-reduced-motion` (disables camera shake and chromatic aberration, softens dynamic FOV).

## Features

- **Real Marina Bay Geometry**: 1,551 OSM buildings and parts (`public/city.json`, fetched once from Overpass), Marina Bay water, Singapore River, Marina Channel, parks, Esplanade Bridge, Bayfront Bridge, and the elevated East Coast Parkway / Benjamin Sheares viaduct scenery.
- **3.74 km Anticlockwise Circuit**: Built directly from the OSM road graph respecting one-way directions: Esplanade Drive → Fullerton Road → Collyer Quay → Marina Boulevard → Bayfront Avenue → Raffles Avenue → Esplanade Drive, with 11 neon checkpoint gates and corner chevrons.
- **Original Hero Landmarks**: Procedural low-poly Marina Bay Sands (three curved towers + cantilevered Skypark deck), ArtScience Museum (10 lotus petals), rotating 165 m Singapore Flyer with 28 upright capsules, Esplanade twin spiky domes, Merlion with arcing water jet, and 12 Gardens by the Bay Supertrees.
- **Original 1980s Wedge Coupe**: Gloss-black clearcoat body, amber-yellow roof, cyan underglow, rear deck louvers, twin-post rear wing, full-width segmented red tail-light bar with brake/boost animation, spinning turbine wheels, steering front knuckles, and boost exhaust flames.
- **120 Hz Arcade Physics**: Fixed-timestep simulation with interpolated rendering, ~230 km/h top speed (~265 km/h boost), 0–100 km/h in ~3.0 s, speed-sensitive steering, drift countersteer assist, boost charging, 2D spatial-grid sliding collisions, and water/stuck auto-reset.
- **Rain, Reflections & Post-Processing**: Half-resolution planar reflection pass shared across wet road puddles and Marina Bay water, velocity-slanted instanced rain, anti-aliased procedural lit-window building shader in 240 m frustum-culled chunks, and `postprocessing` HDR mipmap bloom + ACES Filmic tone mapping + vignette + speed-gated chromatic aberration.
- **Procedural Web Audio**: Zero external audio files — 6-speed simulated engine synth, tyre screech, ambient rain bed, checkpoint chimes, boost whoosh, collision thuds, countdown beeps, and an original 104 BPM synthwave loop unlocked strictly after a user gesture.

## Measured Performance & Bundle

- **First load (production build)**: 1.67 MB raw / 525.7 KB gzipped total across all assets (including `public/city.json` at 638.9 KB raw / 137.9 KB gzipped, `three`, `postprocessing` with `SMAAEffect`, and self-hosted `Oxanium` fonts).
- **Render budget**:
  - Phase 4 High (with half-res planar reflection pass + SMAA): **60 fps**, **181–182 draw calls**, ~275k triangles.
  - Low quality fallback (no planar reflections, DPR 1.0, reduced rain): **60 fps**, **104 draw calls**, ~163k triangles.
- **Automatic fallback**: Drops from High to Low automatically if sustained frame rate dips below 28 fps after warm-up.
- **Route & lap**: 3,740 m anticlockwise circuit, 16 m+ road width, 0 building overlaps, 0 barrier intersections; optimal autopilot lap completes in **~71.3 s** at 230 km/h top speed (typical clean human laps land around **80–95 s**).

## Rebuilding City Data

Raw OpenStreetMap data is cached locally in `.cache/osm-raw.json` (gitignored). The browser app never calls Overpass.

```bash
npm install
npm run fetch-city   # downloads once from Overpass (with multi-endpoint fallback)
npm run build-city   # builds compact public/city.json using data/landmark-overrides.json
node scripts/check-map.mjs  # generates .cache/map-check.svg and checks geometry invariants
```

## Development & Build

```bash
npm run dev       # start Vite dev server
npm run build     # type-check + build production bundle into dist/
npm run preview   # preview dist/ locally
```

## Deploying

`axlr8` builds as a pure static site (`base: './'`) with no server or environment variables required.

1. Run `npm run build` to produce `dist/`.
2. Deploy `dist/` to any static host:
   - **Vercel / Netlify / Cloudflare Pages**: set build command `npm run build` and output directory `dist`.
   - **GitHub Pages**: publish the `dist/` directory (relative asset paths work under subpaths).
3. Ensure your host serves `gzip` or `brotli` compression for `city.json` and `.js` chunks.

## Data & Font Credits

- Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL).
- Display typeface: [Oxanium](https://github.com/sevmeyer/oxanium), self-hosted via `@fontsource/oxanium` (SIL OFL 1.1).
- Built with [Three.js](https://threejs.org/), [pmndrs/postprocessing](https://github.com/pmndrs/postprocessing), [earcut](https://github.com/mapbox/earcut), and [Vite](https://vite.dev/).
