import * as THREE from 'three';
import type { CarState } from '../types';

export interface CarModelHandle {
  group: THREE.Group;
  update: (state: CarState, dt: number, elapsed: number) => void;
  dispose: () => void;
}

interface GeomPart {
  geo: THREE.BufferGeometry;
  matrix?: THREE.Matrix4;
  color?: [number, number, number];
}

/**
 * Merges static BufferGeometries into a single non-indexed BufferGeometry
 * (with optional per-part transform and raw linear HDR vertex color).
 */
function mergeParts(parts: GeomPart[], includeColors = false): THREE.BufferGeometry {
  let totalVerts = 0;
  const prepared: Array<{ geo: THREE.BufferGeometry; color?: [number, number, number] }> = [];

  for (const part of parts) {
    const g = part.geo.index ? part.geo.toNonIndexed() : part.geo.clone();
    if (part.matrix) g.applyMatrix4(part.matrix);
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const pos = g.getAttribute('position');
    totalVerts += pos.count;
    prepared.push({ geo: g, color: part.color });
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const colors = includeColors ? new Float32Array(totalVerts * 3) : null;

  let offset = 0;
  for (const { geo, color } of prepared) {
    const pos = geo.getAttribute('position');
    const norm = geo.getAttribute('normal');
    const uv = geo.getAttribute('uv');
    const count = pos.count;

    positions.set(pos.array as Float32Array, offset * 3);
    normals.set(norm.array as Float32Array, offset * 3);
    if (uv) {
      uvs.set(uv.array as Float32Array, offset * 2);
    }
    if (colors) {
      const r = color?.[0] ?? 1;
      const g = color?.[1] ?? 1;
      const b = color?.[2] ?? 1;
      for (let i = 0; i < count; i++) {
        const ci = (offset + i) * 3;
        colors[ci] = r;
        colors[ci + 1] = g;
        colors[ci + 2] = b;
      }
    }
    offset += count;
    geo.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  if (colors) {
    merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }
  merged.computeBoundingSphere();
  return merged;
}

function makeTransform(
  px: number,
  py: number,
  pz: number,
  rx = 0,
  ry = 0,
  rz = 0,
  order: THREE.EulerOrder = 'XYZ'
): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, order));
  m.compose(new THREE.Vector3(px, py, pz), q, new THREE.Vector3(1, 1, 1));
  return m;
}

/**
 * Maps a 2D side silhouette (carZ, carY) into Three.js geometry where car nose is at -Z,
 * tail is at +Z, and extrusion spans [-width/2, +width/2] along X.
 */
function extrudeSideProfile(
  pointsZY: ReadonlyArray<readonly [number, number]>,
  width: number,
  bevel?: { thickness: number; size: number; segments?: number }
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  for (let i = 0; i < pointsZY.length; i++) {
    const [carZ, carY] = pointsZY[i];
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

  pts.push([zFront, bottomY]);
  const segs = 14;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const angle = Math.PI - t * Math.PI;
    const az = archCenterZ + Math.cos(angle) * archRadius;
    const ay = Math.max(bottomY, archCenterY + Math.sin(angle) * archRadius);
    pts.push([az, ay]);
  }
  pts.push([zRear, bottomY]);
  pts.push([zRear, topRearY]);
  const midY = Math.max(topFrontY, topRearY) + 0.045;
  pts.push([archRearZ + (zRear - archRearZ) * 0.25, midY - 0.01]);
  pts.push([archCenterZ, midY]);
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

  const grad = ctx.createLinearGradient(0, 0, 0, 128);
  grad.addColorStop(0, 'rgba(25, 227, 255, 0.16)');
  grad.addColorStop(0.5, 'rgba(6, 10, 20, 0.0)');
  grad.addColorStop(1, 'rgba(255, 176, 32, 0.12)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 128);

  ctx.strokeStyle = '#19e3ff';
  ctx.lineWidth = 6;
  ctx.strokeRect(10, 10, 492, 108);

  ctx.fillStyle = '#ffb020';
  ctx.fillRect(10, 10, 32, 10);
  ctx.fillRect(470, 108, 32, 10);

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
  grad.addColorStop(0.35, 'rgba(255, 255, 255, 0.3)');
  grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

interface WheelSpec {
  x: number;
  z: number;
  radius: number;
  width: number;
  isFront: boolean;
  isLeft: boolean;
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
 * Original 1980s widebody wedge coupe hero vehicle (no real make/badge/logo).
 * Heavily batched into ~19 draw calls (down from 128) while keeping full sculpted detail,
 * spinning/steering turbine wheels, glowing calipers, segmented LED bar, afterburners & sparks.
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

  const bodyPivot = new THREE.Group();
  bodyPivot.name = 'car-body-pivot';
  group.add(bodyPivot);

  // Collectors for merging static body meshes by material
  const paintParts: GeomPart[] = [];
  const carbonParts: GeomPart[] = [];
  const boreParts: GeomPart[] = [];
  const metalParts: GeomPart[] = [];
  const emissiveParts: GeomPart[] = [];
  const tailRedParts: GeomPart[] = [];
  const reverseParts: GeomPart[] = [];
  const beamParts: GeomPart[] = [];
  const flameParts: GeomPart[] = [];
  const poolParts: GeomPart[] = [];

  // Raw linear HDR colors for static emissive accent batch
  const C_UNDERGLOW: [number, number, number] = [0.22, 2.05, 2.45];
  const C_ROOF_TRIM: [number, number, number] = [1.45, 0.92, 0.14];
  const C_AMBER_LED: [number, number, number] = [2.1, 1.15, 0.08];
  const C_HEAD_WHITE: [number, number, number] = [2.4, 2.8, 3.0];
  const C_HEAD_CYAN: [number, number, number] = [0.2, 1.9, 2.6];
  const C_BAY_GLOW: [number, number, number] = [1.05, 0.19, 0.06];

  // Linearized metal colors (titanium vs heat-blued exhaust lips)
  const C_TITANIUM: [number, number, number] = [0.16, 0.19, 0.25];
  const C_EXHAUST_LIP: [number, number, number] = [0.28, 0.56, 0.92];

  // --- Shared PBR / Emissive Materials ---
  const paintBlack = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0x111624,
      metalness: 0.88,
      roughness: 0.14,
      clearcoat: 1.0,
      clearcoatRoughness: 0.035,
      envMapIntensity: 2.35,
    })
  );

  const matteCarbon = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x14171f,
      metalness: 0.42,
      roughness: 0.52,
      envMapIntensity: 1.1,
    })
  );

  const roofAmber = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0xffb020,
      metalness: 0.28,
      roughness: 0.14,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      emissive: 0xff9d00,
      emissiveIntensity: 0.16,
      envMapIntensity: 1.85,
    })
  );

  const darkGlass = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0x050914,
      metalness: 0.55,
      roughness: 0.03,
      clearcoat: 1.0,
      clearcoatRoughness: 0.025,
      reflectivity: 1.0,
      envMapIntensity: 2.55,
    })
  );

  const exhaustBoreMat = trackMat(new THREE.MeshBasicMaterial({ color: 0x030306 }));

  const metalBatchedMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      metalness: 0.93,
      roughness: 0.20,
      envMapIntensity: 1.55,
    })
  );

  const emissiveBatchedMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      vertexColors: true,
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

  const reverseMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.14, 0.16, 0.20),
      toneMapped: false,
    })
  );

  // --- 1. Main Sculpted Wedge Lower Hull (gloss metallic obsidian with bevels & tumblehome haunches) ---
  const coreProfile: Array<[number, number]> = [
    [-2.22, 0.17],
    [-2.20, 0.35],
    [-2.14, 0.46],
    [-1.44, 0.61],
    [-0.84, 0.71],
    [0.05, 0.75],
    [1.15, 0.80],
    [2.10, 0.81],
    [2.21, 0.74],
    [2.23, 0.34],
    [2.09, 0.18],
    [1.00, 0.16],
    [-1.20, 0.15],
  ];
  paintParts.push({
    geo: extrudeSideProfile(coreProfile, 1.54, { thickness: 0.11, size: 0.055, segments: 5 }),
  });

  // Sculpted upper shoulder bevel deck (creates organic supercar tumblehome & coke-bottle reflection curve!)
  const shoulderProfile: Array<[number, number]> = [
    [-2.08, 0.46],
    [-1.36, 0.625],
    [-0.82, 0.72],
    [0.10, 0.76],
    [1.20, 0.815],
    [2.08, 0.815],
    [2.16, 0.77],
    [2.10, 0.72],
    [-2.04, 0.42],
  ];
  paintParts.push({
    geo: extrudeSideProfile(shoulderProfile, 1.66, { thickness: 0.09, size: 0.045, segments: 4 }),
  });

  const hoodRidgeProfile: Array<[number, number]> = [
    [-2.08, 0.47],
    [-1.35, 0.645],
    [-0.80, 0.755],
    [-0.80, 0.68],
    [-2.05, 0.43],
  ];
  paintParts.push({
    geo: extrudeSideProfile(hoodRidgeProfile, 0.84, { thickness: 0.055, size: 0.028, segments: 3 }),
  });

  // --- 2. Flared Front & Rear Widebody Fender Arches ---
  const frontFenderGeo = buildFenderPodGeometry(-2.14, -0.78, -1.32, 0.33, 0.39, 0.49, 0.71, 0.16, 0.24);
  paintParts.push({ geo: frontFenderGeo, matrix: makeTransform(-0.84, 0, 0) });
  paintParts.push({ geo: frontFenderGeo, matrix: makeTransform(0.84, 0, 0) });
  frontFenderGeo.dispose();

  const rearFenderGeo = buildFenderPodGeometry(0.46, 2.24, 1.30, 0.35, 0.415, 0.79, 0.83, 0.17, 0.30);
  paintParts.push({ geo: rearFenderGeo, matrix: makeTransform(-0.855, 0, 0) });
  paintParts.push({ geo: rearFenderGeo, matrix: makeTransform(0.855, 0, 0) });
  rearFenderGeo.dispose();

  // Dark inner wheel-well liners
  const linerGeo = new THREE.BoxGeometry(0.40, 0.62, 0.78);
  const linerCoords: Array<[number, number, number]> = [
    [-0.78, 0.39, -1.32],
    [0.78, 0.39, -1.32],
    [-0.78, 0.41, 1.30],
    [0.78, 0.41, 1.30],
  ];
  for (const [lx, ly, lz] of linerCoords) {
    carbonParts.push({ geo: linerGeo, matrix: makeTransform(lx, ly, lz) });
  }
  linerGeo.dispose();

  // Deep side skirts, intake recesses, 3 iconic 80s side strakes & cyan underglow strips
  const skirtGeo = new THREE.BoxGeometry(0.18, 0.14, 1.98);
  const strakeGeo = new THREE.BoxGeometry(0.11, 0.032, 0.68);
  const intakeRecessGeo = new THREE.BoxGeometry(0.14, 0.28, 0.64);
  const sideLedGeo = new THREE.BoxGeometry(0.035, 0.024, 1.92);
  for (const side of [-1, 1]) {
    carbonParts.push({ geo: skirtGeo, matrix: makeTransform(side * 0.89, 0.18, -0.02) });
    boreParts.push({ geo: intakeRecessGeo, matrix: makeTransform(side * 0.84, 0.47, 0.26) });
    for (let s = 0; s < 3; s++) {
      paintParts.push({ geo: strakeGeo, matrix: makeTransform(side * 0.90, 0.37 + s * 0.088, 0.28, 0.06) });
    }
    emissiveParts.push({ geo: sideLedGeo, matrix: makeTransform(side * 0.92, 0.125, -0.02), color: C_UNDERGLOW });
  }
  skirtGeo.dispose();
  strakeGeo.dispose();
  intakeRecessGeo.dispose();
  sideLedGeo.dispose();

  // --- 3. Front Splitter, Canards & Recessed Wedge Grille ---
  const splitterGeo = new THREE.BoxGeometry(1.94, 0.045, 0.56);
  carbonParts.push({ geo: splitterGeo, matrix: makeTransform(0, 0.135, -2.10) });
  splitterGeo.dispose();

  const frontUnderglowGeo = new THREE.BoxGeometry(1.66, 0.022, 0.035);
  emissiveParts.push({ geo: frontUnderglowGeo, matrix: makeTransform(0, 0.118, -2.26), color: C_UNDERGLOW });
  frontUnderglowGeo.dispose();

  const canardGeo = new THREE.BoxGeometry(0.24, 0.02, 0.22);
  for (const side of [-1, 1]) {
    carbonParts.push({
      geo: canardGeo,
      matrix: makeTransform(side * 0.96, 0.25, -2.12, -0.14, side * -0.25, side * -0.18),
    });
  }
  canardGeo.dispose();

  const noseIntakeGeo = new THREE.BoxGeometry(1.48, 0.17, 0.10);
  boreParts.push({ geo: noseIntakeGeo, matrix: makeTransform(0, 0.24, -2.235) });
  noseIntakeGeo.dispose();

  // --- 4. Greenhouse Cabin, Amber-Yellow Roof (#ffb020) & Flush A-Pillars/Buttresses ---
  const cabinProfile: Array<[number, number]> = [
    [-0.86, 0.72],
    [-0.18, 1.115],
    [0.74, 1.125],
    [1.64, 0.80],
    [1.64, 0.70],
    [-0.86, 0.68],
  ];
  const cabinGlass = new THREE.Mesh(
    trackGeo(extrudeSideProfile(cabinProfile, 1.24, { thickness: 0.055, size: 0.015, segments: 2 })),
    darkGlass
  );
  bodyPivot.add(cabinGlass);

  // Flying-buttress C-pillars
  const buttressProfile: Array<[number, number]> = [
    [0.54, 1.135],
    [0.78, 1.125],
    [1.82, 0.81],
    [1.82, 0.75],
    [1.42, 0.78],
    [0.54, 1.01],
  ];
  const buttressGeo = extrudeSideProfile(buttressProfile, 0.13, { thickness: 0.025, size: 0.015, segments: 2 });
  for (const side of [-1, 1]) {
    paintParts.push({ geo: buttressGeo, matrix: makeTransform(side * 0.65, 0, 0) });
  }
  buttressGeo.dispose();

  // Flush A-pillars aligned EXACTLY along windshield slope (-0.86, 0.72) -> (-0.18, 1.115)
  // dz = +0.68, dy = +0.395 -> len = 0.786, pitch = -atan2(0.395, 0.68) = -0.526 rad (front DOWN, rear UP!)
  const aPillarGeo = new THREE.BoxGeometry(0.062, 0.058, 0.786);
  const aPillarPitch = -Math.atan2(1.115 - 0.72, -0.18 - -0.86);
  for (const side of [-1, 1]) {
    paintParts.push({ geo: aPillarGeo, matrix: makeTransform(side * 0.645, 0.9175, -0.52, aPillarPitch) });
  }
  aPillarGeo.dispose();

  // DOMED SCULPTED AMBER-YELLOW ROOF (#ffb020) with smooth crown & black perimeter seal
  const roofProfile: Array<[number, number]> = [
    [-0.24, 1.106],
    [-0.14, 1.132],
    [0.05, 1.150],
    [0.34, 1.154],
    [0.64, 1.142],
    [0.80, 1.116],
    [0.78, 1.092],
    [-0.20, 1.092],
  ];
  const roofCap = new THREE.Mesh(
    trackGeo(extrudeSideProfile(roofProfile, 1.15, { thickness: 0.075, size: 0.032, segments: 4 })),
    roofAmber
  );
  bodyPivot.add(roofCap);

  // Dark anodized roof drip rails & recessed seam
  const sealGeo = new THREE.BoxGeometry(0.036, 0.028, 0.99);
  for (const side of [-1, 1]) {
    carbonParts.push({ geo: sealGeo, matrix: makeTransform(side * 0.625, 1.118, 0.29) });
  }
  sealGeo.dispose();

  // Subtle amber roof edge highlight trims
  const railGeo = new THREE.BoxGeometry(0.02, 0.018, 0.94);
  for (const side of [-1, 1]) {
    emissiveParts.push({ geo: railGeo, matrix: makeTransform(side * 0.64, 1.126, 0.29), color: C_ROOF_TRIM });
  }
  railGeo.dispose();
  const rearRoofTrimGeo = new THREE.BoxGeometry(1.22, 0.016, 0.024);
  emissiveParts.push({ geo: rearRoofTrimGeo, matrix: makeTransform(0, 1.126, 0.78), color: C_ROOF_TRIM });
  rearRoofTrimGeo.dispose();

  // Aero wing mirrors
  const mirrorHousingGeo = new THREE.BoxGeometry(0.18, 0.075, 0.12);
  const mirrorStalkGeo = new THREE.BoxGeometry(0.08, 0.055, 0.06);
  const mirrorTickGeo = new THREE.BoxGeometry(0.09, 0.016, 0.02);
  for (const side of [-1, 1]) {
    paintParts.push({ geo: mirrorStalkGeo, matrix: makeTransform(side * 0.80, 0.76, -0.58) });
    paintParts.push({ geo: mirrorHousingGeo, matrix: makeTransform(side * 0.90, 0.80, -0.56, 0, side * -0.18) });
    emissiveParts.push({ geo: mirrorTickGeo, matrix: makeTransform(side * 0.91, 0.80, -0.622), color: C_AMBER_LED });
  }
  mirrorHousingGeo.dispose();
  mirrorStalkGeo.dispose();
  mirrorTickGeo.dispose();

  // --- 5. Classic 80s Rear Deck Louver Slats (9 razor-thin angled slats) ---
  const louverGeo = new THREE.BoxGeometry(1.16, 0.014, 0.095);
  for (let i = 0; i < 9; i++) {
    const t = i / 8;
    carbonParts.push({
      geo: louverGeo,
      matrix: makeTransform(0, 1.106 - t * 0.285, 0.80 + t * 0.94, 0.27),
    });
  }
  louverGeo.dispose();

  const bayGlowGeo = new THREE.BoxGeometry(0.90, 0.016, 0.07);
  emissiveParts.push({ geo: bayGlowGeo, matrix: makeTransform(0, 0.835, 1.56), color: C_BAY_GLOW });
  bayGlowGeo.dispose();

  // --- 6. Sculpted Ducktail + Cambered NACA Airfoil Wing + Machined Swan-Neck Uprights ---
  const ducktailProfile: Array<[number, number]> = [
    [1.94, 0.80],
    [2.24, 0.82],
    [2.31, 0.91],
    [2.24, 0.915],
    [2.10, 0.845],
    [1.94, 0.83],
  ];
  paintParts.push({
    geo: extrudeSideProfile(ducktailProfile, 1.96, { thickness: 0.045, size: 0.018, segments: 3 }),
  });

  // Tapered sculpted wing uprights (brushed gunmetal titanium feel)
  const postGeo = new THREE.BoxGeometry(0.038, 0.25, 0.22);
  for (const side of [-1, 1]) {
    metalParts.push({ geo: postGeo, matrix: makeTransform(side * 0.56, 0.935, 2.07, 0.28), color: C_TITANIUM });
  }
  postGeo.dispose();

  // True cambered airfoil wing blade cross-section
  const wingBladeProfile: Array<[number, number]> = [
    [1.94, 1.038],
    [2.02, 1.060],
    [2.14, 1.076],
    [2.27, 1.090],
    [2.31, 1.084],
    [2.27, 1.066],
    [2.14, 1.044],
    [2.02, 1.028],
    [1.94, 1.028],
  ];
  paintParts.push({
    geo: extrudeSideProfile(wingBladeProfile, 2.08, { thickness: 0.024, size: 0.012, segments: 3 }),
  });

  const endplateProfile: Array<[number, number]> = [
    [1.90, 0.955],
    [2.31, 0.988],
    [2.34, 1.142],
    [1.96, 1.102],
  ];
  const endplateGeo = extrudeSideProfile(endplateProfile, 0.024, { thickness: 0.008, size: 0.008, segments: 2 });
  const endTrimGeo = new THREE.BoxGeometry(0.030, 0.014, 0.36);
  for (const side of [-1, 1]) {
    paintParts.push({ geo: endplateGeo, matrix: makeTransform(side * 1.052, 0, 0) });
    emissiveParts.push({ geo: endTrimGeo, matrix: makeTransform(side * 1.055, 1.116, 2.15, -0.11), color: C_ROOF_TRIM });
  }
  endplateGeo.dispose();
  endTrimGeo.dispose();

  // --- 7. Hyper-Detailed Rear Fascia: Continuous Tri-Blade Ruby LED Lightbar + Smoked Visor + Cooling Grilles ---
  // Deep recessed dark smoked lens cavity spanning full rear width
  const fasciaGeo = new THREE.BoxGeometry(2.02, 0.28, 0.09);
  boreParts.push({ geo: fasciaGeo, matrix: makeTransform(0, 0.585, 2.25) });
  fasciaGeo.dispose();

  // Machined gunmetal horizontal surround bezel framing lightbar
  const bezelTopGeo = new THREE.BoxGeometry(2.04, 0.022, 0.055);
  metalParts.push({ geo: bezelTopGeo, matrix: makeTransform(0, 0.728, 2.275), color: C_TITANIUM });
  metalParts.push({ geo: bezelTopGeo, matrix: makeTransform(0, 0.448, 2.275), color: C_TITANIUM });
  bezelTopGeo.dispose();

  // 3 sleek continuous horizontal ruby LED laser blades (supersedes chunky square blocks!)
  const upperBladeGeo = new THREE.BoxGeometry(1.94, 0.024, 0.036);
  const midBladeGeo = new THREE.BoxGeometry(1.90, 0.034, 0.038);
  const lowerBladeGeo = new THREE.BoxGeometry(1.86, 0.018, 0.034);
  tailRedParts.push({ geo: upperBladeGeo, matrix: makeTransform(0, 0.668, 2.295) });
  tailRedParts.push({ geo: midBladeGeo, matrix: makeTransform(0, 0.625, 2.297) });
  tailRedParts.push({ geo: lowerBladeGeo, matrix: makeTransform(0, 0.582, 2.294) });
  upperBladeGeo.dispose();
  midBladeGeo.dispose();
  lowerBladeGeo.dispose();

  // Vertical dark smoked louver mullions slicing the continuous LED lightbar into precision optical chambers
  const mullionGeo = new THREE.BoxGeometry(0.018, 0.132, 0.044);
  for (let m = -8; m <= 8; m++) {
    boreParts.push({ geo: mullionGeo, matrix: makeTransform(m * 0.114, 0.625, 2.304) });
  }
  mullionGeo.dispose();

  // Recessed side intercooler radiator grille bars flanking the license plate
  const grilleBarGeo = new THREE.BoxGeometry(0.42, 0.014, 0.04);
  for (const side of [-1, 1]) {
    for (let g = 0; g < 3; g++) {
      carbonParts.push({ geo: grilleBarGeo, matrix: makeTransform(side * 0.72, 0.37 + g * 0.035, 2.285) });
    }
  }
  grilleBarGeo.dispose();

  // Center F1-style rain brake beacon tucked between the quad exhaust tunnels
  const f1BeaconGeo = new THREE.BoxGeometry(0.095, 0.055, 0.036);
  tailRedParts.push({ geo: f1BeaconGeo, matrix: makeTransform(0, 0.255, 2.312) });
  f1BeaconGeo.dispose();

  const cornerAmberGeo = new THREE.BoxGeometry(0.11, 0.032, 0.04);
  const revGeo = new THREE.BoxGeometry(0.13, 0.028, 0.038);
  for (const side of [-1, 1]) {
    emissiveParts.push({ geo: cornerAmberGeo, matrix: makeTransform(side * 0.905, 0.525, 2.296), color: C_AMBER_LED });
    reverseParts.push({ geo: revGeo, matrix: makeTransform(side * 0.71, 0.525, 2.295) });
  }
  cornerAmberGeo.dispose();
  revGeo.dispose();

  // 10 sequential pulsing LED pips -> ONE InstancedMesh (1 draw call instead of 10!)
  const seqGeo = trackGeo(new THREE.BoxGeometry(0.082, 0.036, 0.036));
  const seqMat = trackMat(new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }));
  const seqMesh = new THREE.InstancedMesh(seqGeo, seqMat, 10);
  const seqColor = new THREE.Color();
  for (let i = 0; i < 10; i++) {
    const x = (i - 4.5) * 0.105;
    seqMesh.setMatrixAt(i, makeTransform(x, 0.534, 2.298));
    seqColor.setRGB(1.4, 0.08, 0.14);
    seqMesh.setColorAt(i, seqColor);
  }
  seqMesh.instanceMatrix.needsUpdate = true;
  if (seqMesh.instanceColor) seqMesh.instanceColor.needsUpdate = true;
  bodyPivot.add(seqMesh);

  // Rear license plate "AXL-88"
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

  // --- 8. Diffuser, Fins, Quad Titanium Exhausts & Single Merged Afterburner Flames ---
  const diffuserBaseGeo = new THREE.BoxGeometry(1.90, 0.20, 0.34);
  carbonParts.push({ geo: diffuserBaseGeo, matrix: makeTransform(0, 0.22, 2.13) });
  diffuserBaseGeo.dispose();

  const finGeo = new THREE.BoxGeometry(0.032, 0.22, 0.36);
  for (const fx of [-0.84, -0.68, -0.25, 0.25, 0.68, 0.84]) {
    paintParts.push({ geo: finGeo, matrix: makeTransform(fx, 0.21, 2.16, 0, Math.sign(fx) * 0.08) });
  }
  finGeo.dispose();

  const rearUnderglowGeo = new THREE.BoxGeometry(1.62, 0.022, 0.035);
  emissiveParts.push({ geo: rearUnderglowGeo, matrix: makeTransform(0, 0.125, 2.26), color: C_UNDERGLOW });
  rearUnderglowGeo.dispose();

  const outerPipeGeo = new THREE.CylinderGeometry(0.064, 0.064, 0.24, 16, 1, true);
  outerPipeGeo.rotateX(Math.PI / 2);
  const lipRingGeo = new THREE.TorusGeometry(0.058, 0.011, 10, 18);
  const boreGeo = new THREE.CircleGeometry(0.052, 16);
  const singleFlameGeo = new THREE.CylinderGeometry(0.055, 0.008, 1.0, 12, 1, true);
  singleFlameGeo.rotateX(-Math.PI / 2);
  singleFlameGeo.translate(0, 0, 0.5);

  for (const ex of [-0.55, -0.39, 0.39, 0.55]) {
    metalParts.push({ geo: outerPipeGeo, matrix: makeTransform(ex, 0.245, 2.24), color: C_TITANIUM });
    metalParts.push({ geo: lipRingGeo, matrix: makeTransform(ex, 0.245, 2.355), color: C_EXHAUST_LIP });
    boreParts.push({ geo: boreGeo, matrix: makeTransform(ex, 0.245, 2.31) });
    // Anchor all 4 flame cones at local z=0 so scaling flameGroup Z stretches all 4 straight from nozzle lips!
    flameParts.push({ geo: singleFlameGeo, matrix: makeTransform(ex, 0, 0) });
  }
  outerPipeGeo.dispose();
  lipRingGeo.dispose();
  boreGeo.dispose();
  singleFlameGeo.dispose();

  const flameUniforms = { uTime: { value: 0 }, uIntensity: { value: 0 } };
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
          float t = vUv.y;
          float flicker = 0.82 + 0.18 * sin(uTime * 68.0 - t * 18.0) * sin(uTime * 37.0 + t * 11.0);
          float shock = pow(max(0.0, sin(t * 22.0 - uTime * 48.0)), 6.0) * (1.0 - t);
          float coreMask = smoothstep(0.0, 0.08, t) * pow(1.0 - t, 1.45);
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
  const flameMesh = new THREE.Mesh(trackGeo(mergeParts(flameParts)), flameMat);
  flameMesh.position.set(0, 0.245, 2.35);
  flameMesh.visible = false;
  bodyPivot.add(flameMesh);

  // --- 9. Front Recessed Wedge Headlights, Ground Pools & Volumetric Beam Cards ---
  const headlightPocketGeo = new THREE.BoxGeometry(0.42, 0.095, 0.11);
  const headlightBarGeo = new THREE.BoxGeometry(0.36, 0.042, 0.04);
  const headlightBrowGeo = new THREE.BoxGeometry(0.39, 0.016, 0.045);
  const beamCardGeo = new THREE.PlaneGeometry(1.15, 6.2);
  beamCardGeo.rotateX(-Math.PI / 2);
  beamCardGeo.translate(0, 0, -3.1);

  for (const side of [-1, 1]) {
    boreParts.push({ geo: headlightPocketGeo, matrix: makeTransform(side * 0.68, 0.425, -2.17) });
    emissiveParts.push({ geo: headlightBarGeo, matrix: makeTransform(side * 0.68, 0.422, -2.215), color: C_HEAD_WHITE });
    emissiveParts.push({ geo: headlightBrowGeo, matrix: makeTransform(side * 0.68, 0.458, -2.213), color: C_HEAD_CYAN });
    // Pitch DOWN (-0.05 rad) so volumetric beams sweep downward onto asphalt instead of into the sky!
    beamParts.push({ geo: beamCardGeo, matrix: makeTransform(side * 0.68, 0.36, -2.22, -0.05) });
  }
  headlightPocketGeo.dispose();
  headlightBarGeo.dispose();
  headlightBrowGeo.dispose();
  beamCardGeo.dispose();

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
  bodyPivot.add(new THREE.Mesh(trackGeo(mergeParts(beamParts)), beamCardMat));

  // Add all merged static body batches (ONLY 8 draw calls for the entire sculpted car body!)
  bodyPivot.add(new THREE.Mesh(trackGeo(mergeParts(paintParts)), paintBlack));
  bodyPivot.add(new THREE.Mesh(trackGeo(mergeParts(carbonParts)), matteCarbon));
  bodyPivot.add(new THREE.Mesh(trackGeo(mergeParts(boreParts)), exhaustBoreMat));
  bodyPivot.add(new THREE.Mesh(trackGeo(mergeParts(metalParts, true)), metalBatchedMat));
  bodyPivot.add(new THREE.Mesh(trackGeo(mergeParts(emissiveParts, true)), emissiveBatchedMat));
  bodyPivot.add(new THREE.Mesh(trackGeo(mergeParts(tailRedParts)), tailRedMat));
  bodyPivot.add(new THREE.Mesh(trackGeo(mergeParts(reverseParts)), reverseMat));

  // Ground headlight pools (merged -> 1 draw call)
  const poolGeo = new THREE.PlaneGeometry(4.4, 15.0);
  poolGeo.rotateX(-Math.PI / 2);
  poolParts.push({ geo: poolGeo, matrix: makeTransform(-0.72, 0.036, -9.4) });
  poolParts.push({ geo: poolGeo, matrix: makeTransform(0.72, 0.036, -9.4) });
  poolGeo.dispose();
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
  group.add(new THREE.Mesh(trackGeo(mergeParts(poolParts)), poolMat));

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

  // --- 11. Four Instanced Staggered Wheels (ONLY 5 draw calls for all 4 wheels combined!) ---
  const wheelSpecs: WheelSpec[] = [
    { x: -0.85, z: -1.32, radius: 0.33, width: 0.26, isFront: true, isLeft: true },
    { x: 0.85, z: -1.32, radius: 0.33, width: 0.26, isFront: true, isLeft: false },
    { x: -0.86, z: 1.30, radius: 0.35, width: 0.34, isFront: false, isLeft: true },
    { x: 0.86, z: 1.30, radius: 0.35, width: 0.34, isFront: false, isLeft: false },
  ];

  // Unit wheel geometries (radius = 1.0, width = 1.0 along X, outer face at +X = +0.5)
  const rIn = 0.69;
  const tyrePts = [
    new THREE.Vector2(rIn, -0.5),
    new THREE.Vector2(0.94, -0.5),
    new THREE.Vector2(1.0, -0.38),
    new THREE.Vector2(1.0, 0.38),
    new THREE.Vector2(0.94, 0.5),
    new THREE.Vector2(rIn, 0.5),
  ];
  const unitTyreGeo = trackGeo(new THREE.LatheGeometry(tyrePts, 36));
  unitTyreGeo.rotateZ(Math.PI / 2);

  // Merged unit turbine rim (barrel + outer lip + 10 angled spokes + center hub)
  const rimParts: GeomPart[] = [];
  const barrelGeo = new THREE.CylinderGeometry(rIn + 0.02, rIn + 0.02, 0.92, 24, 1, true);
  barrelGeo.rotateZ(Math.PI / 2);
  rimParts.push({ geo: barrelGeo });

  const lipGeo = new THREE.TorusGeometry(rIn - 0.015, 0.048, 8, 28);
  lipGeo.rotateY(Math.PI / 2);
  rimParts.push({ geo: lipGeo, matrix: makeTransform(0.42, 0, 0) });

  const spokeGeo = new THREE.BoxGeometry(0.085, rIn * 0.88, 0.125);
  for (let s = 0; s < 10; s++) {
    const a = (s / 10) * Math.PI * 2;
    rimParts.push({
      geo: spokeGeo,
      matrix: makeTransform(0.39, Math.sin(a) * rIn * 0.49, Math.cos(a) * rIn * 0.49, a + 0.36),
    });
  }
  const hubGeo = new THREE.CylinderGeometry(0.22, 0.25, 0.18, 16);
  hubGeo.rotateZ(Math.PI / 2);
  rimParts.push({ geo: hubGeo, matrix: makeTransform(0.41, 0, 0) });

  barrelGeo.dispose();
  lipGeo.dispose();
  spokeGeo.dispose();
  hubGeo.dispose();
  const unitRimGeo = trackGeo(mergeParts(rimParts));

  const unitCapGeo = trackGeo(new THREE.TorusGeometry(0.14, 0.028, 6, 16));
  unitCapGeo.rotateY(Math.PI / 2);
  unitCapGeo.translate(0.50, 0, 0);

  const unitRotorGeo = trackGeo(new THREE.CylinderGeometry(0.62, 0.62, 0.12, 20));
  unitRotorGeo.rotateZ(Math.PI / 2);

  const unitCaliperGeo = trackGeo(new THREE.BoxGeometry(0.28, 0.44, 0.32));

  const tyreMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x101218, roughness: 0.86, metalness: 0.08 }));
  const rimMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x8e99ad, metalness: 0.96, roughness: 0.16, envMapIntensity: 2.1 })
  );
  const rimAccentMat = trackMat(
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.18, 1.65, 2.05), toneMapped: false })
  );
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
  const caliperMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xd9381e, metalness: 0.45, roughness: 0.38 }));

  const tyresMesh = new THREE.InstancedMesh(unitTyreGeo, tyreMat, 4);
  const rimsMesh = new THREE.InstancedMesh(unitRimGeo, rimMat, 4);
  const capsMesh = new THREE.InstancedMesh(unitCapGeo, rimAccentMat, 4);
  const rotorsMesh = new THREE.InstancedMesh(unitRotorGeo, rotorMat, 4);
  const calipersMesh = new THREE.InstancedMesh(unitCaliperGeo, caliperMat, 4);
  tyresMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  rimsMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  capsMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  rotorsMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  calipersMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  group.add(tyresMesh, rimsMesh, capsMesh, rotorsMesh, calipersMesh);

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
  const tmpPos = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  const tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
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

    group.position.set(state.x, state.y, state.z);
    group.rotation.set(0, state.yaw, 0);
    bodyPivot.rotation.set(state.pitch, 0, state.roll, 'YXZ');

    // Update 4 instanced wheels (steer + spin + heat-glowing rotors)
    brakeHeat += ((state.braking && state.speedAbs > 8 ? 1 : 0) - brakeHeat) * (1 - Math.exp(-5.0 * safeDt));
    rotorMat.emissiveIntensity = brakeHeat * 2.25;

    for (let i = 0; i < 4; i++) {
      const w = wheelSpecs[i];
      const steerY = w.isFront ? state.steerAngle : 0;
      const sideSign = w.isLeft ? -1 : 1;

      // Spinning assembly (left wheel rotated PI around Y keeps outer face pointing -X with positive winding)
      const faceYaw = w.isLeft ? Math.PI + steerY : steerY;
      const spinX = w.isLeft ? state.wheelSpin : -state.wheelSpin;
      tmpPos.set(w.x, w.radius, w.z);
      tmpEuler.set(spinX, faceYaw, 0, 'YXZ');
      tmpQuat.setFromEuler(tmpEuler);
      tmpScale.set(w.width, w.radius, w.radius);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      tyresMesh.setMatrixAt(i, tmpMat);
      rimsMesh.setMatrixAt(i, tmpMat);
      capsMesh.setMatrixAt(i, tmpMat);

      // Non-spinning rotor & caliper on steering knuckle
      tmpEuler.set(0, steerY, 0, 'YXZ');
      tmpQuat.setFromEuler(tmpEuler);
      const offX = sideSign * w.width * 0.14;
      tmpPos.set(w.x + Math.cos(steerY) * offX, w.radius, w.z - Math.sin(steerY) * offX);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      rotorsMesh.setMatrixAt(i, tmpMat);

      const calOffX = sideSign * w.width * 0.18;
      const calOffZ = 0.14;
      tmpPos.set(
        w.x + Math.cos(steerY) * calOffX + Math.sin(steerY) * calOffZ,
        w.radius + 0.04,
        w.z - Math.sin(steerY) * calOffX + Math.cos(steerY) * calOffZ
      );
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      calipersMesh.setMatrixAt(i, tmpMat);
    }
    tyresMesh.instanceMatrix.needsUpdate = true;
    rimsMesh.instanceMatrix.needsUpdate = true;
    capsMesh.instanceMatrix.needsUpdate = true;
    rotorsMesh.instanceMatrix.needsUpdate = true;
    calipersMesh.instanceMatrix.needsUpdate = true;

    // Rear tail-light brake intensity & reverse lamps
    const targetTail = state.braking ? 4.8 : state.boosting ? 2.9 : 2.15;
    tailRedMat.emissiveIntensity += (targetTail - tailRedMat.emissiveIntensity) * (1 - Math.exp(-14 * safeDt));
    if (state.reversing) reverseMat.color.setRGB(2.0, 2.3, 2.5);
    else reverseMat.color.setRGB(0.14, 0.16, 0.20);

    // Sequential pulsing center bar (1 InstancedMesh)
    for (let i = 0; i < 10; i++) {
      const distFromCenter = Math.abs(i - 4.5) / 4.5;
      if (state.boosting) {
        const wave = Math.sin(elapsed * 26.0 - distFromCenter * 5.2) * 0.5 + 0.5;
        seqColor.setRGB(0.3 + wave * 1.4, 1.3 + wave * 1.5, 2.4 + wave * 0.8);
      } else if (state.drifting) {
        const wave = Math.sin(elapsed * 18.0 - distFromCenter * 4.5) * 0.5 + 0.5;
        seqColor.setRGB(1.9 + wave * 1.1, 0.75 + wave * 0.8, 0.06);
      } else if (state.braking) {
        seqColor.setRGB(3.6, 0.22, 0.18);
      } else {
        const breathe = 0.5 + 0.5 * Math.sin(elapsed * 3.8 - distFromCenter * 2.4);
        seqColor.setRGB(1.25 + breathe * 0.85, 0.06, 0.12);
      }
      seqMesh.setColorAt(i, seqColor);
    }
    if (seqMesh.instanceColor) seqMesh.instanceColor.needsUpdate = true;

    // Afterburner boost flames (1 draw call for all 4 cones)
    flameUniforms.uTime.value = elapsed;
    const targetFlame = state.boosting ? 1.0 : state.speedKmh > 140 ? 0.16 : 0.0;
    flameUniforms.uIntensity.value += (targetFlame - flameUniforms.uIntensity.value) * (1 - Math.exp(-16 * safeDt));
    const fi = flameUniforms.uIntensity.value;
    flameMesh.visible = fi > 0.03;
    if (flameMesh.visible) {
      const flameLen = state.boosting ? 1.45 + Math.sin(elapsed * 52) * 0.32 : 0.35 + fi * 0.4;
      const flameRad = state.boosting ? 1.25 : 0.65;
      flameMesh.scale.set(flameRad, flameRad, flameLen);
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

      tmpWorldPos.set(p.wx - state.x, p.wy - state.y, p.wz - state.z);
      tmpLocalPos.copy(tmpWorldPos).applyQuaternion(invCarQuat);

      if (p.kind === 'spark') {
        tmpDir.set(p.vx, p.vy, p.vz).applyQuaternion(invCarQuat);
        if (tmpDir.lengthSq() > 1e-4) tmpDir.normalize();
        else tmpDir.set(0, 0, 1);
        tmpQuat.setFromUnitVectors(yAxis, tmpDir);
        const s = p.size * fade;
        tmpScale.set(s * 0.55, s * 6.0, 1);
        tmpColor.setRGB(3.1 * fade, (1.55 * fade + 0.15) * fade, 0.28 * fade);
      } else {
        tmpQuat.identity();
        const s = p.size * (1.2 + age * 2.6);
        tmpScale.set(s, s * 0.65, 1);
        // Faint mist that fades out before it reaches the chase camera (no floating blobs).
        const mist = fade * Math.max(0, Math.min(1, (5.2 - tmpLocalPos.z) / 2.4)) * 0.3;
        tmpColor.setRGB(0.34 * mist, 0.55 * mist, 0.7 * mist);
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
