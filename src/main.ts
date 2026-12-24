import './style.css';
import * as THREE from 'three';
import earcut from 'earcut';
import type { CarInput, CarState, CityData, QualityTier } from './types';
import { buildCityMeshes } from './world/cityMesh';
import { buildLandmarks } from './world/landmarks';
import { buildProps } from './world/props';
import { buildSkyAndEnv } from './world/skyAndEnv';
import { createCarModel } from './car/carModel';
import { SpatialGrid } from './car/spatialGrid';
import { CarPhysics } from './car/physics';
import { ChaseCamera } from './car/camera';
import { PlanarReflection } from './fx/planarReflection';
import { buildWetRoadSystem } from './fx/wetRoad';
import { buildBayWater } from './fx/water';
import { buildRainSystem } from './fx/rain';
import { createPostFx } from './fx/postFx';
import { buildCheckpoints } from './game/checkpoints';
import { GameFlow } from './game/flow';
import { HudController } from './hud/hud';
import { SoundEngine } from './audio/engine';

declare global {
  interface Window {
    __axlr8?: {
      phase: number;
      getStats: () => Record<string, unknown>;
      setCameraPose: (pos: [number, number, number], lookAt: [number, number, number], fov?: number) => void;
      clearCameraOverride: () => void;
      setQuality: (tier: QualityTier) => void;
      startRace: () => void;
      setCarPose: (x: number, z: number, yaw: number, speedKmh?: number) => void;
      teleportToRouteIndex: (idx: number, speedKmh?: number) => void;
      setInputOverride: (input: Partial<CarInput> | null) => void;
      stepSimulation: (seconds: number, input?: Partial<CarInput>) => void;
      getCitySummary: () => Record<string, unknown>;
      setAutoPilot: (enabled: boolean) => void;
      replayIntro: () => void;
      skipIntro: () => void;
      setMode: (mode: 'grey' | 'neon') => void;
    };
  }
}

function parsePhase(): number {
  const raw = new URLSearchParams(window.location.search).get('phase');
  if (raw === '1' || raw === '2' || raw === '3' || raw === '4') return Number(raw);
  return 4;
}

function buildPhaseFlatWater(data: CityData, darkMode: boolean): THREE.Mesh {
  const posArr: number[] = [];
  const normArr: number[] = [];
  const idxArr: number[] = [];
  let vertOffset = 0;

  for (const poly of data.water) {
    if (poly.outer.length < 6) continue;
    const coords: number[] = [];
    const holeIndices: number[] = [];

    for (let i = 0; i < poly.outer.length; i += 2) {
      coords.push(poly.outer[i], poly.outer[i + 1]);
    }
    if (poly.holes) {
      for (const hole of poly.holes) {
        if (hole.length < 6) continue;
        holeIndices.push(coords.length / 2);
        for (let i = 0; i < hole.length; i += 2) {
          coords.push(hole[i], hole[i + 1]);
        }
      }
    }

    const tris = earcut(coords, holeIndices.length > 0 ? holeIndices : undefined, 2);
    for (let i = 0; i < coords.length; i += 2) {
      posArr.push(coords[i], data.waterY, coords[i + 1]);
      normArr.push(0, 1, 0);
    }
    for (let i = 0; i < tris.length; i += 3) {
      const a = tris[i];
      const b = tris[i + 1];
      const c = tris[i + 2];
      // Ensure +Y facing CCW winding in XZ (cross product Y component > 0)
      const ax = coords[a * 2];
      const az = coords[a * 2 + 1];
      const bx = coords[b * 2];
      const bz = coords[b * 2 + 1];
      const cx = coords[c * 2];
      const cz = coords[c * 2 + 1];
      const crossY = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      if (crossY >= 0) {
        idxArr.push(vertOffset + a, vertOffset + b, vertOffset + c);
      } else {
        idxArr.push(vertOffset + a, vertOffset + c, vertOffset + b);
      }
    }
    vertOffset += coords.length / 2;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normArr, 3));
  geo.setIndex(idxArr);
  geo.computeBoundingSphere();

  const mat = new THREE.MeshStandardMaterial({
    color: darkMode ? 0x0a1c2e : 0x1e4d70,
    roughness: 0.28,
    metalness: 0.2,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'phaseFlatWater';
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  return mesh;
}

function buildPhaseRouteOverlay(data: CityData, yOffset = 0.22): THREE.Mesh {
  const pts = data.route;
  const n = pts.length;
  const positions = new Float32Array((n + 1) * 2 * 3);
  const normals = new Float32Array((n + 1) * 2 * 3);
  const indices: number[] = [];

  for (let i = 0; i <= n; i++) {
    const p = pts[i % n];
    // Right perpendicular in XZ plane: ( -tz, tx )
    const rx = -p.tz;
    const rz = p.tx;
    const hw = Math.max(8, p.halfWidth);

    const lx = p.x - rx * hw;
    const lz = p.z - rz * hw;
    const rpx = p.x + rx * hw;
    const rpz = p.z + rz * hw;

    const v0 = i * 2;
    const v1 = v0 + 1;
    positions[v0 * 3] = lx;
    positions[v0 * 3 + 1] = yOffset;
    positions[v0 * 3 + 2] = lz;
    positions[v1 * 3] = rpx;
    positions[v1 * 3 + 1] = yOffset;
    positions[v1 * 3 + 2] = rpz;
    normals[v0 * 3 + 1] = 1;
    normals[v1 * 3 + 1] = 1;

    if (i < n) {
      const a = v0;
      const b = v1;
      const c = v0 + 2;
      const d = v1 + 2;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();

  const mat = new THREE.MeshBasicMaterial({
    color: 0x19e3ff,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'phase1RouteHighlight';
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  return mesh;
}

/**
 * Dark ground plane covering the city land bounds EXCEPT the real water polygons,
 * preventing any gap underneath buildings/parks while leaving bay water unobstructed.
 */
function buildLandBaseMesh(data: CityData, mode: 'grey' | 'neon'): THREE.Mesh {
  const { minX, maxX, minZ, maxZ } = data.bounds;
  const pad = 450;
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

  const mat = new THREE.MeshStandardMaterial({
    color: mode === 'neon' ? 0x05070f : 0x262d38,
    roughness: mode === 'neon' ? 0.62 : 0.95,
    metalness: mode === 'neon' ? 0.1 : 0.0,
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
  // Smooth cinematic loop showcasing both the hero car & Marina Bay skyline landmarks.
  const cycle = t % 34;
  if (cycle < 9) {
    // Low dramatic orbit behind/around the parked gloss-black & amber-roof coupe on Esplanade Bridge
    const k = cycle / 9;
    const ang = carState.yaw + Math.PI * (0.14 - k * 0.28);
    const dist = 7.4 - k * 0.7;
    const h = 1.9 + Math.sin(k * Math.PI) * 0.45;
    return {
      position: [
        carState.x + Math.sin(ang) * dist,
        h,
        carState.z + Math.cos(ang) * dist,
      ],
      lookAt: [carState.x + 120 * k * 0.1, 1.15, carState.z + 32],
      fov: 54,
    };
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
    // CBD skyline towering over Merlion & wet circuit
    const k = (cycle - 26) / 8;
    return {
      position: [130 - k * 110, 44 + k * 28, 220 - k * 180],
      lookAt: [-340, 82, 180],
      fov: 56,
    };
  }
}

async function boot(): Promise<void> {
  const phase = parsePhase();
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const uiRoot = document.getElementById('ui-root') as HTMLElement;

  const isLowParam = new URLSearchParams(window.location.search).get('quality') === 'low';
  let quality: QualityTier = isLowParam ? 'low' : 'high';
  const motionMedia = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reducedMotion = motionMedia.matches;

  // Fetch compact real OSM city payload once (local public/city.json).
  const res = await fetch('./city.json');
  if (!res.ok) throw new Error(`Failed to load ./city.json (${res.status})`);
  const data = (await res.json()) as CityData;

  const useNeon = phase >= 3;
  const useCar = phase >= 2;
  const useFullGame = phase >= 4;

  // WebGL2 Renderer
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: !useNeon, // EffectComposer manages MSAA in neon modes
    powerPreference: 'high-performance',
    stencil: false,
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = useNeon ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = useNeon ? 1.0 : 1.08;
  renderer.info.autoReset = false;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(useNeon ? 0x05060d : 0x26303d);

  const camera = new THREE.PerspectiveCamera(60, 1, 0.5, 6500);
  camera.position.set(0, 650, 900);

  // Sky & Neon PMREM studio environment
  const skyEnv = buildSkyAndEnv(scene, renderer);
  skyEnv.setMode(useNeon ? 'neon' : 'grey');

  // Balanced lighting for wet-night PBR materials (car obsidian clearcoat, Esplanade spikes, ArtScience petals, curbs)
  const hemi = new THREE.HemisphereLight(
    useNeon ? 0x5c7ec8 : 0xdbe6f7,
    useNeon ? 0x20103a : 0x3b414c,
    useNeon ? 0.78 : 1.0,
  );
  scene.add(hemi);

  const keyLight = new THREE.DirectionalLight(
    useNeon ? 0x9ecaff : 0xfff5e4,
    useNeon ? 1.45 : 1.6,
  );
  keyLight.position.set(280, 480, -320);
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(
    useNeon ? 0xff70d8 : 0x89a0bf,
    useNeon ? 0.75 : 0.45,
  );
  rimLight.position.set(-420, 180, 340);
  scene.add(rimLight);

  // Chunked real OSM city + parks + trees + curbs + ECP elevated viaduct
  const cityMeshes = buildCityMeshes(data, useNeon ? 'neon' : 'grey');
  scene.add(cityMeshes.group);

  // Dark/grey land base slab with water polygons punched out
  const landBase = buildLandBaseMesh(data, useNeon ? 'neon' : 'grey');
  scene.add(landBase);

  // Optional Phase 1/2 helpers
  let phaseFlatWater: THREE.Mesh | null = null;
  let phase1Route: THREE.Mesh | null = null;
  if (!useNeon) {
    phaseFlatWater = buildPhaseFlatWater(data, false);
    scene.add(phaseFlatWater);
    phase1Route = buildPhaseRouteOverlay(data, phase === 1 ? 0.22 : 0.02);
    scene.add(phase1Route);
    if (phase === 2) {
      // Subtle translucent cyan racing strip for Phase 2 drivable road clarity
      (phase1Route.material as THREE.MeshBasicMaterial).color.setHex(0x283244);
    }
  }

  // Phase 3+ Neon world systems
  let landmarks: ReturnType<typeof buildLandmarks> | null = null;
  let props: ReturnType<typeof buildProps> | null = null;
  let reflection: PlanarReflection | null = null;
  let wetRoad: ReturnType<typeof buildWetRoadSystem> | null = null;
  let bayWater: ReturnType<typeof buildBayWater> | null = null;
  let rain: ReturnType<typeof buildRainSystem> | null = null;
  let postFx: ReturnType<typeof createPostFx> | null = null;

  if (useNeon) {
    landmarks = buildLandmarks(data.landmarks);
    scene.add(landmarks.group);

    props = buildProps(data);
    scene.add(props.group);

    reflection = new PlanarReflection(renderer, { planeY: 0, scale: 0.5, maxDimension: 960 });
    reflection.setEnabled(quality === 'high');

    // Hide flat ground/park slabs at y<=0 so upward mirror camera never gets occluded
    const parksObj = cityMeshes.group.getObjectByName('parks');
    const greyRoadObj = cityMeshes.group.getObjectByName('greyRoadFallback');
    const curbsObj = cityMeshes.group.getObjectByName('routeCurbsAndDecks');
    if (parksObj) reflection.addHidden(parksObj);
    if (greyRoadObj) reflection.addHidden(greyRoadObj);
    if (curbsObj) reflection.addHidden(curbsObj);
    reflection.addHidden(landBase);

    wetRoad = buildWetRoadSystem(data, reflection);
    scene.add(wetRoad.group);

    bayWater = buildBayWater(data, reflection);
    scene.add(bayWater.group);

    rain = buildRainSystem(2200, reflection);
    rain.setQuality(quality);
    scene.add(rain.group);

    postFx = createPostFx(renderer, scene, camera, quality, reducedMotion);
  }

  // Phase 2+ Car, spatial grid, physics, chase camera
  const spatialGrid = new SpatialGrid(data.buildings, data.barriers);
  const carPhysics = useCar ? new CarPhysics(data, spatialGrid) : null;
  const carModel = useCar ? createCarModel() : null;
  const chaseCamera = new ChaseCamera(camera, spatialGrid);
  chaseCamera.setReducedMotion(reducedMotion);

  if (carModel && carPhysics) {
    scene.add(carModel.group);
    const s = carPhysics.getState();
    carModel.group.position.set(s.x, s.y, s.z);
    carModel.group.rotation.y = s.yaw;
    chaseCamera.snapToState(s);
  }

  // Phase 4 Checkpoints, GameFlow, HUD, Sound
  const checkpoints = useFullGame ? buildCheckpoints(data.checkpoints) : null;
  if (checkpoints) {
    scene.add(checkpoints.group);
  }

  const sound = useFullGame ? new SoundEngine() : null;
  let hud: HudController | null = null;
  let flow: GameFlow | null = null;

  const keys = new Set<string>();
  let inputOverride: Partial<CarInput> | null = null;
  let autoPilot = false;
  let cameraOverride: { pos: [number, number, number]; lookAt: [number, number, number]; fov: number } | null = null;
  let lastCarX = 0;
  let lastCarZ = 0;
  let lastBoostState = false;
  let prevBestSplits: number[] | null = null;

  // Frame metrics & adaptive quality fallback
  const drawBufferSize = new THREE.Vector2();
  const carPosVec = new THREE.Vector3();
  const carVelVec = new THREE.Vector3();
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
    renderer.getDrawingBufferSize(drawBufferSize);
  }

  function applyQuality(next: QualityTier): void {
    if (quality === next) return;
    quality = next;
    applyPixelRatio();
    reflection?.setEnabled(quality === 'high');
    wetRoad?.setQuality(quality);
    bayWater?.setQuality(quality);
    rain?.setQuality(quality);
    postFx?.setQuality(quality);
    hud?.setQuality(quality);
    lowFpsTimer = 0;
  }

  function startNewRace(): void {
    if (!carPhysics || !checkpoints || !flow) return;
    checkpoints.reset();
    carPhysics.resetToCheckpoint(data.checkpoints[0], 50);
    const s = carPhysics.getState();
    lastCarX = s.x;
    lastCarZ = s.z;
    lastBoostState = false;
    chaseCamera.snapToState(s);
    prevBestSplits = flow.getBestSplits();
    flow.startRace();
  }

  if (useFullGame) {
    flow = new GameFlow({
      onModeChange: (mode, prev) => {
        hud?.setMode(mode, flow?.getBestLapMs() ?? null);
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

    hud = new HudController(uiRoot, data, {
      onRace: () => {
        sound?.unlock();
        startNewRace();
      },
      onResume: () => {
        sound?.unlock();
        flow?.resume();
      },
      onRestart: () => {
        sound?.unlock();
        startNewRace();
      },
      onTitle: () => {
        flow?.returnToTitle();
        if (carPhysics && data.checkpoints.length > 0) {
          carPhysics.resetToCheckpoint(data.checkpoints[0], 50);
        }
      },
      onPause: () => flow?.togglePause(),
      onResetCar: () => {
        if (!carPhysics) return;
        const cpIdx = carPhysics.getState().checkpointIndex;
        const cp = data.checkpoints[cpIdx] ?? data.checkpoints[0];
        carPhysics.resetToCheckpoint(cp);
        lastCarX = cp.x;
        lastCarZ = cp.z;
        sound?.playReset();
      },
      onToggleQuality: () => applyQuality(quality === 'high' ? 'low' : 'high'),
      onToggleMute: () => {
        sound?.unlock();
        if (sound) hud?.setMuted(sound.toggleMute());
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

    if (carPhysics) {
      const s = carPhysics.getState();
      lastCarX = s.x;
      lastCarZ = s.z;
    }
    const initMode = flow.startInitial();
    hud.setMode(initMode, flow.getBestLapMs());
  } else if (phase === 1) {
    // Phase 1 overview camera so Marina Bay orientation + route are crystal clear
    camera.position.set(-40, 1450, 920);
    camera.lookAt(120, 0, 80);
  }

  // Initial DPR + resize setup
  applyPixelRatio();
  window.addEventListener('resize', applyPixelRatio);

  const onMotionChange = (e: MediaQueryListEvent) => {
    reducedMotion = e.matches;
    chaseCamera.setReducedMotion(reducedMotion);
    postFx?.setReducedMotion(reducedMotion);
  };
  motionMedia.addEventListener('change', onMotionChange);

  // Input listeners
  const onKeyDown = (e: KeyboardEvent) => {
    const code = e.code;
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
      if (m === 'intro' && (code === 'Space' || code === 'Enter' || code === 'Escape')) {
        flow.skipIntro();
        return;
      }
      if (m === 'title' && (code === 'Enter' || code === 'Space')) {
        startNewRace();
        return;
      }
      if (m === 'results' && (code === 'Enter' || code === 'Space' || code === 'KeyR')) {
        startNewRace();
        return;
      }
      if (code === 'Escape') {
        flow.togglePause();
        return;
      }
      if (code === 'KeyM' && sound) {
        hud?.setMuted(sound.toggleMute());
        return;
      }
      if (code === 'KeyH') {
        hud?.toggleHudVisible();
        return;
      }
      if (code === 'KeyR' && (m === 'racing' || m === 'countdown') && carPhysics) {
        const cpIdx = carPhysics.getState().checkpointIndex;
        const cp = data.checkpoints[cpIdx] ?? data.checkpoints[0];
        carPhysics.resetToCheckpoint(cp);
        lastCarX = cp.x;
        lastCarZ = cp.z;
        sound?.playReset();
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
    const lookPts = Math.min(8, Math.max(3, Math.floor(2 + s.speedAbs * 0.1)));
    const target = route[(bestIdx + lookPts) % route.length];
    const desiredYaw = Math.atan2(-(target.x - s.x), -(target.z - s.z));
    let err = desiredYaw - s.yaw;
    while (err > Math.PI) err -= Math.PI * 2;
    while (err < -Math.PI) err += Math.PI * 2;

    // Look ahead for sharp corner speed modulation
    let maxCurv = 0;
    for (let k = 2; k <= 12; k++) {
      const c = Math.abs(route[(bestIdx + k) % route.length].curvature);
      if (c > maxCurv) maxCurv = c;
    }
    const targetSpeed = maxCurv > 0.025 ? 24 : maxCurv > 0.015 ? 36 : 64;
    const tooFast = s.speedAbs > targetSpeed + 3;

    return {
      throttle: tooFast ? 0.1 : 1,
      brake: tooFast ? 0.65 : 0,
      steer: Math.max(-1, Math.min(1, err * 2.2)),
      handbrake: false,
      boost: maxCurv < 0.008 && s.boost > 20 && s.speedAbs > 32,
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
    const kbBoost = keys.has('ShiftLeft') || keys.has('ShiftRight');

    const touchInput = hud?.getTouchInput();
    let throttle = touchInput ? Math.max(kbThrottle, touchInput.throttle) : kbThrottle;
    let brake = touchInput ? Math.max(kbBrake, touchInput.brake) : kbBrake;
    let steer = touchInput && Math.abs(touchInput.steer) > 0.05 ? touchInput.steer : kbLeft - kbRight;
    let handbrake = kbHandbrake || Boolean(touchInput?.handbrake);
    let boost = kbBoost || Boolean(touchInput?.boost);

    if (inputOverride) {
      if (inputOverride.throttle !== undefined) throttle = inputOverride.throttle;
      if (inputOverride.brake !== undefined) brake = inputOverride.brake;
      if (inputOverride.steer !== undefined) steer = inputOverride.steer;
      if (inputOverride.handbrake !== undefined) handbrake = inputOverride.handbrake;
      if (inputOverride.boost !== undefined) boost = inputOverride.boost;
    }

    return { throttle, brake, steer, handbrake, boost };
  }

  function stepFrame(dt: number, input: CarInput): void {
    const mode = flow ? flow.getMode() : 'racing';
    if (flow) {
      flow.update(dt * 1000, carPhysics ? carPhysics.getState().speedKmh : 0);
    }

    const active = flow ? flow.getMode() === 'racing' : useCar;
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
      if (curr.boosting && !lastBoostState && active) {
        sound?.playBoost();
      }
      lastBoostState = curr.boosting;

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

  // Expose diagnostic & testing hook
  window.__axlr8 = {
    phase,
    getStats: () => {
      const s = carPhysics?.getState();
      const snap = flow?.getSnapshot();
      return {
        phase,
        quality,
        mode: flow?.getMode() ?? `phase-${phase}`,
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
              boost: Number(s.boost.toFixed(1)),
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
    setCarPose: (x, z, yaw, speedKmh = 0) => {
      if (!carPhysics) return;
      const s = carPhysics.getState();
      s.x = x;
      s.z = z;
      s.yaw = yaw;
      const spd = speedKmh / 3.6;
      s.vx = -Math.sin(yaw) * spd;
      s.vz = -Math.cos(yaw) * spd;
      s.speed = spd;
      s.speedAbs = spd;
      s.speedKmh = speedKmh;
      chaseCamera.snapToState(s);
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
    setMode: (mode) => {
      cityMeshes.setMode(mode);
      skyEnv.setMode(mode);
    },
  };

  // Pre-compile shaders cleanly synchronously (avoids KHR_parallel_shader_compile race with postprocessing EffectComposer)
  try {
    renderer.compile(scene, camera);
  } catch {
    // Ignore benign driver quirks
  }

  // Main animation loop (using THREE.Timer or performance timestamp per threejs-core r187)
  renderer.setAnimationLoop((timeMs: number) => {
    const dt = lastTimeMs === undefined ? 1 / 60 : Math.min(0.05, Math.max(0.001, (timeMs - lastTimeMs) / 1000));
    lastTimeMs = timeMs;
    elapsed += dt;

    // Rolling FPS measurement & adaptive quality fallback
    const instFps = 1 / dt;
    fpsSamples.push(instFps);
    if (fpsSamples.length > 30) fpsSamples.shift();
    let sum = 0;
    for (let i = 0; i < fpsSamples.length; i++) sum += fpsSamples[i];
    fpsAvg = sum / fpsSamples.length;

    if (elapsed > 3.5 && quality === 'high' && useNeon && (!flow || flow.getMode() === 'racing' || flow.getMode() === 'title')) {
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

    const input = gatherInput();
    stepFrame(dt, input);

    const interpState = carPhysics ? carPhysics.getInterpolatedState() : null;

    if (carModel && interpState) {
      carModel.group.position.set(interpState.x, interpState.y, interpState.z);
      carModel.group.rotation.y = interpState.yaw;
      carModel.update(interpState, dt, elapsed);
    }

    // Camera choreography
    const mode = flow ? flow.getMode() : 'racing';
    if (cameraOverride) {
      camera.position.set(...cameraOverride.pos);
      camera.fov = cameraOverride.fov;
      camera.updateProjectionMatrix();
      camera.lookAt(...cameraOverride.lookAt);
    } else if (phase === 1) {
      // Slow sweeping aerial orbit showing full real Marina Bay layout & route
      const ang = elapsed * 0.08;
      camera.position.set(Math.sin(ang) * 900, 1280, Math.cos(ang) * 1100 + 80);
      camera.lookAt(80, 0, 80);
    } else if (interpState && useFullGame && (mode === 'title' || mode === 'intro' || mode === 'results')) {
      const pose = getTitleFlyoverPose(elapsed, data, interpState);
      chaseCamera.setFlyover(pose);
    } else if (interpState && useCar) {
      chaseCamera.update(interpState, dt, elapsed);
    }

    // Update animated world systems
    skyEnv.skyMesh.position.copy(camera.position);
    skyEnv.skyMesh.updateMatrix();
    skyEnv.update(elapsed);
    cityMeshes.update(elapsed, camera.position);
    landmarks?.update(elapsed);
    props?.update(elapsed);
    checkpoints?.update(elapsed);

    if (interpState) {
      carPosVec.set(interpState.x, interpState.y, interpState.z);
      carVelVec.set(interpState.vx, 0, interpState.vz);
    }

    wetRoad?.update(
      elapsed,
      drawBufferSize,
      camera.position,
      interpState ? carPosVec : undefined,
      interpState?.yaw,
      interpState?.boosting ? 1 : 0,
    );
    bayWater?.update(elapsed, drawBufferSize, camera.position);
    rain?.update(
      elapsed,
      dt,
      camera.position,
      interpState ? carVelVec : undefined,
      interpState ? Math.min(1, interpState.speedKmh / 230) : 0,
    );
    postFx?.setSpeedFactor(
      interpState ? Math.min(1, interpState.speedKmh / 230) : 0,
      interpState?.boosting ?? false,
    );

    if (sound && interpState && flow) {
      sound.update(interpState, flow.getMode(), dt);
    }

    if (hud && flow && interpState && (mode === 'countdown' || mode === 'racing')) {
      hud.updateRacing(interpState, flow.getSnapshot(), data.checkpoints, checkpoints?.getNextIndex() ?? 1, elapsed);
    }

    // Render frame & count total draw calls across reflection + main pass
    renderer.info.reset();
    if (reflection && useNeon) {
      reflection.render(scene, camera);
    }
    if (postFx && useNeon) {
      postFx.render(dt);
    } else {
      renderer.render(scene, camera);
    }
    totalCalls = renderer.info.render.calls;
    totalTris = renderer.info.render.triangles;
  });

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
    wetRoad?.dispose();
    bayWater?.dispose();
    rain?.dispose();
    reflection?.dispose();
    postFx?.dispose();
    carModel?.dispose();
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
    root.innerHTML = `<div style="position:fixed;inset:0;display:grid;place-items:center;background:#05060d;color:#ffb020;font-family:monospace;padding:24px;text-align:center;">Failed to start axlr8: ${String(err)}</div>`;
  }
});
