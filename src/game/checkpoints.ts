import * as THREE from 'three';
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

interface GateVisual {
  def: CheckpointDef;
  group: THREE.Group;
  beamMat: THREE.MeshBasicMaterial;
  pillarStripMat: THREE.MeshBasicMaterial;
  curtainMat: THREE.ShaderMaterial;
  bannerMat: THREE.MeshBasicMaterial;
  finishMat: THREE.MeshBasicMaterial | null;
  state: 'next' | 'upcoming' | 'passed';
  passed: boolean;
  /** Right vector in XZ plane (+X local when rotated by yaw). */
  rx: number;
  rz: number;
}

const COLOR_AMBER = new THREE.Color('#ffb020');
const COLOR_CYAN = new THREE.Color('#19e3ff');
const COLOR_PASSED = new THREE.Color('#284152');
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
    // Crisp cyan top & bottom framing hairlines
    ctx.fillStyle = '#19e3ff';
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

function createCurtainMaterial(isFinish: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    uniforms: {
      uColor: { value: COLOR_CYAN.clone() },
      uTime: { value: 0 },
      uOpacity: { value: 0.14 },
      uActive: { value: 0 },
      uIsFinish: { value: isFinish ? 1 : 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uTime;
      uniform float uOpacity;
      uniform float uActive;
      uniform float uIsFinish;
      varying vec2 vUv;

      void main() {
        // Soft vertical light curtain hanging from overhead beam
        float topFade = smoothstep(0.0, 0.92, vUv.y);
        float bottomEdge = smoothstep(0.0, 0.08, vUv.y) * 0.25 + 0.75;
        float sideFade = smoothstep(0.0, 0.09, vUv.x) * smoothstep(1.0, 0.91, vUv.x);

        // Subtle scanlines
        float scan = 0.78 + 0.22 * sin(vUv.y * 56.0 - uTime * 3.5);

        // Pulsing chevron ticks when this gate is the active next checkpoint
        float cx = abs(vUv.x - 0.5) * 2.0;
        float chevPhase = fract((vUv.y * 2.8 + cx * 1.15) - uTime * 1.25);
        float chev = smoothstep(0.62, 0.78, chevPhase) * smoothstep(0.98, 0.84, chevPhase);
        float chevBand = smoothstep(0.08, 0.22, 1.0 - cx);

        // Checkered faint whisper on start/finish gate
        float checker = 0.0;
        if (uIsFinish > 0.5) {
          float gx = floor(vUv.x * 16.0);
          float gy = floor(vUv.y * 4.0);
          checker = mod(gx + gy, 2.0) * smoothstep(0.55, 0.98, vUv.y) * 0.45;
        }

        // Top intensity bar right under overhead beam
        float topBar = smoothstep(0.88, 1.0, vUv.y) * 0.85;

        float energy = (topFade * 0.42 * scan + topBar + checker + chev * chevBand * uActive * 0.85) * sideFade * bottomEdge;
        vec3 col = uColor * (1.0 + uActive * 0.95);
        gl_FragColor = vec4(col * energy, energy * uOpacity);
      }
    `,
  });
}

function createGateLabelTexture(index: number, isFinish: boolean): THREE.CanvasTexture {
  const width = 256;
  const height = 40;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, width, height);
    // Razor thin angled ticks flanking label
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 22px "Oxanium", ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const label = isFinish ? 'FINISH // 00' : `CP ${String(index).padStart(2, '0')}`;
    ctx.fillText(label, width * 0.5, height * 0.5 + 1);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 2;
  return tex;
}

export function buildCheckpoints(checkpoints: CheckpointDef[]): CheckpointSystem {
  const group = new THREE.Group();
  group.name = 'checkpoint-gates';

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];

  const checkeredTex = createCheckeredTexture();
  textures.push(checkeredTex);

  const carbonMat = new THREE.MeshStandardMaterial({
    color: '#0e111a',
    roughness: 0.36,
    metalness: 0.72,
  });
  materials.push(carbonMat);

  const pillarTrimMat = new THREE.MeshStandardMaterial({
    color: '#182030',
    roughness: 0.25,
    metalness: 0.85,
  });
  materials.push(pillarTrimMat);

  const gates: GateVisual[] = [];
  const count = checkpoints.length;
  const gateHeight = 8.4;

  // Shared geometries for pillars (slightly angled inward for sleek silhouette)
  const baseFootGeo = new THREE.BoxGeometry(0.95, 0.45, 1.35);
  const pillarGeo = new THREE.BoxGeometry(0.42, gateHeight, 0.62);
  const pillarStripGeo = new THREE.BoxGeometry(0.11, gateHeight - 0.5, 0.14);
  const sideWingGeo = new THREE.BoxGeometry(0.28, 3.2, 0.95);
  geometries.push(baseFootGeo, pillarGeo, pillarStripGeo, sideWingGeo);

  for (let i = 0; i < count; i++) {
    const def = checkpoints[i];
    const isFinish = def.isFinish || def.index === 0;
    const span = def.halfWidth * 2 + 2.0;
    const halfSpan = span * 0.5;

    const gateGroup = new THREE.Group();
    gateGroup.name = isFinish ? 'gate-finish' : `gate-cp-${def.index}`;
    gateGroup.position.set(def.x, 0, def.z);
    gateGroup.rotation.y = def.yaw;

    const beamMat = new THREE.MeshBasicMaterial({
      color: COLOR_CYAN.clone(),
      toneMapped: false,
    });
    const pillarStripMat = new THREE.MeshBasicMaterial({
      color: COLOR_CYAN.clone(),
      toneMapped: false,
    });
    const curtainMat = createCurtainMaterial(isFinish);

    const labelTex = createGateLabelTexture(def.index, isFinish);
    textures.push(labelTex);
    const bannerMat = new THREE.MeshBasicMaterial({
      map: labelTex,
      color: COLOR_CYAN.clone(),
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
      toneMapped: false,
    });

    materials.push(beamMat, pillarStripMat, curtainMat, bannerMat);

    // Left & right angled slim carbon pillars
    for (const side of [-1, 1] as const) {
      const foot = new THREE.Mesh(baseFootGeo, pillarTrimMat);
      foot.position.set(side * (halfSpan + 0.12), 0.225, 0);
      gateGroup.add(foot);

      const pillar = new THREE.Mesh(pillarGeo, carbonMat);
      pillar.position.set(side * halfSpan, gateHeight * 0.5, 0);
      pillar.rotation.z = side * 0.085;
      gateGroup.add(pillar);

      // Inner emissive edge strip on both front & rear faces of pillar
      const innerStrip = new THREE.Mesh(pillarStripGeo, pillarStripMat);
      innerStrip.position.set(side * (halfSpan - 0.18), gateHeight * 0.5, 0);
      innerStrip.rotation.z = side * 0.085;
      gateGroup.add(innerStrip);

      // Outer aero collar wing
      const wing = new THREE.Mesh(sideWingGeo, pillarTrimMat);
      wing.position.set(side * (halfSpan + 0.36), 2.1, 0);
      wing.rotation.z = side * 0.12;
      gateGroup.add(wing);
    }

    const topSpan = span - 0.7;

    // Overhead slim carbon crossbeam
    const beamGeo = new THREE.BoxGeometry(topSpan + 1.1, isFinish ? 0.82 : 0.44, isFinish ? 0.96 : 0.62);
    geometries.push(beamGeo);
    const beam = new THREE.Mesh(beamGeo, carbonMat);
    beam.position.set(0, gateHeight, 0);
    gateGroup.add(beam);

    // Underside glowing neon rail across full overhead span
    const railGeo = new THREE.BoxGeometry(topSpan + 0.1, isFinish ? 0.16 : 0.14, isFinish ? 0.36 : 0.22);
    geometries.push(railGeo);
    const rail = new THREE.Mesh(railGeo, beamMat);
    rail.position.set(0, gateHeight - (isFinish ? 0.46 : 0.26), 0);
    gateGroup.add(rail);

    // Bold checkered HDR light strip on Start/Finish gate (both faces)
    let finishMat: THREE.MeshBasicMaterial | null = null;
    if (isFinish) {
      finishMat = new THREE.MeshBasicMaterial({
        map: checkeredTex,
        color: new THREE.Color('#d8f7ff'),
        toneMapped: false,
      });
      materials.push(finishMat);
      const checkerGeo = new THREE.PlaneGeometry(topSpan + 0.55, 0.78);
      geometries.push(checkerGeo);
      const frontStrip = new THREE.Mesh(checkerGeo, finishMat);
      frontStrip.position.set(0, gateHeight, 0.5);
      gateGroup.add(frontStrip);
      const backStrip = new THREE.Mesh(checkerGeo, finishMat);
      backStrip.position.set(0, gateHeight, -0.5);
      backStrip.rotation.y = Math.PI;
      gateGroup.add(backStrip);
    }

    // Floating thin holo banner bar beneath crossbeam
    const holoBarGeo = new THREE.BoxGeometry(Math.min(7.5, topSpan * 0.45), 0.1, 0.12);
    geometries.push(holoBarGeo);
    const holoBar = new THREE.Mesh(holoBarGeo, beamMat);
    holoBar.position.set(0, gateHeight - 1.38, 0);
    gateGroup.add(holoBar);

    // Floating translucent checkpoint label facing oncoming driver (+Z local)
    const bannerGeo = new THREE.PlaneGeometry(4.6, 0.72);
    geometries.push(bannerGeo);
    const banner = new THREE.Mesh(bannerGeo, bannerMat);
    banner.position.set(0, gateHeight + (isFinish ? 0.92 : 0.68), 0.02);
    gateGroup.add(banner);

    // Translucent vertical light curtain
    const curtainGeo = new THREE.PlaneGeometry(topSpan - 0.1, gateHeight - 0.35);
    geometries.push(curtainGeo);
    const curtain = new THREE.Mesh(curtainGeo, curtainMat);
    curtain.position.set(0, (gateHeight - 0.35) * 0.5, 0);
    gateGroup.add(curtain);

    // Local +X right vector matches (-tz, tx)
    const rx = -def.tz;
    const rz = def.tx;

    group.add(gateGroup);
    gates.push({
      def,
      group: gateGroup,
      beamMat,
      pillarStripMat,
      curtainMat,
      bannerMat,
      finishMat,
      state: 'upcoming',
      passed: false,
      rx,
      rz,
    });
  }

  // Locate finish index (usually 0)
  const finishIdx = Math.max(0, gates.findIndex((g) => g.def.isFinish || g.def.index === 0));

  let nextIdx = count > 1 ? (finishIdx + 1) % count : finishIdx;
  let passedCount = 0;
  let splits: number[] = [];

  function syncVisualStates(): void {
    for (let i = 0; i < gates.length; i++) {
      const g = gates[i];
      if (i === nextIdx) {
        g.state = 'next';
      } else if (g.passed) {
        g.state = 'passed';
      } else {
        g.state = 'upcoming';
      }
    }
  }

  function applyStaticColors(): void {
    for (const g of gates) {
      const isFinish = g.def.isFinish || g.def.index === 0;
      if (g.state === 'next') {
        g.beamMat.color.copy(COLOR_AMBER).multiplyScalar(1.9);
        g.pillarStripMat.color.copy(COLOR_AMBER).multiplyScalar(1.7);
        g.bannerMat.color.copy(COLOR_AMBER).multiplyScalar(1.8);
        g.bannerMat.opacity = 1;
        g.curtainMat.uniforms.uColor.value.copy(COLOR_AMBER);
        g.curtainMat.uniforms.uActive.value = 1;
        g.curtainMat.uniforms.uOpacity.value = 0.28;
        if (g.finishMat) {
          g.finishMat.color.copy(COLOR_AMBER).lerp(COLOR_WHITE_HDR, 0.45).multiplyScalar(1.85);
        }
      } else if (g.state === 'passed') {
        g.beamMat.color.copy(COLOR_PASSED).multiplyScalar(0.55);
        g.pillarStripMat.color.copy(COLOR_PASSED).multiplyScalar(0.4);
        g.bannerMat.color.copy(COLOR_PASSED).multiplyScalar(0.8);
        g.bannerMat.opacity = 0.3;
        g.curtainMat.uniforms.uColor.value.copy(COLOR_PASSED);
        g.curtainMat.uniforms.uActive.value = 0;
        g.curtainMat.uniforms.uOpacity.value = 0.03;
        if (g.finishMat) {
          g.finishMat.color.set('#556b7d').multiplyScalar(0.7);
        }
      } else {
        // Upcoming: faint cool cyan (finish stays recognizable as bold checkered arch)
        g.beamMat.color.copy(COLOR_CYAN).multiplyScalar(isFinish ? 1.25 : 0.65);
        g.pillarStripMat.color.copy(COLOR_CYAN).multiplyScalar(isFinish ? 1.05 : 0.48);
        g.bannerMat.color.copy(COLOR_CYAN).multiplyScalar(0.95);
        g.bannerMat.opacity = isFinish ? 0.9 : 0.55;
        g.curtainMat.uniforms.uColor.value.copy(COLOR_CYAN);
        g.curtainMat.uniforms.uActive.value = 0;
        g.curtainMat.uniforms.uOpacity.value = isFinish ? 0.14 : 0.09;
        if (g.finishMat) {
          g.finishMat.color.copy(COLOR_WHITE_HDR).multiplyScalar(1.45);
        }
      }
    }
  }

  function reset(): void {
    passedCount = 0;
    splits = [];
    nextIdx = count > 1 ? (finishIdx + 1) % count : finishIdx;
    for (const g of gates) {
      g.passed = false;
    }
    syncVisualStates();
    applyStaticColors();
  }

  function checkCross(prevX: number, prevZ: number, x: number, z: number): CheckpointCrossEvent | null {
    if (count === 0) return null;
    const g = gates[nextIdx];
    const def = g.def;

    // Signed distance along forward normal (tx, tz)
    const dPrev = (prevX - def.x) * def.tx + (prevZ - def.z) * def.tz;
    const dCurr = (x - def.x) * def.tx + (z - def.z) * def.tz;

    // Must cross from behind plane (dPrev <= 0) to ahead (dCurr >= 0) with positive travel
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
          // Wrap cleanly back to first intermediate checkpoint if caller keeps ticking
          nextIdx = count > 1 ? (finishIdx + 1) % count : finishIdx;
        } else {
          nextIdx = (crossedIdx + 1) % count;
        }

        syncVisualStates();
        applyStaticColors();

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
    const pulse = 0.88 + 0.24 * Math.sin(time * 5.2);
    for (let i = 0; i < gates.length; i++) {
      const g = gates[i];
      g.curtainMat.uniforms.uTime.value = time;
      if (g.state === 'next') {
        g.beamMat.color.copy(COLOR_AMBER).multiplyScalar(1.85 * pulse);
        g.pillarStripMat.color.copy(COLOR_AMBER).multiplyScalar(1.62 * pulse);
        g.bannerMat.color.copy(COLOR_AMBER).multiplyScalar(1.65 * (0.9 + 0.14 * Math.sin(time * 5.2)));
        g.curtainMat.uniforms.uOpacity.value = 0.22 + 0.1 * Math.sin(time * 4.4);
      }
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
