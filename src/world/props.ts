import * as THREE from 'three';
import type { CityData, RoutePoint } from '../types';

export interface PropsHandle {
  group: THREE.Group;
  update: (time: number) => void;
  dispose: () => void;
}

const FOG_COLOR_HEX = 0x150b32;
const FOG_DENSITY = 0.00125;

// =========================================================================
// Original fictional cyberpunk sign atlas (1024x512, 4x2 cells, ZERO real brands!)
// =========================================================================
const SIGN_SPECS: Array<{
  text: string;
  sub: string;
  bg: string;
  accent: string;
  vertical?: boolean;
}> = [
  { text: 'KAIJU', sub: 'LAB 09', bg: '#0c0820', accent: '#ff2bd6' },
  { text: 'NEON 08', sub: 'BAY DISTRICT', bg: '#051424', accent: '#19e3ff' },
  { text: 'BAYLAB', sub: 'OPTICS', bg: '#130824', accent: '#7c4dff' },
  { text: 'PULSE', sub: 'SYNTH BAR', bg: '#1c071b', accent: '#ff2bd6' },
  { text: 'DRIFT', sub: 'SECTOR 04', bg: '#071522', accent: '#19e3ff' },
  { text: 'MIRA', sub: 'HOTEL', bg: '#1d1206', accent: '#ffb020' },
  { text: 'SYNTH', sub: 'AUDIO', bg: '#0d0924', accent: '#19e3ff' },
  { text: 'ZERO', sub: 'NIGHTCLUB', bg: '#1a0624', accent: '#ff2bd6' },
];

function createSignAtlasTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  const cellW = 256;
  const cellH = 256;
  ctx.fillStyle = '#05060d';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  for (let i = 0; i < SIGN_SPECS.length; i++) {
    const col = i % 4;
    const row = Math.floor(i / 4);
    const x = col * cellW;
    const y = row * cellH;
    const spec = SIGN_SPECS[i];

    // Dark brushed metal backing panel
    ctx.fillStyle = spec.bg;
    ctx.fillRect(x + 8, y + 8, cellW - 16, cellH - 16);

    // Crisp outer neon tube border
    ctx.strokeStyle = spec.accent;
    ctx.lineWidth = 6;
    ctx.strokeRect(x + 14, y + 14, cellW - 28, cellH - 28);

    // Corner brackets
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 24, y + 24, cellW - 48, cellH - 48);

    // Main wordmark (crisp geometric futuristic sans)
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = spec.accent;
    ctx.shadowBlur = 18;
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 54px system-ui, -apple-system, sans-serif';
    ctx.fillText(spec.text, x + cellW * 0.5, y + cellH * 0.46);

    // Tinted accent overlay + thin underline rule
    ctx.shadowBlur = 10;
    ctx.fillStyle = spec.accent;
    ctx.fillRect(x + 44, y + cellH * 0.62, cellW - 88, 5);
    ctx.font = '600 22px system-ui, -apple-system, sans-serif';
    ctx.fillText(spec.sub, x + cellW * 0.5, y + cellH * 0.76);
    ctx.shadowBlur = 0;
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// Helper to merge simple non-indexed geometries for ultra-low draw calls
function mergeSimpleGeos(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let count = 0;
  const normalized = parts.map((g) => {
    const ng = g.index ? g.toNonIndexed() : g;
    if (!ng.attributes.normal) ng.computeVertexNormals();
    count += ng.attributes.position.count;
    return ng;
  });
  const pos = new Float32Array(count * 3);
  const norm = new Float32Array(count * 3);
  let off = 0;
  for (const ng of normalized) {
    const p = ng.attributes.position as THREE.BufferAttribute;
    const n = ng.attributes.normal as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const k = (off + i) * 3;
      pos[k] = p.getX(i);
      pos[k + 1] = p.getY(i);
      pos[k + 2] = p.getZ(i);
      norm[k] = n.getX(i);
      norm[k + 1] = n.getY(i);
      norm[k + 2] = n.getZ(i);
    }
    off += p.count;
  }
  for (let i = 0; i < parts.length; i++) {
    if (normalized[i] !== parts[i]) normalized[i].dispose();
    parts[i].dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  out.computeBoundingSphere();
  return out;
}

// Helper: find continuous bridge spans inside data.route
function extractBridgeSpans(route: RoutePoint[]): RoutePoint[][] {
  const spans: RoutePoint[][] = [];
  let current: RoutePoint[] = [];
  for (let i = 0; i < route.length; i++) {
    const p = route[i];
    if (p.bridge) {
      current.push(p);
    } else if (current.length > 0) {
      if (current.length >= 3) spans.push(current);
      current = [];
    }
  }
  if (current.length >= 3) spans.push(current);
  return spans;
}

export function buildProps(data: CityData): PropsHandle {
  const group = new THREE.Group();
  group.name = 'cityProps';

  const disposables: Array<{ dispose: () => void }> = [];
  const uTime = { value: 0 };

  const route = data.route;
  const dummy = new THREE.Object3D();

  // =======================================================================
  // 1. Modernist Cantilevered Streetlamps along route edges (2 draw calls)
  // =======================================================================
  const poleMatrices: THREE.Matrix4[] = [];
  const headMatrices: THREE.Matrix4[] = [];
  const headColors: number[] = [];

  if (route.length > 4) {
    let nextS = 14;
    let lampIdx = 0;
    for (let i = 0; i < route.length; i++) {
      const p = route[i];
      if (p.s < nextS) continue;
      nextS = p.s + 38;

      const rightX = -p.tz;
      const rightZ = p.tx;
      const sides = lampIdx % 2 === 0 ? [1, -1] : [-1, 1];
      // Place cleanly outside drivable lane at halfWidth + 1.55 m
      const side = sides[0];
      const off = p.halfWidth + 1.55;
      const lx = p.x + rightX * side * off;
      const lz = p.z + rightZ * side * off;
      // Arm points inward over edge curb
      const armTargetX = -rightX * side;
      const armTargetZ = -rightZ * side;
      const yaw = Math.atan2(armTargetX, armTargetZ);

      dummy.position.set(lx, 0, lz);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      poleMatrices.push(dummy.matrix.clone());

      // Head positioned cleanly at tip of curved arm (local +Z = 2.0, y = 7.9)
      headMatrices.push(dummy.matrix.clone());
      // Alternating subtle cool-white, electric cyan, and occasional soft magenta tint
      const mod = lampIdx % 6;
      if (mod === 0 || mod === 3) headColors.push(0.75, 0.90, 1.0);
      else if (mod === 1 || mod === 4) headColors.push(0.10, 0.85, 1.0);
      else if (mod === 2) headColors.push(0.95, 0.16, 0.80);
      else headColors.push(0.55, 0.85, 1.0);

      lampIdx++;
    }
  }

  if (poleMatrices.length > 0) {
    const shaft = new THREE.CylinderGeometry(0.11, 0.18, 7.6, 6);
    shaft.translate(0, 3.8, 0);
    const arm = new THREE.BoxGeometry(0.16, 0.14, 2.3);
    arm.rotateX(-0.18);
    arm.translate(0, 7.72, 1.05);
    const poleGeo = mergeSimpleGeos([shaft, arm]);
    const poleMat = new THREE.MeshStandardMaterial({
      color: 0x1a2030,
      roughness: 0.45,
      metalness: 0.78,
    });
    const poles = new THREE.InstancedMesh(poleGeo, poleMat, poleMatrices.length);
    for (let i = 0; i < poleMatrices.length; i++) poles.setMatrixAt(i, poleMatrices[i]);
    poles.instanceMatrix.needsUpdate = true;
    group.add(poles);
    disposables.push(poleGeo, poleMat);

    const lampHeadGeo = new THREE.BoxGeometry(0.42, 0.12, 0.92);
    lampHeadGeo.translate(0, 7.86, 1.95);
    const colAttr = new Float32Array(headColors);
    lampHeadGeo.setAttribute('aTint', new THREE.InstancedBufferAttribute(colAttr, 3));
    const lampHeadMat = new THREE.ShaderMaterial({
      uniforms: {
        uFogColor: { value: new THREE.Color(FOG_COLOR_HEX) },
        uFogDensity: { value: FOG_DENSITY },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aTint;
        varying vec3 vTint;
        varying float vDist;
        void main() {
          vTint = aTint;
          vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
          vDist = -mv.z;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        varying vec3 vTint;
        varying float vDist;
        void main() {
          vec3 col = vTint * 1.45; // subtle HDR crisp glow, never blinding
          float fogA = 1.0 - exp(-pow(uFogDensity * vDist, 2.0));
          col = mix(col, uFogColor, clamp(fogA, 0.0, 1.0));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    const heads = new THREE.InstancedMesh(lampHeadGeo, lampHeadMat, headMatrices.length);
    for (let i = 0; i < headMatrices.length; i++) heads.setMatrixAt(i, headMatrices[i]);
    heads.instanceMatrix.needsUpdate = true;
    group.add(heads);
    disposables.push(lampHeadGeo, lampHeadMat);
  }

  // =======================================================================
  // 2. Animated Glowing Corner Chevrons on sharp turns (1 draw call)
  // =======================================================================
  const chevronMatrices: THREE.Matrix4[] = [];
  const chevronDirs: number[] = [];

  if (route.length > 6) {
    let lastPlacedS = -100;
    const n = route.length;
    for (let i = 0; i < n; i++) {
      const p = route[i];
      if (Math.abs(p.curvature) < 0.0095) continue;
      if (p.s - lastPlacedS < 13.5) continue;
      lastPlacedS = p.s;

      const prev = route[(i - 1 + n) % n];
      const next = route[(i + 1) % n];
      // Acceleration vector points TOWARD INSIDE of curve; negate for OUTSIDE wall!
      const accX = next.tx - prev.tx;
      const accZ = next.tz - prev.tz;
      const rightX = -p.tz;
      const rightZ = p.tx;
      const dotRight = accX * rightX + accZ * rightZ;
      const outsideSign = dotRight >= 0 ? -1 : 1; // outside of turn

      const off = p.halfWidth + 1.45;
      const cx = p.x + rightX * outsideSign * off;
      const cz = p.z + rightZ * outsideSign * off;

      // Face slightly backward toward oncoming traffic!
      const lookX = -p.tx * 0.85 - rightX * outsideSign * 0.52;
      const lookZ = -p.tz * 0.85 - rightZ * outsideSign * 0.52;
      const yaw = Math.atan2(lookX, lookZ);

      dummy.position.set(cx, 1.55, cz);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      chevronMatrices.push(dummy.matrix.clone());
      // Direction arrow points into the corner (along screen +X or -X)
      chevronDirs.push(outsideSign > 0 ? -1.0 : 1.0);
    }
  }

  if (chevronMatrices.length > 0) {
    const chevGeo = new THREE.PlaneGeometry(3.2, 1.55);
    chevGeo.setAttribute('aDir', new THREE.InstancedBufferAttribute(new Float32Array(chevronDirs), 1));
    const chevMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime,
        uFogColor: { value: new THREE.Color(FOG_COLOR_HEX) },
        uFogDensity: { value: FOG_DENSITY },
      },
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        attribute float aDir;
        varying vec2 vUv;
        varying float vDir;
        varying float vDist;
        void main() {
          vUv = uv;
          vDir = aDir;
          vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
          vDist = -mv.z;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        varying vec2 vUv;
        varying float vDir;
        varying float vDist;
        void main() {
          // Dark high-contrast angled chevron backing board
          vec3 col = vec3(0.015, 0.014, 0.028);
          float border = step(0.92, abs(vUv.x * 2.0 - 1.0)) + step(0.86, abs(vUv.y * 2.0 - 1.0));
          col += vec3(1.0, 0.45, 0.08) * min(border, 1.0) * 0.45;

          // Two crisp scrolling chevron arrows whose tip (v=0) leads into the turn direction
          float u = (vDir > 0.0 ? vUv.x : 1.0 - vUv.x);
          float v = abs(vUv.y - 0.5) * 2.0;
          float chevCoord = fract((u * 2.2 - uTime * 2.2) + v * 0.55);
          float arrow = smoothstep(0.18, 0.25, chevCoord) * (1.0 - smoothstep(0.55, 0.62, chevCoord));
          arrow *= step(0.08, vUv.x) * step(vUv.x, 0.92) * step(0.14, vUv.y) * step(vUv.y, 0.86);

          vec3 amber = vec3(1.0, 0.58, 0.06) * 2.35;
          vec3 magenta = vec3(1.0, 0.09, 0.72) * 2.4;
          vec3 pulseCol = mix(amber, magenta, smoothstep(0.4, 0.9, sin(uTime * 3.5) * 0.5 + 0.5) * 0.35);
          col = mix(col, pulseCol, arrow);

          float fogA = 1.0 - exp(-pow(uFogDensity * vDist, 2.0));
          col = mix(col, uFogColor, clamp(fogA, 0.0, 1.0));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    const chevrons = new THREE.InstancedMesh(chevGeo, chevMat, chevronMatrices.length);
    for (let i = 0; i < chevronMatrices.length; i++) chevrons.setMatrixAt(i, chevronMatrices[i]);
    chevrons.instanceMatrix.needsUpdate = true;
    group.add(chevrons);
    disposables.push(chevGeo, chevMat);
  }

  // =======================================================================
  // 3. Soft Waterfront & Edge Neon Guardrail Barriers (2 draw calls)
  // =======================================================================
  const railBodyPos: number[] = [];
  const railBodyNorm: number[] = [];
  const railGlowPos: number[] = [];
  const railGlowCol: number[] = [];

  const pushRailQuad = (
    pArr: number[],
    nArr: number[] | null,
    cArr: number[] | null,
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number,
    nx: number, ny: number, nz: number,
    r = 0, g = 0, b = 0,
  ) => {
    pArr.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    pArr.push(ax, ay, az, cx, cy, cz, dx, dy, dz);
    if (nArr) {
      for (let k = 0; k < 6; k++) nArr.push(nx, ny, nz);
    }
    if (cArr) {
      for (let k = 0; k < 6; k++) cArr.push(r, g, b);
    }
  };

  for (const bar of data.barriers) {
    const pts = bar.points;
    const count = Math.floor(pts.length / 2);
    if (count < 2) continue;
    const segCount = bar.closed ? count : count - 1;

    // Color coding: waterfront = cyan, bridge = ice-cyan, edge = violet/magenta
    let gr = 0.04, gg = 0.85, gb = 1.0;
    if (bar.kind === 'edge') { gr = 1.0; gg = 0.08; gb = 0.78; }
    else if (bar.kind === 'bridge') { gr = 0.25; gg = 0.92; gb = 1.0; }

    const railH = bar.kind === 'bridge' ? 0.92 : 0.82;
    const halfThick = bar.kind === 'bridge' ? 0.11 : 0.14;

    for (let i = 0; i < segCount; i++) {
      const j = (i + 1) % count;
      const ax = pts[i * 2];
      const az = pts[i * 2 + 1];
      const bx = pts[j * 2];
      const bz = pts[j * 2 + 1];
      const dx = bx - ax;
      const dz = bz - az;
      const len = Math.hypot(dx, dz);
      if (len < 0.25) continue;
      const nx = -dz / len;
      const nz = dx / len;

      // Dark guardrail wall body (both sides)
      pushRailQuad(
        railBodyPos, railBodyNorm, null,
        ax + nx * halfThick, 0, az + nz * halfThick,
        bx + nx * halfThick, 0, bz + nz * halfThick,
        bx + nx * halfThick, railH, bz + nz * halfThick,
        ax + nx * halfThick, railH, az + nz * halfThick,
        nx, 0, nz,
      );
      pushRailQuad(
        railBodyPos, railBodyNorm, null,
        bx - nx * halfThick, 0, bz - nz * halfThick,
        ax - nx * halfThick, 0, az - nz * halfThick,
        ax - nx * halfThick, railH, az - nz * halfThick,
        bx - nx * halfThick, railH, bz - nz * halfThick,
        -nx, 0, -nz,
      );

      // Razor-thin glowing top light strip ribbon (sleek low architectural profile)
      const sy0 = railH - 0.02;
      const sy1 = railH + 0.045;
      const glowW = halfThick + 0.02;
      pushRailQuad(
        railGlowPos, null, railGlowCol,
        ax + nx * glowW, sy0, az + nz * glowW,
        bx + nx * glowW, sy0, bz + nz * glowW,
        bx + nx * glowW, sy1, bz + nz * glowW,
        ax + nx * glowW, sy1, az + nz * glowW,
        nx, 0, nz,
        gr, gg, gb,
      );
      pushRailQuad(
        railGlowPos, null, railGlowCol,
        bx - nx * glowW, sy0, bz - nz * glowW,
        ax - nx * glowW, sy0, az - nz * glowW,
        ax - nx * glowW, sy1, az - nz * glowW,
        bx - nx * glowW, sy1, bz - nz * glowW,
        -nx, 0, -nz,
        gr, gg, gb,
      );
      pushRailQuad(
        railGlowPos, null, railGlowCol,
        ax - nx * glowW, sy1, az - nz * glowW,
        ax + nx * glowW, sy1, az + nz * glowW,
        bx + nx * glowW, sy1, bz + nz * glowW,
        bx - nx * glowW, sy1, bz - nz * glowW,
        0, 1, 0,
        gr, gg, gb,
      );
    }
  }

  if (railBodyPos.length > 0) {
    const rbGeo = new THREE.BufferGeometry();
    rbGeo.setAttribute('position', new THREE.Float32BufferAttribute(railBodyPos, 3));
    rbGeo.setAttribute('normal', new THREE.Float32BufferAttribute(railBodyNorm, 3));
    rbGeo.computeBoundingSphere();
    const rbMat = new THREE.MeshStandardMaterial({
      color: 0x0f1422,
      roughness: 0.55,
      metalness: 0.65,
    });
    const rbMesh = new THREE.Mesh(rbGeo, rbMat);
    rbMesh.matrixAutoUpdate = false;
    rbMesh.updateMatrix();
    group.add(rbMesh);
    disposables.push(rbGeo, rbMat);
  }

  if (railGlowPos.length > 0) {
    const rgGeo = new THREE.BufferGeometry();
    rgGeo.setAttribute('position', new THREE.Float32BufferAttribute(railGlowPos, 3));
    rgGeo.setAttribute('aColor', new THREE.Float32BufferAttribute(railGlowCol, 3));
    rgGeo.computeBoundingSphere();
    const rgMat = new THREE.ShaderMaterial({
      uniforms: {
        uFogColor: { value: new THREE.Color(FOG_COLOR_HEX) },
        uFogDensity: { value: FOG_DENSITY },
      },
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        varying vec3 vColor;
        varying float vDist;
        void main() {
          vColor = aColor;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vDist = -mv.z;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        varying vec3 vColor;
        varying float vDist;
        void main() {
          vec3 col = vColor * 1.55;
          float fogA = 1.0 - exp(-pow(uFogDensity * vDist, 2.0));
          col = mix(col, uFogColor, clamp(fogA, 0.0, 1.0));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    const rgMesh = new THREE.Mesh(rgGeo, rgMat);
    rgMesh.matrixAutoUpdate = false;
    rgMesh.updateMatrix();
    group.add(rgMesh);
    disposables.push(rgGeo, rgMat);
  }

  // =======================================================================
  // 4. Bridge Structural Flair (Helix-inspired pedestrian twist & sleek low guardrails!)
  // =======================================================================
  const bridgeSpans = extractBridgeSpans(route);
  const cyanTubeMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0x19e3ff).multiplyScalar(1.65),
    toneMapped: false,
  });
  const violetTubeMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0x7c3dff).multiplyScalar(1.85),
    toneMapped: false,
  });
  const archSteelMat = new THREE.MeshStandardMaterial({
    color: 0x1d2538,
    roughness: 0.38,
    metalness: 0.85,
  });
  disposables.push(cyanTubeMat, violetTubeMat, archSteelMat);

  const esplanadePostMatrices: THREE.Matrix4[] = [];
  const esplanadeRailCyanGeos: THREE.BufferGeometry[] = [];
  const esplanadeRailVioletGeos: THREE.BufferGeometry[] = [];
  const esplanadeHandrailGeos: THREE.BufferGeometry[] = [];

  for (const span of bridgeSpans) {
    const midPt = span[Math.floor(span.length * 0.5)];
    const isEastHelix = midPt.x > 40 || /bayfront|helix/i.test(midPt.street);

    if (isEastHelix) {
      // Iconic Helix-inspired double-helix twisting walkway ribbon beside Bayfront bridge (NEVER on road!)
      const helixA: THREE.Vector3[] = [];
      const helixB: THREE.Vector3[] = [];
      const deckStrip: THREE.Vector3[] = [];

      // Choose the bay-facing side (points closer to origin (0, 0))
      const rx = -midPt.tz;
      const rz = midPt.tx;
      const sideSign = (rx * -midPt.x + rz * -midPt.z) >= 0 ? 1 : -1;

      for (let i = 0; i < span.length; i++) {
        const p = span[i];
        const t = i / (span.length - 1);
        const prx = -p.tz;
        const prz = p.tx;
        const centerOff = p.halfWidth + 4.4;
        const bx = p.x + prx * sideSign * centerOff;
        const bz = p.z + prz * sideSign * centerOff;
        deckStrip.push(new THREE.Vector3(bx, 0.38, bz));

        const phase = t * Math.PI * 5.0;
        const env = Math.sin(t * Math.PI) * 0.45 + 0.55;
        const r = 2.6 * env;
        const yc = 2.75 * env + 0.55;
        helixA.push(new THREE.Vector3(bx + prx * Math.cos(phase) * r, yc + Math.sin(phase) * r, bz + prz * Math.cos(phase) * r));
        helixB.push(new THREE.Vector3(bx - prx * Math.cos(phase) * r, yc - Math.sin(phase) * r, bz - prz * Math.cos(phase) * r));
      }

      const geoA = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(helixA), 56, 0.17, 5, false);
      const geoB = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(helixB), 56, 0.17, 5, false);
      const walkGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(deckStrip), 32, 0.28, 5, false);
      group.add(new THREE.Mesh(geoA, cyanTubeMat));
      group.add(new THREE.Mesh(geoB, violetTubeMat));
      group.add(new THREE.Mesh(walkGeo, archSteelMat));
      disposables.push(geoA, geoB, walkGeo);
    } else {
      // Sleek low architectural guardrails (<= 1.05 m high!) + delicate vertical steel posts/cables
      // keeping Esplanade Bridge open and framing the Merlion & bay cleanly!
      for (const side of [-1, 1]) {
        const railPts: THREE.Vector3[] = [];
        const ledPts: THREE.Vector3[] = [];
        let distAcc = 0;
        for (let i = 0; i < span.length; i++) {
          const p = span[i];
          const off = p.halfWidth + 1.48;
          const x = p.x - p.tz * side * off;
          const z = p.z + p.tx * side * off;
          railPts.push(new THREE.Vector3(x, 1.04, z));
          ledPts.push(new THREE.Vector3(x, 0.90, z));

          if (i > 0) {
            const prev = span[i - 1];
            distAcc += Math.hypot(p.x - prev.x, p.z - prev.z);
          }
          if (i === 0 || i === span.length - 1 || distAcc >= 7.0) {
            distAcc = 0;
            dummy.position.set(x, 0.68, z);
            dummy.rotation.set(0, Math.atan2(-p.tx, -p.tz), 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            esplanadePostMatrices.push(dummy.matrix.clone());
          }
        }
        const curveTop = new THREE.CatmullRomCurve3(railPts);
        const curveLed = new THREE.CatmullRomCurve3(ledPts);
        esplanadeHandrailGeos.push(new THREE.TubeGeometry(curveTop, 32, 0.075, 5, false));
        const ledGeo = new THREE.TubeGeometry(curveLed, 32, 0.04, 4, false);
        if (side > 0) esplanadeRailCyanGeos.push(ledGeo);
        else esplanadeRailVioletGeos.push(ledGeo);
      }
    }
  }

  if (esplanadeHandrailGeos.length > 0) {
    const mergedHand = mergeSimpleGeos(esplanadeHandrailGeos);
    group.add(new THREE.Mesh(mergedHand, archSteelMat));
    disposables.push(mergedHand);
  }
  if (esplanadeRailCyanGeos.length > 0) {
    const mergedCyan = mergeSimpleGeos(esplanadeRailCyanGeos);
    group.add(new THREE.Mesh(mergedCyan, cyanTubeMat));
    disposables.push(mergedCyan);
  }
  if (esplanadeRailVioletGeos.length > 0) {
    const mergedViolet = mergeSimpleGeos(esplanadeRailVioletGeos);
    group.add(new THREE.Mesh(mergedViolet, violetTubeMat));
    disposables.push(mergedViolet);
  }
  if (esplanadePostMatrices.length > 0) {
    // Delicate vertical stanchion post + slim horizontal tension cable bar
    const postGeo = new THREE.BoxGeometry(0.08, 0.72, 0.14);
    const posts = new THREE.InstancedMesh(postGeo, archSteelMat, esplanadePostMatrices.length);
    for (let i = 0; i < esplanadePostMatrices.length; i++) posts.setMatrixAt(i, esplanadePostMatrices[i]);
    posts.instanceMatrix.needsUpdate = true;
    group.add(posts);
    disposables.push(postGeo);
  }

  // =======================================================================
  // 5. Original Fictional Futuristic Neon Signs (1 draw call via atlas!)
  // =======================================================================
  const signAtlas = createSignAtlasTexture();
  disposables.push(signAtlas);

  interface SignPlacement {
    x: number;
    y: number;
    z: number;
    yaw: number;
    w: number;
    h: number;
    cell: number;
    flicker: number;
  }
  const placements: SignPlacement[] = [];
  if (route.length > 4) {
    let lastSignS = -100;
    let cellIdx = 0;
    for (let i = 0; i < route.length; i++) {
      const p = route[i];
      if (p.bridge) continue;
      const isDistrict = /fullerton|collyer|marina|raffles|esplanade/i.test(p.street);
      if (!isDistrict) continue;
      if (p.s - lastSignS < 165) continue;
      lastSignS = p.s;

      const rx = -p.tz;
      const rz = p.tx;
      // Place sign on building/city side (away from water / bay origin)
      const awaySign = (rx * p.x + rz * p.z) >= 0 ? 1 : -1;
      const off = p.halfWidth + 4.2;
      const sx = p.x + rx * awaySign * off;
      const sz = p.z + rz * awaySign * off;
      const isBlade = cellIdx % 2 === 0;
      const lookYaw = Math.atan2(-p.tx, -p.tz); // faces oncoming cars

      placements.push({
        x: sx,
        y: isBlade ? 14.5 : 10.5,
        z: sz,
        yaw: lookYaw,
        w: isBlade ? 4.8 : 7.8,
        h: isBlade ? 9.2 : 4.2,
        cell: cellIdx % SIGN_SPECS.length,
        flicker: cellIdx === 1 || cellIdx === 5 ? 1.0 : 0.0,
      });
      cellIdx++;
    }
  }

  if (placements.length > 0) {
    const sPos: number[] = [];
    const sUv: number[] = [];
    const sFlicker: number[] = [];
    const m = new THREE.Matrix4();
    const v = new THREE.Vector3();

    for (const pl of placements) {
      const col = pl.cell % 4;
      const row = Math.floor(pl.cell / 4);
      const u0 = col * 0.25 + 0.008;
      const u1 = (col + 1) * 0.25 - 0.008;
      // Canvas Y=0 is top; Three.js UV V=1 is top!
      const v1 = 1.0 - row * 0.5 - 0.015;
      const v0 = 1.0 - (row + 1) * 0.5 + 0.015;

      m.makeRotationY(pl.yaw);
      m.setPosition(pl.x, pl.y, pl.z);

      const hw = pl.w * 0.5;
      const hh = pl.h * 0.5;
      const corners: Array<[number, number, number, number, number]> = [
        [-hw, -hh, 0, u0, v0],
        [hw, -hh, 0, u1, v0],
        [hw, hh, 0, u1, v1],
        [-hw, hh, 0, u0, v1],
      ];
      const triIdx = [0, 1, 2, 0, 2, 3];
      for (const ti of triIdx) {
        const c = corners[ti];
        v.set(c[0], c[1], c[2]).applyMatrix4(m);
        sPos.push(v.x, v.y, v.z);
        sUv.push(c[3], c[4]);
        sFlicker.push(pl.flicker);
      }
    }

    const signGeo = new THREE.BufferGeometry();
    signGeo.setAttribute('position', new THREE.Float32BufferAttribute(sPos, 3));
    signGeo.setAttribute('uv', new THREE.Float32BufferAttribute(sUv, 2));
    signGeo.setAttribute('aFlicker', new THREE.Float32BufferAttribute(sFlicker, 1));
    signGeo.computeBoundingSphere();

    const signMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime,
        uMap: { value: signAtlas },
        uFogColor: { value: new THREE.Color(FOG_COLOR_HEX) },
        uFogDensity: { value: FOG_DENSITY },
      },
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        attribute float aFlicker;
        varying vec2 vUv;
        varying float vFlicker;
        varying float vDist;
        void main() {
          vUv = uv;
          vFlicker = aFlicker;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vDist = -mv.z;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform sampler2D uMap;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        varying vec2 vUv;
        varying float vFlicker;
        varying float vDist;
        void main() {
          vec3 tex = texture(uMap, vUv).rgb * 1.55;
          float flick = 1.0;
          if (vFlicker > 0.5) {
            float p = sin(uTime * 19.0) * sin(uTime * 7.3);
            flick = p > 0.78 ? 0.42 : 1.0;
          }
          vec3 col = tex * flick;
          float fogA = 1.0 - exp(-pow(uFogDensity * vDist, 2.0));
          col = mix(col, uFogColor, clamp(fogA, 0.0, 1.0));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    const signMesh = new THREE.Mesh(signGeo, signMat);
    signMesh.matrixAutoUpdate = false;
    signMesh.updateMatrix();
    group.add(signMesh);
    disposables.push(signGeo, signMat);

    // Sleek dark steel mounting posts anchoring every sign firmly to the sidewalk (1 draw call)
    const mastGeo = new THREE.CylinderGeometry(0.18, 0.24, 1.0, 6);
    const mastMat = new THREE.MeshStandardMaterial({
      color: 0x161b2a,
      roughness: 0.55,
      metalness: 0.72,
    });
    const masts = new THREE.InstancedMesh(mastGeo, mastMat, placements.length);
    for (let i = 0; i < placements.length; i++) {
      const pl = placements[i];
      const postH = pl.y + pl.h * 0.2;
      // Offset 0.28 m behind sign face along local -Z
      const bx = pl.x - Math.sin(pl.yaw) * 0.28;
      const bz = pl.z - Math.cos(pl.yaw) * 0.28;
      dummy.position.set(bx, postH * 0.5, bz);
      dummy.rotation.set(0, pl.yaw, 0);
      dummy.scale.set(1, postH, 1);
      dummy.updateMatrix();
      masts.setMatrixAt(i, dummy.matrix);
    }
    masts.instanceMatrix.needsUpdate = true;
    group.add(masts);
    disposables.push(mastGeo, mastMat);
  }

  const update = (time: number) => {
    uTime.value = time;
  };

  const dispose = () => {
    for (const d of disposables) d.dispose();
  };

  return { group, update, dispose };
}
