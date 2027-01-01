# axlr8

Drive the real roads round Lake Kawaguchi and over the pass behind it, at the foot of Mt Fuji, in your browser. Nothing to install, no account.

**Play it at [axlr8.top](https://axlr8.top)**

![Six cars in the car park, in front of the name in lit letters](public/landing/garage.jpg)

The roads, street names, houses and shoreline come from OpenStreetMap, and the hills and Mt Fuji from Japan's national height survey. The scenery, the running engines and two of the six cars are generated in code, without downloaded textures. The three short recordings of an engine starting were made with ElevenLabs. It is built with TypeScript and Three.js.

## The lap

One lap is 22.4 km. It follows the lake shore, climbs through hairpins to a pass at 975 m, drops 200 m into Fujiyoshida, and comes back through a 2.5 km tunnel. The computer driver needs 8:32 to 8:49, depending on the car. That can be beaten.

A drive begins on foot, on the upper deck of a car park with all six cars in a row and Mt Fuji behind them. Walk up to the one you want, get in, start the engine and take the ramp down to the road. The clock starts at the line. `Enter` skips straight to the start.

## Controls

The game needs a computer with a keyboard. Phones are asked to switch to one.

| Action | Keyboard |
| --- | --- |
| Look around, walk | Mouse, `W` `A` `S` `D` |
| Get in the car, start the engine | `F`, `E` |
| Look closer at a car | `G` |
| Accelerate / Brake | `W` / `S` or `↑` / `↓` |
| Steer | `A` / `D` or `←` / `→` |
| Handbrake / Drift | `Space` |
| Shift up / down (manual) | `O` / `K` |
| Reset to last checkpoint | `R` |
| Pause, options and music | `Esc` |
| Mute / Unmute the car | `M` |
| Play / Pause music | `P` |
| Graphics High / Low | `Q` |
| Time of day: passing, morning, sunset or night | `L` |
| Hide or show the display | `H` |

`Esc` opens everything else: car, volume, graphics, km/h or mph, full screen, and Spotify. Ten songs are ready to pick, five fast and five slow, and any other Spotify link can be pasted in. Signed-in listeners hear whole songs, others get previews. The car gets quieter while a song plays.

There are six cars, each with its own engine sound and handling:

| Car | Engine | Driven wheels | Character |
| --- | --- | --- | --- |
| Wedge 88 | V8 | Rear | Loose and loud |
| Meridian GT | Turbo flat-six | All | Planted and quick |
| Apex GT90 | Race engine | Rear | Huge grip, and it bites if you are clumsy |
| Kestrel R10 | V10 | All | Does everything well |
| Vandal V12 | V12 | Rear | Sharp, and very fast in a straight line |
| Razor 63 | V12 | All | The most grip, and it never shuts up |

Press `G` beside a car to turn it round, blow smoke over them in the wind tunnel and see where the air presses on the body.

## Run it locally

```bash
npm install
npm run dev
```

`npm run build` type-checks and writes a static site to `dist/`. Any static host will do. There is no server and there are no environment variables.

Useful address options for `play.html`:

- `?car=gt` starts in front of that car
- `&garage` opens the close-up view of the cars
- `&quality=low` starts on low graphics

## How it works

| Where | What |
| --- | --- |
| `scripts/` | Turns OpenStreetMap and height data into one map file |
| `src/car/physics.ts` | 120 Hz car physics: four tyres, each with its own load, wheel speed and grip |
| `src/world/` | Rails, plants, light and shadow |
| `src/world/mountain/` | Hills, forest, tunnels, houses, the pagoda and gates, built square by square in a worker as you get near |
| `src/fx/` | Road surface, water, smoke and post-processing |
| `public/engine-worklet.js` | Engine sound, built up from each cylinder's firing pulse |
| `src/garage/` | Wind tunnel: the hall, smoke lines, pressure colours and its controls |
| `src/hud/`, `src/music/` | Driving display, pause screen and Spotify player |

The map is cut into squares of 480 m. Only the squares near the car are built in full; further off there is a plain version, and beyond that the haze hides what is not drawn. On the development Mac the middle frame takes about 9 ms on high graphics at 2160x1350. If the frame rate stays low, the game reduces resolution first and effects second.

## Change the map

The lap is defined in `data/tracks.json`. Raw map and height data is cached in `.cache/` (gitignored). The game itself never calls either service.

```bash
npm install
node scripts/fetch-city.mjs        # download once from Overpass
node scripts/fetch-heights.mjs     # height tiles from the Geospatial Information Authority of Japan
node scripts/build-mountain.mjs fuji   # write public/fuji.json
npm run lap-data                   # simulate laps and refresh the lap times
npm run pack-cars -- razor selva.glb   # turn a source car model into public/cars/razor.glb
npm run airflow                    # blow air over the cars again after changing their shape (5 minutes)
```

## What is real and what is not

The road's course, the side roads, the outlines of the houses, the lake, the hills and Mt Fuji are real. The road is 22 m wide, which is wider than the real one, and the tightest bends are eased so that you can take them at speed. Slopes are smoothed, some of the road has been moved into tunnels, and houses that stood in the way are left out. The glass rails, the faces of the houses, the power lines and the planting are invented, and the pagoda and gates do not stand where the real ones do. There is no traffic.

## Contributing

Bug reports and pull requests are welcome. For a driving or graphics problem, please say where on the lap, and which car, browser and device.

## Contributors

- [Rushan](https://github.com/rushanadv): made axlr8
- [Daksh Singh](https://github.com/DakshSingh-GitHub): manual gearbox

## Licence and credits

The code is under the [MIT licence](LICENSE). The map files (`public/*.json`) are derived from OpenStreetMap and stay under the [ODbL](https://opendatacommons.org/licenses/odbl/).

- Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) (ODbL).
- Heights: [GSI elevation tiles](https://maps.gsi.go.jp/development/ichiran.html), Geospatial Information Authority of Japan, processed.
- Vandal V12 is a changed version of [Fictional Supercar - V12 Goblin](https://sketchfab.com/3d-models/fictional-supercar-v12-goblin-0a20e49ad5774d778567cb5c3f345786) by ollitei, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- Razor 63 is a changed version of [Selva Hypercar Concept](https://sketchfab.com/3d-models/selva-hypercar-concept-by-max-hordin-2019-e426a6e57b364b3fa6c29775c72cac05) by Max Hordin, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- Kestrel R10 began as a public domain (CC0) concept car by Unity Fan.
- Landing page typeface: [Overpass](https://github.com/RedHatOfficial/Overpass), self-hosted (SIL OFL 1.1).
- Display typeface: [Oxanium](https://github.com/sevmeyer/oxanium), self-hosted via `@fontsource/oxanium` (SIL OFL 1.1).
- Built with [Three.js](https://threejs.org/), [pmndrs/postprocessing](https://github.com/pmndrs/postprocessing), [earcut](https://github.com/mapbox/earcut), and [Vite](https://vite.dev/).
