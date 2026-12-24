import * as THREE from 'three';
import { LAYER_NEAR_CASTER, castsShadow, patchDaylight } from '../world/atmosphere';
import type { CheckpointDef } from '../types';

export interface CheckpointCrossEvent {
  index: number;
  isFinish: boolean;
  nextIndex: number;
  checkpoint: CheckpointDef;
}

export interface CheckpointSystem {
  group: THREE.Group;
  checkCross: (prevX: number, prevZ: number, x: number, z: number) => CheckpointCrossEvent | null;
  getNextIndex: () => number;
  getPassedCount: () => number;
  getSplits: () => number[];
  reset: () => void;
  update: (time: number) => void;
  dispose: () => void;
}

interface GateState {
  def: CheckpointDef;
  isFinish: boolean;
  state: 'next' | 'upcoming' | 'passed';
  passed: boolean;
  /** Right vector in XZ plane (+X local when rotated by yaw). */
  rx: number;
  rz: number;
  stripIndices: number[];
}

const COLOR_AMBER = new THREE.Color('#ff7a1a');
const COLOR_UPCOMING = new THREE.Color('#e9e5dc');
const COLOR_PASSED = new THREE.Color('#8a8f92');
const COLOR_WHITE_HDR = new THREE.Color('#eefaff');

function createCheckeredTexture(): THREE.CanvasTexture {
  const width = 512;
  const height = 64;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const cols = 16;
    const rows = 2;
    const cw = width / cols;
    const ch = height / rows;
    ctx.fillStyle = '#070912';
    ctx.fillRect(0, 0, width, height);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if ((r + c) % 2 === 0) {
          ctx.fillStyle = '#f2faff';
          ctx.fillRect(c * cw + 1, r * ch + 1, cw - 2, ch - 2);
        }
      }
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, 4);
    ctx.fillRect(0, height - 4, width, 4);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
  return tex;
}

/** Single vertical atlas texture holding labels for all gates (1 draw call total). */
function createBannerAtlas(checkpoints: CheckpointDef[]): THREE.CanvasTexture {
  const width = 256;
  const rowH = 48;
  const count = Math.max(1, checkpoints.length);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = rowH * count;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 24px "Oxanium", ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < checkpoints.length; i++) {
      const def = checkpoints[i];
      const isFinish = def.isFinish || def.index === 0;
      const label = isFinish ? 'FINISH // 00' : `CP ${String(def.index).padStart(2, '0')}`;
      ctx.fillText(label, width * 0.5, i * rowH + rowH * 0.5 + 1);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = true;
  tex.anisotropy = 2;
  return tex;
}

/** Merges transformed non-indexed copies of BufferGeometries sharing one material. */
function mergeBoxGeometries(entries: Array<{ geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }>): THREE.BufferGeometry {
  let totalVerts = 0;
  const prepared: THREE.BufferGeometry[] = [];
  for (const e of entries) {
    const g = e.geo.index ? e.geo.toNonIndexed() : e.geo.clone();
    g.applyMatrix4(e.matrix);
    totalVerts += g.attributes.position.count;
    prepared.push(g);
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  let offset = 0;
  for (const g of prepared) {
    const pos = g.attributes.position.array as Float32Array;
    const norm = g.attributes.normal.array as Float32Array;
    positions.set(pos, offset);
    normals.set(norm, offset);
    offset += pos.length;
    g.dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  out.computeBoundingSphere();
  return out;
}

/** Instanced light curtain shader: 1 single draw call for all 11 checkpoint gates. */
function createInstancedCurtainMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      attribute vec3 aParams; // x = opacity, y = active, z = isFinish
      varying vec2 vUv;
      varying vec3 vColor;
      varying vec3 vParams;

      void main() {
        vUv = uv;
        vColor = aColor;
        vParams = aParams;
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vColor;
      varying vec3 vParams;

      void main() {
        float uOpacity = vParams.x;
        float uActive = vParams.y;
        float uIsFinish = vParams.z;

        float topFade = smoothstep(0.0, 0.92, vUv.y);
        float bottomEdge = smoothstep(0.0, 0.08, vUv.y) * 0.25 + 0.75;
        float sideFade = smoothstep(0.0, 0.09, vUv.x) * smoothstep(1.0, 0.91, vUv.x);
        float scan = 0.78 + 0.22 * sin(vUv.y * 56.0 - uTime * 3.5);

        float cx = abs(vUv.x - 0.5) * 2.0;
        float chevPhase = fract((vUv.y * 2.8 + cx * 1.15) - uTime * 1.25);
        float chev = smoothstep(0.62, 0.78, chevPhase) * smoothstep(0.98, 0.84, chevPhase);
        float chevBand = smoothstep(0.08, 0.22, 1.0 - cx);

        float checker = 0.0;
        if (uIsFinish > 0.5) {
          float gx = floor(vUv.x * 16.0);
          float gy = floor(vUv.y * 4.0);
          checker = mod(gx + gy, 2.0) * smoothstep(0.55, 0.98, vUv.y) * 0.45;
        }

        float topBar = smoothstep(0.88, 1.0, vUv.y) * 0.85;
        float energy = (topFade * 0.42 * scan + topBar + checker + chev * chevBand * uActive * 0.85) * sideFade * bottomEdge;
        vec3 col = vColor * (1.0 + uActive * 0.95);
        gl_FragColor = vec4(col * energy, energy * uOpacity);
      }
    `,
  });
}

/** Instanced banner shader: 1 draw call sampling per-gate row from banner atlas texture. */
function createInstancedBannerMaterial(atlas: THREE.CanvasTexture, count: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
    uniforms: {
      uMap: { value: atlas },
      uCount: { value: Math.max(1, count) },
    },
    vertexShader: /* glsl */ `
      uniform float uCount;
      attribute vec4 aColorOpacity;
      attribute float aRowIndex;
      varying vec2 vUv;
      varying vec4 vColorOpacity;

      void main() {
        float inv = 1.0 / uCount;
        // Row 0 is top of canvas (v in [1 - inv, 1])
        float vMin = 1.0 - (aRowIndex + 1.0) * inv;
        vUv = vec2(uv.x, vMin + uv.y * inv);
        vColorOpacity = aColorOpacity;
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      varying vec2 vUv;
      varying vec4 vColorOpacity;

      void main() {
        vec4 tex = texture2D(uMap, vUv);
        float alpha = tex.a * vColorOpacity.a;
        if (alpha < 0.02) discard;
        gl_FragColor = vec4(tex.rgb * vColorOpacity.rgb, alpha);
      }
    `,
  });
}

/** Unclamped HDR per-instance color basic material for strips/rails/holo bars (1 draw call). */
function createInstancedHdrMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    toneMapped: false,
    vertexShader: /* glsl */ `
      attribute vec3 aColor;
      varying vec3 vColor;
      void main() {
        vColor = aColor;
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      void main() {
        gl_FragColor = vec4(vColor, 1.0);
      }
    `,
  });
}

/**
 * Builds checkpoint arch gates using batched/instanced rendering.
 * Total draw calls across all 11 gates: ~6 (down from ~145!).
 */
export function buildCheckpoints(checkpoints: CheckpointDef[]): CheckpointSystem {
  const group = new THREE.Group();
  group.name = 'checkpoint-gates';

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];

  const count = checkpoints.length;
  const gateHeight = 8.4;

  const carbonMat = new THREE.MeshStandardMaterial({
    color: '#23262a',
    roughness: 0.5,
    metalness: 0.4,
  });
  const pillarTrimMat = new THREE.MeshStandardMaterial({
    color: '#d8d5cd',
    roughness: 0.45,
    metalness: 0.1,
  });
  patchDaylight(carbonMat);
  patchDaylight(pillarTrimMat);
  materials.push(carbonMat, pillarTrimMat);

  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  geometries.push(unitBox);

  const carbonParts: Array<{ geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
  const trimParts: Array<{ geo: THREE.BufferGeometry; matrix: THREE.Matrix4 }> = [];
  const stripMatrices: THREE.Matrix4[] = [];

  const gates: GateState[] = [];
  const finishIndices: number[] = [];

  const gateMat = new THREE.Matrix4();
  const localMat = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  const euler = new THREE.Euler();

  const makeLocal = (x: number, y: number, z: number, rz: number, sx: number, sy: number, sz: number) => {
    pos.set(x, y, z);
    euler.set(0, 0, rz);
    quat.setFromEuler(euler);
    scl.set(sx, sy, sz);
    localMat.compose(pos, quat, scl);
    return new THREE.Matrix4().multiplyMatrices(gateMat, localMat);
  };

  for (let i = 0; i < count; i++) {
    const def = checkpoints[i];
    const isFinish = def.isFinish || def.index === 0;
    const span = def.halfWidth * 2 + 2.0;
    const halfSpan = span * 0.5;
    const topSpan = span - 0.7;

    gateMat.compose(
      new THREE.Vector3(def.x, 0, def.z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0, def.yaw, 0)),
      new THREE.Vector3(1, 1, 1),
    );

    const stripIndices: number[] = [];

    // Left & right angled slim carbon pillars, feet, wings, and emissive inner edge strips
    for (const side of [-1, 1] as const) {
      trimParts.push({
        geo: unitBox,
        matrix: makeLocal(side * (halfSpan + 0.12), 0.225, 0, 0, 0.95, 0.45, 1.35),
      });
      carbonParts.push({
        geo: unitBox,
        matrix: makeLocal(side * halfSpan, gateHeight * 0.5, 0, side * 0.085, 0.42, gateHeight, 0.62),
      });
      trimParts.push({
        geo: unitBox,
        matrix: makeLocal(side * (halfSpan + 0.36), 2.1, 0, side * 0.12, 0.28, 3.2, 0.95),
      });

      stripIndices.push(stripMatrices.length);
      stripMatrices.push(
        makeLocal(side * (halfSpan - 0.18), gateHeight * 0.5, 0, side * 0.085, 0.11, gateHeight - 0.5, 0.14),
      );
    }

    // Overhead slim carbon crossbeam
    carbonParts.push({
      geo: unitBox,
      matrix: makeLocal(0, gateHeight, 0, 0, topSpan + 1.1, isFinish ? 0.82 : 0.44, isFinish ? 0.96 : 0.62),
    });

    // Underside light rail across overhead span
    stripIndices.push(stripMatrices.length);
    stripMatrices.push(
      makeLocal(0, gateHeight - (isFinish ? 0.46 : 0.26), 0, 0, topSpan + 0.1, isFinish ? 0.16 : 0.14, isFinish ? 0.36 : 0.22),
    );

    // Floating thin holo banner bar beneath crossbeam
    stripIndices.push(stripMatrices.length);
    stripMatrices.push(
      makeLocal(0, gateHeight - 1.38, 0, 0, Math.min(7.5, topSpan * 0.45), 0.1, 0.12),
    );

    if (isFinish) finishIndices.push(i);

    gates.push({
      def,
      isFinish,
      state: 'upcoming',
      passed: false,
      rx: -def.tz,
      rz: def.tx,
      stripIndices,
    });
  }

  // Draw call 1 & 2: Static merged carbon beams/pillars + trim feet/wings
  const carbonGeo = mergeBoxGeometries(carbonParts);
  const trimGeo = mergeBoxGeometries(trimParts);
  geometries.push(carbonGeo, trimGeo);
  const carbonMesh = new THREE.Mesh(carbonGeo, carbonMat);
  carbonMesh.name = 'checkpoints-carbon';
  const trimMesh = new THREE.Mesh(trimGeo, pillarTrimMat);
  trimMesh.name = 'checkpoints-trim';
  castsShadow(carbonMesh, LAYER_NEAR_CASTER);
  castsShadow(trimMesh, LAYER_NEAR_CASTER);
  group.add(carbonMesh, trimMesh);

  // Draw call 3: Instanced HDR emissive strips across all gates
  const stripColors = new Float32Array(stripMatrices.length * 3);
  const stripColorAttr = new THREE.InstancedBufferAttribute(stripColors, 3);
  stripColorAttr.setUsage(THREE.DynamicDrawUsage);
  const stripGeo = unitBox.clone();
  stripGeo.setAttribute('aColor', stripColorAttr);
  geometries.push(stripGeo);
  const stripMat = createInstancedHdrMaterial();
  materials.push(stripMat);
  const stripMesh = new THREE.InstancedMesh(stripGeo, stripMat, Math.max(1, stripMatrices.length));
  stripMesh.name = 'checkpoints-strips';
  stripMesh.frustumCulled = false;
  for (let i = 0; i < stripMatrices.length; i++) {
    stripMesh.setMatrixAt(i, stripMatrices[i]);
  }
  stripMesh.instanceMatrix.needsUpdate = true;
  group.add(stripMesh);

  // Draw call 4: Checkered Start/Finish HDR arch strip (front + back merged into 1 geo)
  let finishMat: THREE.MeshBasicMaterial | null = null;
  if (finishIndices.length > 0) {
    const checkeredTex = createCheckeredTexture();
    textures.push(checkeredTex);
    finishMat = new THREE.MeshBasicMaterial({
      map: checkeredTex,
      color: new THREE.Color('#e8e4da'),
      toneMapped: false,
    });
    materials.push(finishMat);

    const planeGeo = new THREE.PlaneGeometry(1, 1);
    const finishParts: THREE.BufferGeometry[] = [];
    for (const fi of finishIndices) {
      const def = checkpoints[fi];
      const topSpan = def.halfWidth * 2 + 1.3;
      const gMat = new THREE.Matrix4().compose(
        new THREE.Vector3(def.x, 0, def.z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0, def.yaw, 0)),
        new THREE.Vector3(1, 1, 1),
      );
      for (const face of [1, -1] as const) {
        const pg = planeGeo.toNonIndexed();
        const lm = new THREE.Matrix4().compose(
          new THREE.Vector3(0, gateHeight, face * 0.5),
          new THREE.Quaternion().setFromEuler(new THREE.Euler(0, face === 1 ? 0 : Math.PI, 0)),
          new THREE.Vector3(topSpan + 0.55, 0.78, 1),
        );
        pg.applyMatrix4(new THREE.Matrix4().multiplyMatrices(gMat, lm));
        finishParts.push(pg);
      }
    }
    planeGeo.dispose();

    const totalV = finishParts.reduce((s, g) => s + g.attributes.position.count, 0);
    const posArr = new Float32Array(totalV * 3);
    const uvArr = new Float32Array(totalV * 2);
    let po = 0;
    let uo = 0;
    for (const pg of finishParts) {
      posArr.set(pg.attributes.position.array as Float32Array, po);
      uvArr.set(pg.attributes.uv.array as Float32Array, uo);
      po += pg.attributes.position.array.length;
      uo += pg.attributes.uv.array.length;
      pg.dispose();
    }
    const finishGeo = new THREE.BufferGeometry();
    finishGeo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    finishGeo.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
    finishGeo.computeBoundingSphere();
    geometries.push(finishGeo);
    const finishMesh = new THREE.Mesh(finishGeo, finishMat);
    finishMesh.name = 'checkpoints-finish-checker';
    group.add(finishMesh);
  }

  // Draw call 5: Instanced light curtains across all gates
  const curtainColors = new Float32Array(Math.max(1, count) * 3);
  const curtainParams = new Float32Array(Math.max(1, count) * 3);
  const curtainColorAttr = new THREE.InstancedBufferAttribute(curtainColors, 3);
  const curtainParamAttr = new THREE.InstancedBufferAttribute(curtainParams, 3);
  curtainColorAttr.setUsage(THREE.DynamicDrawUsage);
  curtainParamAttr.setUsage(THREE.DynamicDrawUsage);
  const curtainGeo = new THREE.PlaneGeometry(1, 1);
  curtainGeo.setAttribute('aColor', curtainColorAttr);
  curtainGeo.setAttribute('aParams', curtainParamAttr);
  geometries.push(curtainGeo);
  const curtainMat = createInstancedCurtainMaterial();
  materials.push(curtainMat);
  const curtainMesh = new THREE.InstancedMesh(curtainGeo, curtainMat, Math.max(1, count));
  curtainMesh.name = 'checkpoints-curtains';
  curtainMesh.frustumCulled = false;

  // Draw call 6: Instanced banner label atlas across all gates
  const bannerAtlas = createBannerAtlas(checkpoints);
  textures.push(bannerAtlas);
  const bannerColorOp = new Float32Array(Math.max(1, count) * 4);
  const bannerRowArr = new Float32Array(Math.max(1, count));
  const bannerColorAttr = new THREE.InstancedBufferAttribute(bannerColorOp, 4);
  bannerColorAttr.setUsage(THREE.DynamicDrawUsage);
  const bannerGeo = new THREE.PlaneGeometry(4.6, 0.72);
  bannerGeo.setAttribute('aColorOpacity', bannerColorAttr);
  bannerGeo.setAttribute('aRowIndex', new THREE.InstancedBufferAttribute(bannerRowArr, 1));
  geometries.push(bannerGeo);
  const bannerMat = createInstancedBannerMaterial(bannerAtlas, count);
  materials.push(bannerMat);
  const bannerMesh = new THREE.InstancedMesh(bannerGeo, bannerMat, Math.max(1, count));
  bannerMesh.name = 'checkpoints-banners';
  bannerMesh.frustumCulled = false;

  for (let i = 0; i < count; i++) {
    const def = checkpoints[i];
    const isFinish = def.isFinish || def.index === 0;
    const topSpan = def.halfWidth * 2 + 1.3;
    const gMat = new THREE.Matrix4().compose(
      new THREE.Vector3(def.x, 0, def.z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0, def.yaw, 0)),
      new THREE.Vector3(1, 1, 1),
    );

    const cm = new THREE.Matrix4().compose(
      new THREE.Vector3(0, (gateHeight - 0.35) * 0.5, 0),
      new THREE.Quaternion(),
      new THREE.Vector3(topSpan - 0.1, gateHeight - 0.35, 1),
    );
    curtainMesh.setMatrixAt(i, new THREE.Matrix4().multiplyMatrices(gMat, cm));

    const bm = new THREE.Matrix4().compose(
      new THREE.Vector3(0, gateHeight + (isFinish ? 0.92 : 0.68), 0.02),
      new THREE.Quaternion(),
      new THREE.Vector3(1, 1, 1),
    );
    bannerMesh.setMatrixAt(i, new THREE.Matrix4().multiplyMatrices(gMat, bm));
    bannerRowArr[i] = i;
  }
  curtainMesh.instanceMatrix.needsUpdate = true;
  bannerMesh.instanceMatrix.needsUpdate = true;
  group.add(curtainMesh, bannerMesh);

  const finishIdx = Math.max(0, gates.findIndex((g) => g.isFinish));
  let nextIdx = count > 1 ? (finishIdx + 1) % count : finishIdx;
  let passedCount = 0;
  let splits: number[] = [];

  const tmpCol = new THREE.Color();

  function syncVisualStates(): void {
    for (let i = 0; i < gates.length; i++) {
      const g = gates[i];
      if (i === nextIdx) g.state = 'next';
      else if (g.passed) g.state = 'passed';
      else g.state = 'upcoming';
    }
  }

  function applyColors(pulse = 1.0): void {
    for (let i = 0; i < gates.length; i++) {
      const g = gates[i];
      const o3 = i * 3;
      const o4 = i * 4;

      if (g.state === 'next') {
        tmpCol.copy(COLOR_AMBER).multiplyScalar(1.85 * pulse);
        for (let k = 0; k < g.stripIndices.length; k++) {
          const si = g.stripIndices[k] * 3;
          const boost = k === g.stripIndices.length - 2 ? 1.0 : 0.9;
          stripColors[si] = tmpCol.r * boost;
          stripColors[si + 1] = tmpCol.g * boost;
          stripColors[si + 2] = tmpCol.b * boost;
        }
        curtainColors[o3] = COLOR_AMBER.r;
        curtainColors[o3 + 1] = COLOR_AMBER.g;
        curtainColors[o3 + 2] = COLOR_AMBER.b;
        curtainParams[o3] = 0.24 + 0.08 * (pulse - 0.88) / 0.24;
        curtainParams[o3 + 1] = 1;
        curtainParams[o3 + 2] = g.isFinish ? 1 : 0;

        bannerColorOp[o4] = COLOR_AMBER.r * 1.65;
        bannerColorOp[o4 + 1] = COLOR_AMBER.g * 1.65;
        bannerColorOp[o4 + 2] = COLOR_AMBER.b * 1.65;
        bannerColorOp[o4 + 3] = 1;

        if (g.isFinish && finishMat) {
          finishMat.color.copy(COLOR_AMBER).lerp(COLOR_WHITE_HDR, 0.45).multiplyScalar(1.85);
        }
      } else if (g.state === 'passed') {
        tmpCol.copy(COLOR_PASSED).multiplyScalar(0.46);
        for (const idx of g.stripIndices) {
          const si = idx * 3;
          stripColors[si] = tmpCol.r;
          stripColors[si + 1] = tmpCol.g;
          stripColors[si + 2] = tmpCol.b;
        }
        curtainColors[o3] = COLOR_PASSED.r;
        curtainColors[o3 + 1] = COLOR_PASSED.g;
        curtainColors[o3 + 2] = COLOR_PASSED.b;
        curtainParams[o3] = 0.03;
        curtainParams[o3 + 1] = 0;
        curtainParams[o3 + 2] = g.isFinish ? 1 : 0;

        bannerColorOp[o4] = COLOR_PASSED.r * 0.8;
        bannerColorOp[o4 + 1] = COLOR_PASSED.g * 0.8;
        bannerColorOp[o4 + 2] = COLOR_PASSED.b * 0.8;
        bannerColorOp[o4 + 3] = 0.3;

        if (g.isFinish && finishMat) {
          finishMat.color.set('#556b7d').multiplyScalar(0.7);
        }
      } else {
        const railMul = g.isFinish ? 1.25 : 0.65;
        for (const idx of g.stripIndices) {
          const si = idx * 3;
          stripColors[si] = COLOR_UPCOMING.r * railMul;
          stripColors[si + 1] = COLOR_UPCOMING.g * railMul;
          stripColors[si + 2] = COLOR_UPCOMING.b * railMul;
        }
        curtainColors[o3] = COLOR_UPCOMING.r;
        curtainColors[o3 + 1] = COLOR_UPCOMING.g;
        curtainColors[o3 + 2] = COLOR_UPCOMING.b;
        curtainParams[o3] = g.isFinish ? 0.14 : 0.09;
        curtainParams[o3 + 1] = 0;
        curtainParams[o3 + 2] = g.isFinish ? 1 : 0;

        bannerColorOp[o4] = COLOR_UPCOMING.r * 0.95;
        bannerColorOp[o4 + 1] = COLOR_UPCOMING.g * 0.95;
        bannerColorOp[o4 + 2] = COLOR_UPCOMING.b * 0.95;
        bannerColorOp[o4 + 3] = g.isFinish ? 0.9 : 0.55;

        if (g.isFinish && finishMat) {
          finishMat.color.copy(COLOR_WHITE_HDR).multiplyScalar(1.45);
        }
      }
    }

    stripColorAttr.needsUpdate = true;
    curtainColorAttr.needsUpdate = true;
    curtainParamAttr.needsUpdate = true;
    bannerColorAttr.needsUpdate = true;
  }

  function reset(): void {
    passedCount = 0;
    splits = [];
    nextIdx = count > 1 ? (finishIdx + 1) % count : finishIdx;
    for (const g of gates) g.passed = false;
    syncVisualStates();
    applyColors(1.0);
  }

  function checkCross(prevX: number, prevZ: number, x: number, z: number): CheckpointCrossEvent | null {
    if (count === 0) return null;
    const g = gates[nextIdx];
    const def = g.def;

    const dPrev = (prevX - def.x) * def.tx + (prevZ - def.z) * def.tz;
    const dCurr = (x - def.x) * def.tx + (z - def.z) * def.tz;

    if (dPrev <= 0 && dCurr >= 0 && dCurr > dPrev) {
      const t = (0 - dPrev) / (dCurr - dPrev);
      const hitX = prevX + (x - prevX) * t;
      const hitZ = prevZ + (z - prevZ) * t;
      const lateral = (hitX - def.x) * g.rx + (hitZ - def.z) * g.rz;

      if (Math.abs(lateral) <= def.halfWidth + 4.0) {
        const crossedIdx = nextIdx;
        const isFinish = crossedIdx === finishIdx && passedCount >= count - 1;

        g.passed = true;
        passedCount++;
        splits.push(crossedIdx);

        if (isFinish) {
          nextIdx = count > 1 ? (finishIdx + 1) % count : finishIdx;
        } else {
          nextIdx = (crossedIdx + 1) % count;
        }

        syncVisualStates();
        applyColors(1.0);

        return {
          index: def.index,
          isFinish,
          nextIndex: gates[nextIdx].def.index,
          checkpoint: def,
        };
      }
    }

    return null;
  }

  function update(time: number): void {
    curtainMat.uniforms.uTime.value = time;
    const pulse = 0.88 + 0.24 * Math.sin(time * 5.2);
    const g = gates[nextIdx];
    if (g) {
      tmpCol.copy(COLOR_AMBER).multiplyScalar(1.85 * pulse);
      for (const idx of g.stripIndices) {
        const si = idx * 3;
        stripColors[si] = tmpCol.r;
        stripColors[si + 1] = tmpCol.g;
        stripColors[si + 2] = tmpCol.b;
      }
      stripColorAttr.needsUpdate = true;
      curtainParams[nextIdx * 3] = 0.22 + 0.1 * Math.sin(time * 4.4);
      curtainParamAttr.needsUpdate = true;
    }
  }

  function dispose(): void {
    for (const geo of geometries) geo.dispose();
    for (const mat of materials) mat.dispose();
    for (const tex of textures) tex.dispose();
    group.clear();
  }

  reset();

  return {
    group,
    checkCross,
    getNextIndex: () => (count > 0 ? gates[nextIdx].def.index : 0),
    getPassedCount: () => passedCount,
    getSplits: () => splits.slice(),
    reset,
    update,
    dispose,
  };
}
