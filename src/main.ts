import { MusicPlayer } from './music/player';
import './style.css';
import { loadOptions, saveOptions } from './options';
import * as THREE from 'three';
import earcut from 'earcut';
import type { CarInput, CarState, CityData, QualityTier } from './types';
import { buildCityMeshes } from './world/cityMesh';
import { buildLandmarks } from './world/landmarks';
import { buildProps } from './world/props';
import { buildSkyAndEnv } from './world/skyAndEnv';
import { LAYER_MAIN_ONLY, LAYER_SECONDARY_VIEWS, buildVegetation, createLeafAtlas } from './world/vegetation';
import { SUN_COLOR, SUN_DIR, SUN_INTENSITY, SunShadows, patchDaylight } from './world/atmosphere';
import { createCarModel, type CarModelHandle } from './car/carModel';
import { railBarriers } from './game/circuit';
import { buildRails } from './world/rails';
import { buildStreet } from './world/street';
import { SpatialGrid } from './car/spatialGrid';
import { buildRacingLine } from './game/racingLine';
import { CAR_SPECS } from './car/specs';
import { CarPhysics } from './car/physics';
import { ChaseCamera } from './car/camera';
import { PlanarReflection } from './fx/planarReflection';
import { buildRoadSystem } from './fx/road';
import { buildBayWater } from './fx/water';
import { createPostFx } from './fx/postFx';
import { TyreSmoke } from './fx/smoke';
import { buildCheckpoints } from './game/checkpoints';
import { GameFlow } from './game/flow';
import { trackById } from './tracks';
import { HudController } from './hud/hud';
import { SoundEngine } from './audio/engine';
import type { Garage } from './garage/garage';

declare global {
  interface Window {
    __axlr8?: {
      getStats: () => Record<string, unknown>;
      setCameraPose: (pos: [number, number, number], lookAt: [number, number, number], fov?: number) => void;
      clearCameraOverride: () => void;
      setQuality: (tier: QualityTier) => void;
      startRace: () => void;
      selectCar: (id: string) => void;
      setCarPose: (x: number, z: number, yaw: number, speedKmh?: number) => void;
      teleportToRouteIndex: (idx: number, speedKmh?: number) => void;
      setInputOverride: (input: Partial<CarInput> | null) => void;
      stepSimulation: (seconds: number, input?: Partial<CarInput>) => void;
      getCitySummary: () => Record<string, unknown>;
      setAutoPilot: (enabled: boolean) => void;
      replayIntro: () => void;
      skipIntro: () => void;
      /** Stops the live loop and draws one frame, dt seconds on. Used to record footage at an exact rate. */
      renderFrame: (dt: number, pose?: (car: { x: number; y: number; z: number; yaw: number }) => { pos: [number, number, number]; lookAt: [number, number, number]; fov?: number }) => void;
    };
  }
}

/**
 * Paved ground plane covering the city land bounds EXCEPT the real water polygons,
 * preventing any gap underneath buildings/parks while leaving bay water unobstructed.
 */
function buildLandBaseMesh(data: CityData): THREE.Mesh {
  const { minX, maxX, minZ, maxZ } = data.bounds;
  const pad = 4600; // runs out into the haze, so the land never shows an edge
  const outer = [
    minX - pad, minZ - pad,
    maxX + pad, minZ - pad,
    maxX + pad, maxZ + pad,
    minX - pad, maxZ + pad,
  ];
  const coords: number[] = [...outer];
  const holeIndices: number[] = [];

  for (const w of data.water) {
    if (w.outer.length < 6) continue;
    holeIndices.push(coords.length / 2);
    for (let i = 0; i < w.outer.length; i += 2) {
      coords.push(w.outer[i], w.outer[i + 1]);
    }
  }

  const tris = earcut(coords, holeIndices.length > 0 ? holeIndices : undefined, 2);
  const pos = new Float32Array((coords.length / 2) * 3);
  const norm = new Float32Array((coords.length / 2) * 3);
  for (let i = 0; i < coords.length / 2; i++) {
    pos[i * 3] = coords[i * 2];
    pos[i * 3 + 1] = -0.09;
    pos[i * 3 + 2] = coords[i * 2 + 1];
    norm[i * 3 + 1] = 1;
  }

  const idx: number[] = [];
  for (let i = 0; i < tris.length; i += 3) {
    const a = tris[i];
    const b = tris[i + 1];
    const c = tris[i + 2];
    const ax = coords[a * 2];
    const az = coords[a * 2 + 1];
    const bx = coords[b * 2];
    const bz = coords[b * 2 + 1];
    const cx = coords[c * 2];
    const cz = coords[c * 2 + 1];
    const crossY = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    if (crossY >= 0) idx.push(a, b, c);
    else idx.push(a, c, b);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setIndex(idx);
  geo.computeBoundingSphere();

  const mat = new THREE.MeshStandardMaterial({ color: 0x8f887c, roughness: 0.92 });
  patchDaylight(mat, (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
      float gA = texture2D(uNoise, vDayPos.xz * 0.0065).a;
      float gB = texture2D(uNoise, vDayPos.xz * 0.12).b;
      vec2 pave = vDayPos.xz / 1.8;
      vec2 pw = fwidth(pave);
      vec2 joint = smoothstep(vec2(0.48) - pw, vec2(0.495), abs(fract(pave) - 0.5)) * (1.0 - smoothstep(0.2, 0.6, max(pw.x, pw.y)));
      diffuseColor.rgb *= 0.72 + 0.40 * gB;
      diffuseColor.rgb *= 1.0 - 0.22 * max(joint.x, joint.y);
      // Banded paving: darker strips every few metres, the odd slab replaced
      vec2 bandAt = abs(fract(vDayPos.xz / 10.8) - 0.5);
      vec2 bw = fwidth(vDayPos.xz / 10.8);
      vec2 bands = smoothstep(vec2(0.42) - bw, vec2(0.42) + bw, bandAt) * (1.0 - smoothstep(0.1, 0.4, max(bw.x, bw.y)));
      diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.66, 0.60, 0.56), max(bands.x, bands.y) * 0.8);
      diffuseColor.rgb *= 0.93 + 0.14 * fract(sin(dot(floor(pave + 0.5), vec2(12.99, 78.23))) * 43758.5);
      vec3 lawn = mix(vec3(0.075, 0.135, 0.030), vec3(0.15, 0.185, 0.055), texture2D(uNoise, vDayPos.xz * 0.03).b);
      lawn *= 0.6 + 0.8 * texture2D(uNoise, vDayPos.xz * 0.4).g;
      diffuseColor.rgb = mix(diffuseColor.rgb, lawn, smoothstep(0.46, 0.47, gA));
      // Beyond the mapped square: tree cover and plots
      float away = smoothstep(-40.0, 70.0, max(max(${minX.toFixed(1)} - vDayPos.x, vDayPos.x - ${maxX.toFixed(1)}), max(${minZ.toFixed(1)} - vDayPos.z, vDayPos.z - ${maxZ.toFixed(1)})));
      vec3 far = mix(vec3(0.055, 0.095, 0.030), vec3(0.23, 0.22, 0.19), smoothstep(0.45, 0.62, texture2D(uNoise, vDayPos.xz * 0.0045).b));
      diffuseColor.rgb = mix(diffuseColor.rgb, far, away);`,
    );
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'landBaseSlab';
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  return mesh;
}

function getTitleFlyoverPose(
  t: number,
  data: CityData,
  carState: CarState,
): { position: [number, number, number]; lookAt: [number, number, number]; fov: number } {
  // Smooth loop showing the car, then the place.
  const cycle = t % 34;
  if (cycle < 9) {
    // Low dramatic orbit behind/around the parked coupe on Esplanade Bridge
    const k = cycle / 9;
    const ang = carState.yaw + Math.PI * (0.14 - k * 0.28);
    // Portrait screens are narrow: stand further back and aim at the car itself
    const portrait = window.innerHeight > window.innerWidth;
    const dist = (7.4 - k * 0.7) * (portrait ? 1.5 : 1);
    const ahead = portrait ? 1 : 30;
    const h = 1.9 + Math.sin(k * Math.PI) * 0.45;
    return {
      position: [
        carState.x + Math.sin(ang) * dist,
        h,
        carState.z + Math.cos(ang) * dist,
      ],
      // Aimed low so the car sits above the car picker
      lookAt: [
        carState.x - Math.sin(carState.yaw) * ahead,
        2.1 - (dist + ahead) * 0.18,
        carState.z - Math.cos(carState.yaw) * ahead,
      ],
      fov: 54,
    };
  } else if (!data.landmarks.some((l) => l.key === 'flyer')) {
    // Two slow drone passes above the lap, looking along the street
    const pass = cycle < 21 ? 0 : 1;
    const k = pass ? (cycle - 21) / 13 : (cycle - 9) / 12;
    const at = (f: number) => {
      const i = (f * data.route.length + data.route.length) % data.route.length;
      const a = data.route[Math.floor(i)];
      const b = data.route[(Math.floor(i) + 1) % data.route.length];
      return [a.x + (b.x - a.x) * (i % 1), a.z + (b.z - a.z) * (i % 1)];
    };
    const f = (pass ? 0.52 : 0.02) + k * 0.1;
    const [x, z] = at(f);
    const [lx, lz] = at(f + 0.09);
    const h = pass ? 62 - k * 24 : 26 + k * 34;
    return { position: [x, h, z], lookAt: [lx, 6, lz], fov: 58 };
  } else if (cycle < 18) {
    // Sweeping waterfront glide from bay center toward Marina Bay Sands + ArtScience
    const k = (cycle - 9) / 9;
    return {
      position: [-140 + k * 240, 38 + Math.sin(k * Math.PI) * 26, -65 + k * 145],
      lookAt: [380, 72, 320],
      fov: 58,
    };
  } else if (cycle < 26) {
    // Gliding past Singapore Flyer + Helix bridge toward Esplanade domes
    const k = (cycle - 18) / 8;
    const flyer = data.landmarks.find((l) => l.key === 'flyer');
    const fx = flyer ? flyer.x : 680;
    const fz = flyer ? flyer.z : -268;
    return {
      position: [fx - 260 + k * 40, 58 - k * 16, fz + 180 + k * 110],
      lookAt: [-160 + k * 340, 32, -240 + k * 220],
      fov: 60,
    };
  } else {
    // CBD skyline towering over Merlion & the circuit
    const k = (cycle - 26) / 8;
    return {
      position: [130 - k * 110, 44 + k * 28, 220 - k * 180],
      lookAt: [-340, 82, 180],
      fov: 56,
    };
  }
}

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null; // storage can be blocked
  }
}

async function boot(): Promise<void> {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const uiRoot = document.getElementById('ui-root') as HTMLElement;

  const options = loadOptions();
  const isLowParam = new URLSearchParams(window.location.search).get('quality') === 'low';
  let quality: QualityTier = isLowParam ? 'low' : options.quality;
  const motionMedia = window.matchMedia('(prefers-reduced-motion: reduce)');
  const wantsStill = () => (options.motion === null ? motionMedia.matches : !options.motion);
  let reducedMotion = wantsStill();

  const params = new URLSearchParams(window.location.search);
  const track = trackById(params.get('track'));
  document.title = `${track.name} | axlr8`;
  const res = await fetch(`./${track.file}`);
  if (!res.ok) throw new Error(`Could not load the ${track.name} map (${res.status})`);
  const data = (await res.json()) as CityData;

  // WebGL2 Renderer
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false, // the post chain does its own anti-aliasing
    powerPreference: 'high-performance',
    stencil: false,
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping; // tone mapped at the end of the post chain
  renderer.info.autoReset = false;

  const scene = new THREE.Scene();

  const camera = new THREE.PerspectiveCamera(60, 1, 0.5, 6500);
  camera.position.set(0, 650, 900);

  const skyEnv = buildSkyAndEnv(scene, renderer);
  const sun = new THREE.DirectionalLight(SUN_COLOR, SUN_INTENSITY);
  sun.position.copy(SUN_DIR);
  scene.add(sun);

  const cityMeshes = buildCityMeshes(data);
  const landBase = buildLandBaseMesh(data);
  const leafAtlas = createLeafAtlas();
  camera.layers.enable(LAYER_MAIN_ONLY);
  const landmarks = buildLandmarks(data.landmarks);
  const props = buildProps(data);
  const street = buildStreet(data, cityMeshes.fronts, props.lamps, track.banner);
  const vegetation = buildVegetation(data, leafAtlas, street.keepOut, track.palms);
  const rails = buildRails(data);
  scene.add(cityMeshes.group, landBase, vegetation.group, landmarks.group, props.group, street.group, rails.group);

  const reflection = new PlanarReflection(renderer, { planeY: 0, scale: 0.5, maxDimension: 960 });
  reflection.mirrorCamera.layers.enable(LAYER_SECONDARY_VIEWS);
  reflection.setEnabled(quality === 'high');
  // Flat ground at y <= 0 would block the mirrored camera's view up at the skyline
  for (const name of ['parks', 'routeCurbsAndDecks']) {
    const obj = cityMeshes.group.getObjectByName(name);
    if (obj) reflection.addHidden(obj);
  }
  reflection.addHidden(landBase, street.group);

  const road = buildRoadSystem(data, reflection);
  const bayWater = buildBayWater(data, reflection);
  scene.add(road.group, bayWater.group);

  let probeTick = false;
  const sunShadows = new SunShadows(renderer, leafAtlas);
  sunShadows.bakeCity(scene);

  const smoke = new TyreSmoke();
  smoke.setAmount(quality === 'high' ? 1 : 0.5);
  scene.add(smoke.mesh);

  const postFx = createPostFx(renderer, scene, camera, quality, reducedMotion);

  // Phase 2+ Car, spatial grid, physics, chase camera
  const spatialGrid = new SpatialGrid(data.buildings, [...data.barriers, ...railBarriers(data)]);
  const carPhysics = new CarPhysics(data, spatialGrid);
  const racingLine = buildRacingLine(data.route);
  let car = CAR_SPECS.find((c) => c.id === (params.get('car') ?? readStored('axlr8.car'))) ?? CAR_SPECS[0];
  carPhysics.setSpec(car);
  const carModels = new Map<string, CarModelHandle>();
  let carModel = createCarModel(renderer, car.id);
  carModels.set(car.id, carModel);
  let titleStart = 0; // the title flyover opens on the car, and returns to it when you pick another
  const chaseCamera = new ChaseCamera(camera, spatialGrid);
  chaseCamera.setReducedMotion(reducedMotion);

  {
    scene.add(carModel.group);
    const s = carPhysics.getState();
    carModel.group.position.set(s.x, s.y, s.z);
    carModel.group.rotation.y = s.yaw;
    chaseCamera.snapToState(s);
  }

  // Phase 4 Checkpoints, GameFlow, HUD, Sound
  const checkpoints = buildCheckpoints(data.checkpoints);
  if (checkpoints) {
    scene.add(checkpoints.group);
  }

  const sound = new SoundEngine(car);
  let hud: HudController | null = null;
  let flow: GameFlow | null = null;

  const keys = new Set<string>();
  let inputOverride: Partial<CarInput> | null = null;
  let autoPilot = false;
  let cameraOverride: { pos: [number, number, number]; lookAt: [number, number, number]; fov: number } | null = null;
  let lastCarX = 0;
  let lastCarZ = 0;
  let prevBestSplits: number[] | null = null;

  // Frame metrics & adaptive quality fallback
  const carPosVec = new THREE.Vector3();
  let fpsAvg = 60;
  let lowFpsTimer = 0;
  let totalCalls = 0;
  let totalTris = 0;
  let elapsed = 0;
  let lastTimeMs: number | undefined;
  let fpsSamples: number[] = [];

  // Retina at 2x costs 1.8x the pixels of 1.5x for little visible gain; step down further before losing effects.
  const RENDER_SCALES = [1.5, 1.25, 1];
  let renderScaleIdx = 0;
  let fpsBeforeDrop = 0;
  let dropCheckAt = Infinity;
  let fpsCapped = false; // display/browser caps the frame rate, so fewer pixels cannot help

  function applyPixelRatio(): void {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const dpr = quality === 'high' ? Math.min(window.devicePixelRatio || 1, RENDER_SCALES[renderScaleIdx]) : 1;
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    reflection?.resize(w * dpr, h * dpr, 1); // already physical pixels
    postFx?.resize(w, h);
  }

  function applyQuality(next: QualityTier): void {
    if (quality === next) return;
    quality = next;
    applyPixelRatio();
    reflection?.setEnabled(quality === 'high');
    bayWater?.setQuality(quality);
    postFx?.setQuality(quality);
    smoke.setAmount(quality === 'high' ? 1 : 0.5);
    hud?.setQuality(quality);
    showOptions();
    lowFpsTimer = 0;
  }

  /** What the pause screen shows is what is in force, whoever changed it. */
  function showOptions(): void {
    hud?.setOptions({ ...options, quality }, !reducedMotion);
  }

  function applyMotion(): void {
    reducedMotion = wantsStill();
    chaseCamera.setReducedMotion(reducedMotion);
    postFx?.setReducedMotion(reducedMotion);
    showOptions();
  }

  function changeOptions(change: Partial<typeof options>): void {
    Object.assign(options, change);
    saveOptions(options);
    if (change.quality) applyQuality(change.quality);
    if (change.motion !== undefined) applyMotion();
    if (change.volume !== undefined) {
      sound.setVolume(options.volume);
      if (sound.isMuted() && options.volume > 0) hud?.setMuted(sound.toggleMute());
    }
    showOptions();
  }

  function resetCar(): void {
    const cp = data.checkpoints[carPhysics.getState().checkpointIndex] ?? data.checkpoints[0];
    carPhysics.resetToCheckpoint(cp);
    lastCarX = cp.x;
    lastCarZ = cp.z;
    sound?.playReset();
  }

  /** Which side of the car the road opens out on: +1 right, -1 left. */
  function openSide(s: CarState): number {
    let best = data.route[0];
    for (const p of data.route) if ((p.x - s.x) ** 2 + (p.z - s.z) ** 2 < (best.x - s.x) ** 2 + (best.z - s.z) ** 2) best = p;
    return (best.x - s.x) * Math.cos(s.yaw) - (best.z - s.z) * Math.sin(s.yaw) >= 0 ? 1 : -1;
  }

  function selectCar(id: string): void {
    const next = CAR_SPECS.find((c) => c.id === id);
    const mode = flow?.getMode();
    if (!next || (mode !== 'title' && mode !== 'paused' && mode !== 'results')) return;
    titleStart = elapsed;
    if (next === car) return;
    car = next;
    try {
      localStorage.setItem('axlr8.car', id);
    } catch {
      // Not remembered next time; the choice still applies now
    }
    carModel.group.visible = false;
    let model = carModels.get(id);
    if (!model) {
      model = createCarModel(renderer, next.id);
      carModels.set(id, model);
      scene.add(model.group);
    }
    carModel = model;
    carModel.group.visible = true;
    carPhysics.setSpec(car);
    sound.setCar(car);
    hud?.setCar(id);
    if (inGarage) garage?.setCar(id, carModel);
    if (mode === 'paused') startNewRace(); // half a lap in one car and half in the other would not count
  }

  function startNewRace(): void {
    if (!carPhysics || !checkpoints || !flow) return;
    checkpoints.reset();
    smoke.clear();
    carPhysics.resetToCheckpoint(data.checkpoints[0]);
    const s = carPhysics.getState();
    lastCarX = s.x;
    lastCarZ = s.z;
    chaseCamera.snapToState(s);
    prevBestSplits = flow.getBestSplits();
    flow.startRace();
  }

  const music = new MusicPlayer((now) => {
    sound.setMusicPlaying(now?.playing === true);
    hud?.setMusic(now);
  });
  let garage: Garage | null = null;
  let inGarage = false;
  let garageLoading = false;

  async function openGarage(): Promise<void> {
    if (inGarage || garageLoading || flow?.getMode() !== 'title') return;
    garageLoading = true;
    try {
      if (!garage) {
        const { Garage } = await import('./garage/garage');
        garage = new Garage(renderer, canvas, sunShadows, {
          onCar: selectCar,
          onDrive: () => {
            sound.unlock();
            closeGarage();
            startNewRace();
          },
          onLeave: closeGarage,
        });
        uiRoot.append(garage.panel.element);
      }
      if (flow.getMode() !== 'title') return; // the race was started meanwhile
      inGarage = true;
      hud?.closeMenu();
      hud?.setGarage(true);
      garage.panel.setUnits(options.units);
      garage.enter(car.id, carModel);
      postFx.setScene(garage.scene, false);
      postFx.setSpeedFactor(0);
    } catch (err) {
      console.warn('[axlr8] the garage did not open:', err);
    } finally {
      garageLoading = false;
    }
  }

  function closeGarage(): void {
    if (!inGarage || !garage) return;
    inGarage = false;
    garage.leave(camera);
    for (const model of carModels.values()) scene.add(model.group);
    postFx.setScene(scene, true);
    applyPixelRatio();
    titleStart = elapsed;
    hud?.setGarage(false);
  }

  let pausedFor = 0;
  let pausedTurn = 0.72;
  const posts = [...vegetation.trunks, ...props.lamps, ...vegetation.shrubs.map((s) => ({ ...s, low: true }))];
  /** Seconds until the lap goes on, while the camera gets back behind the car. */
  let resumeIn = 0;

  {
    flow = new GameFlow(track.id, {
      onModeChange: (mode, prev) => {
        hud?.setMode(mode, flow?.getBestLapMs() ?? null);
        resumeIn = 0;
        if (mode === 'paused') {
          pausedFor = 0;
          const state = carPhysics.getState();
          pausedTurn = chaseCamera.pickShowcase(state, openSide(state), posts);
        }
        if (mode === 'countdown' || (mode === 'racing' && prev !== 'paused')) {
          if (carPhysics) {
            chaseCamera.beginBlendToChase(mode === 'countdown' ? 0.6 : 0.45);
          }
        }
        if (mode === 'results' && flow) {
          const resData = flow.getSnapshot().lastResult;
          if (resData) {
            hud?.showResults(resData, prevBestSplits);
          }
        }
      },
      onCountdownStep: (step) => {
        sound?.playCountdown(step);
        if (step === 0) {
          hud?.setCountdown(0, true);
        } else {
          hud?.setCountdown(step, false);
        }
      },
      onIntroProgress: (p) => {
        hud?.setIntroProgress(p);
      },
    });

    hud = new HudController(uiRoot, data, track, music.element, {
      onSelectCar: selectCar,
      onToggleMusic: () => {
        if (!music.toggle()) music.focusInput();
      },
      onOptions: changeOptions,
      onMenu: (open) => {
        keys.clear();
        document.body.classList.toggle('menu-open', open);
      },
      onRace: () => {
        sound?.unlock();
        startNewRace();
      },
      onResume: () => {
        sound?.unlock();
        chaseCamera.beginBlendToChase(0.45);
        resumeIn = reducedMotion ? 0.001 : 0.45;
      },
      onRestart: () => {
        sound?.unlock();
        startNewRace();
      },
      onTitle: () => {
        flow?.returnToTitle();
        if (carPhysics && data.checkpoints.length > 0) {
          carPhysics.resetToCheckpoint(data.checkpoints[0]);
        }
      },
      onPause: () => flow?.togglePause(),
      onResetCar: () => {
        resetCar();
        hud?.closeMenu();
      },
      onToggleQuality: () => changeOptions({ quality: quality === 'high' ? 'low' : 'high' }),
      onToggleMute: () => {
        sound?.unlock();
        if (sound) hud?.setMuted(sound.toggleMute());
      },
      onGarage: () => {
        sound.unlock();
        void openGarage();
      },
      onReplayIntro: () => {
        sound?.unlock();
        flow?.replayIntro();
      },
      onSkipIntro: () => {
        sound?.unlock();
        flow?.skipIntro();
      },
    });
    hud.setQuality(quality);
    hud.setMuted(false);
    hud.setCar(car.id);
    sound.setVolume(options.volume);
    showOptions();

    if (carPhysics) {
      const s = carPhysics.getState();
      lastCarX = s.x;
      lastCarZ = s.z;
    }
    const initMode = flow.startInitial();
    hud.setMode(initMode, flow.getBestLapMs());
  }

  // Initial DPR + resize setup
  applyPixelRatio();
  window.addEventListener('resize', applyPixelRatio);

  const onMotionChange = () => applyMotion();
  motionMedia.addEventListener('change', onMotionChange);

  // Input listeners
  const onKeyDown = (e: KeyboardEvent) => {
    const code = e.code;
    // A focused button handles its own Enter and Space
    if ((code === 'Enter' || code === 'Space') && (e.target instanceof HTMLButtonElement || e.target instanceof HTMLAnchorElement) && flow?.getMode() !== 'racing') return;
    if (
      code === 'ArrowUp' || code === 'ArrowDown' ||
      code === 'ArrowLeft' || code === 'ArrowRight' ||
      code === 'Space'
    ) {
      e.preventDefault();
    }
    if (e.isTrusted) sound?.unlock();

    if (e.repeat) {
      keys.add(code);
      return;
    }
    keys.add(code);

    if (flow) {
      const m = flow.getMode();
      const menuOpen = hud?.menu.isOpen() ?? false;
      if (inGarage) {
        if (code === 'Escape') closeGarage();
        else if (code === 'Enter') {
          closeGarage();
          startNewRace();
        } else if (code === 'ArrowLeft' || code === 'ArrowRight') selectCar(CAR_SPECS[(CAR_SPECS.indexOf(car) + 1) % CAR_SPECS.length].id);
        else if (code === 'KeyP') music.toggle();
        else if (code === 'KeyM') hud?.setMuted(sound.toggleMute());
        return;
      }
      if (menuOpen && (code === 'Escape' || code === 'Enter')) {
        hud?.closeMenu();
        return;
      }
      if (menuOpen && code === 'KeyR' && m === 'paused') {
        resetCar();
        hud?.closeMenu();
        return;
      }
      if (code === 'KeyQ' && m !== 'intro') {
        changeOptions({ quality: quality === 'high' ? 'low' : 'high' });
        return;
      }
      if (m === 'intro' && (code === 'Space' || code === 'Enter' || code === 'Escape')) {
        flow.skipIntro();
        return;
      }
      if (!menuOpen && m === 'title' && (code === 'Enter' || code === 'Space')) {
        startNewRace();
        return;
      }
      if (!menuOpen && m === 'title' && (code === 'ArrowLeft' || code === 'ArrowRight')) {
        const step = code === 'ArrowRight' ? 1 : CAR_SPECS.length - 1;
        selectCar(CAR_SPECS[(CAR_SPECS.indexOf(car) + step) % CAR_SPECS.length].id);
        return;
      }
      if (!menuOpen && m === 'results' && (code === 'Enter' || code === 'Space' || code === 'KeyR')) {
        startNewRace();
        return;
      }
      if (code === 'Escape') {
        if (m === 'racing' || m === 'countdown') flow.pause();
        else {
          if (m === 'paused') {
            // Second thoughts while the camera was on its way back behind the car
            resumeIn = 0;
            pausedFor = 0;
          }
          if (m !== 'intro') hud?.openMenu();
        }
        return;
      }
      if (code === 'KeyM' && sound) {
        hud?.setMuted(sound.toggleMute());
        return;
      }
      if (code === 'KeyP') {
        if (!music.toggle() && menuOpen) {
          e.preventDefault(); // or the letter lands in the box
          music.focusInput();
        }
        return;
      }
      if (code === 'KeyH') {
        hud?.toggleHudVisible();
        return;
      }
      if (code === 'KeyR' && (m === 'racing' || m === 'countdown')) {
        resetCar();
        return;
      }
    } else if (code === 'KeyR' && carPhysics) {
      const cpIdx = carPhysics.getState().checkpointIndex;
      const cp = data.checkpoints[cpIdx] ?? data.checkpoints[0];
      carPhysics.resetToCheckpoint(cp);
      chaseCamera.snapToState(carPhysics.getState());
    }
  };

  const onKeyUp = (e: KeyboardEvent) => {
    keys.delete(e.code);
  };

  const onBlur = () => {
    keys.clear();
  };

  const onFirstGesture = (e: Event) => {
    if (e.isTrusted) sound?.unlock();
    if (flow?.getMode() === 'intro') {
      flow.skipIntro();
    }
  };

  window.addEventListener('keydown', onKeyDown, { passive: false });
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  document.addEventListener('fullscreenchange', () => {
    // Browsers that keep Escape for themselves leave full screen with it; the player still meant to pause
    if (!document.fullscreenElement) flow?.pause();
  });
  canvas.addEventListener('pointerdown', onFirstGesture);

  // Simple route-following autopilot for automated lap-time verification
  function computeAutoPilotInput(s: CarState): CarInput {
    const route = data.route;
    let bestIdx = 0;
    let bestSq = Infinity;
    for (let i = 0; i < route.length; i++) {
      const dx = route[i].x - s.x;
      const dz = route[i].z - s.z;
      const d = dx * dx + dz * dz;
      if (d < bestSq) {
        bestSq = d;
        bestIdx = i;
      }
    }
    const n = route.length;
    const ahead = Math.max(1, Math.round((5 + s.speedAbs * 0.34) / 8));
    const t = (bestIdx + ahead) % n;
    let err = Math.atan2(-(racingLine.x[t] - s.x), -(racingLine.z[t] - s.z)) - s.yaw;
    while (err > Math.PI) err -= Math.PI * 2;
    while (err < -Math.PI) err += Math.PI * 2;
    const here = (bestIdx + 1) % n;
    const over = s.speedAbs - racingLine.speed[here] * 0.95;
    return {
      throttle: over > 0.5 ? 0 : over > -1.5 ? 0.45 : 1,
      brake: over > 1.2 ? Math.min(1, over * 0.3) : 0,
      steer: Math.max(-1, Math.min(1, err * 5 - s.angularVel * 0.25)),
      handbrake: false,
    };
  }

  function gatherInput(): CarInput {
    const s = carPhysics?.getState();
    if (autoPilot && s) return computeAutoPilotInput(s);

    const kbThrottle = keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0;
    const kbBrake = keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0;
    const kbLeft = keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0;
    const kbRight = keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0;
    const kbHandbrake = keys.has('Space');

    const touchInput = hud?.getTouchInput();
    let throttle = touchInput ? Math.max(kbThrottle, touchInput.throttle) : kbThrottle;
    let brake = touchInput ? Math.max(kbBrake, touchInput.brake) : kbBrake;
    let steer = touchInput && Math.abs(touchInput.steer) > 0.05 ? touchInput.steer : kbLeft - kbRight;
    let handbrake = kbHandbrake || Boolean(touchInput?.handbrake);

    if (inputOverride) {
      if (inputOverride.throttle !== undefined) throttle = inputOverride.throttle;
      if (inputOverride.brake !== undefined) brake = inputOverride.brake;
      if (inputOverride.steer !== undefined) steer = inputOverride.steer;
      if (inputOverride.handbrake !== undefined) handbrake = inputOverride.handbrake;
    }

    return { throttle, brake, steer, handbrake };
  }

  function stepFrame(dt: number, input: CarInput): void {
    const mode = flow ? flow.getMode() : 'racing';
    if (flow) {
      flow.update(dt * 1000, carPhysics ? carPhysics.getState().speedKmh : 0);
    }

    const active = flow ? flow.getMode() === 'racing' : true;
    if (carPhysics) {
      const prevState = carPhysics.getState();
      lastCarX = prevState.x;
      lastCarZ = prevState.z;

      const stepRes = carPhysics.update(dt, input, active);
      const curr = carPhysics.getState();

      if (stepRes.collided > 0.08 && active) {
        chaseCamera.addImpact(stepRes.collided);
        sound?.playCollision(stepRes.collided);
      }
      if (stepRes.autoReset) {
        sound?.playReset();
        lastCarX = curr.x;
        lastCarZ = curr.z;
      }

      if (checkpoints && active && !stepRes.autoReset) {
        const hit = checkpoints.checkCross(lastCarX, lastCarZ, curr.x, curr.z);
        if (hit && flow) {
          carPhysics.setLastCheckpoint(hit.checkpoint);
          const rec = flow.recordCheckpoint(hit.isFinish);
          sound?.playCheckpoint(hit.isFinish);
          if (!hit.isFinish) {
            hud?.showSplitToast(rec.deltaMs, rec.splitMs);
          }
        }
      }
    }
  }

  let framePose: Parameters<NonNullable<Window['__axlr8']>['renderFrame']>[1] | null = null;

  // Expose diagnostic & testing hook
  window.__axlr8 = {
    getStats: () => {
      const s = carPhysics?.getState();
      const snap = flow?.getSnapshot();
      return {
        quality,
        carLevel: Number(sound.getCarLevel().toFixed(2)),
        mode: flow?.getMode() ?? 'boot',
        fps: Number(fpsAvg.toFixed(1)),
        drawCalls: totalCalls,
        triangles: totalTris,
        chunks: cityMeshes.chunkCount,
        geometries: renderer.info.memory.geometries,
        textures: renderer.info.memory.textures,
        car: s
          ? {
              x: Number(s.x.toFixed(2)),
              z: Number(s.z.toFixed(2)),
              yaw: Number(s.yaw.toFixed(3)),
              speedKmh: Number(s.speedKmh.toFixed(1)),
              gear: s.gear,
              rpm: Number(s.rpm.toFixed(2)),
              surface: s.surface,
              drifting: s.drifting,
              street: s.streetName,
              cp: s.checkpointIndex,
            }
          : null,
        flow: snap
          ? {
              lapTimeMs: Math.round(snap.lapTimeMs),
              bestLapMs: snap.bestLapMs,
              topSpeedKmh: Math.round(snap.topSpeedKmh),
              splitsCount: snap.splitsMs.length,
            }
          : null,
        nextCheckpoint: checkpoints?.getNextIndex() ?? null,
      };
    },
    setCameraPose: (pos, lookAt, fov = 58) => {
      cameraOverride = { pos, lookAt, fov };
      camera.position.set(pos[0], pos[1], pos[2]);
      camera.fov = fov;
      camera.updateProjectionMatrix();
      camera.lookAt(lookAt[0], lookAt[1], lookAt[2]);
    },
    clearCameraOverride: () => {
      cameraOverride = null;
    },
    setQuality: (tier) => applyQuality(tier),
    startRace: () => startNewRace(),
    selectCar,
    setCarPose: (x, z, yaw, speedKmh = 0) => {
      if (!carPhysics) return;
      carPhysics.place(x, z, yaw, speedKmh / 3.6);
      chaseCamera.snapToState(carPhysics.getState());
    },
    teleportToRouteIndex: (idx, speedKmh = 0) => {
      if (!carPhysics) return;
      const pt = data.route[((idx % data.route.length) + data.route.length) % data.route.length];
      const yaw = Math.atan2(-pt.tx, -pt.tz);
      window.__axlr8?.setCarPose(pt.x, pt.z, yaw, speedKmh);
    },
    setInputOverride: (input) => {
      inputOverride = input;
    },
    stepSimulation: (seconds, override) => {
      const prev = inputOverride;
      if (override) inputOverride = override;
      const steps = Math.max(1, Math.round(seconds / (1 / 60)));
      for (let i = 0; i < steps; i++) {
        stepFrame(1 / 60, gatherInput());
      }
      inputOverride = prev;
    },
    getCitySummary: () => data.stats,
    setAutoPilot: (enabled) => {
      autoPilot = enabled;
    },
    replayIntro: () => flow?.replayIntro(),
    skipIntro: () => flow?.skipIntro(),
    renderFrame: (dt, pose) => {
      renderer.setAnimationLoop(null);
      framePose = pose ?? null;
      drawFrame((lastTimeMs ?? 0) + dt * 1000);
    },
  };

  // Pre-compile shaders cleanly synchronously (avoids KHR_parallel_shader_compile race with postprocessing EffectComposer)
  try {
    renderer.compile(scene, camera);
  } catch {
    // Ignore benign driver quirks
  }

  // Main animation loop (using THREE.Timer or performance timestamp per threejs-core r187)
  const drawFrame = (timeMs: number) => {
    // Slow frames are simulated in full: capping them would run the game in slow motion under a lying speedometer
    const dt = lastTimeMs === undefined ? 1 / 60 : Math.min(0.25, Math.max(0.001, (timeMs - lastTimeMs) / 1000));
    lastTimeMs = timeMs;
    elapsed += dt;

    // Rolling FPS measurement & adaptive quality fallback
    const instFps = 1 / dt;
    fpsSamples.push(instFps);
    if (fpsSamples.length > 30) fpsSamples.shift();
    let sum = 0;
    for (let i = 0; i < fpsSamples.length; i++) sum += fpsSamples[i];
    fpsAvg = sum / fpsSamples.length;

    if (elapsed > 3.5 && quality === 'high' && (!flow || flow.getMode() === 'racing' || flow.getMode() === 'title')) {
      const canScaleDown =
        renderScaleIdx < RENDER_SCALES.length - 1 && (window.devicePixelRatio || 1) > RENDER_SCALES[renderScaleIdx + 1];
      if (elapsed > dropCheckAt) {
        dropCheckAt = Infinity;
        if (fpsAvg < fpsBeforeDrop * 1.08) {
          fpsCapped = true;
          renderScaleIdx--;
          applyPixelRatio();
        }
      }
      if (fpsAvg < 50 && canScaleDown && !fpsCapped && dropCheckAt === Infinity) {
        lowFpsTimer += dt;
        if (lowFpsTimer > 1.5) {
          fpsBeforeDrop = fpsAvg;
          dropCheckAt = elapsed + 2;
          renderScaleIdx++;
          applyPixelRatio();
          lowFpsTimer = 0;
        }
      } else if (fpsAvg < 28) {
        lowFpsTimer += dt;
        if (lowFpsTimer > 2.8) {
          applyQuality('low');
        }
      } else {
        lowFpsTimer = 0;
      }
    }

    if (inGarage && garage) {
      const parked = carPhysics.getState();
      garage.update(dt, parked, camera, reducedMotion);
      sound.update(parked, 0, 'title', dt);
      renderer.info.reset();
      probeTick = !probeTick;
      if (quality === 'high' && probeTick) carModel.renderReflections(garage.scene);
      postFx.render(dt);
      totalCalls = renderer.info.render.calls;
      totalTris = renderer.info.render.triangles;
      return;
    }

    const input = gatherInput();
    stepFrame(dt, input);

    const interpState = carPhysics ? carPhysics.getInterpolatedState() : null;

    if (carModel && interpState) {
      carModel.group.position.set(interpState.x, interpState.y, interpState.z);
      carModel.group.rotation.y = interpState.yaw;
      carModel.update(interpState, dt);
    }

    // Camera choreography
    const mode = flow ? flow.getMode() : 'racing';
    if (framePose && interpState) cameraOverride = { fov: 50, ...framePose(interpState) };
    if (cameraOverride) {
      camera.position.set(...cameraOverride.pos);
      camera.fov = cameraOverride.fov;
      camera.updateProjectionMatrix();
      camera.lookAt(...cameraOverride.lookAt);
    } else if (interpState && (mode === 'title' || mode === 'intro' || mode === 'results')) {
      const pose = getTitleFlyoverPose(elapsed - titleStart, data, interpState);
      chaseCamera.setFlyover(pose);
    } else if (interpState && mode === 'paused' && resumeIn <= 0) {
      pausedFor += dt;
      chaseCamera.setShowcase(interpState, pausedTurn, pausedFor);
    } else if (interpState) {
      chaseCamera.update(interpState, dt, elapsed);
    }

    if (resumeIn > 0) {
      resumeIn -= dt;
      if (resumeIn <= 0) flow?.resume();
    }

    // Update animated world systems
    skyEnv.skyMesh.position.copy(camera.position);
    skyEnv.skyMesh.updateMatrix();
    vegetation.update(elapsed, camera.position, quality === 'high');
    street.update(camera.position);
    landmarks.update(elapsed);
    checkpoints?.update(elapsed);

    if (interpState) {
      carPosVec.set(interpState.x, interpState.y, interpState.z);
    }

    road.update(interpState ? carPosVec : undefined, interpState?.yaw);
    rails.update(carPosVec);
    bayWater.update(elapsed);
    postFx?.setSpeedFactor(interpState ? Math.min(1, interpState.speedKmh / 230) : 0);

    if (sound && interpState && flow) {
      sound.update(interpState, input.throttle, flow.getMode(), dt);
    }

    if (hud && flow && interpState && (mode === 'countdown' || mode === 'racing')) {
      hud.updateRacing(interpState, flow.getSnapshot(), data.checkpoints, checkpoints?.getNextIndex() ?? 1, elapsed);
    }

    // Render frame & count total draw calls across reflection + main pass
    renderer.info.reset();
    camera.updateMatrixWorld();
    if (interpState) smoke.update(interpState, carModel.wheels, mode === 'paused' ? 0 : dt, camera);
    const focusCar = interpState && camera.position.distanceTo(carPosVec) < 60;
    sunShadows.updateNear(scene, focusCar ? carPosVec.x : camera.position.x, focusCar ? carPosVec.z : camera.position.z, camera);
    // One cube face every other frame: car paint is curved enough to hide the lag
    probeTick = !probeTick;
    if (quality === 'high' && focusCar && probeTick) carModel.renderReflections(scene);
    reflection.render(scene, camera);
    postFx.render(dt);
    totalCalls = renderer.info.render.calls;
    totalTris = renderer.info.render.triangles;
  };
  renderer.setAnimationLoop(drawFrame);

  if (params.has('garage')) {
    flow.skipIntro();
    void openGarage();
  }

  // Dispose on page unload
  window.addEventListener('pagehide', () => {
    renderer.setAnimationLoop(null);
    window.removeEventListener('resize', applyPixelRatio);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
    motionMedia.removeEventListener('change', onMotionChange);
    cityMeshes.dispose();
    landmarks?.dispose();
    props?.dispose();
    skyEnv.dispose();
    road.dispose();
    bayWater?.dispose();
    vegetation.dispose();
    street.dispose();
    rails.dispose();
    leafAtlas.dispose();
    sunShadows.dispose();
    reflection?.dispose();
    postFx?.dispose();
    smoke.dispose();
    garage?.dispose();
    for (const model of carModels.values()) model.dispose();
    checkpoints?.dispose();
    hud?.dispose();
    sound?.dispose();
    renderer.dispose();
  });
}

boot().catch((err) => {
  console.error('[axlr8] fatal boot error:', err);
  const root = document.getElementById('ui-root');
  if (root) {
    root.innerHTML = `<div style="position:fixed;inset:0;display:grid;place-items:center;background:#14171a;color:#fff;font-family:sans-serif;padding:24px;text-align:center;">Failed to start axlr8: ${String(err)}</div>`;
  }
});
