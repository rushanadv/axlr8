# axlr8: race through Singapore

An arcade street-racing game on four real Singapore circuits built from OpenStreetMap data. It opens from a link in the browser, with nothing to install, no API keys and no backend.

`index.html` is the landing page, where you pick a track and a car. `play.html?track=<id>&car=<id>` is the game.

## Tracks

| Track | `track` id | Lap | Autopilot lap, GT / Wedge |
| --- | --- | --- | --- |
| Marina Bay | `marina-bay` | 3.74 km | 1:27.8 / 1:31.1 |
| Orchard Road | `orchard` | 3.61 km | 1:25.4 / 1:27.9 |
| Chinatown | `chinatown` | 2.84 km | 1:08.3 / 1:10.5 |
| Toa Payoh | `toa-payoh` | 3.78 km | 1:19.0 / 1:20.2 |

## Controls

| Action | Keyboard | Touch |
| --- | --- | --- |
| Accelerate / Brake | `W` / `S` or `↑` / `↓` | `GAS` / `BRK` |
| Steer | `A` / `D` or `←` / `→` | `←` / `→` |
| Handbrake / Drift | `Space` | `DRIFT` |
| Reset to last checkpoint | `R` | `R` |
| Pause, options and music | `Esc` | `ESC` |
| Mute / Unmute the car | `M` | `M` |
| Play / Pause music | `P` | Pause screen |
| Graphics High / Low | `Q` | `Q` |
| Hide / Show HUD | `H` | Pause screen |

- Pick a car on the title screen by clicking it or with `←` / `→`. The choice is remembered.
- Press `Enter` or `Space` on the intro map to skip, on the title screen to start, or on the results screen to retry immediately.
- Add `&intro=1` to replay the 2-second flat-map-to-3D intro animation for recording.
- Add `&quality=low` to force Low quality mode, or `&touch=1` to preview touch controls on desktop.
- Respects `prefers-reduced-motion` (disables camera shake, motion blur and chromatic aberration). **Shake and blur** on the pause screen overrides it.

## Features

- **Buildings by Type**: Pastel shophouses with shutters, tiled sills, five-foot ways and pitched clay roofs; public housing slabs with void decks, corridors, laundry and their real block numbers; malls with screens and posters. Fins, ledges, balconies and canopies near the road are real geometry.
- **Chinatown Temples**: Hand-built models of the Sri Mariamman Temple gopuram and the Buddha Tooth Relic Temple.
- **Pause Screen**: `Esc` freezes the race and swings the camera round to the car. Every key is drawn on a keyboard that lights up as you press it, and action keys can be clicked. Car, volume, graphics, km/h or mph, shake and blur, driving display, full screen, tracks and music are all there, and choices are remembered. The title screen opens the same screen as Options.
- **Tyre Smoke**: Up to 300 lit puffs that heat up with wheelslip, take sun and shade from the street, drift on the breeze, and turn to brown dust on grass.
- **Your Own Music**: Press Music and paste a Spotify song, album, playlist, artist or podcast link, or pick a playlist. It uses Spotify's embedded player, so no key is needed. Listeners signed in to Spotify hear whole songs; others get short previews. Nothing is requested from Spotify until music is chosen.
- **Real Marina Bay Geometry**: 1,551 OSM buildings and parts (`public/city.json`, fetched once from Overpass), Marina Bay water, Singapore River, Marina Channel, parks, Esplanade Bridge, Bayfront Bridge, and the elevated East Coast Parkway / Benjamin Sheares viaduct scenery.
- **Marina Bay Circuit**: Built directly from the OSM road graph respecting one-way directions: Esplanade Drive → Fullerton Road → Collyer Quay → Marina Boulevard → Bayfront Avenue → Raffles Avenue → Esplanade Drive, with 11 checkpoints marked by pairs of roadside flags, a truss start/finish gantry and corner chevrons.
- **Original Hero Landmarks**: Procedural low-poly Marina Bay Sands (three curved towers + cantilevered Skypark deck), ArtScience Museum (10 lotus petals), rotating 165 m Singapore Flyer with 28 upright capsules, Esplanade twin spiky domes, Merlion with arcing water jet, and 12 Gardens by the Bay Supertrees.
- **Two Original Cars**: *Wedge 88*, a black and amber 1980s V8 coupe with rear-wheel drive that slides under power, and *Meridian GT*, a red turbo flat-six with all-wheel drive that stays planted. Bodies are lofted from feature lines like a clay model, with flared arches, see-through glass, a driver and cabin, and live reflections of the city.
- **120 Hz Physics**: Four separately simulated tyres, each with its own load, wheel speed and grip for the surface under it (road, kerb, paving, grass). Springs and anti-roll bars give real dive, squat and roll. Torque curves, turbo lag, shift pauses, limited-slip differential, ABS and traction control; handbrake and power slides with countersteer help; impulse-based wall contact; water/stuck auto-reset. In simulation the Wedge does 0–100 km/h in 3.1 s and 263 km/h flat out; the GT 2.7 s and 272 km/h.
- **Honest Speedometer**: The dial shows true speed over the ground. Slow frames are simulated in full (up to 250 ms), so the game does not fall into slow motion under a climbing number.
- **Steady Chase Camera**: Fixed distance behind the car with a field of view that only widens from 58° to 62°.
- **Morning Light**: One sun, sky and haze model shared by every material; baked city shadows plus a sharp shadow map that follows the car; planar reflections on the bay; ten facade styles in stone, brick, terracotta, granite and glass, with recessed windows and room interiors; asphalt with seams, patches, and rubber along the racing line; branching rain trees, palms and bougainvillea with near and far versions; camera motion blur, gentle bloom and ACES tone mapping. No downloaded models or textures.
- **Street Life**: Direction signs and street plates with the real OSM road names, signals and crossings at the real junctions, shops with awnings, bus shelters, benches, parked cars, moving traffic on roads the circuit never touches, and pedestrians who step back when you come close. The shops, cars and people are invented, as are the plain blocks beyond the mapped square.
- **Synthesised Engine Audio**: No audio files. An AudioWorklet (`public/engine-worklet.js`) models each cylinder's firing pulse through exhaust pipes, plus intake, gear whine, turbo, tyre squeal, road and wind noise. It gets quieter while music plays. Starts only after a user gesture.

## Measured Performance & Bundle

- **Landing page**: about 3 MB, nearly all of it the one video clip for the selected track. Other clips load when their track is picked.
- **Game**: about 520 KB transferred, including one gzipped map (148-185 KB).
- **Render time** (development Mac, High, 1920x1200, waiting for the GPU after every frame; 60 fps allows 16.7 ms): 7-11 ms at the spots measured after warm-up on all four tracks. In a first pass straight after loading, spots ranged from 7 to 23 ms. Up to about 980 draw calls and 2.3M triangles, on Orchard Road.
- **Automatic fallback**: Drops from High to Low automatically if sustained frame rate dips below 28 fps after warm-up.
- **Laps**: the autopilot finishes every track in both cars with no wall contact. `npm run lap-data` repeats this check.

## Rebuilding City Data

Tracks are defined in `data/tracks.json`. Raw OpenStreetMap data is cached in `.cache/` (gitignored). The game never calls Overpass.

```bash
npm install
node scripts/fetch-city.mjs orchard   # download once from Overpass
node scripts/build-city.mjs orchard   # write public/orchard.json
node scripts/check-map.mjs orchard    # check geometry, draw .cache/map-check-orchard.svg
npm run lap-data                      # simulate laps and refresh the landing page's figures
```

Leave the track out for Marina Bay. A new track also needs an entry in `src/tracks.ts`, and a clip and poster in `public/landing/`.

## What Is Invented

Shop signs, traffic, people, planting, facade details and the plain blocks beyond the mapped area are invented. Buildings with no height in OpenStreetMap get an estimate, and a few towers (such as Ngee Ann City and Wisma Atria) have approximate heights set by hand. Road widths are evened out and tight junctions eased.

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
3. Ensure your host serves `gzip` or `brotli` compression for the map `.json` files and `.js` chunks.

## Data & Font Credits

- Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL).
- Landing page typeface: [Overpass](https://github.com/RedHatOfficial/Overpass), self-hosted (SIL OFL 1.1).
- Display typeface: [Oxanium](https://github.com/sevmeyer/oxanium), self-hosted via `@fontsource/oxanium` (SIL OFL 1.1).
- Built with [Three.js](https://threejs.org/), [pmndrs/postprocessing](https://github.com/pmndrs/postprocessing), [earcut](https://github.com/mapbox/earcut), and [Vite](https://vite.dev/).
