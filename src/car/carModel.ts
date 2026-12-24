import * as THREE from 'three';
import type { CarState } from '../types';

export interface CarModelHandle {
  group: THREE.Group;
  update: (state: CarState, dt: number, elapsed: number) => void;
  dispose: () => void;
}

/**
 * Helper mapping a 2D side silhouette (carZ, carY) into Three.js geometry
 * where car nose is at -Z, tail is at +Z, and extrusion spans [-width/2, +width/2] along X.
 */
function extrudeSideProfile(
  pointsZY: ReadonlyArray<readonly [number, number]>,
  width: number,
  bevel?: { thickness: number; size: number; segments?: number }
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  for (let i = 0; i < pointsZY.length; i++) {
    const [carZ, carY] = pointsZY[i];
    // Negate carZ so rotateY(+PI/2) puts nose (-Z) back at -Z and rear (+Z) at +Z
    const sx = -carZ;
    if (i === 0) shape.moveTo(sx, carY);
    else shape.lineTo(sx, carY);
  }
  shape.closePath();

  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: width,
    bevelEnabled: Boolean(bevel),
    bevelThickness: bevel?.thickness ?? 0,
    bevelSize: bevel?.size ?? 0,
    bevelSegments: bevel?.segments ?? 2,
    curveSegments: 10,
  });
  geom.translate(0, 0, -width * 0.5);
  geom.rotateY(Math.PI / 2);
  geom.computeVertexNormals();
  return geom;
}

/**
 * Extrudes a single flared side fender pod (positioned on one side +X or -X) with an arch cutout.
 */
function buildFenderPodGeometry(
  zFront: number,
  zRear: number,
  archCenterZ: number,
  archCenterY: number,
  archRadius: number,
  topFrontY: number,
  topRearY: number,
  bottomY: number,
  podWidth: number
): THREE.BufferGeometry {
  const pts: Array<[number, number]> = [];
  const archRearZ = archCenterZ + archRadius;
  const archFrontZ = archCenterZ - archRadius;

  // Bottom lip front -> arch start -> circular arch cutout -> bottom lip rear
  pts.push([zFront, bottomY]);

  const segs = 14;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const angle = Math.PI - t * Math.PI; // PI (front -Z) -> 0 (rear +Z)
    const az = archCenterZ + Math.cos(angle) * archRadius;
    const ay = Math.max(bottomY, archCenterY + Math.sin(angle) * archRadius);
    pts.push([az, ay]);
  }

  pts.push([zRear, bottomY]);
  pts.push([zRear, topRearY]);
  // Subtle crisp shoulder crest above the wheel arch
  const midZ = archCenterZ;
  const midY = Math.max(topFrontY, topRearY) + 0.045;
  pts.push([archRearZ + (zRear - archRearZ) * 0.25, midY - 0.01]);
  pts.push([midZ, midY]);
  pts.push([archFrontZ - (archFrontZ - zFront) * 0.25, topFrontY + 0.03]);
  pts.push([zFront, topFrontY]);

  return extrudeSideProfile(pts, podWidth, { thickness: 0.035, size: 0.025, segments: 2 });
}

function createLicensePlateTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#060a14';
  ctx.fillRect(0, 0, 512, 128);

  // Subtle metallic scanline sheen
  const grad = ctx.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0, 'rgba(25, 227, 255, 0.16)');
  grad.addColorStop(0.5, 'rgba(6, 10, 20, 0.0)');
  grad.addColorStop(1, 'rgba(255, 176, 32, 0.12)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 128);

  // Crisp glowing cyan frame border
  ctx.strokeStyle = '#19e3ff';
  ctx.lineWidth = 6;
  ctx.strokeRect(10, 10, 492, 108);

  // Corner amber accents
  ctx.fillStyle = '#ffb020';
  ctx.fillRect(10, 10, 32, 10);
  ctx.fillRect(470, 108, 32, 10);

  // Invented futuristic plate text
  ctx.fillStyle = '#e8fbff';
  ctx.font = '700 78px Oxanium, "SF Mono", "Menlo", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = '#19e3ff';
  ctx.shadowBlur = 14;
  ctx.fillText('AXL-88', 256, 68);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function createUnderglowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 512);

  // Soft wide cyan halo beneath chassis
  const grad = ctx.createRadialGradient(128, 256, 20, 128, 256, 195);
  grad.addColorStop(0.0, 'rgba(25, 227, 255, 0.90)');
  grad.addColorStop(0.45, 'rgba(25, 227, 255, 0.42)');
  grad.addColorStop(0.75, 'rgba(18, 130, 255, 0.14)');
  grad.addColorStop(1.0, 'rgba(25, 227, 255, 0.0)');
  ctx.save();
  ctx.scale(0.68, 1.25);
  ctx.translate(60, -52);
  ctx.fillStyle = grad;
  ctx.fillRect(-100, -100, 500, 750);
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createHeadlightPoolTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 256, 512);

  // Conic pool extending forward (-Z -> top of texture)
  const g = ctx.createLinearGradient(0, 500, 0, 16);
  g.addColorStop(0.0, 'rgba(235, 250, 255, 0.72)');
  g.addColorStop(0.28, 'rgba(195, 240, 255, 0.34)');
  g.addColorStop(0.72, 'rgba(110, 220, 255, 0.10)');
  g.addColorStop(1.0, 'rgba(80, 200, 255, 0.0)');

  ctx.beginPath();
  ctx.moveTo(98, 508);
  ctx.lineTo(158, 508);
  ctx.quadraticCurveTo(240, 210, 252, 24);
  ctx.quadraticCurveTo(128, -4, 4, 24);
  ctx.quadraticCurveTo(16, 210, 98, 508);
  ctx.closePath();
  ctx.fillStyle = g;
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createBeamCardTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, 128, 256);

  const g = ctx.createLinearGradient(0, 256, 0, 0);
  g.addColorStop(0.0, 'rgba(220, 248, 255, 0.55)');
  g.addColorStop(0.35, 'rgba(125, 232, 255, 0.18)');
  g.addColorStop(1.0, 'rgba(25, 227, 255, 0.0)');

  ctx.beginPath();
  ctx.moveTo(50, 256);
  ctx.lineTo(78, 256);
  ctx.lineTo(126, 0);
  ctx.lineTo(2, 0);
  ctx.closePath();
  ctx.fillStyle = g;
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createParticleGlowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
  grad.addColorStop(0.42, 'rgba(255, 255, 255, 0.55)');
  grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

interface WheelRig {
  steerPivot: THREE.Group;
  spinGroup: THREE.Group;
  rotorMat: THREE.MeshStandardMaterial;
  isFront: boolean;
  isLeft: boolean;
  baseX: number;
  baseZ: number;
  radius: number;
}

const MAX_PARTICLES = 96;

interface ParticleSlot {
  active: boolean;
  wx: number;
  wy: number;
  wz: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  size: number;
  kind: 'spark' | 'spray';
}

/**
 * Creates the original 1980s widebody wedge coupe hero vehicle (no real make/badge/logo).
 * Dimensions: ~4.56 m long (-2.28..+2.28), ~2.08 m wide, ~1.16 m tall. Nose at -Z, tail at +Z.
 */
export function createCarModel(): CarModelHandle {
  const disposables: { geometries: THREE.BufferGeometry[]; materials: THREE.Material[]; textures: THREE.Texture[] } = {
    geometries: [],
    materials: [],
    textures: [],
  };
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.geometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposables.materials.push(m);
    return m;
  };
  const trackTex = <T extends THREE.Texture>(t: T): T => {
    disposables.textures.push(t);
    return t;
  };

  const group = new THREE.Group();
  group.name = 'axlr8-car';

  // Sprung chassis pivot tilts with suspension pitch/roll while wheels remain planted on y = 0
  const bodyPivot = new THREE.Group();
  bodyPivot.name = 'car-body-pivot';
  group.add(bodyPivot);

  // --- Shared PBR Materials ---
  const paintBlack = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0x090a10,
      metalness: 0.65,
      roughness: 0.22,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
      envMapIntensity: 1.55,
    })
  );

  const roofAmber = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0xffb020,
      metalness: 0.22,
      roughness: 0.18,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      emissive: 0xff9d00,
      emissiveIntensity: 0.20,
      envMapIntensity: 1.35,
    })
  );

  const roofTrimMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.45, 0.92, 0.14),
      toneMapped: false,
    })
  );

  const matteCarbon = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x101218,
      metalness: 0.35,
      roughness: 0.62,
    })
  );

  const darkGlass = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0x050811,
      metalness: 0.4,
      roughness: 0.05,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      reflectivity: 1.0,
      envMapIntensity: 1.9,
    })
  );

  const titaniumMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x2a2f3d,
      metalness: 0.92,
      roughness: 0.22,
      envMapIntensity: 1.5,
    })
  );

  const exhaustLipMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x456b96,
      metalness: 0.95,
      roughness: 0.16,
      emissive: 0x102848,
      emissiveIntensity: 0.4,
    })
  );

  const exhaustBoreMat = trackMat(
    new THREE.MeshBasicMaterial({ color: 0x030306 })
  );

  const underglowStripMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.22, 2.05, 2.45),
      toneMapped: false,
    })
  );

  const headlightMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.4, 2.8, 3.0),
      toneMapped: false,
    })
  );

  const headlightCyanMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.2, 1.9, 2.6),
      toneMapped: false,
    })
  );

  const tailRedMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x2a0306,
      emissive: new THREE.Color(0xff142c),
      emissiveIntensity: 2.15,
      roughness: 0.18,
      metalness: 0.2,
      toneMapped: false,
    })
  );

  const tailAmberMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.1, 1.15, 0.08),
      toneMapped: false,
    })
  );

  const reverseMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.18, 0.20, 0.22),
      toneMapped: false,
    })
  );

  // Center sequential pulsing LED bars (unique materials for smooth wave animation)
  const seqMats: THREE.MeshBasicMaterial[] = [];
  for (let i = 0; i < 10; i++) {
    seqMats.push(
      trackMat(
        new THREE.MeshBasicMaterial({
          color: new THREE.Color(1.4, 0.08, 0.14),
          toneMapped: false,
        })
      )
    );
  }

  // --- 1. Main Sculpted Wedge Lower Hull (gloss black, beveled) ---
  // Inset by bevelSize (~0.035) so finished outer bounds hit z = -2.26 .. +2.27 cleanly
  const coreProfile: Array<[number, number]> = [
    [-2.20, 0.18], // lower wedge nose tip
    [-2.18, 0.37], // crisp front bumper face
    [-2.13, 0.47], // recessed headlamp brow edge
    [-1.42, 0.61], // crisp sloped front hood
    [-0.82, 0.71], // base of windshield
    [0.05, 0.75],  // door beltline crest
    [1.15, 0.79],  // rear haunch beltline rising slightly
    [2.13, 0.80],  // rear deck tail
    [2.21, 0.74],  // ducktail lip edge
    [2.22, 0.36],  // rear fascia bottom above diffuser
    [2.08, 0.19],  // diffuser tuck
    [1.00, 0.17],  // underfloor
    [-1.20, 0.16], // flat splitter belly
  ];
  const coreHull = new THREE.Mesh(
    trackGeo(extrudeSideProfile(coreProfile, 1.56, { thickness: 0.08, size: 0.035, segments: 3 })),
    paintBlack
  );
  bodyPivot.add(coreHull);

  // Crisp sculpted hood power dome / wedge center ridge
  const hoodRidgeProfile: Array<[number, number]> = [
    [-2.08, 0.47],
    [-1.35, 0.64],
    [-0.80, 0.75],
    [-0.80, 0.68],
    [-2.05, 0.43],
  ];
  const hoodRidge = new THREE.Mesh(
    trackGeo(extrudeSideProfile(hoodRidgeProfile, 0.86, { thickness: 0.04, size: 0.02, segments: 2 })),
    paintBlack
  );
  bodyPivot.add(hoodRidge);

  // --- 2. Flared Front & Rear Widebody Fender Arches ---
  // Front fenders (out to ~±1.00 m)
  const frontFenderGeo = trackGeo(
    buildFenderPodGeometry(-2.14, -0.78, -1.32, 0.33, 0.39, 0.49, 0.71, 0.16, 0.24)
  );
  const flFender = new THREE.Mesh(frontFenderGeo, paintBlack);
  flFender.position.x = -0.84;
  const frFender = new THREE.Mesh(frontFenderGeo, paintBlack);
  frFender.position.x = 0.84;
  bodyPivot.add(flFender, frFender);

  // Massive flared rear widebody haunches (out to ~±1.04 m -> 2.08 m total width!)
  const rearFenderGeo = trackGeo(
    buildFenderPodGeometry(0.46, 2.24, 1.30, 0.35, 0.415, 0.79, 0.83, 0.17, 0.30)
  );
  const rlFender = new THREE.Mesh(rearFenderGeo, paintBlack);
  rlFender.position.x = -0.855;
  const rrFender = new THREE.Mesh(rearFenderGeo, paintBlack);
  rrFender.position.x = 0.855;
  bodyPivot.add(rlFender, rrFender);

  // Dark inner wheel-well liners (prevent see-through gaps behind wheels)
  const linerGeo = trackGeo(new THREE.BoxGeometry(0.40, 0.62, 0.78));
  const linerCoords: Array<[number, number, number]> = [
    [-0.78, 0.39, -1.32],
    [0.78, 0.39, -1.32],
    [-0.78, 0.41, 1.30],
    [0.78, 0.41, 1.30],
  ];
  for (const [lx, ly, lz] of linerCoords) {
    const liner = new THREE.Mesh(linerGeo, matteCarbon);
    liner.position.set(lx, ly, lz);
    bodyPivot.add(liner);
  }

  // Deep side skirts + side intake pocket + 3 iconic 80s side intake strakes per side!
  const skirtGeo = trackGeo(new THREE.BoxGeometry(0.18, 0.14, 1.98));
  const strakeGeo = trackGeo(new THREE.BoxGeometry(0.11, 0.032, 0.68));
  const intakeRecessGeo = trackGeo(new THREE.BoxGeometry(0.14, 0.28, 0.64));
  for (const side of [-1, 1]) {
    const skirt = new THREE.Mesh(skirtGeo, matteCarbon);
    skirt.position.set(side * 0.89, 0.18, -0.02);
    bodyPivot.add(skirt);

    const recess = new THREE.Mesh(intakeRecessGeo, exhaustBoreMat);
    recess.position.set(side * 0.84, 0.47, 0.26);
    bodyPivot.add(recess);

    // 3 horizontal sculpted side strakes bridging door into wide rear haunch
    for (let s = 0; s < 3; s++) {
      const strake = new THREE.Mesh(strakeGeo, paintBlack);
      strake.position.set(side * 0.90, 0.37 + s * 0.088, 0.28);
      strake.rotation.x = 0.06;
      bodyPivot.add(strake);
    }

    // Cyan underglow skirt LED strip tucked neatly along rocker edge
    const ledStrip = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.035, 0.024, 1.92)), underglowStripMat);
    ledStrip.position.set(side * 0.92, 0.125, -0.02);
    bodyPivot.add(ledStrip);
  }

  // --- 3. Front Splitter, Canards & Recessed Wedge Grille ---
  const splitter = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.94, 0.045, 0.56)), matteCarbon);
  splitter.position.set(0, 0.135, -2.10);
  bodyPivot.add(splitter);

  const frontUnderglow = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.66, 0.022, 0.035)), underglowStripMat);
  frontUnderglow.position.set(0, 0.118, -2.26);
  bodyPivot.add(frontUnderglow);

  // Corner dive-plane canards
  const canardGeo = trackGeo(new THREE.BoxGeometry(0.24, 0.02, 0.22));
  for (const side of [-1, 1]) {
    const canard = new THREE.Mesh(canardGeo, matteCarbon);
    canard.position.set(side * 0.96, 0.25, -2.12);
    canard.rotation.set(0.14, side * -0.25, side * -0.18);
    bodyPivot.add(canard);
  }

  // Dark front air intake pocket + horizontal slat
  const noseIntake = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.48, 0.17, 0.10)), exhaustBoreMat);
  noseIntake.position.set(0, 0.24, -2.235);
  bodyPivot.add(noseIntake);

  // --- 4. Greenhouse Cabin, Amber-Yellow Roof (#ffb020) & Flying-Buttress C-Pillars ---
  // Dark tinted cabin core block
  const cabinProfile: Array<[number, number]> = [
    [-0.86, 0.72], // windshield base
    [-0.18, 1.115], // windshield header
    [0.74, 1.125],  // rear roof line
    [1.64, 0.80],   // fastback glass bottom
    [1.64, 0.70],
    [-0.86, 0.68],
  ];
  const cabinGlass = new THREE.Mesh(
    trackGeo(extrudeSideProfile(cabinProfile, 1.24, { thickness: 0.055, size: 0.015, segments: 2 })),
    darkGlass
  );
  bodyPivot.add(cabinGlass);

  // Gloss-black side C-pillar flying buttresses (signature 80s turbo wedge!)
  const buttressProfile: Array<[number, number]> = [
    [0.54, 1.135],
    [0.78, 1.125],
    [1.82, 0.81],
    [1.82, 0.75],
    [1.42, 0.78],
    [0.54, 1.01],
  ];
  const buttressGeo = trackGeo(
    extrudeSideProfile(buttressProfile, 0.13, { thickness: 0.025, size: 0.015, segments: 2 })
  );
  for (const side of [-1, 1]) {
    const buttress = new THREE.Mesh(buttressGeo, paintBlack);
    buttress.position.x = side * 0.65;
    bodyPivot.add(buttress);
  }

  // Gloss-black slim A-pillars framing the raked windshield
  const aPillarGeo = trackGeo(new THREE.BoxGeometry(0.065, 0.065, 0.82));
  for (const side of [-1, 1]) {
    const aPillar = new THREE.Mesh(aPillarGeo, paintBlack);
    aPillar.position.set(side * 0.65, 0.92, -0.52);
    aPillar.rotation.set(0.51, side * 0.06, 0);
    bodyPivot.add(aPillar);
  }

  // AMBER-YELLOW ROOF (#ffb020) with glossy clearcoat + crisp rim glow trim!
  const roofProfile: Array<[number, number]> = [
    [-0.22, 1.112],
    [-0.08, 1.142],
    [0.32, 1.146],
    [0.72, 1.132],
    [0.82, 1.104],
    [0.76, 1.092],
    [-0.18, 1.092],
  ];
  const roofCap = new THREE.Mesh(
    trackGeo(extrudeSideProfile(roofProfile, 1.18, { thickness: 0.06, size: 0.018, segments: 3 })),
    roofAmber
  );
  bodyPivot.add(roofCap);

  // Subtle glowing amber roof rail edge highlights so the silhouette gleams at night
  const railGeo = trackGeo(new THREE.BoxGeometry(0.024, 0.022, 0.96));
  for (const side of [-1, 1]) {
    const rail = new THREE.Mesh(railGeo, roofTrimMat);
    rail.position.set(side * 0.635, 1.132, 0.29);
    bodyPivot.add(rail);
  }
  const rearRoofTrim = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.26, 0.022, 0.028)), roofTrimMat);
  rearRoofTrim.position.set(0, 1.132, 0.78);
  bodyPivot.add(rearRoofTrim);

  // Sculpted aero wing mirrors
  const mirrorHousingGeo = trackGeo(new THREE.BoxGeometry(0.18, 0.075, 0.12));
  const mirrorStalkGeo = trackGeo(new THREE.BoxGeometry(0.08, 0.055, 0.06));
  for (const side of [-1, 1]) {
    const stalk = new THREE.Mesh(mirrorStalkGeo, paintBlack);
    stalk.position.set(side * 0.80, 0.76, -0.58);
    const housing = new THREE.Mesh(mirrorHousingGeo, paintBlack);
    housing.position.set(side * 0.90, 0.80, -0.56);
    housing.rotation.y = side * -0.18;
    const tick = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.09, 0.016, 0.02)), tailAmberMat);
    tick.position.set(side * 0.91, 0.80, -0.622);
    bodyPivot.add(stalk, housing, tick);
  }

  // --- 5. Classic 80s Rear Deck Louver Slats ---
  const louverGeo = trackGeo(new THREE.BoxGeometry(1.16, 0.018, 0.115));
  for (let i = 0; i < 7; i++) {
    const t = i / 6;
    const lz = 0.82 + t * 0.90;
    const ly = 1.10 - t * 0.27;
    const slat = new THREE.Mesh(louverGeo, matteCarbon);
    slat.position.set(0, ly, lz);
    slat.rotation.x = 0.20;
    bodyPivot.add(slat);
  }
  // Subtle warm engine-bay amber-red glow slit nestled under the rear louvers
  const bayGlowMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.4, 0.26, 0.08),
      toneMapped: false,
      transparent: true,
      opacity: 0.72,
    })
  );
  const bayGlow = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.92, 0.018, 0.08)), bayGlowMat);
  bayGlow.position.set(0, 0.835, 1.56);
  bodyPivot.add(bayGlow);

  // --- 6. Integrated Ducktail + Twin-Post Low Rear Wing with Endplates ---
  const ducktailProfile: Array<[number, number]> = [
    [1.96, 0.80],
    [2.24, 0.82],
    [2.30, 0.90],
    [2.24, 0.905],
    [2.12, 0.84],
    [1.96, 0.83],
  ];
  const ducktail = new THREE.Mesh(
    trackGeo(extrudeSideProfile(ducktailProfile, 1.94, { thickness: 0.03, size: 0.012, segments: 2 })),
    paintBlack
  );
  bodyPivot.add(ducktail);

  // Twin sculpted wing uprights
  const postGeo = trackGeo(new THREE.BoxGeometry(0.055, 0.23, 0.24));
  for (const side of [-1, 1]) {
    const post = new THREE.Mesh(postGeo, matteCarbon);
    post.position.set(side * 0.56, 0.93, 2.06);
    post.rotation.x = -0.22;
    bodyPivot.add(post);
  }

  // Wide low rear airfoil blade (2.06 m span)
  const wingBladeProfile: Array<[number, number]> = [
    [1.96, 1.035],
    [2.12, 1.052],
    [2.28, 1.078],
    [2.27, 1.058],
    [2.10, 1.028],
    [1.96, 1.018],
  ];
  const wingBlade = new THREE.Mesh(
    trackGeo(extrudeSideProfile(wingBladeProfile, 2.04, { thickness: 0.02, size: 0.008, segments: 2 })),
    paintBlack
  );
  bodyPivot.add(wingBlade);

  // Angular rear wing endplates + thin amber trim edge
  const endplateProfile: Array<[number, number]> = [
    [1.91, 0.96],
    [2.29, 0.99],
    [2.31, 1.135],
    [1.96, 1.095],
  ];
  const endplateGeo = trackGeo(
    extrudeSideProfile(endplateProfile, 0.028, { thickness: 0.006, size: 0.006, segments: 1 })
  );
  const endTrimGeo = trackGeo(new THREE.BoxGeometry(0.036, 0.018, 0.34));
  for (const side of [-1, 1]) {
    const ep = new THREE.Mesh(endplateGeo, paintBlack);
    ep.position.x = side * 1.035;
    bodyPivot.add(ep);

    const trim = new THREE.Mesh(endTrimGeo, roofTrimMat);
    trim.position.set(side * 1.038, 1.11, 2.13);
    trim.rotation.x = -0.10;
    bodyPivot.add(trim);
  }

  // --- 7. Rear Fascia, Full-Width Segmented Tail-Light Bar & "AXL-88" Plate ---
  // Core hull rear bevel peaks at z ~ 2.255, so fascia/LEDs/plate sit proudly at z = 2.265..2.315
  const fasciaPanel = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.96, 0.25, 0.08)), exhaustBoreMat);
  fasciaPanel.position.set(0, 0.585, 2.255);
  bodyPivot.add(fasciaPanel);

  // Full-width segmented crimson LED bars (18 segments -> gorgeous 80s grid tail-light!)
  const segCount = 18;
  const segWidth = 0.078;
  const segSpacing = 0.099;
  const tailSegGeo = trackGeo(new THREE.BoxGeometry(segWidth, 0.092, 0.036));
  for (let i = 0; i < segCount; i++) {
    const x = (i - (segCount - 1) * 0.5) * segSpacing;
    const seg = new THREE.Mesh(tailSegGeo, tailRedMat);
    seg.position.set(x, 0.625, 2.295);
    bodyPivot.add(seg);
  }

  // Outer corner amber turn-signal blades
  const cornerAmberGeo = trackGeo(new THREE.BoxGeometry(0.088, 0.044, 0.04));
  for (const side of [-1, 1]) {
    const corner = new THREE.Mesh(cornerAmberGeo, tailAmberMat);
    corner.position.set(side * 0.915, 0.525, 2.296);
    bodyPivot.add(corner);

    const rev = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.11, 0.034, 0.038)), reverseMat);
    rev.position.set(side * 0.72, 0.525, 2.295);
    bodyPivot.add(rev);
  }

  // Center sequential pulsing LED bar (10 micro-pips right beneath the main red bar)
  const seqGeo = trackGeo(new THREE.BoxGeometry(0.082, 0.036, 0.036));
  for (let i = 0; i < 10; i++) {
    const x = (i - 4.5) * 0.105;
    const pip = new THREE.Mesh(seqGeo, seqMats[i]);
    pip.position.set(x, 0.534, 2.298);
    bodyPivot.add(pip);
  }

  // Rear license plate recessed pocket + glowing "AXL-88" CanvasTexture
  const plateTex = trackTex(createLicensePlateTexture());
  const plateMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: plateTex,
      emissiveMap: plateTex,
      emissive: 0xffffff,
      emissiveIntensity: 1.55,
      roughness: 0.35,
      metalness: 0.25,
      toneMapped: false,
    })
  );
  const plateMesh = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(0.58, 0.145)), plateMat);
  plateMesh.position.set(0, 0.395, 2.296);
  bodyPivot.add(plateMesh);

  // --- 8. Aggressive Rear Diffuser, Fins & Quad Titanium Exhausts + Afterburner Flames ---
  const diffuserBase = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.90, 0.20, 0.34)), matteCarbon);
  diffuserBase.position.set(0, 0.22, 2.13);
  bodyPivot.add(diffuserBase);

  const finGeo = trackGeo(new THREE.BoxGeometry(0.032, 0.22, 0.36));
  const finXs = [-0.84, -0.68, -0.25, 0.25, 0.68, 0.84];
  for (const fx of finXs) {
    const fin = new THREE.Mesh(finGeo, paintBlack);
    fin.position.set(fx, 0.21, 2.16);
    fin.rotation.y = Math.sign(fx) * 0.08;
    bodyPivot.add(fin);
  }

  const rearUnderglow = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.62, 0.022, 0.035)), underglowStripMat);
  rearUnderglow.position.set(0, 0.125, 2.26);
  bodyPivot.add(rearUnderglow);

  // Custom afterburner flame ShaderMaterial
  const flameUniforms = {
    uTime: { value: 0 },
    uIntensity: { value: 0 },
  };
  const flameMat = trackMat(
    new THREE.ShaderMaterial({
      uniforms: flameUniforms,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uIntensity;
        varying vec2 vUv;
        void main() {
          // vUv.y: 0 = nozzle mouth, 1 = flame tip
          float t = vUv.y;
          float flicker = 0.82 + 0.18 * sin(uTime * 68.0 - t * 18.0) * sin(uTime * 37.0 + t * 11.0);
          float shock = pow(max(0.0, sin(t * 22.0 - uTime * 48.0)), 6.0) * (1.0 - t);
          float coreMask = smoothstep(0.0, 0.08, t) * pow(1.0 - t, 1.45);
          // Inner hot amber-white -> electric cyan -> deep magenta-violet tail
          vec3 colHot = vec3(2.8, 2.35, 1.4);
          vec3 colCyan = vec3(0.25, 2.3, 3.2);
          vec3 colTail = vec3(1.9, 0.25, 2.1);
          vec3 col = mix(colHot, colCyan, smoothstep(0.08, 0.48, t));
          col = mix(col, colTail, smoothstep(0.50, 0.96, t));
          col += vec3(1.6, 1.2, 0.5) * shock * 0.65;
          float alpha = coreMask * flicker * uIntensity;
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(col * alpha, alpha);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    })
  );

  // Quad titanium exhaust outlets + paired afterburner cones
  const exhaustXs = [-0.55, -0.39, 0.39, 0.55];
  const outerPipeGeo = trackGeo(new THREE.CylinderGeometry(0.064, 0.064, 0.24, 16, 1, true));
  outerPipeGeo.rotateX(Math.PI / 2);
  const lipRingGeo = trackGeo(new THREE.TorusGeometry(0.058, 0.011, 10, 18));
  const boreGeo = trackGeo(new THREE.CircleGeometry(0.052, 16));
  const flameConeGeo = trackGeo(new THREE.CylinderGeometry(0.055, 0.008, 1.0, 12, 1, true));
  // Align cone base (wider radius) at y=0 extending toward +Z (behind car)
  flameConeGeo.rotateX(-Math.PI / 2);
  flameConeGeo.translate(0, 0, 0.5);

  const flameMeshes: THREE.Mesh[] = [];
  for (const ex of exhaustXs) {
    const pipe = new THREE.Mesh(outerPipeGeo, titaniumMat);
    pipe.position.set(ex, 0.245, 2.24);
    const lip = new THREE.Mesh(lipRingGeo, exhaustLipMat);
    lip.position.set(ex, 0.245, 2.355);
    const bore = new THREE.Mesh(boreGeo, exhaustBoreMat);
    bore.position.set(ex, 0.245, 2.31);
    bodyPivot.add(pipe, lip, bore);

    const flame = new THREE.Mesh(flameConeGeo, flameMat);
    flame.position.set(ex, 0.245, 2.35);
    flame.visible = false;
    bodyPivot.add(flame);
    flameMeshes.push(flame);
  }

  // --- 9. Front Recessed Wedge Headlights, Ground Pools & Volumetric Beam Cards ---
  const headlightPocketGeo = trackGeo(new THREE.BoxGeometry(0.42, 0.095, 0.11));
  const headlightBarGeo = trackGeo(new THREE.BoxGeometry(0.36, 0.042, 0.04));
  const headlightBrowGeo = trackGeo(new THREE.BoxGeometry(0.39, 0.016, 0.045));
  const beamCardTex = trackTex(createBeamCardTexture());
  const beamCardMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: beamCardTex,
      transparent: true,
      opacity: 0.14,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    })
  );
  const beamCardGeo = trackGeo(new THREE.PlaneGeometry(1.15, 6.2));
  beamCardGeo.rotateX(-Math.PI / 2);
  beamCardGeo.translate(0, 0, -3.1);

  for (const side of [-1, 1]) {
    const pocket = new THREE.Mesh(headlightPocketGeo, exhaustBoreMat);
    pocket.position.set(side * 0.68, 0.425, -2.17);
    const bar = new THREE.Mesh(headlightBarGeo, headlightMat);
    bar.position.set(side * 0.68, 0.422, -2.215);
    const brow = new THREE.Mesh(headlightBrowGeo, headlightCyanMat);
    brow.position.set(side * 0.68, 0.458, -2.213);
    bodyPivot.add(pocket, bar, brow);

    // Subtle volumetric beam card emerging forward from each headlamp
    const card = new THREE.Mesh(beamCardGeo, beamCardMat);
    card.position.set(side * 0.68, 0.36, -2.22);
    card.rotation.x = 0.05;
    bodyPivot.add(card);
  }

  // Twin additive ground headlight pool decals (guaranteed crisp glow on wet road in High & Low!)
  const poolTex = trackTex(createHeadlightPoolTexture());
  const poolMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: poolTex,
      transparent: true,
      opacity: 0.36,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    })
  );
  const poolGeo = trackGeo(new THREE.PlaneGeometry(4.4, 15.0));
  poolGeo.rotateX(-Math.PI / 2);
  for (const side of [-1, 1]) {
    const pool = new THREE.Mesh(poolGeo, poolMat);
    pool.position.set(side * 0.72, 0.036, -9.4);
    group.add(pool);
  }

  // One economical wide SpotLight (no shadow map) for real illumination on road & barriers ahead
  const spotTarget = new THREE.Object3D();
  spotTarget.position.set(0, 0, -28);
  group.add(spotTarget);
  const headSpot = new THREE.SpotLight(0xdaf4ff, 18.0, 56, Math.PI * 0.24, 0.68, 1.35);
  headSpot.position.set(0, 0.56, -2.18);
  headSpot.target = spotTarget;
  headSpot.castShadow = false;
  group.add(headSpot);

  // --- 10. Cyan Underglow Ground Decal + Local PointLight ---
  const underglowTex = trackTex(createUnderglowTexture());
  const underglowDecalMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: underglowTex,
      transparent: true,
      opacity: 0.62,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    })
  );
  const underglowDecalGeo = trackGeo(new THREE.PlaneGeometry(3.45, 5.75));
  underglowDecalGeo.rotateX(-Math.PI / 2);
  const underglowDecal = new THREE.Mesh(underglowDecalGeo, underglowDecalMat);
  underglowDecal.position.set(0, 0.030, 0);
  group.add(underglowDecal);

  const underLight = new THREE.PointLight(0x19e3ff, 5.8, 7.5, 1.8);
  underLight.position.set(0, 0.30, 0);
  group.add(underLight);

  // --- 11. Four Detailed Staggered Wheels (turbine rims, glowing brake discs/calipers) ---
  const tyreMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x101218,
      roughness: 0.86,
      metalness: 0.08,
    })
  );
  const rimMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x262c38,
      metalness: 0.88,
      roughness: 0.24,
      envMapIntensity: 1.5,
    })
  );
  const rimAccentMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.18, 1.65, 2.05),
      toneMapped: false,
    })
  );
  const caliperMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xd9381e,
      metalness: 0.45,
      roughness: 0.38,
    })
  );

  function buildWheel(baseX: number, baseZ: number, radius: number, width: number, isFront: boolean): WheelRig {
    const isLeft = baseX < 0;
    const steerPivot = new THREE.Group();
    steerPivot.position.set(baseX, radius, baseZ);
    group.add(steerPivot);

    // Non-spinning brake rotor & caliper mounted to steering knuckle
    const rotorMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x5d6470,
        metalness: 0.88,
        roughness: 0.28,
        emissive: new THREE.Color(0xff4e08),
        emissiveIntensity: 0.0,
        toneMapped: false,
      })
    );
    const rotorGeo = trackGeo(new THREE.CylinderGeometry(radius * 0.62, radius * 0.62, 0.036, 20));
    rotorGeo.rotateZ(Math.PI / 2);
    const rotor = new THREE.Mesh(rotorGeo, rotorMat);
    rotor.position.x = (isLeft ? -1 : 1) * (width * 0.14);
    steerPivot.add(rotor);

    const caliper = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.085, 0.15, 0.11)), caliperMat);
    caliper.position.set((isLeft ? -1 : 1) * (width * 0.18), 0.04, 0.14);
    steerPivot.add(caliper);

    // Spinning wheel & turbine rim assembly
    const spinGroup = new THREE.Group();
    steerPivot.add(spinGroup);

    // Low-profile rubber tyre built via LatheGeometry so sidewalls look plump & realistic
    const rIn = radius * 0.69;
    const hw = width * 0.5;
    const profilePts = [
      new THREE.Vector2(rIn, -hw),
      new THREE.Vector2(radius - 0.02, -hw),
      new THREE.Vector2(radius, -hw + 0.032),
      new THREE.Vector2(radius, hw - 0.032),
      new THREE.Vector2(radius - 0.02, hw),
      new THREE.Vector2(rIn, hw),
    ];
    const tyreGeo = trackGeo(new THREE.LatheGeometry(profilePts, 28));
    tyreGeo.rotateZ(Math.PI / 2);
    const tyre = new THREE.Mesh(tyreGeo, tyreMat);
    spinGroup.add(tyre);

    // Dark-gunmetal wheel barrel lip
    const barrelGeo = trackGeo(new THREE.CylinderGeometry(rIn + 0.008, rIn + 0.008, width * 0.92, 24, 1, true));
    barrelGeo.rotateZ(Math.PI / 2);
    spinGroup.add(new THREE.Mesh(barrelGeo, rimMat));

    const outerFaceX = (isLeft ? -1 : 1) * (hw - 0.025);
    const lipRing = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(rIn - 0.005, 0.016, 8, 28)), rimMat);
    lipRing.rotation.y = Math.PI / 2;
    lipRing.position.x = outerFaceX;
    spinGroup.add(lipRing);

    // 10 angled gunmetal turbine spokes
    const spokeGeo = trackGeo(new THREE.BoxGeometry(0.026, rIn * 0.88, 0.042));
    for (let s = 0; s < 10; s++) {
      const a = (s / 10) * Math.PI * 2;
      const spoke = new THREE.Mesh(spokeGeo, rimMat);
      spoke.position.set(outerFaceX - (isLeft ? -0.012 : 0.012), Math.sin(a) * rIn * 0.49, Math.cos(a) * rIn * 0.49);
      spoke.rotation.x = a + 0.36; // turbine blade angle
      spinGroup.add(spoke);
    }

    // Center-lock hub with crisp cyan accent ring
    const hub = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.075, 0.085, 0.055, 16)), rimMat);
    hub.rotation.z = Math.PI / 2;
    hub.position.x = outerFaceX;
    const capRing = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.046, 0.009, 6, 16)), rimAccentMat);
    capRing.rotation.y = Math.PI / 2;
    capRing.position.x = outerFaceX + (isLeft ? -0.028 : 0.028);
    spinGroup.add(hub, capRing);

    return { steerPivot, spinGroup, rotorMat, isFront, isLeft, baseX, baseZ, radius };
  }

  const wheels: WheelRig[] = [
    buildWheel(-0.85, -1.32, 0.33, 0.26, true),
    buildWheel(0.85, -1.32, 0.33, 0.26, true),
    buildWheel(-0.86, 1.30, 0.35, 0.34, false),
    buildWheel(0.86, 1.30, 0.35, 0.34, false),
  ];

  // --- 12. Pooled World-Space Rear Tyre Spray & Drift Spark Emitter (1 Draw Call!) ---
  const particleGeo = trackGeo(new THREE.PlaneGeometry(1, 1));
  const particleTex = trackTex(createParticleGlowTexture());
  const particleMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: particleTex,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    })
  );
  const particleMesh = new THREE.InstancedMesh(particleGeo, particleMat, MAX_PARTICLES);
  particleMesh.frustumCulled = false;
  particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const initColor = new THREE.Color(0, 0, 0);
  const zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
  for (let i = 0; i < MAX_PARTICLES; i++) {
    particleMesh.setMatrixAt(i, zeroMat);
    particleMesh.setColorAt(i, initColor);
  }
  particleMesh.instanceMatrix.needsUpdate = true;
  if (particleMesh.instanceColor) particleMesh.instanceColor.needsUpdate = true;
  group.add(particleMesh);

  const particles: ParticleSlot[] = [];
  for (let i = 0; i < MAX_PARTICLES; i++) {
    particles.push({
      active: false,
      wx: 0,
      wy: 0,
      wz: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      life: 0,
      maxLife: 0.4,
      size: 0.1,
      kind: 'spray',
    });
  }
  let nextSlot = 0;
  let emitAccumSpark = 0;
  let emitAccumSpray = 0;
  let brakeHeat = 0;

  // Scratch math objects (zero allocations per frame)
  const invCarQuat = new THREE.Quaternion();
  const tmpWorldPos = new THREE.Vector3();
  const tmpLocalPos = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  const tmpScale = new THREE.Vector3();
  const tmpMat = new THREE.Matrix4();
  const tmpColor = new THREE.Color();
  const tmpDir = new THREE.Vector3();
  const yAxis = new THREE.Vector3(0, 1, 0);

  function spawnParticle(
    wx: number,
    wy: number,
    wz: number,
    vx: number,
    vy: number,
    vz: number,
    maxLife: number,
    size: number,
    kind: 'spark' | 'spray'
  ): void {
    const p = particles[nextSlot];
    nextSlot = (nextSlot + 1) % MAX_PARTICLES;
    p.active = true;
    p.wx = wx;
    p.wy = wy;
    p.wz = wz;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.life = 0;
    p.maxLife = maxLife;
    p.size = size;
    p.kind = kind;
  }

  function update(state: CarState, dt: number, elapsed: number): void {
    const safeDt = Math.max(0, Math.min(dt, 0.05));

    // Apply world transform matching src/types.ts convention
    group.position.set(state.x, state.y, state.z);
    group.rotation.set(0, state.yaw, 0);

    // Sprung chassis pitch/roll (YXZ avoids gimbal coupling)
    bodyPivot.rotation.set(state.pitch, 0, state.roll, 'YXZ');

    // Update wheel steering & spin (negative X rotation rolls forward along -Z)
    brakeHeat += ((state.braking && state.speedAbs > 8 ? 1 : 0) - brakeHeat) * (1 - Math.exp(-5.0 * safeDt));
    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i];
      if (w.isFront) {
        w.steerPivot.rotation.y = state.steerAngle;
      }
      w.spinGroup.rotation.x = -state.wheelSpin;
      w.rotorMat.emissiveIntensity = brakeHeat * 2.25;
    }

    // Rear tail-light brake intensity & reverse lamps
    const targetTail = state.braking ? 4.8 : state.boosting ? 2.9 : 2.15;
    tailRedMat.emissiveIntensity += (targetTail - tailRedMat.emissiveIntensity) * (1 - Math.exp(-14 * safeDt));
    if (state.reversing) {
      reverseMat.color.setRGB(2.0, 2.3, 2.5);
    } else {
      reverseMat.color.setRGB(0.14, 0.16, 0.20);
    }

    // Sequential pulsing center bar (cyan/amber wave on boost, amber wave on drift, subtle crimson idle)
    for (let i = 0; i < 10; i++) {
      const distFromCenter = Math.abs(i - 4.5) / 4.5; // 0 center -> 1 outer
      if (state.boosting) {
        const wave = Math.sin(elapsed * 26.0 - distFromCenter * 5.2) * 0.5 + 0.5;
        seqMats[i].color.setRGB(0.3 + wave * 1.4, 1.3 + wave * 1.5, 2.4 + wave * 0.8);
      } else if (state.drifting) {
        const wave = Math.sin(elapsed * 18.0 - distFromCenter * 4.5) * 0.5 + 0.5;
        seqMats[i].color.setRGB(1.9 + wave * 1.1, 0.75 + wave * 0.8, 0.06);
      } else if (state.braking) {
        seqMats[i].color.setRGB(3.6, 0.22, 0.18);
      } else {
        const breathe = 0.5 + 0.5 * Math.sin(elapsed * 3.8 - distFromCenter * 2.4);
        seqMats[i].color.setRGB(1.25 + breathe * 0.85, 0.06, 0.12);
      }
    }

    // Afterburner boost flames
    flameUniforms.uTime.value = elapsed;
    const targetFlame = state.boosting ? 1.0 : state.speedKmh > 140 ? 0.16 : 0.0;
    flameUniforms.uIntensity.value += (targetFlame - flameUniforms.uIntensity.value) * (1 - Math.exp(-16 * safeDt));
    const fi = flameUniforms.uIntensity.value;
    const flameVisible = fi > 0.03;
    const flameLen = state.boosting ? 1.45 + Math.sin(elapsed * 52) * 0.32 : 0.35 + fi * 0.4;
    const flameRad = state.boosting ? 1.25 : 0.65;
    for (let i = 0; i < flameMeshes.length; i++) {
      const fm = flameMeshes[i];
      fm.visible = flameVisible;
      if (flameVisible) {
        fm.scale.set(flameRad, flameRad, flameLen);
      }
    }

    // Underglow pulse during boost
    const underPulse = state.boosting ? 1.28 + Math.sin(elapsed * 22) * 0.14 : 1.0;
    underglowDecalMat.opacity = 0.58 * underPulse;
    underLight.intensity = 5.6 * underPulse;

    // Emit rear tyre spray & drift sparks
    const fx = -Math.sin(state.yaw);
    const fz = -Math.cos(state.yaw);
    const rx = Math.cos(state.yaw);
    const rz = -Math.sin(state.yaw);

    if ((state.drifting || Math.abs(state.slipAngle) > 0.17) && state.speedAbs > 8.5) {
      emitAccumSpark += safeDt * (state.drifting ? 62 : 28);
      while (emitAccumSpark >= 1) {
        emitAccumSpark -= 1;
        const side = Math.random() < 0.5 ? -0.86 : 0.86;
        const wx = state.x - fx * 1.38 + rx * (side + (Math.random() - 0.5) * 0.18);
        const wz = state.z - fz * 1.38 + rz * (side + (Math.random() - 0.5) * 0.18);
        const eject = 6 + Math.random() * 9;
        spawnParticle(
          wx,
          0.08 + Math.random() * 0.08,
          wz,
          state.vx * 0.25 - fx * eject + (Math.random() - 0.5) * 3.8,
          1.2 + Math.random() * 2.6,
          state.vz * 0.25 - fz * eject + (Math.random() - 0.5) * 3.8,
          0.16 + Math.random() * 0.16,
          0.055 + Math.random() * 0.05,
          'spark'
        );
      }
    }

    if (state.speedAbs > 18 || state.boosting) {
      const rate = state.boosting ? 46 : Math.min(34, (state.speedAbs - 14) * 0.9);
      emitAccumSpray += safeDt * rate;
      while (emitAccumSpray >= 1) {
        emitAccumSpray -= 1;
        const side = Math.random() < 0.5 ? -0.86 : 0.86;
        const wx = state.x - fx * 1.56 + rx * (side + (Math.random() - 0.5) * 0.26);
        const wz = state.z - fz * 1.56 + rz * (side + (Math.random() - 0.5) * 0.26);
        spawnParticle(
          wx,
          0.12 + Math.random() * 0.10,
          wz,
          state.vx * 0.18 - fx * (2 + Math.random() * 4) + (Math.random() - 0.5) * 1.6,
          0.55 + Math.random() * 1.15,
          state.vz * 0.18 - fz * (2 + Math.random() * 4) + (Math.random() - 0.5) * 1.6,
          0.24 + Math.random() * 0.22,
          0.16 + Math.random() * 0.18,
          'spray'
        );
      }
    }

    // Integrate world-space particles & convert back to car local space for the single InstancedMesh
    invCarQuat.setFromAxisAngle(yAxis, -state.yaw);
    let anyChanged = false;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = particles[i];
      if (!p.active) continue;
      p.life += safeDt;
      if (p.life >= p.maxLife) {
        p.active = false;
        particleMesh.setMatrixAt(i, zeroMat);
        anyChanged = true;
        continue;
      }

      const age = p.life / p.maxLife;
      const fade = 1 - age;
      p.wx += p.vx * safeDt;
      p.wy += p.vy * safeDt;
      p.wz += p.vz * safeDt;
      if (p.kind === 'spark') {
        p.vy -= 9.8 * safeDt;
        if (p.wy < 0.04) {
          p.wy = 0.04;
          p.vy *= -0.35;
        }
      } else {
        p.vy *= Math.exp(-3.0 * safeDt);
      }

      // Transform world particle position into car local coords
      tmpWorldPos.set(p.wx - state.x, p.wy - state.y, p.wz - state.z);
      tmpLocalPos.copy(tmpWorldPos).applyQuaternion(invCarQuat);

      if (p.kind === 'spark') {
        // Stretch spark along local velocity direction
        tmpDir.set(p.vx, p.vy, p.vz).applyQuaternion(invCarQuat);
        if (tmpDir.lengthSq() > 1e-4) tmpDir.normalize();
        else tmpDir.set(0, 0, 1);
        tmpQuat.setFromUnitVectors(yAxis, tmpDir);
        const s = p.size * fade;
        tmpScale.set(s * 0.55, s * 6.0, 1);
        tmpColor.setRGB(3.1 * fade, (1.55 * fade + 0.15) * fade, 0.28 * fade);
      } else {
        tmpQuat.identity();
        const s = p.size * (0.7 + age * 1.45);
        tmpScale.set(s, s * 0.65, 1);
        tmpColor.setRGB(0.24 * fade, 0.58 * fade, 0.72 * fade);
      }

      tmpMat.compose(tmpLocalPos, tmpQuat, tmpScale);
      particleMesh.setMatrixAt(i, tmpMat);
      particleMesh.setColorAt(i, tmpColor);
      anyChanged = true;
    }

    if (anyChanged) {
      particleMesh.instanceMatrix.needsUpdate = true;
      if (particleMesh.instanceColor) particleMesh.instanceColor.needsUpdate = true;
    }
  }

  function dispose(): void {
    for (const g of disposables.geometries) g.dispose();
    for (const m of disposables.materials) m.dispose();
    for (const t of disposables.textures) t.dispose();
  }

  return { group, update, dispose };
}
