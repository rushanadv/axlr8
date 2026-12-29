import * as THREE from 'three';
import type { CarState } from '../types';
import { LAYER_NEAR_CASTER, castsShadow, patchDaylight } from '../world/atmosphere';
import { GT_SHAPE, RALLY_SHAPE, STRADA_SHAPE, WEDGE_SHAPE, bodyPanels, hoopWing, type Axle, type BodyShape } from './bodySurface';
import { createGloss } from './carPaint';

export interface CarModelHandle {
  group: THREE.Group;
  /** Refresh one face of the live reflection probe (six frames per full update). */
  renderReflections: (scene: THREE.Scene) => void;
  /** Where the wheels are, front-left first, from the middle of the car. */
  wheels: ReadonlyArray<{ x: number; z: number }>;
  update: (state: CarState, dt: number) => void;
  /** Air pressure to colour the body with, for the garage. `on` runs from paint (0) to pressure (1). */
  setPressure: (field: THREE.Data3DTexture | null, on: number) => void;
  setSkin: (on: number) => void;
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

function createLicensePlateTexture(text: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#0c0c0d';
  ctx.fillRect(0, 0, 512, 128);
  ctx.strokeStyle = '#d9d9d6';
  ctx.lineWidth = 5;
  ctx.strokeRect(8, 8, 496, 112);
  ctx.fillStyle = '#f2f2ee';
  ctx.font = '700 86px Oxanium, "Helvetica Neue", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 256, 68);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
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

/** The most the body leans in a turn (radians). */
const LEAN = 0.034;

export type ProceduralCarId = 'wedge' | 'gt' | 'strada' | 'rally';

const SHAPES: Record<ProceduralCarId, BodyShape> = {
  wedge: WEDGE_SHAPE,
  gt: GT_SHAPE,
  strada: STRADA_SHAPE,
  rally: RALLY_SHAPE,
};

/**
 * Original procedural designs with no real make, badge or logo.
 * Nose at -Z, tail at +Z. Static parts are merged by material to keep draw calls low.
 */
export function createCarModel(renderer: THREE.WebGLRenderer, id: ProceduralCarId): CarModelHandle {
  const isGt = id === 'gt';
  const isStrada = id === 'strada';
  const isRally = id === 'rally';
  const shape = SHAPES[id];
  const { buildHull, buildTailBlade, tailZ, buildCabinPatch, buildArchLip, buildWheelWell, buildSplitter } = bodyPanels(shape);
  const FRONT_AXLE = shape.front;
  const REAR_AXLE = shape.rear;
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

  // Raw linear HDR colors for static emissive accent batch
  const C_AMBER_LED: [number, number, number] = [0.75, 0.24, 0.02];
  // Linearized metal colors (titanium vs heat-blued exhaust lips)
  const C_TITANIUM: [number, number, number] = [0.16, 0.19, 0.25];
  const C_EXHAUST_LIP: [number, number, number] = [0.42, 0.44, 0.50];

  // --- Shared PBR / Emissive Materials ---
  const bodyPaint = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: isGt ? 0xa81610 : isStrada ? 0x11367a : isRally ? 0xdce2e8 : 0x15181d,
      metalness: isGt ? 0.25 : isStrada ? 0.62 : isRally ? 0.08 : 0.55,
      roughness: isRally ? 0.28 : 0.34,
      clearcoat: 1.0,
      clearcoatRoughness: 0.02,
    })
  );

  const matteCarbon = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x14171f,
      metalness: 0.42,
      roughness: 0.52,
    })
  );

  const roofPaint = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: isGt ? 0xa81610 : isStrada ? 0x0f1218 : isRally ? 0xdce2e8 : 0xf0980c,
      metalness: isStrada ? 0.4 : 0.1,
      roughness: 0.34,
      clearcoat: 1.0,
      clearcoatRoughness: 0.03,
    })
  );

  const darkGlass = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0x0a0d0e,
      metalness: 0,
      transparent: true,
      opacity: 0.7,
      roughness: 0.05,
      clearcoat: 1.0,
      clearcoatRoughness: 0.01,
    })
  );

  const cabinParts: GeomPart[] = [];
  const cabinMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.82 }));

  const exhaustBoreMat = trackMat(new THREE.MeshBasicMaterial({ color: 0x030306, side: THREE.DoubleSide }));

  const metalBatchedMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      metalness: 0.93,
      roughness: 0.20,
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
      color: 0x5a0508,
      emissive: new THREE.Color(0xff142c),
      emissiveIntensity: 0.7,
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

  const gloss = createGloss(renderer, group);
  const { glossy, lampUniforms } = gloss;
  // GT lamps and openings, placed by position on the skin. d is a distance in metres from each outline.
  const gtDetail = /* glsl */ `
    if (op.z < -1.55) {
      float e = (length((op.xy * vec2(sign(op.x), 1.0) - vec2(0.655, 0.60)) / vec2(0.105, 0.115)) - 1.0) * 0.11;
      float lens = CUT(e);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.012), max(lens, CUT(abs(e) - 0.004)));
      // Projector in a smoked lens with four small daytime lamps around it
      vec2 l = vec2(ax, op.y) - vec2(0.655, 0.60);
      float ring = length(l * vec2(1.0, 1.08));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.10, 0.11, 0.12), CUT(abs(ring - 0.036) - 0.004));
      totalEmissiveRadiance += vec3(0.55, 0.57, 0.6) * CUT(ring - 0.022);
      totalEmissiveRadiance += vec3(3.0, 3.05, 3.1) * CUT(BOX(abs(l), vec2(0.052, 0.040), vec2(0.0125, 0.0085), 0.004));
      // Lower openings: wide centre grille and a duct at each corner, with mesh set back in the dark
      float hole = min(BOX(vec2(ax, op.y), vec2(0.0, 0.265), vec2(0.40, 0.055), 0.02), BOX(vec2(ax + (op.y - 0.29) * 0.5, op.y), vec2(0.63, 0.29), vec2(0.13, 0.085), 0.03));
      vec2 hex = abs(fract(vec2(op.x * 34.0, op.y * 40.0 + 0.5 * floor(op.x * 34.0))) - 0.5);
      float mesh = smoothstep(0.30, 0.42, max(hex.x, hex.y)) * (1.0 - smoothstep(0.3, 1.0, fwidth(op.x) * 34.0));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.004 + 0.02 * mesh), CUT(hole));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.012), CUT(op.y - 0.185));
    }
    if (op.z > 1.75) {
      float strip = BOX(vec2(ax, op.y), vec2(0.0, 0.70), vec2(2.0, 0.052), 0.01);
      float lamp = step(1.95, op.z);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.02, 0.004, 0.004), CUT(strip) * lamp);
      totalEmissiveRadiance += vec3(1.0, 0.03, 0.035) * uTail * CUT(abs(op.y - 0.70) - 0.008) * lamp;
      totalEmissiveRadiance += vec3(1.0, 0.03, 0.035) * uTail * CUT(abs(abs(op.y - 0.70) - 0.027) - 0.0045) * lamp * smoothstep(0.52, 0.54, ax);
      totalEmissiveRadiance += vec3(2.0) * uReverse * CUT(BOX(vec2(ax, op.y), vec2(0.45, 0.645), vec2(0.06, 0.008), 0.004));
      // Black valance with the exhausts in its middle
      float valance = CUT(op.y - 0.385 + 0.05 * smoothstep(0.45, 0.62, ax)) * step(2.0, op.z);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.010), valance);
      float vent = CUT(BOX(vec2(ax, op.y), vec2(0.70, 0.50), vec2(0.07, 0.035), 0.012)) * smoothstep(0.25, 0.45, abs(fract(op.y / 0.024) - 0.5));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.006), vent);
    }
    if (ax > 0.7 && op.z > 0.4 && op.z < 0.9) {
      float duct = BOX(vec2(op.z - (op.y - 0.58) * 0.45, op.y), vec2(0.74, 0.58), vec2(0.035, 0.085), 0.02);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.006), CUT(duct));
    }`;
  const wedgeDetail = /* glsl */ `
    if (op.z < -1.8) {
      // Black band across the nose holding slim lamps, wide intake below it
      float band = BOX(vec2(ax, op.y), vec2(0.0, 0.385), vec2(0.80, 0.036), 0.012);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.008), CUT(band));
      float cells = smoothstep(0.42, 0.46, abs(fract(ax / 0.062) - 0.5));
      totalEmissiveRadiance += vec3(3.0, 2.95, 2.8) * CUT(BOX(vec2(ax, op.y), vec2(0.62, 0.392), vec2(0.125, 0.0135), 0.004)) * (1.0 - 0.8 * cells);
      totalEmissiveRadiance += vec3(0.8, 0.26, 0.02) * CUT(BOX(vec2(ax, op.y), vec2(0.62, 0.362), vec2(0.125, 0.004), 0.002));
      float intake = BOX(vec2(ax, op.y), vec2(0.0, 0.262), vec2(0.70, 0.045), 0.014);
      float slat = smoothstep(0.30, 0.42, abs(fract(op.y / 0.022) - 0.5));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.004 + 0.022 * slat), CUT(intake));
    }
    if (op.z > 2.05 && op.y < 0.80) {
      // Smoked panel: a lamp of three stacked tubes at each end, joined by one thin line
      float panel = BOX(vec2(ax, op.y), vec2(0.0, 0.7025), vec2(0.838, 0.080), 0.012);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.006), CUT(panel));
      vec3 red = vec3(1.0, 0.022, 0.030) * uTail;
      float row = (op.y - 0.7025) / 0.0285;
      float tube = 1.0 - smoothstep(0.16, 0.40, abs(row - clamp(floor(row + 0.5), -1.0, 1.0)));
      float cell = 0.72 + 0.28 * smoothstep(0.02, 0.10, abs(fract(ax / 0.052) - 0.5));
      float lens = CUT(BOX(vec2(ax, op.y), vec2(0.575, 0.7025), vec2(0.205, 0.045), 0.01));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.10, 0.004, 0.006), lens);
      totalEmissiveRadiance += red * lens * tube * cell;
      totalEmissiveRadiance += red * 0.8 * CUT(abs(op.y - 0.7025) - 0.0045) * step(ax, 0.37);
      // Indicator at the outer end, reversing lamp at the inner one
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.55, 0.16, 0.01), CUT(BOX(vec2(ax, op.y), vec2(0.803, 0.7025), vec2(0.014, 0.045), 0.004)));
      float back = CUT(BOX(vec2(ax, op.y), vec2(0.335, 0.7025), vec2(0.022, 0.018), 0.004)) * step(0.008, abs(op.y - 0.7025));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.35), back);
      totalEmissiveRadiance += vec3(2.0) * uReverse * back;
      // Number plate recess, a joint above the bumper, and the black valance below it
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.005), CUT(BOX(vec2(ax, op.y), vec2(0.0, 0.49), vec2(0.265, 0.068), 0.012)));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.004), CUT(abs(op.y - 0.616) - 0.003));
      float vent = CUT(BOX(vec2(ax - (op.y - 0.49) * 0.35, op.y), vec2(0.60, 0.49), vec2(0.19, 0.040), 0.012));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.002 + 0.05 * smoothstep(0.28, 0.40, abs(fract(op.y / 0.016) - 0.5))), vent);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.008), CUT(op.y - 0.378));
      // Bright-rimmed oval round each pair of exhausts
      float oval = BOX(vec2(ax, op.y), vec2(0.50, 0.31), vec2(0.162, 0.082), 0.08);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.002), CUT(oval));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.43, 0.45), CUT(abs(oval) - 0.005));
    }
    // Black lower body, and an amber coachline along the shoulder
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.012), CUT(op.y - 0.262) * step(-2.0, op.z));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.24, 0.012), CUT(abs(op.y - 0.600 - op.z * 0.022) - 0.006) * step(op.z > 2.05 ? 0.842 : 0.86, ax) * step(-1.9, op.z));`;
  const stradaDetail = /* glsl */ `
    if (op.z < -1.65) {
      // Swept vertical-slash LED headlights and aggressive front air dam
      vec2 hl = vec2(ax - 0.64 - (op.y - 0.50) * 0.42, op.y - 0.50);
      float housing = BOX(hl, vec2(0.0), vec2(0.075, 0.095), 0.02);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.008), CUT(housing));
      totalEmissiveRadiance += vec3(3.4, 3.5, 3.8) * CUT(BOX(hl, vec2(0.015, 0.0), vec2(0.014, 0.078), 0.006));
      totalEmissiveRadiance += vec3(2.8, 2.9, 3.2) * CUT(BOX(hl, vec2(-0.028, -0.025), vec2(0.016, 0.042), 0.006));
      float dam = min(BOX(vec2(ax, op.y), vec2(0.0, 0.235), vec2(0.36, 0.065), 0.018), BOX(vec2(ax, op.y), vec2(0.58, 0.255), vec2(0.18, 0.075), 0.02));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.005), CUT(dam));
    }
    if (op.z > 1.85) {
      // Full-width smoked tail fascia with razor-thin LED blade + mesh engine vents
      float fascia = BOX(vec2(ax, op.y), vec2(0.0, 0.665), vec2(0.84, 0.085), 0.014);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.006), CUT(fascia) * step(2.02, op.z));
      totalEmissiveRadiance += vec3(1.0, 0.025, 0.03) * uTail * CUT(abs(op.y - 0.685) - 0.0075) * step(ax, 0.80) * step(2.02, op.z);
      totalEmissiveRadiance += vec3(1.0, 0.025, 0.03) * uTail * CUT(BOX(vec2(ax, op.y), vec2(0.68, 0.645), vec2(0.10, 0.012), 0.004)) * step(2.02, op.z);
      totalEmissiveRadiance += vec3(2.0) * uReverse * CUT(BOX(vec2(ax, op.y), vec2(0.32, 0.635), vec2(0.055, 0.007), 0.003)) * step(2.02, op.z);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.008), CUT(op.y - 0.365) * step(2.0, op.z));
    }
    if (ax > 0.72 && op.z > 0.30 && op.z < 0.92) {
      float scoop = BOX(vec2(op.z - (op.y - 0.54) * 0.5, op.y), vec2(0.64, 0.54), vec2(0.05, 0.11), 0.022);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.005), CUT(scoop));
    }
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.012), CUT(op.y - 0.21) * step(-2.1, op.z));`;
  const rallyDetail = /* glsl */ `
    // Motorsport twin stripes along the bonnet, roof and flanks
    float cStripe = CUT(abs(ax - 0.10) - 0.032) * step(0.62, op.y);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.02, 0.14, 0.56), cStripe);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.72, 0.05, 0.06), CUT(abs(ax - 0.155) - 0.016) * step(0.62, op.y));
    float sideStripe = step(0.84, ax) * step(-1.85, op.z) * step(op.z, 1.95);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.02, 0.14, 0.56), CUT(abs(op.y - 0.44) - 0.024) * sideStripe);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.72, 0.05, 0.06), CUT(abs(op.y - 0.482) - 0.012) * sideStripe);
    if (op.z < -1.78) {
      // Dark rally grille with quad round headlamps and amber fogs
      float grille = BOX(vec2(ax, op.y), vec2(0.0, 0.53), vec2(0.78, 0.082), 0.014);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.008), CUT(grille));
      float outerLamp = length(vec2(ax - 0.63, op.y - 0.53)) - 0.068;
      float innerLamp = length(vec2(ax - 0.45, op.y - 0.53)) - 0.058;
      totalEmissiveRadiance += vec3(3.2, 3.15, 2.9) * max(CUT(outerLamp), CUT(innerLamp));
      float fog = length(vec2(ax - 0.54, op.y - 0.34)) - 0.048;
      totalEmissiveRadiance += vec3(2.4, 1.35, 0.08) * CUT(fog);
      float lowerIntake = BOX(vec2(ax, op.y), vec2(0.0, 0.31), vec2(0.38, 0.068), 0.014);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.006), CUT(lowerIntake));
    }
    if (op.z > 1.95) {
      // Classic boxy rally rear cluster
      float cluster = BOX(vec2(ax, op.y), vec2(0.60, 0.72), vec2(0.21, 0.062), 0.01);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.04, 0.005, 0.005), CUT(cluster));
      totalEmissiveRadiance += vec3(1.0, 0.03, 0.03) * uTail * CUT(BOX(vec2(ax, op.y), vec2(0.62, 0.735), vec2(0.16, 0.028), 0.006));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.7, 0.25, 0.02), CUT(BOX(vec2(ax, op.y), vec2(0.74, 0.685), vec2(0.05, 0.018), 0.004)));
      totalEmissiveRadiance += vec3(2.0) * uReverse * CUT(BOX(vec2(ax, op.y), vec2(0.47, 0.685), vec2(0.05, 0.018), 0.004));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.012), CUT(op.y - 0.36));
    }
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.015), CUT(op.y - 0.24) * step(-2.0, op.z));`;
  const detailShader = isGt ? gtDetail : isStrada ? stradaDetail : isRally ? rallyDetail : wedgeDetail;
  const arch = (a: Axle) =>
    `if (length(vObjPos.zy - vec2(${a.z.toFixed(3)}, ${a.y.toFixed(3)})) < ${a.arch.toFixed(3)} && abs(vObjPos.x) > 0.52 && vObjPos.y < 0.80) discard;`;
  glossy(
    bodyPaint,
    `${arch(FRONT_AXLE)}
    ${arch(REAR_AXLE)}
    // Shut lines: doors, bonnet, engine cover
    vec3 op = vObjPos;
    float ax = abs(op.x);
    float gw = 0.0045 + fwidth(op.z) * 0.6;
    float flank = step(0.70, ax) * step(0.24, op.y) * step(op.y, 0.80);
    float gap = flank * max(1.0 - smoothstep(0.0, gw, abs(op.z + 0.66 + (op.y - 0.5) * 0.18)), 1.0 - smoothstep(0.0, gw, abs(op.z - 0.50 - (op.y - 0.5) * 0.30)));
    float deck = step(ax, 0.72) * step(0.5, op.y) * step(op.y, 0.9);
    gap = max(gap, deck * (1.0 - smoothstep(0.0, gw, abs(op.z + 1.98 - ax * ax * 0.10))));
    gap = max(gap, step(0.5, op.y) * step(op.z, -0.95) * step(-1.98, op.z) * (1.0 - smoothstep(0.0, 0.0045 + fwidth(op.x) * 0.6, abs(ax - 0.70))));
    diffuseColor.rgb *= 1.0 - 0.9 * gap;
    // The deck under the glass is the cabin floor
    if (op.y > 0.7 && op.y < 0.9 && ax < 0.69 && op.z > -0.72 && op.z < ${isGt ? '1.3' : '0.95'}) diffuseColor.rgb = vec3(0.008);
    float px = max(fwidth(op.y) + fwidth(ax), 0.002) * 0.7;
    #define CUT(d) (1.0 - smoothstep(-px, px, d))
    #define BOX(p, c, h, r) (length(max(abs((p) - (c)) - (h) + (r), 0.0)) - (r))
    ${detailShader}`,
  );
  const pillarPaint = trackMat(bodyPaint.clone());
  pillarPaint.userData = {}; // or it counts as patched already
  const pillarParts: GeomPart[] = [];
  glossy(roofPaint);
  glossy(pillarPaint);
  glossy(darkGlass);

  // --- 1. Body skin and wheel arches ---
  paintParts.push({ geo: buildHull() });
  for (const side of [-1, 1]) {
    paintParts.push({ geo: buildArchLip(FRONT_AXLE, side) });
    paintParts.push({ geo: buildArchLip(REAR_AXLE, side) });
  }

  for (const side of [-1, 1]) {
    boreParts.push({ geo: buildWheelWell(FRONT_AXLE, side) }, { geo: buildWheelWell(REAR_AXLE, side) });
  }

  boreParts.push({ geo: new THREE.BoxGeometry(1.5, 0.03, 3.9), matrix: makeTransform(0, 0.2, 0.02) }); // floor pan

  // --- Cabin: seen through the glass, so only what rises above the window line. Right-hand drive. ---
  {
    const put = (geo: THREE.BufferGeometry, m: THREE.Matrix4, color: [number, number, number]) => cabinParts.push({ geo, matrix: m, color });
    const trim: [number, number, number] = [0.012, 0.012, 0.013];
    const hide: [number, number, number] = isGt ? [0.2, 0.11, 0.055] : isStrada ? [0.16, 0.03, 0.035] : [0.03, 0.03, 0.032];
    const top = isGt ? 0.03 : isRally ? 0.11 : isStrada ? -0.04 : -0.045;
    put(new THREE.BoxGeometry(1.28, 0.1, 0.42), makeTransform(0, 0.83 + top, -0.5, -0.12), trim);
    put(new THREE.CapsuleGeometry(0.06, 0.2, 4, 10), makeTransform(0.34, 0.885 + top, -0.44, 0, 0, Math.PI / 2), trim);
    put(new THREE.TorusGeometry(0.165, 0.014, 8, 28), makeTransform(0.34, 0.865 + top, -0.2, -0.38), [0.02, 0.02, 0.02]);
    for (const side of [-1, 1]) {
      put(new THREE.CapsuleGeometry(0.17, 0.2, 6, 14).scale(1, 1, 0.42), makeTransform(side * 0.34, 0.8 + top, 0.42, 0.24), hide);
      put(new THREE.CapsuleGeometry(0.075, 0.1, 5, 12).rotateZ(Math.PI / 2).scale(1, 1, 0.55), makeTransform(side * 0.34, 1.04 + top, 0.49, 0.2), hide);
    }
    put(new THREE.BoxGeometry(1.2, 0.3, 0.05), makeTransform(0, 0.83 + top, 0.66, 0.2), trim);
    // Driver: helmet, visor, shoulders and arms on the wheel
    const suit: [number, number, number] = [0.05, 0.055, 0.07];
    put(new THREE.SphereGeometry(0.128, 22, 16).scale(0.94, 1.06, 1.1), makeTransform(0.34, 1.0 + top, 0.24), [0.72, 0.72, 0.7]);
    put(new THREE.SphereGeometry(0.131, 20, 8, 0, Math.PI, 1.15, 0.62).scale(0.94, 1.06, 1.1), makeTransform(0.34, 1.0 + top, 0.236, 0, Math.PI), [0.01, 0.01, 0.012]);
    put(new THREE.CapsuleGeometry(0.1, 0.24, 6, 12).rotateZ(Math.PI / 2), makeTransform(0.34, 0.81 + top, 0.28), suit);
    for (const side of [-1, 1]) put(new THREE.CapsuleGeometry(0.042, 0.34, 5, 10), makeTransform(0.34 + side * 0.19, 0.82 + top, 0.03, -1.35, side * -0.12), suit);
  }

  if (isGt) {
    // --- Roof, pillars and engine cover over a glass canopy ---
    bodyPivot.add(new THREE.Mesh(trackGeo(buildCabinPatch(-0.98, 1.95, 0, 1, 0)), darkGlass));
    bodyPivot.add(new THREE.Mesh(trackGeo(buildCabinPatch(-0.14, 0.72, 0.44, 1, 0.01)), roofPaint));
    pillarParts.push({ geo: buildCabinPatch(1.42, 1.95, 0, 1, 0.01) });
    for (const side of [-1, 1]) {
      pillarParts.push({ geo: buildCabinPatch(-0.97, -0.13, 0.44, 0.545, 0.009, side) }); // A pillar
      pillarParts.push({ geo: buildCabinPatch(0.71, 1.43, 0.44, 0.60, 0.01, side) }); // roof rail
      pillarParts.push({ geo: buildCabinPatch(1.0, 1.43, 0, 0.58, 0.01, side) }); // rear quarter
      carbonParts.push({ geo: buildCabinPatch(0.44, 0.52, 0, 0.45, 0.008, side) }); // B pillar
      carbonParts.push({ geo: buildCabinPatch(-0.93, 1.01, 0.235, 0.262, 0.012, side) }); // window seal
      carbonParts.push({ geo: buildCabinPatch(-0.93, -0.14, 0.545, 0.56, 0.006, side) }); // screen edge
    }
    carbonParts.push({ geo: buildCabinPatch(-0.16, -0.135, 0.5, 1, 0.006) }, { geo: buildCabinPatch(0.72, 0.745, 0.55, 1, 0.006) });
    const add = (list: GeomPart[], geo: THREE.BufferGeometry, m: THREE.Matrix4, color?: [number, number, number]) => {
      list.push({ geo, matrix: m, color });
    };
    const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);

    // Engine-cover vents
    for (let i = 0; i < 6; i++) add(carbonParts, box(0.72 - i * 0.02, 0.012, 0.034), makeTransform(0, 1.052 - i * 0.021, 1.52 + i * 0.062, 0.3));

    // Lamps, intakes and slats are drawn into the paint itself (see gtDetail), so they follow the curves
    for (const side of [-1, 1]) {
      add(paintParts, box(0.24, 0.028, 0.05), makeTransform(side * 0.80, 0.875, -0.55, 0, 0, side * 0.12));
      add(paintParts, new THREE.SphereGeometry(1, 20, 14), makeTransform(side * 0.92, 0.915, -0.56, 0, side * -0.2).multiply(new THREE.Matrix4().makeScale(0.095, 0.052, 0.06)));
      add(carbonParts, box(0.11, 0.075, 1.86), makeTransform(side * 0.855, 0.175, -0.04));
      add(metalParts, box(0.02, 0.022, 0.17), makeTransform(side * 0.925, 0.665, 0.34), C_TITANIUM);
    }
    // Splitter blade under the nose
    add(carbonParts, buildSplitter(0.035, 0.165), makeTransform(0, 0, 0));

    // --- Tail ---
    // Rising diffuser between two bumper corners, with five strakes
    add(carbonParts, box(1.18, 0.02, 0.62), makeTransform(0, 0.235, 1.93, -0.24));
    for (const fx of [-0.56, -0.36, 0, 0.36, 0.56]) add(carbonParts, box(0.014, 0.07, 0.46), makeTransform(fx, 0.25, 1.97, -0.2));
  } else if (isStrada) {
    // --- Strada V12: teardrop glass canopy, flying buttresses, engine deck vents and aero diffuser ---
    bodyPivot.add(new THREE.Mesh(trackGeo(buildCabinPatch(-1.06, 1.9, 0, 1, 0)), darkGlass));
    bodyPivot.add(new THREE.Mesh(trackGeo(buildCabinPatch(-0.18, 0.78, 0.44, 1, 0.01)), roofPaint));
    for (const side of [-1, 1]) {
      pillarParts.push({ geo: buildCabinPatch(-1.04, -0.16, 0.44, 0.54, 0.009, side) }); // A pillar
      pillarParts.push({ geo: buildCabinPatch(0.76, 1.88, 0.36, 0.6, 0.012, side) }); // flying buttress
      carbonParts.push({ geo: buildCabinPatch(0.42, 0.5, 0, 0.46, 0.008, side) }); // B pillar
      carbonParts.push({ geo: buildCabinPatch(-1.0, 0.85, 0.235, 0.26, 0.012, side) }); // window seal
      paintParts.push({ geo: new THREE.BoxGeometry(0.24, 0.026, 0.05), matrix: makeTransform(side * 0.79, 0.79, -0.6, 0, 0, side * 0.14) });
      paintParts.push({ geo: new THREE.SphereGeometry(1, 18, 12), matrix: makeTransform(side * 0.91, 0.83, -0.61, 0, side * -0.22).multiply(new THREE.Matrix4().makeScale(0.09, 0.045, 0.055)) });
      carbonParts.push({ geo: new THREE.BoxGeometry(0.14, 0.07, 1.86), matrix: makeTransform(side * 0.855, 0.155, -0.02) });
    }
    carbonParts.push({ geo: buildSplitter(0.055, 0.145) });
    // Rear engine-bay slats under the buttresses
    for (let i = 0; i < 7; i++) {
      carbonParts.push({ geo: new THREE.BoxGeometry(0.68 - i * 0.02, 0.012, 0.06), matrix: makeTransform(0, 1.03 - i * 0.028, 1.05 + i * 0.11, 0.24) });
    }
    // Deep carbon diffuser with 6 vertical strakes
    carbonParts.push({ geo: new THREE.BoxGeometry(1.44, 0.018, 0.64), matrix: makeTransform(0, 0.22, 1.98, -0.22) });
    for (const fx of [-0.62, -0.4, -0.2, 0.2, 0.4, 0.62]) {
      carbonParts.push({ geo: new THREE.BoxGeometry(0.014, 0.085, 0.5), matrix: makeTransform(fx, 0.23, 2.02, -0.2) });
    }
  } else if (isRally) {
    // --- Corsa RS: tall rally greenhouse, wide mud-skirt sills, roof scoop and boxy twin-strut rear wing ---
    bodyPivot.add(new THREE.Mesh(trackGeo(buildCabinPatch(-0.88, 1.84, 0, 1, 0)), darkGlass));
    bodyPivot.add(new THREE.Mesh(trackGeo(buildCabinPatch(-0.1, 0.92, 0.42, 1, 0.01)), roofPaint));
    for (const side of [-1, 1]) {
      pillarParts.push({ geo: buildCabinPatch(-0.87, -0.08, 0.42, 0.55, 0.01, side) }); // A pillar
      pillarParts.push({ geo: buildCabinPatch(0.9, 1.84, 0.18, 0.58, 0.01, side) }); // C pillar
      carbonParts.push({ geo: buildCabinPatch(0.36, 0.46, 0, 0.44, 0.009, side) }); // B pillar
      carbonParts.push({ geo: buildCabinPatch(-0.85, 1.08, 0.23, 0.26, 0.012, side) }); // window seal
      paintParts.push({ geo: new THREE.BoxGeometry(0.16, 0.085, 0.1), matrix: makeTransform(side * 0.87, 0.94, -0.46, 0, side * -0.1) });
      carbonParts.push({ geo: new THREE.BoxGeometry(0.13, 0.09, 1.72), matrix: makeTransform(side * 0.86, 0.19, -0.03) });
    }
    carbonParts.push({ geo: buildSplitter(0.045, 0.185) });
    // Roof air scoop
    paintParts.push({ geo: new THREE.BoxGeometry(0.3, 0.065, 0.34), matrix: makeTransform(0, 1.335, 0.06, -0.08) });
    boreParts.push({ geo: new THREE.BoxGeometry(0.24, 0.042, 0.04), matrix: makeTransform(0, 1.34, -0.105) });
    // Boxy rally rear wing with endplates and twin struts
    paintParts.push({ geo: new THREE.BoxGeometry(1.56, 0.045, 0.28), matrix: makeTransform(0, 1.18, 1.94, 0.08) });
    for (const side of [-1, 1]) {
      paintParts.push({ geo: new THREE.BoxGeometry(0.028, 0.25, 0.32), matrix: makeTransform(side * 0.78, 1.07, 1.95) });
      carbonParts.push({ geo: new THREE.BoxGeometry(0.036, 0.26, 0.14), matrix: makeTransform(side * 0.42, 1.04, 1.93) });
    }
    carbonParts.push({ geo: new THREE.BoxGeometry(1.36, 0.02, 0.45), matrix: makeTransform(0, 0.24, 1.9, -0.16) });
  } else {
    // Deep side skirts, intake recesses & 80s side strakes
    const skirtGeo = new THREE.BoxGeometry(0.14, 0.09, 1.76);
    const strakeGeo = new THREE.BoxGeometry(0.11, 0.032, 0.68);
    const intakeRecessGeo = new THREE.BoxGeometry(0.14, 0.28, 0.64);
    for (const side of [-1, 1]) {
      carbonParts.push({ geo: skirtGeo, matrix: makeTransform(side * 0.855, 0.165, -0.02) });
      boreParts.push({ geo: intakeRecessGeo, matrix: makeTransform(side * 0.84, 0.47, 0.26) });
      for (let s = 0; s < 3; s++) {
        paintParts.push({ geo: strakeGeo, matrix: makeTransform(side * 0.90, 0.37 + s * 0.088, 0.28, 0.06) });
      }
    }
    skirtGeo.dispose();
    strakeGeo.dispose();
    intakeRecessGeo.dispose();

    // --- 3. Front Splitter & Recessed Wedge Grille ---
    // Thin blade that follows the curve of the nose
    carbonParts.push({ geo: buildSplitter(0.06, 0.16) });

    // --- 4. Greenhouse: one glass canopy, painted roof and pillars laid over it ---
    bodyPivot.add(new THREE.Mesh(trackGeo(buildCabinPatch(-0.98, 1.82, 0, 1, 0)), darkGlass));
    bodyPivot.add(new THREE.Mesh(trackGeo(buildCabinPatch(-0.16, 0.84, 0.46, 1, 0.01)), roofPaint));
    for (const side of [-1, 1]) {
      pillarParts.push({ geo: buildCabinPatch(-0.97, -0.15, 0.45, 0.54, 0.009, side) }); // A pillar
      pillarParts.push({ geo: buildCabinPatch(0.82, 1.82, 0, 0.57, 0.01, side) }); // sail panel
      carbonParts.push({ geo: buildCabinPatch(0.40, 0.48, 0, 0.47, 0.008, side) }); // B pillar
      carbonParts.push({ geo: buildCabinPatch(-0.92, 0.83, 0.235, 0.265, 0.012, side) }); // window seal
    }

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
    const louverGeo = new THREE.BoxGeometry(0.92, 0.014, 0.095);
    for (let i = 0; i < 9; i++) {
      const t = i / 8;
      carbonParts.push({
        geo: louverGeo,
        matrix: makeTransform(0, 1.118 - t * 0.262, 0.86 + t * 0.80, 0.30),
      });
    }
    louverGeo.dispose();
    for (const side of [-1, 1]) carbonParts.push({ geo: new THREE.BoxGeometry(0.022, 0.026, 0.92), matrix: makeTransform(side * 0.465, 0.984, 1.262, 0.317) });

    const strake = extrudeSideProfile([[1.72, 0.17], [2.2, 0.245], [2.27, 0.24], [2.25, 0.15], [1.78, 0.125]], 0.012);

    // --- 6. Hoop wing: one blade that turns down at both ends and grows out of the rear wings ---
    paintParts.push({ geo: hoopWing() });

    // --- 7. Tail: slats across the sunken lamp panel. The lamps behind them are drawn into the paint (see wedgeDetail) ---
    for (let i = 0; i < 4; i++) carbonParts.push({ geo: buildTailBlade(-0.815, 0.815, 0.6595 + i * 0.0285, 0.006, -0.048, -0.004) });

    // --- 8. Diffuser rising between the bumper corners, with a curved trailing edge and seven strakes ---
    carbonParts.push({ geo: new THREE.BoxGeometry(1.5, 0.016, 0.62), matrix: makeTransform(0, 0.2, 1.93, -0.16) });
    carbonParts.push({ geo: buildTailBlade(-0.76, 0.76, 0.247, 0.014, -0.16, 0.012) });
    for (const fx of [-0.69, -0.46, -0.23, 0, 0.23, 0.46, 0.69]) carbonParts.push({ geo: strake, matrix: makeTransform(fx, 0, 0) });
    strake.dispose();
  }

  // Rear license plate
  const plateText = isGt ? 'AXL 6 GT' : isStrada ? 'AXL 12 V' : isRally ? 'AXL 4 RS' : 'AXL 88 R';
  const plateTex = trackTex(createLicensePlateTexture(plateText));
  const plateMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: plateTex,
      roughness: 0.35,
    })
  );
  const plateMesh = new THREE.Mesh(trackGeo(isGt || isStrada ? new THREE.PlaneGeometry(0.58, 0.145) : new THREE.PlaneGeometry(0.5, 0.112)), plateMat);
  plateMesh.position.set(0, isGt ? 0.53 : isStrada ? 0.48 : isRally ? 0.56 : 0.49, isGt ? 2.256 : isStrada ? 2.304 : isRally ? 2.145 : tailZ(0) + 0.029);
  bodyPivot.add(plateMesh);

  const outerPipeGeo = new THREE.CylinderGeometry(0.064, 0.064, 0.24, 16, 1, true);
  outerPipeGeo.rotateX(Math.PI / 2);
  const lipRingGeo = new THREE.TorusGeometry(0.058, 0.011, 10, 18);
  const boreGeo = new THREE.CircleGeometry(0.052, 16);
  const pipeY = isGt ? 0.335 : isStrada ? 0.31 : isRally ? 0.295 : 0.31;
  const pipeZ = isGt ? 2.17 : isStrada ? 2.21 : isRally ? 2.04 : 2.15;
  const pipeXs = isGt ? [-0.11, 0.11] : isStrada ? [-0.21, -0.07, 0.07, 0.21] : isRally ? [-0.46, 0.46] : [-0.57, -0.43, 0.43, 0.57];
  for (const ex of pipeXs) {
    metalParts.push({ geo: outerPipeGeo, matrix: makeTransform(ex, pipeY, pipeZ), color: C_TITANIUM });
    metalParts.push({ geo: lipRingGeo, matrix: makeTransform(ex, pipeY, pipeZ + 0.115), color: C_EXHAUST_LIP });
    boreParts.push({ geo: boreGeo, matrix: makeTransform(ex, pipeY, pipeZ + 0.07) });
  }
  outerPipeGeo.dispose();
  lipRingGeo.dispose();
  boreGeo.dispose();

  // Add all merged static body batches (ONLY 8 draw calls for the entire sculpted car body!)
  bodyPivot.add(new THREE.Mesh(trackGeo(mergeParts(paintParts)), bodyPaint));
  bodyPivot.add(new THREE.Mesh(trackGeo(mergeParts(pillarParts)), pillarPaint));
  bodyPivot.add(new THREE.Mesh(trackGeo(mergeParts(carbonParts)), matteCarbon));
  bodyPivot.add(new THREE.Mesh(trackGeo(mergeParts(cabinParts, true)), cabinMat));
  bodyPivot.add(new THREE.Mesh(trackGeo(mergeParts(boreParts)), exhaustBoreMat));
  bodyPivot.add(new THREE.Mesh(trackGeo(mergeParts(metalParts, true)), metalBatchedMat));
  bodyPivot.add(new THREE.Mesh(trackGeo(mergeParts(emissiveParts, true)), emissiveBatchedMat));
  bodyPivot.add(new THREE.Mesh(trackGeo(mergeParts(tailRedParts)), tailRedMat));
  bodyPivot.add(new THREE.Mesh(trackGeo(mergeParts(reverseParts)), reverseMat));

  // --- 11. Four Instanced Staggered Wheels (ONLY 5 draw calls for all 4 wheels combined!) ---
  const wheelSpecs: WheelSpec[] = [
    { x: -0.85, z: FRONT_AXLE.z, radius: 0.34, width: 0.25, isFront: true, isLeft: true },
    { x: 0.85, z: FRONT_AXLE.z, radius: 0.34, width: 0.25, isFront: true, isLeft: false },
    { x: -0.86, z: REAR_AXLE.z, radius: 0.355, width: 0.32, isFront: false, isLeft: true },
    { x: 0.86, z: REAR_AXLE.z, radius: 0.355, width: 0.32, isFront: false, isLeft: false },
  ];

  // Unit wheel geometries (radius = 1.0, width = 1.0 along X, outer face at +X = +0.5)
  const rIn = 0.74;
  const tyrePts = [
    [rIn - 0.02, -0.44], [rIn + 0.03, -0.5], [0.86, -0.53], [0.94, -0.5], [0.985, -0.42], [1.0, -0.3],
    [1.0, 0.3], [0.985, 0.42], [0.94, 0.5], [0.86, 0.53], [rIn + 0.03, 0.5], [rIn - 0.02, 0.44],
  ].map(([r, x]) => new THREE.Vector2(r, x));
  const unitTyreGeo = trackGeo(new THREE.LatheGeometry(tyrePts, 56));
  unitTyreGeo.rotateZ(Math.PI / 2);

  // Merged unit turbine rim (barrel + outer lip + 10 angled spokes + center hub)
  const rimParts: GeomPart[] = [];
  const barrelGeo = new THREE.CylinderGeometry(rIn + 0.02, rIn + 0.02, 0.92, 24, 1, true);
  barrelGeo.rotateZ(Math.PI / 2);
  rimParts.push({ geo: barrelGeo });

  const lipGeo = new THREE.TorusGeometry(rIn - 0.012, 0.022, 8, 48);
  lipGeo.rotateY(Math.PI / 2);
  rimParts.push({ geo: lipGeo, matrix: makeTransform(0.46, 0, 0) });

  // Tapered spokes that dish inward from the rim to the hub: five split pairs on the GT, a fifteen-blade turbine on the wedge
  const spoke = (from: number, to: number, w0: number, w1: number, deep: number) => {
    const g = new THREE.BoxGeometry(0.12, 1, 1, 1, 6, 1);
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const t = p.getY(i) + 0.5;
      const r = 0.1 + t * (rIn - 0.11);
      const a = from + (to - from) * t;
      const w = (w0 + (w1 - w0) * t) * p.getZ(i) * 2 * (p.getX(i) > 0 ? 0.72 : 1);
      p.setXYZ(i, p.getX(i) + 0.4 - deep * (1 - t) * (1 - t), Math.cos(a) * r - Math.sin(a) * w, Math.sin(a) * r + Math.cos(a) * w);
    }
    g.computeVertexNormals();
    return g;
  };
  if (isGt || isStrada) {
    for (let s = 0; s < 5; s++) {
      const a = (s / 5) * Math.PI * 2;
      for (const d of [-1, 1]) rimParts.push({ geo: spoke(a + d * 0.1, a + d * 0.21, 0.04, 0.036, isStrada ? 0.18 : 0.16) });
    }
  } else if (isRally) {
    for (let s = 0; s < 12; s++) {
      const a = (s / 12) * Math.PI * 2;
      rimParts.push({ geo: spoke(a, a, 0.034, 0.034, 0.09) });
    }
  } else {
    for (let s = 0; s < 15; s++) {
      const a = (s / 15) * Math.PI * 2;
      rimParts.push({ geo: spoke(a, a + 0.3, 0.022, 0.05, 0.08) });
    }
  }
  const hubGeo = new THREE.CylinderGeometry(0.085, 0.13, 0.12, 24);
  hubGeo.rotateZ(-Math.PI / 2);
  rimParts.push({ geo: hubGeo, matrix: makeTransform(isGt ? 0.31 : 0.38, 0, 0) });
  const nutGeo = new THREE.CylinderGeometry(0.018, 0.018, 0.05, 6).rotateZ(Math.PI / 2);
  for (let s = 0; s < 5; s++) {
    const a = ((s + 0.5) / 5) * Math.PI * 2;
    rimParts.push({ geo: nutGeo, matrix: makeTransform(isGt ? 0.36 : 0.42, Math.cos(a) * 0.115, Math.sin(a) * 0.115) });
  }

  barrelGeo.dispose();
  lipGeo.dispose();
  hubGeo.dispose();
  nutGeo.dispose();
  const unitRimGeo = trackGeo(mergeParts(rimParts));

  const unitRotorGeo = trackGeo(new THREE.CylinderGeometry(0.62, 0.62, 0.12, 20));
  unitRotorGeo.rotateZ(Math.PI / 2);

  const unitCaliperGeo = trackGeo(new THREE.BoxGeometry(0.28, 0.44, 0.32));

  const tyreMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x141516, roughness: 0.88 }));
  const rimMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: isGt ? 0x9b9ea2 : isStrada ? 0xc5c9cf : isRally ? 0xd8dce0 : 0xb9bcc0,
      metalness: isRally ? 0.35 : 0.9,
      roughness: isRally ? 0.36 : 0.28,
    })
  );
  const rotorMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x5d6470,
      metalness: 0.88,
      roughness: 0.28,
      emissive: new THREE.Color(0xff3204),
      emissiveIntensity: 0.0,
      toneMapped: false,
    })
  );
  const caliperMat = trackMat(new THREE.MeshStandardMaterial({ color: isGt || isStrada ? 0xe0a81c : 0xd9381e, metalness: 0.45, roughness: 0.38 }));

  const tyresMesh = new THREE.InstancedMesh(unitTyreGeo, tyreMat, 4);
  const rimsMesh = new THREE.InstancedMesh(unitRimGeo, rimMat, 4);
  const rotorsMesh = new THREE.InstancedMesh(unitRotorGeo, rotorMat, 4);
  const calipersMesh = new THREE.InstancedMesh(unitCaliperGeo, caliperMat, 4);
  tyresMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  rimsMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  rotorsMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  calipersMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  group.add(tyresMesh, rimsMesh, rotorsMesh, calipersMesh);

  let brakeHeat = 0;

  // Scratch math objects (zero allocations per frame)
  const tmpPos = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  const tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  const tmpScale = new THREE.Vector3();
  const tmpMat = new THREE.Matrix4();

  function update(state: CarState, dt: number): void {
    const safeDt = Math.max(0, Math.min(dt, 0.05));

    group.position.set(state.x, state.y, state.z);
    group.rotation.set(0, state.yaw, 0);
    // The body leans into its outer springs: that side sinks and the inner one stays where it was, so a turn never
    // seems to lift the car. The lean itself tops out at about two degrees, as on a stiff sports car.
    const lean = LEAN * Math.tanh(state.roll / (LEAN * 1.8));
    bodyPivot.rotation.set(state.pitch, 0, lean, 'YXZ');
    bodyPivot.position.y = state.heave - Math.abs(lean) * 0.85;

    // Update 4 instanced wheels (steer + spin + heat-glowing rotors)
    // Iron takes a long, fast stop to glow, and keeps the heat for a while. In daylight it is only a dull red.
    const heating = state.braking && state.speedAbs > 18;
    brakeHeat += ((heating ? 1 : 0) - brakeHeat) * (1 - Math.exp(-(heating ? 1.1 : 0.7) * safeDt));
    rotorMat.emissiveIntensity = brakeHeat * brakeHeat * 0.5;

    for (let i = 0; i < 4; i++) {
      const w = wheelSpecs[i];
      const steerY = w.isFront ? state.steerAngle : 0;
      const sideSign = w.isLeft ? -1 : 1;

      // Spinning assembly (left wheel rotated PI around Y keeps outer face pointing -X with positive winding)
      const faceYaw = w.isLeft ? Math.PI + steerY : steerY;
      const spinX = w.isLeft ? state.wheelSpin[i] : -state.wheelSpin[i];
      const axleY = w.radius + state.wheelLift[i];
      tmpPos.set(w.x, axleY, w.z);
      tmpEuler.set(spinX, faceYaw, 0, 'YXZ');
      tmpQuat.setFromEuler(tmpEuler);
      tmpScale.set(w.width, w.radius, w.radius);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      tyresMesh.setMatrixAt(i, tmpMat);
      rimsMesh.setMatrixAt(i, tmpMat);

      // Non-spinning rotor & caliper on steering knuckle
      tmpEuler.set(0, steerY, 0, 'YXZ');
      tmpQuat.setFromEuler(tmpEuler);
      const offX = sideSign * w.width * 0.14;
      tmpPos.set(w.x + Math.cos(steerY) * offX, axleY, w.z - Math.sin(steerY) * offX);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      rotorsMesh.setMatrixAt(i, tmpMat);

      const calOffX = sideSign * w.width * 0.18;
      const calOffZ = 0.14;
      tmpPos.set(
        w.x + Math.cos(steerY) * calOffX + Math.sin(steerY) * calOffZ,
        axleY + 0.04,
        w.z - Math.sin(steerY) * calOffX + Math.cos(steerY) * calOffZ
      );
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      calipersMesh.setMatrixAt(i, tmpMat);
    }
    tyresMesh.instanceMatrix.needsUpdate = true;
    rimsMesh.instanceMatrix.needsUpdate = true;
    rotorsMesh.instanceMatrix.needsUpdate = true;
    calipersMesh.instanceMatrix.needsUpdate = true;

    // Rear tail-light brake intensity & reverse lamps
    const targetTail = state.braking ? 6.0 : 0.7;
    tailRedMat.emissiveIntensity += (targetTail - tailRedMat.emissiveIntensity) * (1 - Math.exp(-14 * safeDt));
    lampUniforms.uTail.value = tailRedMat.emissiveIntensity;
    lampUniforms.uReverse.value = state.reversing ? 1 : 0;
    if (state.reversing) reverseMat.color.setRGB(2.0, 2.3, 2.5);
    else reverseMat.color.setRGB(0.14, 0.16, 0.20);

  }

  for (const mat of disposables.materials) {
    if (mat instanceof THREE.MeshStandardMaterial) patchDaylight(mat);
  }
  for (const part of [bodyPivot, tyresMesh, rimsMesh]) castsShadow(part, LAYER_NEAR_CASTER);

  function dispose(): void {
    gloss.dispose();
    for (const g of disposables.geometries) g.dispose();
    for (const m of disposables.materials) m.dispose();
    for (const t of disposables.textures) t.dispose();
  }

  return { group, wheels: wheelSpecs, renderReflections: gloss.renderReflections, update, setPressure: gloss.setPressure, setSkin: gloss.setSkin, dispose };
}
