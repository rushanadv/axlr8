import { buildGopuram, buildRelicTemple } from './temples';
import * as THREE from 'three';
import { DAYLIGHT_GLSL, LAYER_CITY_CASTER, castsShadow, patchDaylight, sunUniforms } from './atmosphere';
import type { LandmarkAnchor } from '../types';

export interface LandmarksHandle {
  group: THREE.Group;
  update: (time: number) => void;
  dispose: () => void;
}


// Shared tiny geometry merge helper for crisp static landmark sub-parts
function mergeGeometriesSimple(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalVerts = 0;
  const nonIndexed: THREE.BufferGeometry[] = [];
  for (const g of geos) {
    const ng = g.index ? g.toNonIndexed() : g;
    if (!ng.attributes.normal) ng.computeVertexNormals();
    totalVerts += ng.attributes.position.count;
    nonIndexed.push(ng);
  }
  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);
  let offset = 0;
  for (const ng of nonIndexed) {
    const p = ng.attributes.position as THREE.BufferAttribute;
    const n = ng.attributes.normal as THREE.BufferAttribute;
    const u = ng.attributes.uv as THREE.BufferAttribute | undefined;
    for (let i = 0; i < p.count; i++) {
      const i3 = (offset + i) * 3;
      const i2 = (offset + i) * 2;
      pos[i3] = p.getX(i);
      pos[i3 + 1] = p.getY(i);
      pos[i3 + 2] = p.getZ(i);
      norm[i3] = n.getX(i);
      norm[i3 + 1] = n.getY(i);
      norm[i3 + 2] = n.getZ(i);
      if (u) {
        uv[i2] = u.getX(i);
        uv[i2 + 1] = u.getY(i);
      }
    }
    offset += p.count;
  }
  for (let i = 0; i < geos.length; i++) {
    if (nonIndexed[i] !== geos[i]) nonIndexed[i].dispose();
    geos[i].dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.computeBoundingSphere();
  return out;
}

function painted(hex: number, roughness = 0.5, metalness = 0): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color: hex, roughness, metalness });
}

// =========================================================================
// 1. MARINA BAY SANDS (3 curved twin-wing towers + 340 m cantilevered Skypark)
// =========================================================================
function buildMBS(
  anchor: LandmarkAnchor,
  disposables: Array<{ dispose: () => void }>,
  timeUniforms: Array<{ value: number }>,
): THREE.Group {
  const mbs = new THREE.Group();
  mbs.name = 'landmark_mbs';

  // Resolve 3 real tower world positions or synthesize around anchor
  let towerPts: Array<{ x: number; z: number; h: number }> = [];
  if (anchor.points && anchor.points.length >= 3) {
    towerPts = anchor.points.slice(0, 3).map((p) => ({
      x: p.x,
      z: p.z,
      h: Math.max(185, Math.min(212, p.height ?? 198)),
    }));
  } else {
    // Default MBS arc axis angled ~30 deg east of north
    const dirX = Math.sin(anchor.yaw || 0.35);
    const dirZ = Math.cos(anchor.yaw || 0.35);
    for (const off of [-64, 0, 64]) {
      towerPts.push({
        x: anchor.x + dirX * off,
        z: anchor.z + dirZ * off,
        h: 198,
      });
    }
  }

  // Sort along northernmost-to-southernmost axis (prow juts north!)
  const cx = (towerPts[0].x + towerPts[1].x + towerPts[2].x) / 3;
  const cz = (towerPts[0].z + towerPts[1].z + towerPts[2].z) / 3;
  const span01 = Math.hypot(towerPts[1].x - towerPts[0].x, towerPts[1].z - towerPts[0].z);
  const span02 = Math.hypot(towerPts[2].x - towerPts[0].x, towerPts[2].z - towerPts[0].z);
  const span12 = Math.hypot(towerPts[2].x - towerPts[1].x, towerPts[2].z - towerPts[1].z);
  let a = towerPts[0], b = towerPts[2];
  if (span01 >= span02 && span01 >= span12) { a = towerPts[0]; b = towerPts[1]; }
  else if (span12 >= span02 && span12 >= span01) { a = towerPts[1]; b = towerPts[2]; }

  // Ensure axis points South -> North (-Z) so the prow cantilevers north over ArtScience side
  let axX = b.x - a.x;
  let axZ = b.z - a.z;
  const axLen = Math.max(1e-3, Math.hypot(axX, axZ));
  axX /= axLen;
  axZ /= axLen;
  if (axZ > 0) {
    axX = -axX;
    axZ = -axZ;
  }

  // Bay-facing normal (points toward origin (0, 0) where Marina Bay sits)
  let bayX = -axZ;
  let bayZ = axX;
  if (bayX * -cx + bayZ * -cz < 0) {
    bayX = -bayX;
    bayZ = -bayZ;
  }

  const localYaw = Math.atan2(bayX, bayZ);
  // In local space: +Z = bay face, +X = north (prow direction)! Verify cross:
  // If local +Z -> (bayX, bayZ), right-handed +X = (bayZ, -bayX) which is +/- axis
  const localPosXSign = (bayZ * axX - bayX * axZ) >= 0 ? 1 : -1;

  // Center group on tower centroid, orient local +Z toward bay
  mbs.position.set(cx, 0, cz);
  mbs.rotation.y = localYaw;

  // Project tower offsets into local coords
  const cosY = Math.cos(-localYaw);
  const sinY = Math.sin(-localYaw);
  const localTowers = towerPts.map((pt) => {
    const dx = pt.x - cx;
    const dz = pt.z - cz;
    const lx = dx * cosY + dz * sinY;
    const lz = -dx * sinY + dz * cosY;
    return { x: lx, z: lz, h: pt.h };
  });
  localTowers.sort((u, v) => (u.x - v.x) * localPosXSign);

  const deckY = 196;

  // Sculpted MBS ribbed glass curtain-wall shader
  const towerMat = new THREE.ShaderMaterial({
    uniforms: { ...sunUniforms },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vLocalPos;
      varying vec3 vLocalNormal;
      void main() {
        vLocalPos = position;
        vLocalNormal = normal;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      ${DAYLIGHT_GLSL}
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vLocalPos;
      varying vec3 vLocalNormal;

      float hash21(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.53);
        return fract(p.x * p.y);
      }

      void main() {
        vec3 n = normalize(vWorldNormal);
        if (!gl_FrontFacing) n = -n;
        vec3 v = normalize(cameraPosition - vWorldPos);
        float vis = sunVisibility(vWorldPos, n);

        // Hotel floors: pale slab edge, recessed glass, planter balconies on the garden side
        float along = abs(vLocalNormal.x) > 0.7 ? vLocalPos.z : vLocalPos.x;
        vec2 cell = vec2(along / 3.9, vLocalPos.y / 3.55);
        vec2 q = fract(cell);
        vec2 fw = fwidth(cell);
        float detail = 1.0 - smoothstep(0.15, 0.5, max(fw.x, fw.y));
        float rnd = hash21(floor(cell));
        float slab = mix(0.24, 1.0 - smoothstep(0.20, 0.24 + fw.y, q.y), detail);
        float fin = mix(0.08, smoothstep(0.44 - fw.x, 0.46, abs(q.x - 0.5)), detail);

        vec3 pn = normalize(n + vec3((rnd - 0.5) * 0.004, (fract(rnd * 9.1) - 0.5) * 0.004, 0.0) * detail);
        float fres = 0.05 + 0.95 * pow(1.0 - max(dot(v, pn), 0.0), 5.0);
        vec3 r = reflect(-v, pn);
        vec3 glass = mix(vec3(0.035, 0.045, 0.05), vec3(0.26, 0.24, 0.21) * (0.4 + 0.6 * vis), mix(0.2, step(0.72, rnd) * 0.45, detail));
        glass += cityReflection(r, 0.3) * mix(vec3(0.30, 0.36, 0.38), vec3(1.0), fres);
        glass += uSunColor * vis * pow(max(dot(r, uSunDir), 0.0), 420.0) * 7.0;
        vec3 wall = vec3(0.66, 0.63, 0.57) * (0.88 + 0.2 * texture2D(uNoise, vWorldPos.xy * 0.02).b);
        vec3 solid = daylight(wall, n, v, 0.7, 0.04, vis, 0.95);
        vec3 col = mix(glass, solid, max(slab, fin * 0.8));

        gl_FragColor = vec4(min(aerial(col, vWorldPos), vec3(30.0)), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    side: THREE.DoubleSide,
  });
  disposables.push(towerMat);

  // Build one curved wing geometry (two leaning A-frame legs sweeping gracefully together at top)
  const buildCurvedWingGeo = (sideSign: number, h: number): THREE.BufferGeometry => {
    const segY = 20;
    const widthX = 34; // monumental width along the tower row matching real MBS proportions
    const thicknessZ = 12.5; // wing thickness
    const pos: number[] = [];
    const norm: number[] = [];
    const uv: number[] = [];

    const sampleCenterZ = (t: number) => {
      // Bowed outward gracefully toward base, leaning inward steeply near bay face!
      if (sideSign > 0) {
        // Bay-side curved leaning leg
        return (1 - t) * (1 - t) * 26.5 + 2 * (1 - t) * t * 14.5 + t * t * 5.2;
      }
      // East-side slightly straighter twin leg
      return (1 - t) * (1 - t) * -17.0 + 2 * (1 - t) * t * -10.5 + t * t * -5.2;
    };

    const sampleWidthX = (t: number) => widthX * (1.0 - 0.12 * t);
    const sampleHalfZ = (t: number) => thicknessZ * 0.5 * (1.0 - 0.18 * t);

    const ringPts = (t: number): THREE.Vector3[] => {
      const y = t * h;
      const zc = sampleCenterZ(t);
      const hx = sampleWidthX(t) * 0.5;
      const hz = sampleHalfZ(t);
      const ch = 2.4; // chamfered bevel corners for crisp specular catching
      return [
        new THREE.Vector3(-hx + ch, y, zc + hz),
        new THREE.Vector3(hx - ch, y, zc + hz),
        new THREE.Vector3(hx, y, zc + hz - ch),
        new THREE.Vector3(hx, y, zc - hz + ch),
        new THREE.Vector3(hx - ch, y, zc - hz),
        new THREE.Vector3(-hx + ch, y, zc - hz),
        new THREE.Vector3(-hx, y, zc - hz + ch),
        new THREE.Vector3(-hx, y, zc + hz - ch),
      ];
    };

    const rings = Array.from({ length: segY + 1 }, (_, i) => ringPts(i / segY));
    const nPts = 8;
    for (let i = 0; i < segY; i++) {
      const r0 = rings[i];
      const r1 = rings[i + 1];
      for (let j = 0; j < nPts; j++) {
        const k = (j + 1) % nPts;
        const a = r0[j], b = r0[k], c = r1[k], d = r1[j];
        const e1 = new THREE.Vector3().subVectors(b, a);
        const e2 = new THREE.Vector3().subVectors(d, a);
        const n = new THREE.Vector3().crossVectors(e1, e2).normalize();
        pos.push(
          a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z,
          a.x, a.y, a.z, c.x, c.y, c.z, d.x, d.y, d.z,
        );
        for (let m = 0; m < 6; m++) norm.push(n.x, n.y, n.z);
        uv.push(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.computeBoundingSphere();
    return geo;
  };

  // Vertical architectural fin strips on tower front bay curve
  // (merged together with the Skypark infinity-pool rim strip for minimal draw calls!)
  const finMat = painted(0xd8d4ca, 0.4, 0.3);
  const podiumGlassMat = new THREE.MeshStandardMaterial({
    color: 0x7d929a,
    roughness: 0.14,
    metalness: 0.72,
  });
  disposables.push(finMat, podiumGlassMat);

  const towerGeos: THREE.BufferGeometry[] = [];
  const finGeos: THREE.BufferGeometry[] = [];
  const podiumGeos: THREE.BufferGeometry[] = [];

  for (const tw of localTowers) {
    const wingBay = buildCurvedWingGeo(1, deckY);
    const wingBack = buildCurvedWingGeo(-1, deckY);
    const core = new THREE.BoxGeometry(26, deckY * 0.62, 14);
    core.translate(0, deckY * 0.64, 0);
    wingBay.translate(tw.x, 0, tw.z);
    wingBack.translate(tw.x, 0, tw.z);
    core.translate(tw.x, 0, tw.z);
    towerGeos.push(wingBay, wingBack, core);

    // Sweeping vertical fin along outer bay-facing spine of each tower
    const finPts: THREE.Vector3[] = [];
    for (let i = 0; i <= 14; i++) {
      const t = i / 14;
      const zc = (1 - t) * (1 - t) * 26.5 + 2 * (1 - t) * t * 14.5 + t * t * 5.2;
      const hz = 12.5 * 0.5 * (1.0 - 0.18 * t) + 0.35;
      finPts.push(new THREE.Vector3(tw.x, t * deckY, tw.z + zc + hz));
    }
    finGeos.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(finPts), 22, 0.42, 4, false));

    // Side structural corner fin accent
    const sideFinPts = finPts.map((p) => new THREE.Vector3(p.x - 15.8 + (p.y / deckY) * 2.0, p.y, p.z - 2.6));
    finGeos.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(sideFinPts), 16, 0.28, 4, false));

    // Sweeping glazed atrium podium base connecting the curved legs
    const podGeo = new THREE.BoxGeometry(46, 15, 44);
    podGeo.translate(tw.x, 7.5, tw.z + 4);
    podiumGeos.push(podGeo);
  }

  const mergedTowersGeo = mergeGeometriesSimple(towerGeos);
  mbs.add(new THREE.Mesh(mergedTowersGeo, towerMat));
  disposables.push(mergedTowersGeo);

  // Sweeping lower continuous hotel base mall podium bridging the 3 towers
  const minTX = Math.min(...localTowers.map((t) => t.x));
  const maxTX = Math.max(...localTowers.map((t) => t.x));
  const baseSpan = maxTX - minTX + 44;
  const baseMid = (minTX + maxTX) * 0.5;
  const basePodiumGeo = new THREE.BoxGeometry(baseSpan, 11, 24);
  basePodiumGeo.translate(baseMid, 5.5, 22);
  podiumGeos.push(basePodiumGeo);

  const mergedPodiumGeo = mergeGeometriesSimple(podiumGeos);
  mbs.add(new THREE.Mesh(mergedPodiumGeo, podiumGlassMat));
  disposables.push(mergedPodiumGeo);

  // Warm-gold architectural light trims (base cornice + Skypark underside soffit & ribs!)
  const warmTrimGeos: THREE.BufferGeometry[] = [];
  const baseRibbonGeo = new THREE.BoxGeometry(baseSpan + 0.6, 0.55, 0.55);
  baseRibbonGeo.translate(baseMid, 10.6, 34.2);
  warmTrimGeos.push(baseRibbonGeo);

  // ----- Iconic 340 m Cantilevered Skypark Boat Deck -----
  const skyparkShape = new THREE.Shape();
  // Oriented with prow pointing toward localPosXSign (+X or -X toward north/ArtScience)
  const prowSign = localPosXSign;
  const sternX = baseMid - prowSign * 145;
  const prowX = baseMid + prowSign * 195; // ~340 m total hull length with dramatic ~65 m cantilever!

  skyparkShape.moveTo(sternX, -15);
  skyparkShape.bezierCurveTo(
    sternX + prowSign * 65, -24,
    prowX - prowSign * 95, -23,
    prowX, -3.5,
  );
  skyparkShape.quadraticCurveTo(prowX + prowSign * 14, 0, prowX, 3.5);
  skyparkShape.bezierCurveTo(
    prowX - prowSign * 95, 23,
    sternX + prowSign * 65, 24,
    sternX, 15,
  );
  skyparkShape.closePath();

  const hullGeo = new THREE.ExtrudeGeometry(skyparkShape, {
    depth: 9.5,
    bevelEnabled: true,
    bevelThickness: 1.8,
    bevelSize: 1.4,
    bevelSegments: 2,
    curveSegments: 28,
  });
  hullGeo.rotateX(Math.PI * 0.5);
  hullGeo.translate(0, deckY + 10.5, 0);
  const hullMat = new THREE.MeshStandardMaterial({
    color: 0xd6d2c8,
    roughness: 0.42,
    metalness: 0.15,
  });
  mbs.add(new THREE.Mesh(hullGeo, hullMat));
  disposables.push(hullGeo, hullMat);

  // Underbelly architectural soffit rim + inner keel & transverse ribs!
  const bellyShape = skyparkShape.getPoints(36);
  const bellyPts3D = bellyShape.map((p) => new THREE.Vector3(p.x, deckY - 0.6, p.y));
  warmTrimGeos.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(bellyPts3D, true), 64, 0.82, 5, true));
  const innerKeelPts = bellyShape.map((p) => new THREE.Vector3(baseMid + (p.x - baseMid) * 0.84, deckY - 1.35, p.y * 0.66));
  warmTrimGeos.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(innerKeelPts, true), 48, 0.42, 4, true));
  for (let i = 0; i < 16; i++) {
    const u = i / 15;
    const rx = sternX + prowSign * (18 + u * 298);
    const halfSpanZ = 18.5 * Math.sin(0.24 + u * (Math.PI - 0.65));
    const ribGeo = new THREE.BoxGeometry(0.95, 0.48, Math.max(8, halfSpanZ * 1.9));
    ribGeo.translate(rx, deckY - 1.25, 0);
    warmTrimGeos.push(ribGeo);
  }
  // Dramatic cantilever prow spine strips underneath
  const prowSpine = new THREE.BoxGeometry(74, 0.52, 1.4);
  prowSpine.translate(prowX - prowSign * 42, deckY - 1.15, 0);
  warmTrimGeos.push(prowSpine);

  const bellyMat = painted(0xc9c4b8, 0.45, 0.2);
  const mergedWarmGeo = mergeGeometriesSimple(warmTrimGeos);
  mbs.add(new THREE.Mesh(mergedWarmGeo, bellyMat));
  disposables.push(mergedWarmGeo, bellyMat);

  // Upper infinity pool rim strip (bay side!) merged with tower fins
  const poolPts: THREE.Vector3[] = [];
  for (let i = 0; i <= 18; i++) {
    const u = i / 18;
    const x = (sternX + prowSign * 45) + (prowSign * 210) * u;
    const zEdge = 17.5 - Math.pow((u - 0.45) * 1.4, 2) * 3.8;
    poolPts.push(new THREE.Vector3(x, deckY + 12.6, zEdge));
  }
  finGeos.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(poolPts), 30, 0.68, 5, false));

  const mergedFinGeo = mergeGeometriesSimple(finGeos);
  mbs.add(new THREE.Mesh(mergedFinGeo, finMat));
  disposables.push(mergedFinGeo);

  // Infinity pool water ribbon on top deck
  const waterStripGeo = new THREE.BoxGeometry(152, 0.4, 9.5);
  waterStripGeo.translate(baseMid - prowSign * 2, deckY + 12.35, 11.2);
  const waterStripMat = painted(0x2b8ea3, 0.06, 0.1);
  mbs.add(new THREE.Mesh(waterStripGeo, waterStripMat));
  disposables.push(waterStripGeo, waterStripMat);

  // Rooftop garden low-poly palm/tree silhouettes on Skypark deck
  const deckTreeGeo = new THREE.ConeGeometry(2.8, 7.5, 5);
  deckTreeGeo.translate(0, 3.75, 0);
  const deckTreeMat = new THREE.MeshStandardMaterial({
    color: 0x3e5a22,
    roughness: 0.7,
  });
  const deckTrees = new THREE.InstancedMesh(deckTreeGeo, deckTreeMat, 22);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < 22; i++) {
    const u = i / 21;
    const tx = sternX + prowSign * (24 + u * 285);
    const tz = ((i % 2 === 0 ? -1 : 1) * (4.5 + (i % 3) * 2.2));
    const s = 0.75 + ((i * 37) % 10) * 0.06;
    dummy.position.set(tx, deckY + 12.1, tz);
    dummy.rotation.set(0, i * 1.1, 0);
    dummy.scale.set(s, s, s);
    dummy.updateMatrix();
    deckTrees.setMatrixAt(i, dummy.matrix);
  }
  deckTrees.instanceMatrix.needsUpdate = true;
  mbs.add(deckTrees);
  disposables.push(deckTreeGeo, deckTreeMat);

  return mbs;
}

// =========================================================================
// 2. ARTSCIENCE MUSEUM (10 sweeping lotus petals + reflecting moat plinth)
// =========================================================================
function buildArtScience(
  anchor: LandmarkAnchor,
  disposables: Array<{ dispose: () => void }>,
): THREE.Group {
  const grp = new THREE.Group();
  grp.name = 'landmark_artscience';
  grp.position.set(anchor.x, 0, anchor.z);
  grp.rotation.y = anchor.yaw || 0;

  // Reflecting obsidian moat plinth
  const moatGeo = new THREE.CylinderGeometry(42, 44, 2.8, 36);
  moatGeo.translate(0, -1.0, 0);
  const moatMat = new THREE.MeshStandardMaterial({
    color: 0x3a5a60,
    roughness: 0.08,
    metalness: 0.85,
  });
  grp.add(new THREE.Mesh(moatGeo, moatMat));
  disposables.push(moatGeo, moatMat);

  // Moat ring rim
  const rimGeo = new THREE.TorusGeometry(42.2, 0.28, 6, 48);
  rimGeo.rotateX(Math.PI * 0.5);
  rimGeo.translate(0, 0.45, 0);
  const rimMat = painted(0xcfcac0, 0.5);
  grp.add(new THREE.Mesh(rimGeo, rimMat));
  disposables.push(rimGeo, rimMat);

  // Central glazed stem base
  const stemGeo = new THREE.CylinderGeometry(16, 11.5, 11, 20);
  stemGeo.translate(0, 5.5, 0);
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x6f8a94,
    roughness: 0.16,
    metalness: 0.82,
  });
  grp.add(new THREE.Mesh(stemGeo, glassMat));
  disposables.push(stemGeo, glassMat);

  // Matte-pearl lotus petal
  const petalMat = painted(0xe9e6df, 0.42);
  petalMat.side = THREE.DoubleSide;
  disposables.push(petalMat);

  const outerEdgeMat = painted(0xd9d5cc, 0.4);
  const innerEdgeMat = painted(0xd9d5cc, 0.4);
  disposables.push(outerEdgeMat, innerEdgeMat);

  const petalGeos: THREE.BufferGeometry[] = [];
  const innerRibGeos: THREE.BufferGeometry[] = [];
  const outerRibGeos: THREE.BufferGeometry[] = [];

  const buildPetal = (
    angle: number,
    height: number,
    reach: number,
    width: number,
    isInner: boolean,
  ) => {
    const segU = 8;
    const segV = 12;
    const pos: number[] = [];
    const norm: number[] = [];
    const uv: number[] = [];

    const evalPetal = (u: number, v: number): THREE.Vector3 => {
      // u in [-1..1] across petal width, v in [0..1] from base to sky tip
      const flare = Math.pow(v, 1.25) * reach;
      const cup = (1.0 - u * u) * (4.2 + 2.5 * v); // concave bowl facing inward
      const localW = width * Math.sin(Math.pow(v, 0.65) * Math.PI * 0.86 + 0.2);
      const x = u * localW * 0.5;
      const z = (isInner ? 7.5 : 11.5) + flare - cup * 0.55;
      const y = 7.0 + Math.pow(v, 0.92) * height - (u * u) * 2.2 * v;
      return new THREE.Vector3(x, y, z);
    };

    const grid: THREE.Vector3[][] = [];
    for (let iv = 0; iv <= segV; iv++) {
      const row: THREE.Vector3[] = [];
      for (let iu = 0; iu <= segU; iu++) {
        row.push(evalPetal((iu / segU) * 2 - 1, iv / segV));
      }
      grid.push(row);
    }

    for (let iv = 0; iv < segV; iv++) {
      for (let iu = 0; iu < segU; iu++) {
        const a = grid[iv][iu];
        const b = grid[iv][iu + 1];
        const c = grid[iv + 1][iu + 1];
        const d = grid[iv + 1][iu];
        const e1 = new THREE.Vector3().subVectors(b, a);
        const e2 = new THREE.Vector3().subVectors(d, a);
        const n = new THREE.Vector3().crossVectors(e1, e2).normalize();
        pos.push(
          a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z,
          a.x, a.y, a.z, c.x, c.y, c.z, d.x, d.y, d.z,
        );
        for (let m = 0; m < 6; m++) norm.push(n.x, n.y, n.z);
        const u0 = iu / segU, u1 = (iu + 1) / segU;
        const v0 = iv / segV, v1 = (iv + 1) / segV;
        uv.push(u0, v0, u1, v0, u1, v1, u0, v0, u1, v1, u0, v1);
      }
    }

    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    pGeo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    pGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    pGeo.rotateY(angle);
    petalGeos.push(pGeo);

    // Thin rim outline tracing both sides & crest
    const outlinePts: THREE.Vector3[] = [];
    for (let iv = 0; iv <= segV; iv++) outlinePts.push(grid[iv][0].clone().add(new THREE.Vector3(-0.15, 0.1, 0.1)));
    for (let iu = 1; iu <= segU; iu++) outlinePts.push(grid[segV][iu].clone().add(new THREE.Vector3(0, 0.15, 0.15)));
    for (let iv = segV - 1; iv >= 0; iv--) outlinePts.push(grid[iv][segU].clone().add(new THREE.Vector3(0.15, 0.1, 0.1)));
    const ribGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(outlinePts), 28, 0.19, 4, false);
    ribGeo.rotateY(angle);
    if (isInner) innerRibGeos.push(ribGeo);
    else outerRibGeos.push(ribGeo);
  };

  // 10 asymmetric sweeping lotus fingers (inner higher ring + outer broader ring)
  const petalSpecs: Array<[number, number, number, number, boolean]> = [
    [0.0, 52, 20, 15, true],
    [1.15, 44, 24, 17, false],
    [2.05, 36, 26, 16, false],
    [2.75, 48, 18, 14, true],
    [3.42, 30, 27, 15, false],
    [4.05, 42, 21, 15, true],
    [4.68, 34, 25, 17, false],
    [5.20, 50, 19, 14, true],
    [5.72, 32, 24, 16, false],
    [0.58, 38, 22, 14, true],
  ];
  for (const [ang, h, reach, w, isInner] of petalSpecs) {
    buildPetal(ang, h, reach, w, isInner);
  }

  const mergedPetals = mergeGeometriesSimple(petalGeos);
  grp.add(new THREE.Mesh(mergedPetals, petalMat));
  disposables.push(mergedPetals);

  const mergedInnerRibs = mergeGeometriesSimple(innerRibGeos);
  grp.add(new THREE.Mesh(mergedInnerRibs, innerEdgeMat));
  disposables.push(mergedInnerRibs);

  const mergedOuterRibs = mergeGeometriesSimple(outerRibGeos);
  grp.add(new THREE.Mesh(mergedOuterRibs, outerEdgeMat));
  disposables.push(mergedOuterRibs);

  return grp;
}

// =========================================================================
// 3. SINGAPORE FLYER (165 m diameter rotating wheel + 28 upright capsules)
// =========================================================================
function buildFlyer(
  anchor: LandmarkAnchor,
  disposables: Array<{ dispose: () => void }>,
  timeUniforms: Array<{ value: number }>,
): { group: THREE.Group; update: (t: number) => void } {
  const grp = new THREE.Group();
  grp.name = 'landmark_flyer';
  grp.position.set(anchor.x, 0, anchor.z);
  grp.rotation.y = anchor.yaw || 0.45;

  const radius = 82.5; // 165 m exact diameter!
  const hubY = 97.5;   // clears 11 m podium cleanly
  const rimHalfZ = 4.6;

  // Curved modern terminal podium beneath the wheel
  const podMat = new THREE.MeshStandardMaterial({
    color: 0xbab5aa,
    roughness: 0.35,
    metalness: 0.65,
  });
  const podGeo = new THREE.CylinderGeometry(36, 40, 11.5, 24);
  podGeo.scale(1.45, 1.0, 0.58);
  podGeo.translate(0, 5.75, 0);
  grp.add(new THREE.Mesh(podGeo, podMat));
  disposables.push(podGeo, podMat);

  const podTrimGeo = new THREE.TorusGeometry(37.5, 0.32, 5, 40);
  podTrimGeo.rotateX(Math.PI * 0.5);
  podTrimGeo.scale(1.45, 1.0, 0.58);
  podTrimGeo.translate(0, 11.2, 0);
  const podTrimMat = painted(0xe4e1da, 0.4);
  grp.add(new THREE.Mesh(podTrimGeo, podTrimMat));
  disposables.push(podTrimGeo, podTrimMat);

  // Heavy angled steel A-frame support truss legs anchored cleanly to podium
  const steelMat = new THREE.MeshStandardMaterial({
    color: 0xe2e2de,
    roughness: 0.42,
    metalness: 0.1,
  });
  disposables.push(steelMat);

  const legGeos: THREE.BufferGeometry[] = [];
  const makeStrut = (a: THREE.Vector3, b: THREE.Vector3, r: number) => {
    const dir = new THREE.Vector3().subVectors(b, a);
    const len = dir.length();
    const g = new THREE.CylinderGeometry(r, r * 1.15, len, 6);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    g.applyQuaternion(q);
    g.translate((a.x + b.x) * 0.5, (a.y + b.y) * 0.5, (a.z + b.z) * 0.5);
    legGeos.push(g);
  };

  for (const sideZ of [-1, 1]) {
    const zHub = sideZ * 10.5;
    const zFoot = sideZ * 24.5;
    makeStrut(new THREE.Vector3(-42, 6, zFoot), new THREE.Vector3(0, hubY, zHub), 1.9);
    makeStrut(new THREE.Vector3(42, 6, zFoot), new THREE.Vector3(0, hubY, zHub), 1.9);
    // Horizontal collar cross-brace
    makeStrut(new THREE.Vector3(-23, 47, (zFoot + zHub) * 0.5), new THREE.Vector3(23, 47, (zFoot + zHub) * 0.5), 1.1);
  }
  // Hub axle
  makeStrut(new THREE.Vector3(0, hubY, -12.5), new THREE.Vector3(0, hubY, 12.5), 3.4);
  const legGeo = mergeGeometriesSimple(legGeos);
  grp.add(new THREE.Mesh(legGeo, steelMat));
  disposables.push(legGeo);

  // Rotating wheel assembly centered at (0, hubY, 0)
  const wheel = new THREE.Group();
  wheel.position.set(0, hubY, 0);
  grp.add(wheel);

  // Twin outer rim rings + diagonal truss bracing + radial cable spokes merged into 1 geometry!
  const trussGeos: THREE.BufferGeometry[] = [];
  const rimA = new THREE.TorusGeometry(radius, 0.95, 8, 84);
  rimA.translate(0, 0, -rimHalfZ);
  const rimB = new THREE.TorusGeometry(radius, 0.95, 8, 84);
  rimB.translate(0, 0, rimHalfZ);
  const innerRimA = new THREE.TorusGeometry(radius - 5.2, 0.58, 6, 84);
  innerRimA.translate(0, 0, -rimHalfZ);
  const innerRimB = new THREE.TorusGeometry(radius - 5.2, 0.58, 6, 84);
  innerRimB.translate(0, 0, rimHalfZ);
  trussGeos.push(rimA, rimB, innerRimA, innerRimB);

  const numNodes = 56;
  const addTrussRod = (a: THREE.Vector3, b: THREE.Vector3, r: number) => {
    const dir = new THREE.Vector3().subVectors(b, a);
    const len = dir.length();
    const g = new THREE.CylinderGeometry(r, r, len, 4);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize()));
    g.translate((a.x + b.x) * 0.5, (a.y + b.y) * 0.5, (a.z + b.z) * 0.5);
    trussGeos.push(g);
  };

  for (let i = 0; i < numNodes; i++) {
    const a0 = (i / numNodes) * Math.PI * 2;
    const a1 = ((i + 1) / numNodes) * Math.PI * 2;
    const c0 = Math.cos(a0), s0 = Math.sin(a0);
    const c1 = Math.cos(a1), s1 = Math.sin(a1);

    // Cross rungs & diagonal bracing between twin rim rings
    addTrussRod(
      new THREE.Vector3(c0 * radius, s0 * radius, -rimHalfZ),
      new THREE.Vector3(c0 * radius, s0 * radius, rimHalfZ),
      0.34,
    );
    addTrussRod(
      new THREE.Vector3(c0 * radius, s0 * radius, -rimHalfZ),
      new THREE.Vector3(c1 * radius, s1 * radius, rimHalfZ),
      0.22,
    );
    // Radial ladder struts to inner rim
    addTrussRod(
      new THREE.Vector3(c0 * (radius - 5.2), s0 * (radius - 5.2), -rimHalfZ),
      new THREE.Vector3(c0 * radius, s0 * radius, -rimHalfZ),
      0.28,
    );
    addTrussRod(
      new THREE.Vector3(c0 * (radius - 5.2), s0 * (radius - 5.2), rimHalfZ),
      new THREE.Vector3(c0 * radius, s0 * radius, rimHalfZ),
      0.28,
    );

    // Tension cable spokes every 2nd node
    if (i % 2 === 0) {
      addTrussRod(
        new THREE.Vector3(c0 * 3.0, s0 * 3.0, -rimHalfZ - 1.5),
        new THREE.Vector3(c0 * (radius - 5.2), s0 * (radius - 5.2), -rimHalfZ),
        0.16,
      );
      addTrussRod(
        new THREE.Vector3(c0 * 3.0, s0 * 3.0, rimHalfZ + 1.5),
        new THREE.Vector3(c0 * (radius - 5.2), s0 * (radius - 5.2), rimHalfZ),
        0.16,
      );
    }
  }
  const wheelFrameGeo = mergeGeometriesSimple(trussGeos);
  wheel.add(new THREE.Mesh(wheelFrameGeo, steelMat));
  disposables.push(wheelFrameGeo);


  // 28 Glass passenger capsules as 2 InstancedMeshes (cuts 56 draw calls -> 2!), counter-rotated upright!
  const capsuleBodyGeo = new THREE.CapsuleGeometry(2.3, 4.4, 5, 10);
  capsuleBodyGeo.rotateX(Math.PI * 0.5);
  const capsuleGlowGeo = new THREE.BoxGeometry(2.4, 0.45, 5.2);
  capsuleGlowGeo.translate(0, -1.25, 0);

  const capsuleGlassMat = new THREE.MeshStandardMaterial({
    color: 0x8fb0bd,
    roughness: 0.12,
    metalness: 0.85,
  });
  const capsuleFloorMat = painted(0xe8e6e0, 0.5);
  disposables.push(capsuleBodyGeo, capsuleGlowGeo, capsuleGlassMat, capsuleFloorMat);

  const capsuleCount = 28;
  const capsuleBodies = new THREE.InstancedMesh(capsuleBodyGeo, capsuleGlassMat, capsuleCount);
  const capsuleFloors = new THREE.InstancedMesh(capsuleGlowGeo, capsuleFloorMat, capsuleCount);
  const capRadius = radius + 3.0;
  const capAngles = new Float32Array(capsuleCount);
  for (let i = 0; i < capsuleCount; i++) {
    capAngles[i] = (i / capsuleCount) * Math.PI * 2;
  }
  wheel.add(capsuleBodies, capsuleFloors);

  const capDummy = new THREE.Object3D();
  const update = (time: number) => {
    const angle = time * 0.045;
    wheel.rotation.z = angle;
    for (let i = 0; i < capsuleCount; i++) {
      const a = capAngles[i];
      capDummy.position.set(Math.cos(a) * capRadius, Math.sin(a) * capRadius, 0);
      capDummy.rotation.set(0, 0, -angle);
      capDummy.scale.set(1, 1, 1);
      capDummy.updateMatrix();
      capsuleBodies.setMatrixAt(i, capDummy.matrix);
      capsuleFloors.setMatrixAt(i, capDummy.matrix);
    }
    capsuleBodies.instanceMatrix.needsUpdate = true;
    capsuleFloors.instanceMatrix.needsUpdate = true;
  };

  return { group: grp, update };
}

// =========================================================================
// 4. ESPLANADE (Two rounded spiky domes — "the durians" + glazed podium)
// =========================================================================
function buildEsplanade(
  anchor: LandmarkAnchor,
  disposables: Array<{ dispose: () => void }>,
): THREE.Group {
  const grp = new THREE.Group();
  grp.name = 'landmark_esplanade';
  grp.position.set(anchor.x, 0, anchor.z);
  // Align podium & twin durian shells onto real OSM dome footprints when provided
  let domeSpecs: Array<{ x: number; z: number; yaw: number; rx: number; ry: number; rz: number }>;
  let podiumW = 148;
  let podiumD = 76;
  if (anchor.points && anchor.points.length >= 2) {
    const p0 = anchor.points[0];
    const p1 = anchor.points[1];
    const dx = p1.x - p0.x;
    const dz = p1.z - p0.z;
    const span = Math.hypot(dx, dz);
    // Align local +X axis from p0 -> p1 in world space (rotation.y maps +X to (cos y, 0, -sin y))
    grp.rotation.y = Math.atan2(-dz, dx);
    const halfSpan = span * 0.5;
    podiumW = span + 66;
    podiumD = 72;
    domeSpecs = [
      { x: -halfSpan, z: 0, yaw: 0.24, rx: 33, ry: 23.5, rz: 23.5 },
      { x: halfSpan, z: 0, yaw: -0.24, rx: 33, ry: 24.5, rz: 23.5 },
    ];
  } else {
    grp.rotation.y = anchor.yaw || 0.35;
    podiumW = 128;
    podiumD = 66;
    domeSpecs = [
      { x: -32, z: 3, yaw: -0.22, rx: 30, ry: 22.5, rz: 21.5 },
      { x: 32, z: -2, yaw: 0.28, rx: 31, ry: 23.5, rz: 22.0 },
    ];
  }

  // Podium: a stone plinth, a recessed glass hall behind slender columns, and two floating roof slabs
  const stoneMat = new THREE.MeshStandardMaterial({ color: 0xb8ad9a, roughness: 0.85 });
  const hallMat = new THREE.MeshStandardMaterial({ color: 0x3b4a4e, roughness: 0.12, metalness: 0.6 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0xd2cdc2, roughness: 0.7 });
  const slabs: Array<[THREE.Material, number, number, number, number]> = [
    [stoneMat, podiumW + 3, 0.9, podiumD + 3, 0.45],
    [hallMat, podiumW - 7, 5.6, podiumD - 7, 3.7],
    [roofMat, podiumW + 2, 0.7, podiumD + 2, 6.8],
    [hallMat, podiumW - 16, 2, podiumD - 14, 8.1],
    [roofMat, podiumW - 10, 0.5, podiumD - 8, 9.3],
  ];
  for (const [mat, w, h, d, y] of slabs) {
    const g = new THREE.BoxGeometry(w, h, d).translate(0, y, 0);
    grp.add(new THREE.Mesh(g, mat));
    disposables.push(g);
  }
  const columns: THREE.Matrix4[] = [];
  const mullions: THREE.Matrix4[] = [];
  const ring = (w: number, d: number, pitch: number, out: THREE.Matrix4[]) => {
    for (const [len, across, turn] of [[w, d, false], [d, w, true]] as const) {
      const n = Math.round(len / pitch);
      for (let i = 0; i <= n; i++) {
        for (const s of [-1, 1]) {
          const a = -len / 2 + (len * i) / n;
          const b = (s * across) / 2;
          out.push(new THREE.Matrix4().makeTranslation(turn ? b : a, 0, turn ? a : b));
        }
      }
    }
  };
  ring(podiumW - 1.5, podiumD - 1.5, 7.2, columns);
  ring(podiumW - 6.9, podiumD - 6.9, 2.4, mullions);
  for (const [list, r] of [[columns, 0.24], [mullions, 0.06]] as const) {
    const g = new THREE.CylinderGeometry(r, r, 5.7, 8).translate(0, 3.7, 0);
    const m = new THREE.InstancedMesh(g, roofMat, list.length);
    list.forEach((t, i) => m.setMatrixAt(i, t));
    grp.add(m);
    disposables.push(g, m);
  }
  disposables.push(stoneMat, hallMat, roofMat);

  // Inner dark glass shells for the two ovoid domes
  const innerGlassMat = new THREE.MeshStandardMaterial({
    color: 0x5f7478,
    roughness: 0.16,
    metalness: 0.85,
  });
  disposables.push(innerGlassMat);

  // Collect all sunshade spike matrices across BOTH domes into 1 single InstancedMesh!
  const spikeMatrices: THREE.Matrix4[] = [];
  const dummy = new THREE.Object3D();
  const upVec = new THREE.Vector3(0, 1, 0);
  const normalVec = new THREE.Vector3();
  const posVec = new THREE.Vector3();
  const domeQuat = new THREE.Quaternion();
  const spikeQuat = new THREE.Quaternion();

  const shellGeos: THREE.BufferGeometry[] = [];
  for (const d of domeSpecs) {
    const shellGeo = new THREE.SphereGeometry(1, 24, 14, 0, Math.PI * 2, 0, Math.PI * 0.52);
    shellGeo.scale(d.rx * 0.97, d.ry * 0.97, d.rz * 0.97);
    shellGeo.rotateY(d.yaw);
    shellGeo.translate(d.x, 8.2, d.z);
    shellGeos.push(shellGeo);

    domeQuat.setFromAxisAngle(upVec, d.yaw);

    // Fibonacci-ish latitude rings of crisp triangular aluminum durian spikes
    const rings = 9;
    for (let r = 0; r < rings; r++) {
      const phi = 0.16 + (r / (rings - 1)) * 1.24; // 0 = zenith, pi/2 = equator
      const sinP = Math.sin(phi);
      const cosP = Math.cos(phi);
      const count = Math.max(8, Math.round(sinP * 28));
      const offset = (r % 2) * (Math.PI / count);
      for (let k = 0; k < count; k++) {
        const theta = (k / count) * Math.PI * 2 + offset;
        const nx0 = sinP * Math.cos(theta);
        const ny0 = cosP;
        const nz0 = sinP * Math.sin(theta);

        posVec.set(nx0 * d.rx, ny0 * d.ry, nz0 * d.rz).applyQuaternion(domeQuat);
        posVec.x += d.x;
        posVec.y += 8.2;
        posVec.z += d.z;

        // Ovoid outward normal
        normalVec.set(nx0 / d.rx, ny0 / d.ry, nz0 / d.rz).normalize().applyQuaternion(domeQuat);
        spikeQuat.setFromUnitVectors(upVec, normalVec);

        dummy.position.copy(posVec);
        dummy.quaternion.copy(spikeQuat);
        // Subtle directional sunshade tilt!
        dummy.rotateZ(0.24);
        const s = 0.85 + 0.35 * sinP;
        dummy.scale.set(s, s * 1.1, s);
        dummy.updateMatrix();
        spikeMatrices.push(dummy.matrix.clone());
      }
    }
  }

  const mergedShells = mergeGeometriesSimple(shellGeos);
  grp.add(new THREE.Mesh(mergedShells, innerGlassMat));
  disposables.push(mergedShells);

  // Faceted metallic pyramid sunshade spike
  const spikeGeo = new THREE.ConeGeometry(2.65, 3.3, 3);
  spikeGeo.translate(0, 1.35, 0);
  const spikeMat = painted(0xb9b4a6, 0.34, 0.75);

  const spikes = new THREE.InstancedMesh(spikeGeo, spikeMat, spikeMatrices.length);
  for (let i = 0; i < spikeMatrices.length; i++) spikes.setMatrixAt(i, spikeMatrices[i]);
  spikes.instanceMatrix.needsUpdate = true;
  grp.add(spikes);
  disposables.push(spikeGeo, spikeMat);

  return grp;
}

// =========================================================================
// 5. MERLION (Sculpted lion-head fish-body + animated arcing water jet!)
// =========================================================================
function buildMerlion(
  anchor: LandmarkAnchor,
  disposables: Array<{ dispose: () => void }>,
  timeUniforms: Array<{ value: number }>,
): { group: THREE.Group; update: (t: number) => void } {
  const grp = new THREE.Group();
  grp.name = 'landmark_merlion';
  grp.position.set(anchor.x, 0, anchor.z);
  // types.ts convention: yaw faces -Z; statue + water jet face local +Z, so add PI to aim across Marina Bay!
  grp.rotation.y = (anchor.yaw ?? -Math.PI * 0.5) + Math.PI;

  // Local +Z faces outward over Marina Bay water!
  // Stepped wave promontory plinth rising from waterY (-2.2) to +3.2 m
  const plinthMat = new THREE.MeshStandardMaterial({
    color: 0xbab5aa,
    roughness: 0.52,
    metalness: 0.32,
  });
  const base1 = new THREE.CylinderGeometry(11.5, 13.0, 3.6, 20);
  base1.translate(0, -0.5, 0);
  const base2 = new THREE.CylinderGeometry(7.2, 8.8, 2.4, 20);
  base2.translate(0, 2.2, -0.6);
  const plinthGeo = mergeGeometriesSimple([base1, base2]);
  grp.add(new THREE.Mesh(plinthGeo, plinthMat));
  disposables.push(plinthGeo, plinthMat);

  // Plinth rim
  const ringGeo = new THREE.TorusGeometry(7.6, 0.22, 6, 36);
  ringGeo.rotateX(Math.PI * 0.5);
  ringGeo.translate(0, 3.35, -0.6);
  const ledgeMat = painted(0xc9c3b6, 0.7);
  grp.add(new THREE.Mesh(ringGeo, ledgeMat));
  disposables.push(ringGeo, ledgeMat);

  // Sculpted Merlion monument (scaled cleanly ~13.5 m tall above plinth for heroic readability)
  const stoneParts: THREE.BufferGeometry[] = [];
  // Sweeping arched fish torso (curved along spine from tail at -Z curling up toward neck at +Z)
  const spineCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 3.4, -3.2),
    new THREE.Vector3(0, 4.6, -2.0),
    new THREE.Vector3(0, 7.2, -1.4),
    new THREE.Vector3(0, 10.6, -0.2),
    new THREE.Vector3(0, 13.2, 1.0),
  ]);
  const torso = new THREE.TubeGeometry(spineCurve, 18, 1.85, 10, false);
  // Taper tube vertices smoothly for fish tail -> robust chest
  const tPos = torso.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < tPos.count; i++) {
    const y = tPos.getY(i);
    const t = Math.max(0, Math.min(1, (y - 3.4) / 9.8));
    const scale = 1.35 - t * 0.42 + Math.sin(t * Math.PI) * 0.22;
    const center = spineCurve.getPoint(t);
    tPos.setX(i, center.x + (tPos.getX(i) - center.x) * scale);
  }
  torso.computeVertexNormals();
  stoneParts.push(torso);

  // Curling fish tail fin fan
  const tailFan = new THREE.ConeGeometry(2.6, 3.8, 5);
  tailFan.scale(0.32, 1.0, 1.25);
  tailFan.rotateX(-0.95);
  tailFan.translate(0, 4.2, -4.4);
  stoneParts.push(tailFan);

  // Flowing sculpted lion mane crown (radial ring of swept wedge fins)
  for (let i = 0; i < 11; i++) {
    const ang = (i / 11) * Math.PI * 2;
    const m = new THREE.ConeGeometry(0.95, 3.4, 4);
    m.scale(0.75, 1.0, 1.2);
    m.rotateX(-0.55);
    m.rotateZ(ang);
    m.translate(Math.sin(ang) * 1.9, 13.5 + Math.cos(ang) * 1.6, 0.2);
    stoneParts.push(m);
  }

  // Head cranium & fierce open snout
  const head = new THREE.DodecahedronGeometry(2.05, 1);
  head.scale(0.92, 1.05, 1.15);
  head.translate(0, 14.1, 1.3);
  stoneParts.push(head);

  const snout = new THREE.BoxGeometry(1.75, 1.15, 1.9);
  snout.translate(0, 13.9, 2.8);
  stoneParts.push(snout);

  const jaw = new THREE.BoxGeometry(1.5, 0.58, 1.65);
  jaw.rotateX(0.28);
  jaw.translate(0, 13.0, 2.65);
  stoneParts.push(jaw);

  const statueGeo = mergeGeometriesSimple(stoneParts);
  const statueMat = new THREE.MeshStandardMaterial({
    color: 0xeeeae0,
    roughness: 0.36,
    metalness: 0.14,
  });
  grp.add(new THREE.Mesh(statueGeo, statueMat));
  disposables.push(statueGeo, statueMat);

  // ----- Animated Arcing Crystalline Water Jet -----
  const mouth = new THREE.Vector3(0, 13.45, 3.7);
  const splashZ = 27.5;
  const splashY = -2.18;
  const jetPts: THREE.Vector3[] = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    const z = mouth.z + (splashZ - mouth.z) * t;
    const y = mouth.y + 1.8 * t - (mouth.y + 1.8 - splashY) * t * t;
    jetPts.push(new THREE.Vector3(0, y, z));
  }
  const jetCurve = new THREE.CatmullRomCurve3(jetPts);
  const jetGeo = new THREE.TubeGeometry(jetCurve, 36, 0.48, 8, false);
  // Flare stream width naturally as water sprays outward into the bay!
  const jPos = jetGeo.attributes.position as THREE.BufferAttribute;
  const jUv = jetGeo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < jPos.count; i++) {
    const t = jUv.getX(i);
    const c = jetCurve.getPoint(t);
    const widen = 0.55 + t * 1.95;
    jPos.setXYZ(
      i,
      c.x + (jPos.getX(i) - c.x) * widen,
      c.y + (jPos.getY(i) - c.y) * widen,
      c.z + (jPos.getZ(i) - c.z) * widen,
    );
  }
  jetGeo.computeVertexNormals();

  const uTime = { value: 0 };
  timeUniforms.push(uTime);
  const jetMat = new THREE.ShaderMaterial({
    uniforms: { ...sunUniforms, uTime },
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform sampler2D uNoise;
      varying vec2 vUv;
      void main() {
        float strands = texture2D(uNoise, vec2(vUv.y * 0.6, vUv.x * 0.5 - uTime * 0.55)).g;
        float a = smoothstep(0.30, 0.75, strands) * mix(0.95, 0.45, vUv.x) * smoothstep(0.0, 0.03, vUv.x) * smoothstep(1.0, 0.9, vUv.x);
        gl_FragColor = vec4(vec3(1.05, 1.04, 1.02), a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  grp.add(new THREE.Mesh(jetGeo, jetMat));
  disposables.push(jetGeo, jetMat);

  // Fine droplet spray particles cycling along parabolic jet arc
  const dropCount = 48;
  const dropGeo = new THREE.SphereGeometry(0.18, 5, 4);
  const dropMat = painted(0xffffff, 0.3);
  const droplets = new THREE.InstancedMesh(dropGeo, dropMat, dropCount);
  grp.add(droplets);
  disposables.push(dropGeo, dropMat);

  // Animated expanding concentric bay splash ripple plane where the water hits y = -2.14
  const rippleGeo = new THREE.PlaneGeometry(24, 24);
  rippleGeo.rotateX(-Math.PI * 0.5);
  const rippleMat = new THREE.ShaderMaterial({
    uniforms: { uTime },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vLocal;
      void main() {
        vLocal = position.xz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vLocal;
      void main() {
        float r = length(vLocal) / 11.5;
        if (r > 1.0) discard;
        float acc = 0.0;
        for (int i = 0; i < 3; i++) {
          float phase = fract(uTime * 0.65 + float(i) * 0.3333);
          float ringR = 0.08 + phase * 0.88;
          float width = 0.035 + phase * 0.045;
          float rd = (r - ringR) / width;
          float ring = exp(-(rd * rd));
          acc += ring * (1.0 - phase) * (1.0 - phase);
        }
        float splashCore = exp(-r * r * 36.0) * (0.65 + 0.35 * sin(uTime * 19.0));
        float intensity = acc * 0.85 + splashCore;
        gl_FragColor = vec4(vec3(0.95), clamp(intensity * 0.5, 0.0, 0.8));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const rippleMesh = new THREE.Mesh(rippleGeo, rippleMat);
  rippleMesh.position.set(0, -2.12, splashZ);
  grp.add(rippleMesh);
  disposables.push(rippleGeo, rippleMat);

  const dummy = new THREE.Object3D();
  const pt = new THREE.Vector3();

  const update = (time: number) => {
    for (let i = 0; i < dropCount; i++) {
      const t = (i / dropCount + time * 0.85) % 1.0;
      jetCurve.getPoint(t, pt);
      const spread = (0.25 + t * 1.6);
      const jitterX = Math.sin(i * 17.3 + time * 5.0) * spread;
      const jitterY = Math.cos(i * 11.7 + time * 4.2) * spread * 0.6;
      const s = 0.6 + t * 1.1;
      dummy.position.set(pt.x + jitterX, pt.y + jitterY, pt.z);
      dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      droplets.setMatrixAt(i, dummy.matrix);
    }
    droplets.instanceMatrix.needsUpdate = true;
  };

  return { group: grp, update };
}

// =========================================================================
// 6. SUPERTREE GROVE (Flared hyperbolic steel-trellis trunks + planted crowns)
// =========================================================================
function buildSupertrees(
  anchor: LandmarkAnchor,
  disposables: Array<{ dispose: () => void }>,
  timeUniforms: Array<{ value: number }>,
): THREE.Group {
  const grp = new THREE.Group();
  grp.name = 'landmark_supertrees';

  let treePoints: Array<{ x: number; z: number; h: number }> = [];
  if (anchor.points && anchor.points.length >= 4) {
    treePoints = anchor.points.slice(0, 12).map((p, idx) => ({
      x: p.x,
      z: p.z,
      h: Math.max(25, Math.min(54, p.height ?? (idx === 0 ? 50 : 28 + (idx % 4) * 6))),
    }));
  } else {
    const offsets: Array<[number, number, number]> = [
      [0, 0, 50],
      [-34, 22, 42],
      [32, -16, 40],
      [-58, -14, 32],
      [54, 18, 34],
      [-16, -42, 30],
      [18, 42, 36],
      [72, -32, 27],
      [-74, 34, 28],
    ];
    treePoints = offsets.map(([ox, oz, h]) => ({
      x: anchor.x + ox,
      z: anchor.z + oz,
      h,
    }));
  }

  // Build normalized flared hyperbolic Supertree trunk geometry (height = 1.0)
  const lathePts: THREE.Vector2[] = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    // Narrow graceful waist near t=0.42 flaring dramatically at crown!
    const waist = 0.085 + 0.075 * Math.pow((t - 0.42) * 1.9, 2);
    const canopyFlare = t > 0.72 ? Math.pow((t - 0.72) / 0.28, 1.8) * 0.34 : 0;
    lathePts.push(new THREE.Vector2(waist + canopyFlare, t));
  }
  const trunkGeo = new THREE.LatheGeometry(lathePts, 14);
  const canopyRingGeo = new THREE.TorusGeometry(0.47, 0.022, 6, 28);
  canopyRingGeo.rotateX(Math.PI * 0.5);
  canopyRingGeo.translate(0, 0.99, 0);

  const canopyCapGeo = new THREE.CylinderGeometry(0.48, 0.34, 0.06, 18, 1, true);
  canopyCapGeo.translate(0, 0.96, 0);

  const trunkMat = painted(0x6e4a52, 0.6, 0.1);
  trunkMat.side = THREE.DoubleSide;

  const ringMat = painted(0x8a5a66, 0.5, 0.3);

  const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, treePoints.length);
  const ringMesh = new THREE.InstancedMesh(canopyRingGeo, ringMat, treePoints.length);
  const capMesh = new THREE.InstancedMesh(canopyCapGeo, trunkMat, treePoints.length);

  const dummy = new THREE.Object3D();
  for (let i = 0; i < treePoints.length; i++) {
    const t = treePoints[i];
    dummy.position.set(t.x, 0, t.z);
    dummy.rotation.set(0, i * 0.7, 0);
    dummy.scale.set(t.h * 0.88, t.h, t.h * 0.88);
    dummy.updateMatrix();
    trunkMesh.setMatrixAt(i, dummy.matrix);
    ringMesh.setMatrixAt(i, dummy.matrix);
    capMesh.setMatrixAt(i, dummy.matrix);
  }
  trunkMesh.instanceMatrix.needsUpdate = true;
  ringMesh.instanceMatrix.needsUpdate = true;
  capMesh.instanceMatrix.needsUpdate = true;
  grp.add(trunkMesh, ringMesh, capMesh);
  disposables.push(trunkGeo, canopyRingGeo, canopyCapGeo, trunkMat, ringMat);

  // Delicate suspended OCBC-style Skyway arc between the two tallest trees
  if (treePoints.length >= 2) {
    const sorted = treePoints.slice().sort((a, b) => b.h - a.h);
    const tA = sorted[0];
    const tB = sorted[1];
    const mid = new THREE.Vector3(
      (tA.x + tB.x) * 0.5,
      Math.min(tA.h, tB.h) * 0.52,
      (tA.z + tB.z) * 0.5,
    );
    const skyCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(tA.x, tA.h * 0.58, tA.z),
      mid,
      new THREE.Vector3(tB.x, tB.h * 0.58, tB.z),
    ]);
    const skyGeo = new THREE.TubeGeometry(skyCurve, 20, 0.52, 5, false);
    const skyMat = painted(0xc8b23a, 0.5);
    grp.add(new THREE.Mesh(skyGeo, skyMat));
    disposables.push(skyGeo, skyMat);
  }

  return grp;
}

export function buildLandmarks(anchors: LandmarkAnchor[]): LandmarksHandle {
  const group = new THREE.Group();
  group.name = 'singaporeLandmarks';

  const disposables: Array<{ dispose: () => void }> = [];
  const timeUniforms: Array<{ value: number }> = [];
  const updaters: Array<(t: number) => void> = [];

  for (const anchor of anchors) {
    switch (anchor.key) {
      case 'mbs':
        group.add(buildMBS(anchor, disposables, timeUniforms));
        break;
      case 'artscience':
        group.add(buildArtScience(anchor, disposables));
        break;
      case 'flyer': {
        const f = buildFlyer(anchor, disposables, timeUniforms);
        group.add(f.group);
        updaters.push(f.update);
        break;
      }
      case 'esplanade':
        group.add(buildEsplanade(anchor, disposables));
        break;
      case 'merlion': {
        const m = buildMerlion(anchor, disposables, timeUniforms);
        group.add(m.group);
        updaters.push(m.update);
        break;
      }
      case 'supertrees':
        group.add(buildSupertrees(anchor, disposables, timeUniforms));
        break;
      case 'gopuram':
        group.add(buildGopuram(anchor, disposables));
        break;
      case 'relic-temple':
        group.add(buildRelicTemple(anchor, disposables));
        break;
    }
  }

  const update = (time: number) => {
    for (let i = 0; i < timeUniforms.length; i++) {
      timeUniforms[i].value = time;
    }
    for (let i = 0; i < updaters.length; i++) {
      updaters[i](time);
    }
  };

  group.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const mat = o.material as THREE.Material;
    if (mat instanceof THREE.MeshStandardMaterial) patchDaylight(mat);
    // The Flyer turns and the Merlion's jet moves, so neither belongs in the baked shadow map
    if (!mat.transparent && !(o instanceof THREE.InstancedMesh && o.count === 48)) castsShadow(o, LAYER_CITY_CASTER);
  });

  // Run initial frame pose so Flyer capsules & Merlion spray sit cleanly on frame 0
  update(0);

  const dispose = () => {
    for (const d of disposables) d.dispose();
  };

  return { group, update, dispose };
}
