import { rememberedSong, rememberSong } from './music/drive';
import { MusicPlayer } from './music/player';
import './style.css';
import { loadOptions, nextLight, saveOptions } from './options';
import * as THREE from 'three';
import type { CarInput, CarState, CityData, QualityTier } from './types';
import { buildMountain } from './world/mountain';
import { buildSkyAndEnv } from './world/skyAndEnv';
import { LAYER_MAIN_ONLY, LAYER_SECONDARY_VIEWS, createLeafAtlas } from './world/vegetation';
import { SUN_DIR, SunShadows, sunUniforms } from './world/atmosphere';
import { Daytime, MOMENTS } from './world/daytime';
import { Arrival } from './game/arrival';
import type { ParkedCar } from './world/mountain/carPark';
import { BAY_PART, GATE_PART, LOT, Lot } from './game/lot';
import { DriftScore } from './game/drift';
import { EndlessDrive } from './game/endless';
import { Ghost } from './game/ghost';
import { carBest, challengeFrom, challengeLink, medalFor, nextMedal, saveCarLap, type Medal } from './game/medals';
import { createCarModel, type CarModelHandle } from './car/carModel';
import { railBarriers } from './game/circuit';
import { buildRails } from './world/rails';
import { SpatialGrid } from './car/spatialGrid';
import { buildRacingLine } from './game/racingLine';
import { CAR_SPECS } from './car/specs';
import { CarPhysics } from './car/physics';
import { ChaseCamera } from './car/camera';
import { PlanarReflection } from './fx/planarReflection';
import { buildRoadSystem } from './fx/road';
import { buildLake } from './fx/water';
import { closeSideRoads } from './game/closedRoads';
import { warmUp } from './fx/warmUp';
import { Pacing } from './fx/pacing';
import { createPostFx } from './fx/postFx';
import { TyreSmoke } from './fx/smoke';
import { buildCheckpoints } from './game/checkpoints';
import { GameFlow, formatLapTime } from './game/flow';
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
      setAutoPilot: (enabled: boolean) => void;
      enterLot: (carId?: string) => void;
      /** Stops the live loop and draws one frame, dt seconds on. Used to record footage at an exact rate. */
      renderFrame: (dt: number, pose?: (car: { x: number; y: number; z: number; yaw: number }) => { pos: [number, number, number]; lookAt: [number, number, number]; fov?: number }) => void;
    };
  }
}

/** Height of the road averaged over a long stretch, so that a drone pass does not bob with every rise. */
function flightHeight(data: CityData, f: number): number {
  const n = data.route.length;
  const reach = Math.round((300 / data.routeLength) * n);
  const at = f * n;
  let sum = 0;
  for (let k = -reach; k < reach; k++) {
    const i = Math.floor(at) + k + n;
    const a = data.route[i % n].y ?? 0;
    sum += a + ((data.route[(i + 1) % n].y ?? 0) - a) * (at % 1);
  }
  return sum / (2 * reach);
}

function getFlyoverPose(
  t: number,
  data: CityData,
  carState: CarState,
): { position: [number, number, number]; lookAt: [number, number, number]; fov: number } {
  // Smooth loop showing the car, then the place.
  const cycle = t % 34;
  if (cycle < 9) {
    // Low orbit behind and around the parked car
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
        carState.y + h,
        carState.z + Math.cos(ang) * dist,
      ],
      // Aimed low, so that the car sits above the results
      lookAt: [
        carState.x - Math.sin(carState.yaw) * ahead,
        carState.y + 2.1 - (dist + ahead) * 0.18,
        carState.z - Math.cos(carState.yaw) * ahead,
      ],
      fov: 54,
    };
  }
  // Two slow drone passes along the road on either side of the start line, where the scenery is already loaded
  const pass = cycle < 21 ? 0 : 1;
  const k = pass ? (cycle - 21) / 13 : (cycle - 9) / 12;
  const at = (f: number) => {
    const i = (f * data.route.length + data.route.length) % data.route.length;
    const a = data.route[Math.floor(i)];
    const b = data.route[(Math.floor(i) + 1) % data.route.length];
    return [a.x + (b.x - a.x) * (i % 1), a.z + (b.z - a.z) * (i % 1), a.y ?? 0];
  };
  const f = ((pass ? -620 : 40) + k * 480) / data.routeLength;
  const [x, z] = at(f);
  const [lx, lz, ly] = at(f + 430 / data.routeLength);
  const h = (pass ? 58 - k * 24 : 22 + k * 34) + flightHeight(data, f);
  return { position: [x, h, z], lookAt: [lx, 10 + ly, lz], fov: 58 };
}

const WALKING: ReadonlySet<string> = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown']);

/** Roughly how each car's paint looks in a mirror. */
const PAINTS = { wedge: 0x17191d, gt: 0xa5151a, apex: 0x0d4a2d, kestrel: 0x7d0f18, vandal: 0x14289a, razor: 0xd99a08 } as const;

/** Stands the car on the road, tilted with it. */
function setOnRoad(group: THREE.Object3D, s: CarState): void {
  const sin = Math.sin(s.yaw);
  const cos = Math.cos(s.yaw);
  group.position.set(s.x, s.y, s.z);
  group.rotation.set(Math.atan(-s.slopeX * sin - s.slopeZ * cos), s.yaw, Math.atan(s.slopeX * cos - s.slopeZ * sin), 'YXZ');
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
  void import('./car/fileCars').then((m) => m.fetchCars()); // while the map is on its way
  const res = await fetch(`./${track.file}`);
  if (!res.ok) throw new Error(`Could not load the ${track.name} map (${res.status})`);
  const data = (await res.json()) as CityData;
  data.roads = closeSideRoads(data);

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

  const day = new Daytime();
  if (options.light !== 'moving') day.set(MOMENTS[options.light]);
  SUN_DIR.copy(day.way);
  const skyEnv = buildSkyAndEnv(scene, renderer);
  const skyLight = scene.environmentIntensity;
  const sun = new THREE.DirectionalLight(0xffffff, 1);
  scene.add(sun);

  const leafAtlas = createLeafAtlas();
  camera.layers.enable(LAYER_MAIN_ONLY);
  const place = buildMountain(data, leafAtlas, renderer);
  camera.far = place.viewDistance;
  const rails = buildRails(data);
  scene.add(place.group, rails.group);

  // The height data asks for its source to be shown as well
  document.getElementById('osm-credit')!.textContent = '© OpenStreetMap contributors, heights: GSI Japan';
  const reflection = new PlanarReflection(renderer, { planeY: data.waterY, scale: 0.5, maxDimension: 960 });
  reflection.mirrorCamera.layers.enable(LAYER_SECONDARY_VIEWS);
  reflection.setEnabled(quality === 'high');
  reflection.addHidden(...place.notReflected);

  const road = buildRoadSystem(renderer, data, reflection, place.ground);
  const lake = buildLake(data, reflection);
  scene.add(road.group, lake.group);

  let probeTick = false;
  /** Seconds until the sky's reflections may be taken again, and whether the light has changed since. */
  let skyStale = 2.5;
  let skyAged = false;
  /** Whether the mirror holds a picture for the lake from the last frame or two. */
  let lakeMirrored = false;
  const sunShadows = new SunShadows(renderer, leafAtlas);

  const smoke = new TyreSmoke();
  smoke.setAmount(quality === 'high' ? 1 : 0.5);
  scene.add(smoke.mesh);

  const lot = new Lot(data.route);
  const postFx = createPostFx(renderer, scene, camera, quality, reducedMotion, lot);

  // Phase 2+ Car, spatial grid, physics, chase camera
  const spatialGrid = new SpatialGrid([...data.buildings, ...place.walls, ...lot.columnWalls(), ...lot.parkedCars()], [...railBarriers(data), ...lot.barriers()]);
  const carPhysics = new CarPhysics(data, spatialGrid);
  const racingLine = buildRacingLine(data.route);
  let car = CAR_SPECS.find((c) => c.id === (params.get('car') ?? readStored('axlr8.car'))) ?? CAR_SPECS[0];
  carPhysics.setSpec(car);
  carPhysics.setManual(options.transmission === 'manual');
  const carModels = new Map<string, CarModelHandle>();
  // All of them stand in the car park. One that fails to load leaves its bay empty
  const buildCar = async (id: typeof car.id): Promise<CarModelHandle> =>
    id === 'wedge' || id === 'gt' ? createCarModel(renderer, id) : (await import('./car/fileCars')).loadCar(renderer, id);
  await Promise.all(CAR_SPECS.map(async ({ id }) => {
    try {
      carModels.set(id, await buildCar(id));
    } catch (err) {
      console.warn(`[axlr8] ${id} did not load:`, err);
    }
  }));
  if (!carModels.has(car.id)) car = CAR_SPECS[0];
  carPhysics.setSpec(car);
  let carModel = carModels.get(car.id)!;
  const bays = new Map(CAR_SPECS.flatMap(({ id }, i) => (carModels.has(id) ? [[id as string, LOT.bays[i] as number] as const] : [])));
  let flyoverStart = 0;
  const chaseCamera = new ChaseCamera(camera, spatialGrid);
  chaseCamera.setReducedMotion(reducedMotion);
  chaseCamera.setGround(place.ground);

  {
    for (const model of carModels.values()) scene.add(model.group);
    const s = carPhysics.getState();
    setOnRoad(carModel.group, s);
    chaseCamera.snapToState(s);
  }

  // Phase 4 Checkpoints, GameFlow, HUD, Sound
  const checkpoints = buildCheckpoints(data.checkpoints);
  if (checkpoints) {
    scene.add(checkpoints.group);
  }

  const challenge = challengeFrom(params);
  const drift = new DriftScore(track.id);
  const drive = new EndlessDrive(data.route, data.routeLength);
  /** Whether this drive has no finish. Someone who was sent a time to beat starts on a lap. */
  let endless = challenge === null;
  let medalBefore: Medal | null = null;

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

  const pacing = new Pacing();

  function applyPixelRatio(): void {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const dpr = quality === 'high' ? pacing.sharpness(window.devicePixelRatio || 1) : 1;
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    reflection?.resize(w * dpr, h * dpr, 1); // already physical pixels
    postFx?.resize(w, h);
  }

  function applyQuality(next: QualityTier, unasked = false): void {
    if (quality === next) return;
    quality = next;
    applyPixelRatio();
    reflection?.setEnabled(quality === 'high');
    lake?.setQuality(quality);
    postFx?.setQuality(quality);
    smoke.setAmount(quality === 'high' ? 1 : 0.5);
    hud?.setQuality(quality, unasked);
    showOptions();
    lowFpsTimer = 0;
    pacing.restart();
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
    const next = { ...change };
    const mode = flow?.getMode();
    if (next.transmission !== undefined && !inLot && !endless && (mode === 'countdown' || mode === 'racing' || mode === 'paused')) {
      delete next.transmission;
    }
    Object.assign(options, next);
    saveOptions(options);
    if (next.quality) applyQuality(next.quality);
    if (next.motion !== undefined) applyMotion();
    if (next.light !== undefined) setLight();
    if (next.transmission !== undefined) carPhysics.setManual(!autoPilot && options.transmission === 'manual');
    if (next.volume !== undefined) {
      sound.setVolume(options.volume);
      if (sound.isMuted() && options.volume > 0) hud?.setMuted(sound.toggleMute());
    }
    showOptions();
  }

  /** Puts the sun where the player wants it. */
  function setLight(): void {
    // Time that passes goes on from where it stood
    if (options.light !== 'moving') day.set(MOMENTS[options.light]);
    skyAged = true;
    skyStale = 0;
  }

  /** Lights the world for this moment. The sky's reflections are taken again only now and then. */
  function light(dt: number, car: CarState | null, lamps: boolean): void {
    if (endless && options.light === 'moving' && !inLot && flow?.getMode() === 'racing') {
      day.advance(dt);
      skyAged = true;
    }
    sun.position.copy(SUN_DIR);
    const c = sunUniforms.uSunColor.value;
    sun.color.setRGB(c.x, c.y, c.z);
    skyStale -= dt;
    if (skyStale <= 0 && skyAged) {
      skyEnv.refresh();
      skyAged = false;
      skyStale = 2.5;
    }
    const night = sunUniforms.uNight.value;
    postFx.setNight(night);
    if (!car) return;
    sunUniforms.uBeam.value.set(car.x, car.y, car.z, lamps ? 9 * THREE.MathUtils.smoothstep(night, 0.3, 1) * sunUniforms.uShelter.value : 0);
    sunUniforms.uBeamWay.value.set(-Math.sin(car.yaw), -Math.cos(car.yaw));
  }

  function resetCar(): void {
    if (inLot) {
      parkCar();
      return;
    }
    const cp = endless ? drive.spot(carPhysics.getState()) : data.checkpoints[carPhysics.getState().checkpointIndex] ?? data.checkpoints[0];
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

  /** What there is to go for: a friend's time first, then the next medal in this car. */
  function showGoal(id = car.id): void {
    const best = carBest(track.id, id);
    hud?.setGoal({ medal: medalFor(track.id, id, best), next: nextMedal(track.id, id, best), challenge });
  }

  function selectCar(id: string): void {
    const next = CAR_SPECS.find((c) => c.id === id);
    const model = carModels.get(id);
    const mode = flow?.getMode();
    if (!next || !model || mode === 'racing' || mode === 'countdown') return;
    if (next !== car) {
      car = next;
      try {
        localStorage.setItem('axlr8.car', id);
      } catch {
        // Not remembered next time; the choice still applies now
      }
      carModel = model;
      carPhysics.setSpec(car);
      sound.setCar(car);
      hud?.setCar(id);
      showGoal();
      shapeGhost();
      showCars();
      if (inGarage) garage?.setCar(id, carModel);
    } else if (mode === 'paused' && !inLot) return;
    if (mode !== 'paused') return;
    if (inLot) enterLot(id);
    else if (endless) chaseCamera.snapToState(carPhysics.getState());
    else startNewRace(); // half a lap in one car and half in the other would not count
  }

  /** Only yours is on the road; the others wait in the car park. */
  function showCars(): void {
    for (const model of carModels.values()) model.group.visible = model === carModel || (inLot && !inGarage);
  }

  let ghostCar = '';
  /** The ghost borrows the shape of the car being driven. */
  function shapeGhost(): void {
    if (ghostCar === car.id) return;
    ghostCar = car.id;
    carModel.update(carPhysics.getState(), 0);
    ghost.setShape(carModel.group);
  }

  function startNewRace(quick = false): void {
    if (!carPhysics || !checkpoints || !flow) return;
    endless = false;
    leaveLot();
    readyLap();
    carPhysics.resetToCheckpoint(data.checkpoints[0]);
    const s = carPhysics.getState();
    lastCarX = s.x;
    lastCarZ = s.z;
    chaseCamera.snapToState(s);
    flow.startRace(quick);
    music.release();
  }

  /** Out on the road with no finish line: from where the car is, or already rolling from the start when still in the car park. */
  function startDrive(): void {
    if (!flow) return;
    endless = true;
    if (inLot) {
      leaveLot();
      const cp = data.checkpoints[0];
      carPhysics.resetToCheckpoint(cp);
      carPhysics.place(cp.x, cp.z, cp.yaw, 17);
      chaseCamera.snapToState(carPhysics.getState());
    }
    readyLap();
    drive.start();
    flow.startRolling(false);
    music.release();
  }

  /** Everything that counts from the start of a lap. */
  function readyLap(): void {
    if (!flow) return;
    ghost.start();
    drift.reset();
    shapeGhost();
    medalBefore = medalFor(track.id, car.id, carBest(track.id, car.id));
    checkpoints?.reset();
    checkpoints?.setFlags(!endless);
    smoke.clear();
    prevBestSplits = flow.getBestSplits();
  }

  // ---------------- The car park, where a drive begins ----------------
  let inLot = false;
  const arrival = new Arrival(lot, spatialGrid, bays, {
    onNear: (id) => {
      const near = CAR_SPECS.find((c) => c.id === id);
      if (near) showGoal(near.id);
      hud?.setCard(id);
    },
    onChoose: (id) => {
      selectCar(id);
      parkCar();
      setSolid(id);
    },
    onPrompt: (rows) => hud?.setPrompt(rows),
    onFade: (dark) => hud?.setFade(dark),
    onStep: (left) => sound.playStep(left),
    onDoor: () => {
      if (document.pointerLockElement) document.exitPointerLock();
      sound.playDoor();
    },
    onStarter: () => sound.playStart(),
    onEngine: () => {
      chaseCamera.beginBlendToChase(reducedMotion ? 0.2 : 1.5);
      hud?.setDriving(true);
      music.release();
    },
  });

  /** The cars you did not take. */
  const waiting: ParkedCar[] = [];

  /** Puts every car in its bay, and yours last so that it is the one that moves. */
  function standCars(): void {
    waiting.length = 0;
    const mine = car.id;
    for (const [id, model] of [...carModels].sort(([a], [b]) => Number(a === mine) - Number(b === mine))) {
      placeInBay(id);
      const s = carPhysics.getState();
      setOnRoad(model.group, s);
      model.update(s, 1);
      setOnRoad(model.group, s);
      if (id !== mine) waiting.push({ x: s.x, y: s.y, z: s.z, yaw: s.yaw, tint: PAINTS[id as keyof typeof PAINTS] });
    }
  }

  function placeInBay(id: string): void {
    const [x, z] = lot.at(bays.get(id)!, LOT.bayAt);
    carPhysics.resetToCheckpoint(data.checkpoints[0]);
    carPhysics.place(x, z, lot.yaw(0, -1), 0);
  }

  function parkCar(): void {
    standCars();
    const s = carPhysics.getState();
    lastCarX = s.x;
    lastCarZ = s.z;
    chaseCamera.snapToState(s);
  }

  /** Parked cars can be walked and driven into, but not the one you are in. */
  function setSolid(driven: string | null): void {
    CAR_SPECS.forEach(({ id }, i) => spatialGrid.setPart(BAY_PART + i, inLot && bays.has(id) && id !== driven));
  }

  function lockPointer(): void {
    if (!canvas.requestPointerLock || document.pointerLockElement) return;
    // Refused without a recent click or key press; dragging still turns the head
    void Promise.resolve(canvas.requestPointerLock()).catch(() => {});
  }

  function setLot(on: boolean): void {
    inLot = on;
    rails.setGate(on);
    spatialGrid.setPart(GATE_PART, !on);
    setSolid(null);
    showCars();
    sound.setIndoors(on);
  }

  /** On foot in the car park: in front of `id`, or where the whole row can be seen. */
  function enterLot(id?: string): void {
    if (!flow) return;
    setLot(true);
    drive.keep();
    endless = challenge === null;
    readyLap();
    parkCar();
    hud?.setFade(1);
    hud?.setDriving(false);
    arrival.still = reducedMotion;
    arrival.begin(id);
    flow.enterLot();
  }

  function leaveLot(): void {
    if (!inLot) return;
    setLot(false);
    if (document.pointerLockElement) document.exitPointerLock();
    hud?.setPrompt([]);
    hud?.setFade(0);
  }

  const turnHead = (e: PointerEvent) => {
    if (inLot && flow?.getMode() === 'lot' && (document.pointerLockElement === canvas || e.buttons & 1)) arrival.look(e.movementX, e.movementY);
  };
  canvas.addEventListener('pointermove', turnHead);
  canvas.addEventListener('click', () => {
    if (inLot && flow?.getMode() === 'lot' && arrival.phase === 'walk') lockPointer();
  });
  document.addEventListener('pointerlockchange', () => {
    // Escape gives the pointer back before the game hears of it
    arrival.looking = document.pointerLockElement === canvas;
    if (!arrival.looking && inLot && !inGarage && arrival.phase === 'walk') flow?.pause();
  });

  const music = new MusicPlayer((now) => {
    sound.setMusicPlaying(now?.playing === true);
    hud?.setMusic(now);
    if (!now) rememberSong(null);
  });
  let ghost: Ghost;
  let garage: Garage | null = null;
  let inGarage = false;
  /** The time of day to go back to after the garage. */
  let outside = 0;
  let garageLoading = false;

  async function openGarage(): Promise<void> {
    if (inGarage || garageLoading || flow?.getMode() !== 'lot' || arrival.phase !== 'walk') return;
    garageLoading = true;
    try {
      if (!garage) {
        const { Garage } = await import('./garage/garage');
        garage = new Garage(renderer, canvas, sunShadows, {
          onCar: selectCar,
          onDrive: () => {
            sound.unlock();
            driveFromGarage();
          },
          onLeave: closeGarage,
        });
        uiRoot.append(garage.panel.element);
      }
      if (flow.getMode() !== 'lot' || arrival.phase !== 'walk') return; // somebody drove off meanwhile
      inGarage = true;
      // The garage is always lit for the morning
      outside = day.now();
      day.set(0);
      SUN_DIR.copy(day.way);
      skyEnv.refresh();
      if (document.pointerLockElement) document.exitPointerLock();
      showCars();
      hud?.closeMenu();
      hud?.setGarage(true);
      garage.panel.setUnits(options.units);
      garage.enter(car.id, carModel);
      postFx.setScene(garage.scene, false);
    } catch (err) {
      console.warn('[axlr8] the garage did not open:', err);
    } finally {
      garageLoading = false;
    }
  }

  function closeGarage(): void {
    if (!inGarage || !garage) return;
    inGarage = false;
    day.set(outside);
    skyAged = true;
    skyStale = 0;
    garage.leave(camera);
    for (const model of carModels.values()) scene.add(model.group);
    postFx.setScene(scene, true);
    applyPixelRatio();
    hud?.setGarage(false);
    showCars();
    parkCar();
    arrival.begin(car.id);
  }

  function driveFromGarage(): void {
    closeGarage();
    setSolid(car.id);
    arrival.sit();
  }

  async function shareLap(): Promise<'copied' | 'shared' | 'failed'> {
    const lap = flow?.getSnapshot().lastResult;
    if (!lap) return 'failed';
    const url = challengeLink(track.id, car.id, lap.lapTimeMs);
    const text = `I lapped ${track.name} in ${formatLapTime(lap.lapTimeMs)}. Your turn.`;
    try {
      if (navigator.share && matchMedia('(pointer: coarse)').matches) {
        await navigator.share({ title: 'axlr8', text, url });
        return 'shared';
      }
      await navigator.clipboard.writeText(`${text} ${url}`);
      return 'copied';
    } catch (err) {
      return (err as Error).name === 'AbortError' ? 'shared' : 'failed';
    }
  }

  let pausedFor = 0;
  let pausedTurn = 0.72;
  const posts = place.posts;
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
          flyoverStart = elapsed;
          const resData = flow.getSnapshot().lastResult;
          if (resData) {
            saveCarLap(track.id, car.id, resData.lapTimeMs);
            const medal = medalFor(track.id, car.id, resData.lapTimeMs);
            hud?.showResults(resData, prevBestSplits, {
              medal,
              isNewMedal: medal !== null && medal !== medalBefore && (medal === 'gold' || medalBefore === null || (medal === 'silver' && medalBefore === 'bronze')),
              next: nextMedal(track.id, car.id, resData.lapTimeMs),
              challenge,
              drift: drift.finish(),
            });
            showGoal();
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
    });

    hud = new HudController(uiRoot, data, track, music.element, {
      onSelectCar: selectCar,
      onShare: shareLap,
      onToggleMusic: () => {
        if (!music.toggle()) music.focusInput();
      },
      onOptions: changeOptions,
      onMenu: (open) => {
        keys.clear();
        document.body.classList.toggle('menu-open', open);
      },
      onResume: () => {
        sound?.unlock();
        if (inLot && !arrival.engineOn) {
          flow?.resume();
          if (arrival.phase === 'walk') lockPointer();
          return;
        }
        chaseCamera.beginBlendToChase(0.45);
        resumeIn = reducedMotion ? 0.001 : 0.45;
      },
      onRestart: () => {
        sound?.unlock();
        startNewRace(true);
      },
      onEndless: () => {
        sound?.unlock();
        startDrive();
      },
      onQuit: () => enterLot(),
      onPause: () => flow?.togglePause(),
      onResetCar: () => {
        resetCar();
        hud?.closeMenu();
      },
      onNextLight: () => changeOptions({ light: nextLight(options.light) }),
      onToggleQuality: () => changeOptions({ quality: quality === 'high' ? 'low' : 'high' }),
      onToggleMute: () => {
        sound?.unlock();
        if (sound) hud?.setMuted(sound.toggleMute());
      },
      onShiftUp: () => {
        if (flow?.getMode() === 'racing') carPhysics.shiftUp();
      },
      onShiftDown: () => {
        if (flow?.getMode() === 'racing') carPhysics.shiftDown();
      },
    });
    hud.setQuality(quality);
    hud.setMuted(false);
    hud.setCar(car.id);
    showGoal();
    sound.setVolume(options.volume);
    showOptions();

    if (carPhysics) {
      const s = carPhysics.getState();
      lastCarX = s.x;
      lastCarZ = s.z;
    }
    ghost = new Ghost(track.id, flow.getBestLapMs());
    scene.add(ghost.group);
    shapeGhost();
    hud.setMode(flow.getMode(), flow.getBestLapMs());
    // A car chosen on the main page is the one you come in facing
    enterLot(params.has('car') ? car.id : undefined);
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
          driveFromGarage();
        } else if (code === 'ArrowLeft' || code === 'ArrowRight') selectCar(CAR_SPECS[(CAR_SPECS.indexOf(car) + (code === 'ArrowRight' ? 1 : CAR_SPECS.length - 1)) % CAR_SPECS.length].id);
        else if (code === 'KeyP') music.toggle();
        else if (code === 'KeyM') hud?.setMuted(sound.toggleMute());
        return;
      }
      if (menuOpen && (code === 'Escape' || code === 'Enter')) {
        hud?.closeMenu();
        return;
      }
      if (menuOpen && code === 'KeyT' && m === 'paused') {
        startNewRace(true);
        return;
      }
      if (menuOpen && code === 'KeyR' && m === 'paused') {
        resetCar();
        hud?.closeMenu();
        return;
      }
      if (code === 'KeyQ') {
        changeOptions({ quality: quality === 'high' ? 'low' : 'high' });
        return;
      }
      if (code === 'KeyL') {
        changeOptions({ light: nextLight(options.light) });
        return;
      }
      if (m === 'lot') {
        if (arrival.press(code)) return;
        if (code === 'KeyG' && arrival.within) {
          selectCar(arrival.within);
          void openGarage();
          return;
        }
        if (code === 'Enter' && !arrival.engineOn) {
          if (arrival.within) selectCar(arrival.within);
          if (endless) startDrive();
          else startNewRace();
          return;
        }
        if (code === 'KeyR') {
          if (arrival.engineOn) {
            parkCar();
            setSolid(car.id);
          }
          return;
        }
        if (code === 'KeyT') {
          startNewRace(true);
          return;
        }
        if (arrival.phase === 'walk' && WALKING.has(code)) lockPointer();
      }
      if (!menuOpen && m === 'results' && (code === 'Enter' || code === 'Space' || code === 'KeyR' || code === 'KeyT')) {
        startNewRace(true);
        return;
      }
      if (code === 'Escape') {
        if (m === 'racing' || m === 'countdown' || m === 'lot') flow.pause();
        else {
          if (m === 'paused') {
            // Second thoughts while the camera was on its way back behind the car
            resumeIn = 0;
            pausedFor = 0;
          }
          hud?.openMenu();
        }
        return;
      }
      if (code === 'KeyM' && sound) {
        hud?.setMuted(sound.toggleMute());
        return;
      }
      if (!menuOpen && options.transmission === 'manual' && (m === 'racing' || m === 'countdown')) {
        if (code === 'KeyO') {
          if (m === 'racing') carPhysics.shiftUp();
          return;
        }
        if (code === 'KeyK') {
          if (m === 'racing') carPhysics.shiftDown();
          return;
        }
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
      if (code === 'KeyT' && m === 'racing') {
        startNewRace(true);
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
    // Only the stretch the car is on: the lap crosses over its own tunnel
    const about = Math.round((s.along / data.routeLength) * route.length);
    for (let k = about - 12; k < about + 13; k++) {
      const i = (k + route.length) % route.length;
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

    let throttle = keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0;
    let brake = keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0;
    let steer = (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0) - (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0);
    let handbrake = keys.has('Space');

    if (inputOverride) {
      if (inputOverride.throttle !== undefined) throttle = inputOverride.throttle;
      if (inputOverride.brake !== undefined) brake = inputOverride.brake;
      if (inputOverride.steer !== undefined) steer = inputOverride.steer;
      if (inputOverride.handbrake !== undefined) handbrake = inputOverride.handbrake;
    }

    return { throttle, brake, steer, handbrake };
  }

  function stepFrame(dt: number, input: CarInput): void {
    if (flow) {
      flow.update(dt * 1000, carPhysics ? carPhysics.getState().speedKmh : 0);
    }

    const active = flow ? flow.getMode() === 'racing' || (flow.getMode() === 'lot' && arrival.engineOn) : true;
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

      if (active && flow && !inLot) {
        const lapMs = flow.getSnapshot().lapTimeMs;
        if (endless) drive.update(curr, dt);
        else ghost.record(curr, lapMs);
        drift.update(curr, stepRes.autoReset ? 1 : stepRes.collided, dt);
      }

      if (inLot && active && flow) {
        // Over the line: the way back shuts behind the car and the clock starts
        if (curr.along < data.routeLength / 2) {
          leaveLot();
          readyLap();
          if (endless) drive.start();
          flow.startRolling(!endless);
        }
      } else if (endless) {
        // Should the car have to be fetched, it goes back to where it was last driving well
        if (active && curr.speedAbs > 12) carPhysics.setLastCheckpoint(drive.spot(curr));
      } else if (checkpoints && active && !stepRes.autoReset) {
        const hit = checkpoints.checkCross(lastCarX, lastCarZ, curr.x, curr.z);
        if (hit && flow) {
          carPhysics.setLastCheckpoint(hit.checkpoint);
          const rec = flow.recordCheckpoint(hit.isFinish);
          if (rec.result?.isNewBest) ghost.keep(curr, rec.result.lapTimeMs);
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
        tiles: place.ready(),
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
    setAutoPilot: (enabled) => {
      autoPilot = enabled;
      carPhysics.setManual(!enabled && options.transmission === 'manual');
    },
    enterLot,
    renderFrame: (dt, pose) => {
      renderer.setAnimationLoop(null);
      framePose = pose ?? null;
      drawFrame((lastTimeMs ?? 0) + dt * 1000);
    },
  };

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

    if (elapsed > 3.5 && quality === 'high' && (!flow || flow.getMode() === 'racing' || flow.getMode() === 'lot')) {
      if (pacing.note(dt * 1000, window.devicePixelRatio || 1)) applyPixelRatio();
      if (fpsAvg < 28) {
        lowFpsTimer += dt;
        // Long enough for a less sharp picture to have been tried first, and for another program's busy spell to pass
        if (lowFpsTimer > 6) applyQuality('low', true);
      } else {
        lowFpsTimer = 0;
      }
    }

    if (inGarage && garage) {
      const parked = carPhysics.getState();
      garage.update(dt, parked, camera, reducedMotion);
      sound.update(parked, 0, 'lot', dt);
      renderer.info.reset();
      probeTick = !probeTick;
      if (quality === 'high' && probeTick) carModel.renderReflections(garage.scene);
      postFx.render(dt);
      totalCalls = renderer.info.render.calls;
      totalTris = renderer.info.render.triangles;
      return;
    }

    const onFoot = inLot && !arrival.engineOn;
    const input = onFoot ? { throttle: 0, brake: 0, steer: 0, handbrake: false } : gatherInput();
    stepFrame(dt, input);

    const interpState = carPhysics ? carPhysics.getInterpolatedState() : null;

    if (carModel && interpState) {
      setOnRoad(carModel.group, interpState);
      sunUniforms.uShelter.value = place.shelter(interpState.along);
      postFx.setDaylight((sunUniforms.uShelter.value - 0.28) / 0.72);
      // A little more than the night sky gives, or the car would be a black shape
      scene.environmentIntensity = skyLight * sunUniforms.uShelter.value * (1 + 1.8 * sunUniforms.uNight.value);
      carModel.update(interpState, dt);
    }
    light(dt, interpState, !onFoot);

    sunUniforms.uClouds.value.set(elapsed * 0.0016, elapsed * 0.0007, sunUniforms.uClouds.value.z);

    // Camera choreography
    const mode = flow ? flow.getMode() : 'racing';
    if (framePose && interpState) cameraOverride = { fov: 50, ...framePose(interpState) };
    if (cameraOverride) {
      camera.position.set(...cameraOverride.pos);
      camera.fov = cameraOverride.fov;
      camera.updateProjectionMatrix();
      camera.lookAt(...cameraOverride.lookAt);
    } else if (interpState && mode === 'results') {
      const pose = getFlyoverPose(elapsed - flyoverStart, data, interpState);
      chaseCamera.setFlyover(pose);
    } else if (interpState && mode === 'lot' && arrival.update(dt, keys, interpState)) {
      chaseCamera.setFlyover(arrival.pose);
    } else if (mode === 'paused' && onFoot) {
      // The view stays where it was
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
    place.update(elapsed, camera, quality === 'high', interpState?.along ?? 0);
    checkpoints?.update(elapsed);

    if (interpState) {
      carPosVec.set(interpState.x, interpState.y, interpState.z);
    }

    if (interpState) place.carPark.update([{ ...interpState, tint: PAINTS[car.id] }, ...(inLot ? waiting : [])], dt);
    road.update(interpState ? carPosVec : undefined, interpState?.yaw);
    rails.update(carPosVec, camera.position);
    lake.update(elapsed);

    if (sound && interpState && flow) {
      if (mode === 'lot') sound.update({ ...interpState, rpm: arrival.revs(interpState.rpm) }, input.throttle, arrival.engineOn ? 'racing' : 'results', dt);
      else sound.update(interpState, input.throttle, flow.getMode(), dt);
    }

    if (hud && flow && interpState && (mode === 'countdown' || mode === 'racing' || (mode === 'lot' && arrival.engineOn))) {
      hud.setDrive(endless ? drive.view(day.clock()) : null);
      hud.updateRacing(mode === 'lot' ? { ...interpState, rpm: arrival.revs(interpState.rpm) } : interpState, flow.getSnapshot(), data.checkpoints, checkpoints?.getNextIndex() ?? 1, elapsed);
      hud.updateChase(drift.view(), mode === 'racing' && !endless ? ghost.gap(interpState, flow.getSnapshot().lapTimeMs) : null);
    }

    if (interpState && flow) ghost.update(flow.getSnapshot().lapTimeMs, !endless && (mode === 'racing' || mode === 'paused'), interpState, camera.position);

    // Render frame & count total draw calls across reflection + main pass
    renderer.info.reset();
    camera.updateMatrixWorld();
    if (interpState) smoke.update(interpState, carModel.wheels, mode === 'paused' ? 0 : dt, camera);
    const focusCar = interpState && camera.position.distanceTo(carPosVec) < 60;
    sunShadows.updateWide(scene, focusCar ? carPosVec : camera.position, place.changes(), dt, day.way);
    sunShadows.updateNear(scene, focusCar ? carPosVec.x : camera.position.x, focusCar ? carPosVec.y : place.ground(camera.position.x, camera.position.z), focusCar ? carPosVec.z : camera.position.z, camera);
    // The car's paint and the lake take turns: the one is curved enough and the other far enough to hide the lag
    probeTick = !probeTick;
    if (quality === 'high' && focusCar && probeTick && !onFoot) carModel.renderReflections(scene);
    if (place.carPark.reflect(reflection, scene, camera)) lakeMirrored = false;
    else if (!place.showsWater(camera)) lakeMirrored = false;
    else if (!probeTick || !lakeMirrored) {
      reflection.render(scene, camera);
      lakeMirrored = true;
    }
    postFx.render(dt);
    totalCalls = renderer.info.render.calls;
    totalTris = renderer.info.render.triangles;
  };
  // Everything around the start is there before anyone sees it
  {
    const s = carPhysics.getState();
    carPosVec.set(s.x, s.y, s.z);
    rails.update(carPosVec, carPosVec, true);
    await place.fill(carPosVec, quality === 'high');
    sunShadows.updateWide(scene, carPosVec, place.changes(), 0, day.way, true);
  }
  await warmUp(renderer, scene, camera, postFx.composer);
  // What the parked cars mirror does not change, so one look round for each will do
  sunShadows.updateNear(scene, carPosVec.x, carPosVec.y, carPosVec.z, camera);
  if (quality === 'high') for (const model of carModels.values()) for (let face = 0; face < 6; face++) model.renderReflections(scene);
  lastTimeMs = undefined;
  renderer.setAnimationLoop((timeMs) => {
    if (!pacing.skips()) drawFrame(timeMs);
  });
  document.getElementById('loading')?.remove();
  const song = rememberedSong();
  if (song) music.cue(song);

  if (params.has('garage')) void openGarage();

  // Dispose on page unload
  window.addEventListener('pagehide', () => {
    renderer.setAnimationLoop(null);
    window.removeEventListener('resize', applyPixelRatio);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
    motionMedia.removeEventListener('change', onMotionChange);
    place.dispose();
    skyEnv.dispose();
    road.dispose();
    lake?.dispose();
    rails.dispose();
    leafAtlas.dispose();
    sunShadows.dispose();
    reflection?.dispose();
    postFx?.dispose();
    smoke.dispose();
    garage?.dispose();
    for (const model of carModels.values()) model.dispose();
    checkpoints?.dispose();
    ghost.dispose();
    hud?.dispose();
    sound?.dispose();
    renderer.dispose();
  });
}

boot().catch((err) => {
  console.error('[axlr8] fatal boot error:', err);
  document.getElementById('loading')?.remove();
  const root = document.getElementById('ui-root');
  if (root) {
    root.innerHTML = `<div style="position:fixed;inset:0;display:grid;place-items:center;background:#14171a;color:#fff;font-family:sans-serif;padding:24px;text-align:center;"></div>`;
    root.firstElementChild!.textContent = `Failed to start axlr8: ${String(err)}`;
  }
});
