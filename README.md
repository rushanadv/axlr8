# axlr8 — Race Marina Bay, Singapore

An arcade street-racing game set in a sunlit Marina Bay built from real OpenStreetMap data. Opens straight from a link in the browser with zero install, zero API keys, and zero backend.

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

- Pick a car on the title screen by clicking it or with `←` / `→`. The choice is remembered.
- Press `Enter` or `Space` on the intro map to skip, on the title screen to start, or on the results screen to retry immediately.
- Append `?intro=1` to replay the 2-second flat-map-to-3D intro animation for recording.
- Append `?quality=low` to force Low quality mode, or `?touch=1` to preview touch controls on desktop.
- Respects `prefers-reduced-motion` (disables camera shake, motion blur and chromatic aberration).

## Features

- **Real Marina Bay Geometry**: 1,551 OSM buildings and parts (`public/city.json`, fetched once from Overpass), Marina Bay water, Singapore River, Marina Channel, parks, Esplanade Bridge, Bayfront Bridge, and the elevated East Coast Parkway / Benjamin Sheares viaduct scenery.
- **3.74 km Anticlockwise Circuit**: Built directly from the OSM road graph respecting one-way directions: Esplanade Drive → Fullerton Road → Collyer Quay → Marina Boulevard → Bayfront Avenue → Raffles Avenue → Esplanade Drive, with 11 checkpoints marked by pairs of roadside flags, a truss start/finish gantry and corner chevrons.
- **Original Hero Landmarks**: Procedural low-poly Marina Bay Sands (three curved towers + cantilevered Skypark deck), ArtScience Museum (10 lotus petals), rotating 165 m Singapore Flyer with 28 upright capsules, Esplanade twin spiky domes, Merlion with arcing water jet, and 12 Gardens by the Bay Supertrees.
- **Two Original Cars**: *Wedge 88*, a black and amber 1980s V8 coupe with rear-wheel drive that slides under power, and *Meridian GT*, a red turbo flat-six with all-wheel drive that stays planted. Both have curved clearcoat bodies with live reflections of the city.
- **120 Hz Physics**: Slip-angle tyre model with weight transfer, a shared grip budget for turning and accelerating, traction and stability control, self-centring steering and countersteer help, handbrake slides, a 6-speed gearbox, boost, sliding collisions, and water/stuck auto-reset. In simulation the Wedge does 0–100 km/h in 3.6 s and 248 km/h flat out; the GT 2.4 s and 253 km/h.
- **Steady Chase Camera**: Fixed distance behind the car with a field of view that only widens from 58° to 62°.
- **Morning Light**: One sun, sky and haze model shared by every material; baked city shadows plus a sharp shadow map that follows the car; planar reflections on the bay; five facade styles with recessed windows and room interiors; asphalt with seams, patches, and rubber along the racing line; branching rain trees, palms and bougainvillea with near and far versions; camera motion blur, gentle bloom and ACES tone mapping. No downloaded models or textures.
- **Synthesised Engine Audio**: No audio files. An AudioWorklet (`public/engine-worklet.js`) models each cylinder's firing pulse through exhaust pipes, plus intake, gear whine, turbo, tyre squeal, road and wind noise. No music. Starts only after a user gesture.

## Measured Performance & Bundle

- **First load (production build)**: 1.7 MB raw / ~540 KB gzipped total (including `public/city.json` at 638.9 KB raw / 137.9 KB gzipped, `three`, `postprocessing` with `SMAAEffect`, and self-hosted `Oxanium` fonts).
- **Render budget** (time per frame on the development Mac at 1816×1362, rendering back to back; the 60 fps budget is 16.7 ms):
  - High: **3.7–4.9 ms**, 330–840 draw calls, 0.5–2M triangles across seven points on the lap.
  - Low (no planar reflections, motion blur or live car reflections): about 300 draw calls.
- **Automatic fallback**: Drops from High to Low automatically if sustained frame rate dips below 28 fps after warm-up.
- **Route & lap**: 3,740 m anticlockwise circuit, 16 m+ road width, 0 building overlaps, 0 barrier intersections; a cautious autopilot lap takes **~90 s** in the Wedge and **~87 s** in the GT with no wall contact.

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
