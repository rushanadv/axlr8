import * as THREE from 'three';
import { LAYER_NEAR_CASTER, castsShadow, patchDaylight } from './atmosphere';
import type { CityData, RoutePoint } from '../types';
import type { LampPost } from './street';

export interface PropsHandle {
  group: THREE.Group;
  lamps: LampPost[];
  dispose: () => void;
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

  const route = data.route;
  const dummy = new THREE.Object3D();

  // =======================================================================
  // 1. Modernist Cantilevered Streetlamps along route edges (2 draw calls)
  // =======================================================================
  const poleMatrices: THREE.Matrix4[] = [];
  const headMatrices: THREE.Matrix4[] = [];
  const lamps: LampPost[] = [];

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
      lamps.push({ x: lx, z: lz, inX: armTargetX, inZ: armTargetZ });

      dummy.position.set(lx, 0, lz);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      poleMatrices.push(dummy.matrix.clone());

      // Head positioned cleanly at tip of curved arm (local +Z = 2.0, y = 7.9)
      headMatrices.push(dummy.matrix.clone());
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
      color: 0x9ba0a3,
      roughness: 0.5,
      metalness: 0.6,
    });
    const poles = new THREE.InstancedMesh(poleGeo, poleMat, poleMatrices.length);
    for (let i = 0; i < poleMatrices.length; i++) poles.setMatrixAt(i, poleMatrices[i]);
    poles.instanceMatrix.needsUpdate = true;
    group.add(poles);
    disposables.push(poleGeo, poleMat);

    const lampHeadGeo = new THREE.BoxGeometry(0.42, 0.12, 0.92);
    lampHeadGeo.translate(0, 7.86, 1.95);
    const lampHeadMat = new THREE.MeshStandardMaterial({ color: 0xc9ccce, roughness: 0.4, metalness: 0.5 });
    const heads = new THREE.InstancedMesh(lampHeadGeo, lampHeadMat, headMatrices.length);
    for (let i = 0; i < headMatrices.length; i++) heads.setMatrixAt(i, headMatrices[i]);
    heads.instanceMatrix.needsUpdate = true;
    group.add(heads);
    disposables.push(lampHeadGeo, lampHeadMat);
  }

  // =======================================================================
  // 2. Corner Chevrons on sharp turns (1 draw call)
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
    const chevMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, side: THREE.DoubleSide });
    patchDaylight(chevMat, (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', 'attribute float aDir;\nvarying float vDir;\n#include <common>')
        .replace('#include <begin_vertex>', 'vDir = aDir;\n#include <begin_vertex>');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', 'varying float vDir;\n#include <common>')
        .replace(
          '#include <color_fragment>',
          `vec2 cuv = vObjPos.xy / vec2(3.2, 1.55) + 0.5;
          float cu = vDir > 0.0 ? cuv.x : 1.0 - cuv.x;
          float stripe = step(0.5, fract(cu * 3.0 + abs(cuv.y - 0.5) * 1.3));
          diffuseColor.rgb = mix(vec3(0.72), vec3(0.50, 0.03, 0.025), stripe);`,
        );
    });
    const chevrons = new THREE.InstancedMesh(chevGeo, chevMat, chevronMatrices.length);
    for (let i = 0; i < chevronMatrices.length; i++) chevrons.setMatrixAt(i, chevronMatrices[i]);
    chevrons.instanceMatrix.needsUpdate = true;
    group.add(chevrons);
    disposables.push(chevGeo, chevMat);
  }

  // =======================================================================
  // 3. Soft Waterfront & Edge Guardrail Barriers (2 draw calls)
  // =======================================================================
  const railBodyPos: number[] = [];
  const railBodyNorm: number[] = [];
  const railTopPos: number[] = [];
  const railTopNorm: number[] = [];

  const pushRailQuad = (
    pArr: number[],
    nArr: number[],
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number,
    nx: number, ny: number, nz: number,
  ) => {
    pArr.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    pArr.push(ax, ay, az, cx, cy, cz, dx, dy, dz);
      for (let k = 0; k < 6; k++) nArr.push(nx, ny, nz);
  };

  for (const bar of data.barriers) {
    const pts = bar.points;
    const count = Math.floor(pts.length / 2);
    if (count < 2) continue;
    const segCount = bar.closed ? count : count - 1;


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
        railBodyPos, railBodyNorm,
        ax + nx * halfThick, 0, az + nz * halfThick,
        bx + nx * halfThick, 0, bz + nz * halfThick,
        bx + nx * halfThick, railH, bz + nz * halfThick,
        ax + nx * halfThick, railH, az + nz * halfThick,
        nx, 0, nz,
      );
      pushRailQuad(
        railBodyPos, railBodyNorm,
        bx - nx * halfThick, 0, bz - nz * halfThick,
        ax - nx * halfThick, 0, az - nz * halfThick,
        ax - nx * halfThick, railH, az - nz * halfThick,
        bx - nx * halfThick, railH, bz - nz * halfThick,
        -nx, 0, -nz,
      );

      // Brushed steel cap rail
      const sy0 = railH - 0.05;
      const sy1 = railH + 0.045;
      const glowW = halfThick + 0.02;
      pushRailQuad(
        railTopPos, railTopNorm,
        ax + nx * glowW, sy0, az + nz * glowW,
        bx + nx * glowW, sy0, bz + nz * glowW,
        bx + nx * glowW, sy1, bz + nz * glowW,
        ax + nx * glowW, sy1, az + nz * glowW,
        nx, 0, nz,
      );
      pushRailQuad(
        railTopPos, railTopNorm,
        bx - nx * glowW, sy0, bz - nz * glowW,
        ax - nx * glowW, sy0, az - nz * glowW,
        ax - nx * glowW, sy1, az - nz * glowW,
        bx - nx * glowW, sy1, bz - nz * glowW,
        -nx, 0, -nz,
      );
      pushRailQuad(
        railTopPos, railTopNorm,
        ax - nx * glowW, sy1, az - nz * glowW,
        ax + nx * glowW, sy1, az + nz * glowW,
        bx + nx * glowW, sy1, bz + nz * glowW,
        bx - nx * glowW, sy1, bz - nz * glowW,
        0, 1, 0,
      );
    }
  }

  if (railBodyPos.length > 0) {
    const rbGeo = new THREE.BufferGeometry();
    rbGeo.setAttribute('position', new THREE.Float32BufferAttribute(railBodyPos, 3));
    rbGeo.setAttribute('normal', new THREE.Float32BufferAttribute(railBodyNorm, 3));
    rbGeo.computeBoundingSphere();
    const rbMat = new THREE.MeshStandardMaterial({
      color: 0xb3aea3,
      roughness: 0.88,
    });
    const rbMesh = new THREE.Mesh(rbGeo, rbMat);
    rbMesh.matrixAutoUpdate = false;
    rbMesh.updateMatrix();
    group.add(rbMesh);
    disposables.push(rbGeo, rbMat);
  }

  if (railTopPos.length > 0) {
    const rtGeo = new THREE.BufferGeometry();
    rtGeo.setAttribute('position', new THREE.Float32BufferAttribute(railTopPos, 3));
    rtGeo.setAttribute('normal', new THREE.Float32BufferAttribute(railTopNorm, 3));
    const rtMat = new THREE.MeshStandardMaterial({ color: 0xc4c7c9, roughness: 0.35, metalness: 0.7, side: THREE.DoubleSide });
    group.add(new THREE.Mesh(rtGeo, rtMat));
    disposables.push(rtGeo, rtMat);
  }

  // =======================================================================
  // 4. Bridge Structural Flair (Helix-inspired pedestrian twist & sleek low guardrails!)
  // =======================================================================
  const bridgeSpans = extractBridgeSpans(route);
  const archSteelMat = new THREE.MeshStandardMaterial({ color: 0xc2c5c7, roughness: 0.34, metalness: 0.75 });
  disposables.push(archSteelMat);

  const esplanadePostMatrices: THREE.Matrix4[] = [];
  const railLowRightGeos: THREE.BufferGeometry[] = [];
  const railLowLeftGeos: THREE.BufferGeometry[] = [];
  const esplanadeHandrailGeos: THREE.BufferGeometry[] = [];

  for (const span of bridgeSpans) {
    const midPt = span[Math.floor(span.length * 0.5)];
    const isEastHelix = /bayfront|helix/i.test(midPt.street);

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
      group.add(new THREE.Mesh(geoA, archSteelMat));
      group.add(new THREE.Mesh(geoB, archSteelMat));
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
        if (side > 0) railLowRightGeos.push(ledGeo);
        else railLowLeftGeos.push(ledGeo);
      }
    }
  }

  if (esplanadeHandrailGeos.length > 0) {
    const mergedHand = mergeSimpleGeos(esplanadeHandrailGeos);
    group.add(new THREE.Mesh(mergedHand, archSteelMat));
    disposables.push(mergedHand);
  }
  if (railLowRightGeos.length > 0) {
    const mergedRight = mergeSimpleGeos(railLowRightGeos);
    group.add(new THREE.Mesh(mergedRight, archSteelMat));
    disposables.push(mergedRight);
  }
  if (railLowLeftGeos.length > 0) {
    const mergedLeft = mergeSimpleGeos(railLowLeftGeos);
    group.add(new THREE.Mesh(mergedLeft, archSteelMat));
    disposables.push(mergedLeft);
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

  group.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    patchDaylight(o.material as THREE.Material);
    castsShadow(o, LAYER_NEAR_CASTER);
  });

  const dispose = () => {
    for (const d of disposables) d.dispose();
  };

  return { group, lamps, dispose };
}
