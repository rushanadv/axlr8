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
  /** Flags belong to a timed lap. */
  setFlags: (on: boolean) => void;
  checkCross: (prevX: number, prevZ: number, x: number, z: number) => CheckpointCrossEvent | null;
  getNextIndex: () => number;
  getPassedCount: () => number;
  getSplits: () => number[];
  reset: () => void;
  update: (time: number) => void;
  dispose: () => void;
}

const FLAG_NEXT = new THREE.Color(0xf09a18);
const FLAG_IDLE = new THREE.Color(0xe6e2d8);
const POLE_HEIGHT = 4.9;

/** Vertical wordmark printed on the cloth. White is print, black is bare cloth. */
function clothPrint(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, 128, 512);
  ctx.translate(62, 250);
  ctx.rotate(-Math.PI / 2);
  ctx.fillStyle = '#fff';
  ctx.font = '700 88px Oxanium, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('axlr8', 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 4;
  return tex;
}

function gantryPrint(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 2048;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#15181b';
  ctx.fillRect(0, 0, 2048, 128);
  for (let c = 0; c < 12; c++) {
    for (let r = 0; r < 4; r++) {
      if ((c + r) % 2) continue;
      ctx.fillStyle = '#eceae4';
      ctx.fillRect(c * 32, r * 32, 32, 32);
      ctx.fillRect(2048 - (c + 1) * 32, r * 32, 32, 32);
    }
  }
  ctx.fillStyle = '#eceae4';
  ctx.font = '700 92px Oxanium, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('axlr8', 1024, 68);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Feather flag: a tall sail held by a pole that bends over at the tip. */
function flagCloth(): THREE.BufferGeometry {
  const rows = 14;
  const cols = 5;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= rows; i++) {
    const t = i / rows;
    const y = 1.0 + t * (POLE_HEIGHT - 1.0);
    const width = 0.86 * Math.min(1, 0.55 + t * 2.2) * Math.sqrt(Math.max(0, 1 - Math.pow(Math.max(0, (t - 0.7) / 0.3), 2.2)));
    for (let j = 0; j <= cols; j++) {
      pos.push(0.04 + (j / cols) * width, y, 0);
      uv.push(((j / cols) * width) / 0.86, t);
    }
  }
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < cols; j++) {
      const a = i * (cols + 1) + j;
      idx.push(a, a + 1, a + cols + 2, a, a + cols + 2, a + cols + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Aluminium box truss: four chords with diagonal bracing, running along +x from 0 to length. */
function truss(length: number, size: number): THREE.Matrix4[] {
  const bars: THREE.Matrix4[] = [];
  const up = new THREE.Vector3(0, 1, 0);
  const bar = (a: THREE.Vector3, b: THREE.Vector3, r: number) => {
    const d = b.clone().sub(a);
    const len = d.length();
    const q = new THREE.Quaternion().setFromUnitVectors(up, d.divideScalar(len));
    bars.push(new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, new THREE.Vector3(r, len, r)));
  };
  const h = size / 2;
  const corners: Array<[number, number]> = [[-h, -h], [h, -h], [h, h], [-h, h]];
  for (const [y, z] of corners) bar(new THREE.Vector3(0, y, z), new THREE.Vector3(length, y, z), 0.045);
  const bays = Math.max(1, Math.round(length / size));
  for (let i = 0; i < bays; i++) {
    const x0 = (i / bays) * length;
    const x1 = ((i + 1) / bays) * length;
    corners.forEach(([y, z], k) => {
      const [y2, z2] = corners[(k + 1) % 4];
      const flip = (i + k) % 2 === 0;
      bar(new THREE.Vector3(flip ? x0 : x1, y, z), new THREE.Vector3(flip ? x1 : x0, y2, z2), 0.022);
    });
  }
  return bars;
}

/**
 * Checkpoints are marked by a pair of cloth flags at the roadside: amber for the next one, white for the
 * rest. Nothing hangs over the road except the start and finish gantry.
 */
export function buildCheckpoints(checkpoints: CheckpointDef[]): CheckpointSystem {
  const group = new THREE.Group();
  group.name = 'checkpoints';
  const disposables: Array<{ dispose: () => void }> = [];
  const own = <T extends { dispose: () => void }>(item: T): T => {
    disposables.push(item);
    return item;
  };

  const count = checkpoints.length;
  const finishIdx = Math.max(0, checkpoints.findIndex((c) => c.isFinish));
  let nextIdx = 0;
  let passedCount = 0;
  let splits: number[] = [];

  // --- Flags ---
  const uTime = { value: 0 };
  const uPrint = { value: own(clothPrint()) };
  const clothMat = own(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, side: THREE.DoubleSide }));
  patchDaylight(clothMat, (shader) => {
    Object.assign(shader.uniforms, { uTime, uPrint });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;\nvarying vec2 vCloth;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vCloth = uv;
        float gust = instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.21;
        transformed.z += uv.x * (0.13 * sin(uTime * 5.2 + gust - uv.x * 3.6 + uv.y * 2.4) + 0.05 * sin(uTime * 9.1 + gust + uv.y * 7.0));`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uPrint;\nvarying vec2 vCloth;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float ink = texture2D(uPrint, vec2(gl_FrontFacing ? vCloth.x : 0.97 - vCloth.x, vCloth.y)).r;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.02), ink);
        totalEmissiveRadiance += diffuseColor.rgb * 0.22; // daylight through thin cloth`,
      );
  });
  const poleMat = own(new THREE.MeshStandardMaterial({ color: 0x3b3f43, roughness: 0.45, metalness: 0.4 }));
  patchDaylight(poleMat);

  const flagIds = checkpoints.flatMap((c, i) => (c.isFinish ? [] : [i, i]));
  const cloth = own(new THREE.InstancedMesh(own(flagCloth()), clothMat, Math.max(1, flagIds.length)));
  const poleGeo = own(new THREE.CylinderGeometry(0.022, 0.034, POLE_HEIGHT, 8).translate(0, POLE_HEIGHT / 2, 0));
  const poles = own(new THREE.InstancedMesh(poleGeo, poleMat, Math.max(1, flagIds.length)));
  const footGeo = own(new THREE.CylinderGeometry(0.26, 0.3, 0.14, 16).translate(0, 0.07, 0));
  const feet = own(new THREE.InstancedMesh(footGeo, poleMat, Math.max(1, flagIds.length)));
  const m = new THREE.Matrix4();
  flagIds.forEach((id, k) => {
    const c = checkpoints[id];
    const side = k % 2 ? 1 : -1;
    const off = c.halfWidth + 1.15;
    // Cloth streams away from the road, facing oncoming cars
    const yaw = Math.atan2(-c.tx, -c.tz) + (side > 0 ? 0 : Math.PI);
    m.makeRotationY(yaw).setPosition(c.x - c.tz * side * off, (c.y ?? 0) + 0.03, c.z + c.tx * side * off);
    for (const mesh of [cloth, poles, feet]) mesh.setMatrixAt(k, m);
    cloth.setColorAt(k, FLAG_IDLE);
  });
  for (const mesh of [cloth, poles, feet]) {
    mesh.count = flagIds.length;
    mesh.computeBoundingSphere();
    castsShadow(mesh, LAYER_NEAR_CASTER);
    group.add(mesh);
  }

  // --- Start and finish gantry ---
  if (count > 0) {
    const f = checkpoints[finishIdx];
    const half = f.halfWidth + 1.25;
    const size = 0.5;
    const clear = 6.1;
    const bars: THREE.Matrix4[] = [];
    const place = (list: THREE.Matrix4[], at: THREE.Matrix4) => list.forEach((b) => bars.push(at.clone().multiply(b)));
    place(truss(half * 2 + size, size), new THREE.Matrix4().makeTranslation(-half - size / 2, clear + size / 2, 0));
    for (const side of [-1, 1]) {
      place(truss(clear, size), new THREE.Matrix4().makeRotationZ(Math.PI / 2).setPosition(side * half, 0, 0));
    }
    const gantry = new THREE.Group();
    const alloy = own(new THREE.MeshStandardMaterial({ color: 0xb4b8bc, roughness: 0.38, metalness: 0.75 }));
    patchDaylight(alloy);
    const tube = own(new THREE.InstancedMesh(own(new THREE.CylinderGeometry(1, 1, 1, 6)), alloy, bars.length));
    bars.forEach((b, i) => tube.setMatrixAt(i, b));
    tube.computeBoundingSphere();
    castsShadow(tube, LAYER_NEAR_CASTER);
    gantry.add(tube);

    const signMat = own(new THREE.MeshStandardMaterial({ map: own(gantryPrint()), roughness: 0.7 }));
    patchDaylight(signMat);
    const signGeo = own(new THREE.PlaneGeometry(half * 1.72, half * 1.72 * (128 / 2048)));
    for (const side of [-1, 1]) {
      const sign = new THREE.Mesh(signGeo, signMat);
      sign.position.set(0, clear + size / 2, side * (size / 2 + 0.05));
      if (side < 0) sign.rotation.y = Math.PI;
      castsShadow(sign, LAYER_NEAR_CASTER);
      gantry.add(sign);
    }
    const ballast = own(new THREE.BoxGeometry(1.1, 0.55, 1.5));
    for (const side of [-1, 1]) {
      const block = new THREE.Mesh(ballast, poleMat);
      block.position.set(side * (half + 0.2), 0.28, 0);
      castsShadow(block, LAYER_NEAR_CASTER);
      gantry.add(block);
    }
    gantry.position.set(f.x, (f.y ?? 0) + 0.03, f.z);
    gantry.rotation.y = Math.atan2(-f.tx, -f.tz);
    group.add(gantry);
  }

  function paintFlags(): void {
    flagIds.forEach((id, k) => cloth.setColorAt(k, id === nextIdx ? FLAG_NEXT : FLAG_IDLE));
    if (cloth.instanceColor) cloth.instanceColor.needsUpdate = true;
  }

  function reset(): void {
    passedCount = 0;
    splits = [];
    nextIdx = count > 1 ? (finishIdx + 1) % count : finishIdx;
    paintFlags();
  }

  function checkCross(prevX: number, prevZ: number, x: number, z: number): CheckpointCrossEvent | null {
    if (count === 0) return null;
    const def = checkpoints[nextIdx];
    const dPrev = (prevX - def.x) * def.tx + (prevZ - def.z) * def.tz;
    const dCurr = (x - def.x) * def.tx + (z - def.z) * def.tz;
    if (!(dPrev <= 0 && dCurr >= 0 && dCurr > dPrev)) return null;

    const t = -dPrev / (dCurr - dPrev);
    const hitX = prevX + (x - prevX) * t;
    const hitZ = prevZ + (z - prevZ) * t;
    const lateral = -(hitX - def.x) * def.tz + (hitZ - def.z) * def.tx;
    if (Math.abs(lateral) > def.halfWidth + 4.0) return null;

    const crossed = nextIdx;
    const isFinish = crossed === finishIdx && passedCount >= count - 1;
    passedCount++;
    splits.push(crossed);
    nextIdx = (crossed + 1) % count;
    paintFlags();
    return { index: def.index, isFinish, nextIndex: checkpoints[nextIdx].index, checkpoint: def };
  }

  reset();

  return {
    group,
    setFlags: (on) => {
      for (const mesh of [cloth, poles, feet]) mesh.visible = on;
    },
    checkCross,
    getNextIndex: () => (count > 0 ? checkpoints[nextIdx].index : 0),
    getPassedCount: () => passedCount,
    getSplits: () => splits.slice(),
    reset,
    update: (time) => {
      uTime.value = time;
    },
    dispose: () => {
      disposables.forEach((d) => d.dispose());
      group.clear();
    },
  };
}
