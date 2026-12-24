import * as THREE from 'three';
import type { CarState } from '../types';
import { LAYER_NEAR_CASTER, castsShadow, patchDaylight } from '../world/atmosphere';
import { LAYER_SECONDARY_VIEWS } from '../world/vegetation';
import { GT_SHAPE, WEDGE_SHAPE, bodyPanels, type Axle } from './bodySurface';
import type { CarSpec } from './specs';
import { GRASS } from './surface';

export interface CarModelHandle {
  group: THREE.Group;
  /** Refresh one face of the live reflection probe (six frames per full update). */
  renderReflections: (scene: THREE.Scene) => void;
  update: (state: CarState, dt: number) => void;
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
}

/**
 * Two original designs with no real make, badge or logo: an 1980s-style wedge and a rounded fastback GT.
 * Nose at -Z, tail at +Z. Static parts are merged by material to keep draw calls low.
 */
export function createCarModel(renderer: THREE.WebGLRenderer, id: CarSpec['id']): CarModelHandle {
  const isGt = id === 'gt';
  const shape = isGt ? GT_SHAPE : WEDGE_SHAPE;
  const { buildHull, buildCabinPatch, buildArchLip, buildWheelWell, buildSplitter } = bodyPanels(shape);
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
      color: isGt ? 0xa81610 : 0x15181d,
      metalness: isGt ? 0.25 : 0.55,
      roughness: 0.34,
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
      color: isGt ? 0xa81610 : 0xf0980c,
      metalness: 0.1,
      roughness: 0.38,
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

  // Live reflections: a small cube probe around the car, one face per frame
  const probeRT = new THREE.WebGLCubeRenderTarget(256, {
    type: THREE.HalfFloatType,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
  });
  const probe = new THREE.CubeCamera(0.5, 5000, probeRT);
  probe.coordinateSystem = renderer.coordinateSystem;
  probe.updateCoordinateSystem();
  for (const face of probe.children) face.layers.enable(LAYER_SECONDARY_VIEWS);
  const probeUniforms = { uProbe: { value: probeRT.texture }, uProbeOn: { value: 0 } };
  let probeFace = 0;
  let probeFaces = 0;

  const glossy = (mat: THREE.MeshPhysicalMaterial, colorGlsl = '') =>
    patchDaylight(mat, (shader) => {
      Object.assign(shader.uniforms, probeUniforms, lampUniforms);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform samplerCube uProbe;\nuniform float uProbeOn;\nuniform float uTail;\nuniform float uReverse;')
        .replace('#include <color_fragment>', `#include <color_fragment>\n${colorGlsl}`)
        .replace(
          '#include <lights_fragment_maps>',
          `#include <lights_fragment_maps>
          vec3 probeDir = inverseTransformDirection(reflect(-geometryViewDir, geometryNormal), viewMatrix);
          clearcoatRadiance = mix(clearcoatRadiance, min(textureLod(uProbe, probeDir, clamp(log2(length(fwidth(probeDir)) * 200.0), 0.0, 5.0)).rgb, vec3(12.0)), uProbeOn);
          radiance = mix(radiance, min(textureLod(uProbe, probeDir, 3.5).rgb, vec3(6.0)), uProbeOn);`,
        );
    });
  // GT lamps and openings, placed by position on the skin. d is a distance in metres from each outline.
  const lampUniforms = { uTail: { value: 0.7 }, uReverse: { value: 0 } };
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
    // Black lower body, and an amber coachline along the shoulder
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.012), CUT(op.y - 0.262) * step(-2.0, op.z));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.24, 0.012), CUT(abs(op.y - 0.600 - op.z * 0.022) - 0.006) * step(0.86, ax) * step(-1.9, op.z) * step(op.z, 2.05));`;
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
    ${isGt ? gtDetail : wedgeDetail}`,
  );
  const pillarPaint = trackMat(bodyPaint.clone());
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
    const hide: [number, number, number] = isGt ? [0.2, 0.11, 0.055] : [0.03, 0.03, 0.032];
    const top = isGt ? 0.03 : -0.045;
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
    for (const side of [-1, 1]) {
      paintParts.push({ geo: endplateGeo, matrix: makeTransform(side * 1.052, 0, 0) });
    }
    endplateGeo.dispose();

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

    // --- 8. Diffuser, Fins, Quad Titanium Exhausts & Single Merged Afterburner Flames ---
    const diffuserBaseGeo = new THREE.BoxGeometry(1.90, 0.20, 0.34);
    carbonParts.push({ geo: diffuserBaseGeo, matrix: makeTransform(0, 0.22, 2.13) });
    diffuserBaseGeo.dispose();

    const finGeo = new THREE.BoxGeometry(0.032, 0.22, 0.36);
    for (const fx of [-0.84, -0.68, -0.25, 0.25, 0.68, 0.84]) {
      paintParts.push({ geo: finGeo, matrix: makeTransform(fx, 0.21, 2.16, 0, Math.sign(fx) * 0.08) });
    }
    finGeo.dispose();

  }

  // Rear license plate 
  const plateTex = trackTex(createLicensePlateTexture(isGt ? 'AXL 6 GT' : 'AXL 88 R'));
  const plateMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: plateTex,
      roughness: 0.35,
    })
  );
  const plateMesh = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(0.58, 0.145)), plateMat);
  plateMesh.position.set(0, isGt ? 0.53 : 0.395, isGt ? 2.256 : 2.296);
  bodyPivot.add(plateMesh);

  const outerPipeGeo = new THREE.CylinderGeometry(0.064, 0.064, 0.24, 16, 1, true);
  outerPipeGeo.rotateX(Math.PI / 2);
  const lipRingGeo = new THREE.TorusGeometry(0.058, 0.011, 10, 18);
  const boreGeo = new THREE.CircleGeometry(0.052, 16);
  const pipeY = isGt ? 0.335 : 0.245;
  const pipeZ = isGt ? 2.17 : 2.24;
  for (const ex of isGt ? [-0.11, 0.11] : [-0.55, -0.39, 0.39, 0.55]) {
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
  if (isGt) {
    for (let s = 0; s < 5; s++) {
      const a = (s / 5) * Math.PI * 2;
      for (const d of [-1, 1]) rimParts.push({ geo: spoke(a + d * 0.1, a + d * 0.21, 0.04, 0.036, 0.16) });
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
    new THREE.MeshStandardMaterial({ color: isGt ? 0x9b9ea2 : 0xb9bcc0, metalness: 0.9, roughness: 0.28 })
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
  const caliperMat = trackMat(new THREE.MeshStandardMaterial({ color: isGt ? 0xe0a81c : 0xd9381e, metalness: 0.45, roughness: 0.38 }));

  const tyresMesh = new THREE.InstancedMesh(unitTyreGeo, tyreMat, 4);
  const rimsMesh = new THREE.InstancedMesh(unitRimGeo, rimMat, 4);
  const rotorsMesh = new THREE.InstancedMesh(unitRotorGeo, rotorMat, 4);
  const calipersMesh = new THREE.InstancedMesh(unitCaliperGeo, caliperMat, 4);
  tyresMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  rimsMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  rotorsMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  calipersMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  group.add(tyresMesh, rimsMesh, rotorsMesh, calipersMesh);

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
    });
  }
  let nextSlot = 0;
  const smokeDue = [0, 0, 0, 0];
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
  }

  function update(state: CarState, dt: number): void {
    const safeDt = Math.max(0, Math.min(dt, 0.05));

    group.position.set(state.x, state.y, state.z);
    group.rotation.set(0, state.yaw, 0);
    bodyPivot.rotation.set(state.pitch, 0, state.roll, 'YXZ');
    bodyPivot.position.y = state.heave;

    // Update 4 instanced wheels (steer + spin + heat-glowing rotors)
    brakeHeat += ((state.braking && state.speedAbs > 8 ? 1 : 0) - brakeHeat) * (1 - Math.exp(-5.0 * safeDt));
    rotorMat.emissiveIntensity = brakeHeat * 2.25;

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

    // Emit rear tyre spray & drift sparks
    const fx = -Math.sin(state.yaw);
    const fz = -Math.cos(state.yaw);
    const rx = Math.cos(state.yaw);
    const rz = -Math.sin(state.yaw);

    // Tyre smoke from whichever wheels are past their grip on tarmac
    for (let i = 0; i < 4; i++) {
      const over = state.surface === GRASS ? 0 : Math.min(1, (state.wheelSlip[i] - 1.35) / 1.4);
      if (over <= 0) continue;
      smokeDue[i] += safeDt * 42 * over;
      while (smokeDue[i] >= 1) {
        smokeDue[i] -= 1;
        const w = wheelSpecs[i];
        const side = w.x + (Math.random() - 0.5) * 0.24;
        spawnParticle(
          state.x - fx * (w.z + 0.2) + rx * side,
          0.12 + Math.random() * 0.1,
          state.z - fz * (w.z + 0.2) + rz * side,
          state.vx * 0.18 + (Math.random() - 0.5) * 1.6,
          0.55 + Math.random() * 1.15,
          state.vz * 0.18 + (Math.random() - 0.5) * 1.6,
          0.8 + Math.random() * 0.6,
          0.45 + Math.random() * 0.4,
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
      p.vy *= Math.exp(-3.0 * safeDt);

      tmpWorldPos.set(p.wx - state.x, p.wy - state.y, p.wz - state.z);
      tmpLocalPos.copy(tmpWorldPos).applyQuaternion(invCarQuat);

      tmpQuat.identity();
      const s = p.size * (1.2 + age * 2.6);
      tmpScale.set(s, s * 0.65, 1);
      // Smoke that fades out before it reaches the chase camera (no floating blobs).
      const mist = fade * Math.max(0, Math.min(1, (5.2 - tmpLocalPos.z) / 2.4)) * 0.2;
      tmpColor.setRGB(0.95 * mist, 0.9 * mist, 0.84 * mist);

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

  for (const mat of disposables.materials) {
    if (mat instanceof THREE.MeshStandardMaterial) patchDaylight(mat);
  }
  for (const part of [bodyPivot, tyresMesh, rimsMesh]) castsShadow(part, LAYER_NEAR_CASTER);

  function renderReflections(scene: THREE.Scene): void {
    probe.position.copy(group.position);
    probe.position.y += 0.9;
    probe.updateMatrixWorld(true);
    group.visible = false;
    const prev = renderer.getRenderTarget();
    probeRT.texture.generateMipmaps = probeFace === 5;
    renderer.setRenderTarget(probeRT, probeFace);
    renderer.clear();
    renderer.render(scene, probe.children[probeFace] as THREE.PerspectiveCamera);
    renderer.setRenderTarget(prev);
    group.visible = true;
    probeFace = (probeFace + 1) % 6;
    if (++probeFaces >= 6) probeUniforms.uProbeOn.value = 1;
  }

  function dispose(): void {
    probeRT.dispose();
    for (const g of disposables.geometries) g.dispose();
    for (const m of disposables.materials) m.dispose();
    for (const t of disposables.textures) t.dispose();
  }

  return { group, renderReflections, update, dispose };
}
