# axlr8

Race on real roads in Singapore and Japan, in your browser. Nothing to install, no account.

**Play it at [axlr8.top](https://axlr8.top)**

![The Marina Bay track](public/landing/marina-bay.jpg)

The roads, junctions, street names and building outlines come from OpenStreetMap, and Hakone's hills from Japan's national height survey. The city, engine sound and two of the three cars are generated in code: there are no downloaded textures or audio files. It is built with TypeScript and Three.js.

## Tracks

| Track | `track` id | Lap | Autopilot lap, GT / Wedge |
| --- | --- | --- | --- |
| Hakone, Japan | `hakone` | 5.24 km, 153 m of climbing | 2:32.7 / 2:35.3 |
| Marina Bay | `marina-bay` | 3.71 km | 1:25.1 / 1:27.4 |
| Orchard Road | `orchard` | 3.60 km | 1:22.7 / 1:24.8 |

The lap times are from the computer driver. They can be beaten.

## Controls

| Action | Keyboard | Touch |
| --- | --- | --- |
| Accelerate / Brake | `W` / `S` or `↑` / `↓` | `GAS` / `BRK` |
| Steer | `A` / `D` or `←` / `→` | `←` / `→` |
| Handbrake / Drift | `Space` | `DRIFT` |
| Shift up / down (manual) | `O` / `K` | `+` / `−` |
| Reset to last checkpoint | `R` | `R` |
| Pause, options and music | `Esc` | `ESC` |
| Mute / Unmute the car | `M` | `M` |
| Play / Pause music | `P` | Pause screen |
| Graphics High / Low | `Q` | `Q` |
| Hide / Show HUD | `H` | Pause screen |

`Esc` opens everything else: car, volume, graphics, km/h or mph, full screen, and Spotify. Paste a Spotify link to drive to your own music. Signed-in listeners hear whole songs, others get previews. The car gets quieter while a song plays.

There are three cars. The **Wedge 88** is a rear-wheel-drive V8 that slides when you ask for too much. The **Meridian GT** is a turbo flat-six with all-wheel drive, quicker and calmer. Open **Garage** on the start screen to walk round them, blow smoke over them in the wind tunnel and see where the air presses on the body.

## Run it locally

```bash
npm install
npm run dev
```

`npm run build` type-checks and writes a static site to `dist/`. Any static host will do. There is no server and there are no environment variables.

Useful address options for `play.html`:

- `?track=orchard&car=gt` opens a track and car directly
- `&garage` goes straight to the garage
- `&quality=low` starts on low graphics
- `&touch=1` shows the touch controls on a computer
- `&intro=1` replays the map intro

## How it works

| Where | What |
| --- | --- |
| `scripts/` | Turns OpenStreetMap data into one JSON file per track |
| `src/car/physics.ts` | 120 Hz car physics: four tyres, each with its own load, wheel speed and grip |
| `src/world/` | Buildings, streets, trees, landmarks and light |
| `src/world/mountain/` | Hakone: hills, forest, tunnel, bridges and houses |
| `src/fx/` | Road surface, water, smoke and post-processing |
| `public/engine-worklet.js` | Engine sound, built up from each cylinder's firing pulse |
| `src/garage/` | Wind tunnel: the hall, smoke lines, pressure colours and its controls |
| `src/hud/`, `src/music/` | Driving display, pause screen and Spotify player |

On the development Mac a frame takes 7 to 11 ms on high graphics at 1920x1200, once the track has warmed up. If the frame rate stays low, the game reduces resolution first and effects second.

## Change or add a track

Tracks are defined in `data/tracks.json`. Raw OpenStreetMap data is cached in `.cache/` (gitignored). The game never calls Overpass.

```bash
npm install
node scripts/fetch-city.mjs orchard   # download once from Overpass
node scripts/build-city.mjs orchard   # write public/orchard.json
node scripts/check-map.mjs orchard    # check geometry, draw .cache/map-check-orchard.svg
npm run lap-data                      # simulate laps and refresh the landing page's figures
npm run landing-maps                  # redraw the landing page's flat maps
npm run airflow                       # blow air over the cars again after changing their shape (5 minutes)
```

A track with hills is built from height data as well. These steps replace `build-city.mjs` and `check-map.mjs`:

```bash
node scripts/fetch-heights.mjs hakone   # height tiles from the Geospatial Information Authority of Japan
node scripts/build-mountain.mjs hakone  # write public/hakone.json, draw .cache/map-hakone.svg
```

Leave the track out for Marina Bay. A new track also needs an entry in `src/tracks.ts`, and a clip, poster, flat map and overhead picture in `public/landing/`.

## What is real and what is not

Buildings without a height in OpenStreetMap get an estimate, and a few towers were set by hand. Trees, crossings, traffic lights, bus stops and benches stand where the map has them, with extra planting where it has none.

The road itself is wider than the real one, mostly 20 to 24 m, and the tightest junctions are eased so that you can take them at speed. A few buildings are trimmed or left out to make room. The glass rails, shop signs, facade details and the plain blocks beyond the mapped area are invented. There is no traffic.

In Hakone the road's course and climbs, the hills, the lake, the side roads, the houses' outlines and Mt Fuji are real. The hairpins are opened up and the slopes smoothed. The tunnel, the rock shed, the three bridges overhead, the power lines and the planting are invented.

## Contributing

Bug reports and pull requests are welcome. For a driving or graphics problem, please say which track, car, browser and device.

## Contributors

- [Rushan](https://github.com/rushanadv): made axlr8
- [Daksh Singh](https://github.com/DakshSingh-GitHub): manual gearbox

## Licence and credits

The code is under the [MIT licence](LICENSE). The map files (`public/*.json`) are derived from OpenStreetMap and stay under the [ODbL](https://opendatacommons.org/licenses/odbl/).

- Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL).
- Hakone heights: [GSI elevation tiles](https://maps.gsi.go.jp/development/ichiran.html), Geospatial Information Authority of Japan, processed.
- Landing page typeface: [Overpass](https://github.com/RedHatOfficial/Overpass), self-hosted (SIL OFL 1.1).
- Display typeface: [Oxanium](https://github.com/sevmeyer/oxanium), self-hosted via `@fontsource/oxanium` (SIL OFL 1.1).
- Built with [Three.js](https://threejs.org/), [pmndrs/postprocessing](https://github.com/pmndrs/postprocessing), [earcut](https://github.com/mapbox/earcut), and [Vite](https://vite.dev/).
