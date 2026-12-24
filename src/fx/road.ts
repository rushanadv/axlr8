import * as THREE from 'three';
import { DAYLIGHT_GLSL, patchDaylight, sunUniforms } from '../world/atmosphere';
import type { CityData, CityRoad, QualityTier, RoutePoint } from '../types';
import type { PlanarReflection } from './planarReflection';

export interface RoadSystem {
  group: THREE.Group;
  setQuality: (tier: QualityTier) => void;
  update: (carPos?: THREE.Vector3, carYaw?: number) => void;
  dispose: () => void;
}

const ROAD_VERT = /* glsl */ `
  attribute vec4 aRoadMeta; // x: isRoute (1/0), y: halfWidth (m), z: curvature (rad/m), w: isBridge (1/0)

  uniform mat4 uReflMatrix;

  varying vec3 vWorldPos;
  varying vec2 vRoadUv;     // x: -1..1 across width, y: arc length s (m)
  varying vec4 vRoadMeta;
  varying vec4 vReflCoord;

  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    vRoadUv = uv;
    vRoadMeta = aRoadMeta;
    vReflCoord = uReflMatrix * worldPos;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const ROAD_FRAG = /* glsl */ `
  ${DAYLIGHT_GLSL}
  uniform sampler2D uReflMap;
  uniform float uUsePlanar;
  uniform float uRouteLength;
  uniform vec3 uCarPos;
  uniform float uCarYaw;

  varying vec3 vWorldPos;
  varying vec2 vRoadUv;
  varying vec4 vRoadMeta;
  varying vec4 vReflCoord;

  float band(float coord, float center, float halfW, float fw) {
    float d = abs(coord - center);
    return 1.0 - smoothstep(halfW - fw, halfW + fw, d);
  }

  void main() {
    float isRoute = vRoadMeta.x;
    float halfW = max(vRoadMeta.y, 2.0);
    float x = vRoadUv.x * halfW;       // metres from the centreline
    float ax = abs(x);
    float s = vRoadUv.y;               // metres along the road
    float xFw = max(fwidth(x), 0.004);
    float sFw = max(fwidth(s), 0.004);
    vec2 wp = vWorldPos.xz;
    vec3 v = normalize(cameraPosition - vWorldPos);

    vec4 big = texture2D(uNoise, wp * 0.0093);
    vec4 mid = texture2D(uNoise, wp * 0.083);
    vec4 fine = texture2D(uNoise, wp * 0.71);
    vec4 grit = texture2D(uNoise, wp * 2.9);

    // Sun-bleached asphalt with aggregate, darker resurfaced panels and polished wheel tracks
    vec3 albedo = mix(vec3(0.105, 0.102, 0.098), vec3(0.165, 0.158, 0.148), big.a * 0.7 + mid.b * 0.3);
    float stones = grit.r * 0.6 + fine.r * 0.4;
    albedo *= 0.62 + 0.76 * stones;
    float panel = smoothstep(0.60, 0.61, texture2D(uNoise, vec2(floor(s / 23.0) * 0.137, floor((x + halfW) / 3.4) * 0.31)).r);
    albedo *= 1.0 - 0.20 * panel;
    float lane = halfW > 6.0 ? halfW / 2.0 : halfW;
    float inLane = abs(mod(ax, lane) - lane * 0.5);
    float track = exp(-pow((inLane - 0.80) / 0.34, 2.0));
    albedo *= 1.0 - 0.17 * track * (0.5 + big.b);
    float oil = exp(-pow(inLane / 0.45, 2.0)) * smoothstep(0.45, 0.75, texture2D(uNoise, vec2(x * 0.05, s * 0.012)).b);
    albedo *= 1.0 - 0.22 * oil;
    // Hairline cracks sealed with tar
    float crack = abs(texture2D(uNoise, wp * 0.021 + mid.ba * 0.03).b - 0.5);
    float crackFw = fwidth(crack);
    float seal = (1.0 - smoothstep(0.003, 0.004 + crackFw, crack)) * smoothstep(0.55, 0.62, big.b) * clamp(0.006 / max(crackFw, 0.001), 0.0, 1.0);
    albedo = mix(albedo, vec3(0.030), seal * 0.75);
    float edgeDust = smoothstep(halfW - 1.1, halfW, ax);
    albedo = mix(albedo, vec3(0.24, 0.21, 0.17), edgeDust * 0.45 * (0.4 + mid.b));

    float rough = 0.86 - 0.16 * track - 0.2 * oil;

    // Paint: Singapore's double yellow kerb lines, white lane dashes
    vec3 paint = vec3(0.0);
    float mask = 0.0;
    if (isRoute > 0.5) {
      float yellow = max(band(ax, halfW - 0.55, 0.055, xFw), band(ax, halfW - 0.80, 0.055, xFw));
      paint = vec3(0.62, 0.40, 0.045);
      mask = yellow;
      float dash = smoothstep(0.0, 0.05, fract(s / 8.0)) * (1.0 - smoothstep(0.38, 0.40, fract(s / 8.0)));
      float laneLine = band(ax, lane, 0.065, xFw) * dash * step(lane + 1.0, halfW);
      float centre = band(ax, 0.0, 0.065, xFw) * dash;
      float white = max(laneLine, centre);
      paint = mix(paint, vec3(0.66, 0.65, 0.61), white);
      mask = max(mask, white);

      // Painted red and white kerbing through the tight corners
      float corner = smoothstep(0.0095, 0.016, abs(vRoadMeta.z));
      float kerb = smoothstep(halfW - 0.46, halfW - 0.44, ax) * corner;
      vec3 kerbCol = mix(vec3(0.50, 0.035, 0.025), vec3(0.70, 0.69, 0.66), smoothstep(0.5 - sFw, 0.5 + sFw, abs(fract(s / 3.0) - 0.5) * 2.0));
      paint = mix(paint, kerbCol, kerb);
      mask = max(mask, kerb);

      float sWrap = min(s, max(0.0, uRouteLength - s));
      if (sWrap < 1.8) {
        float checker = mod(floor((x + 40.0) / 0.9) + floor(s / 0.9 + 40.0), 2.0);
        paint = mix(vec3(0.02), vec3(0.72), checker);
        mask = 1.0;
      }
    } else {
      mask = band(ax, 0.0, 0.06, xFw) * step(0.55, fract(s / 9.0)) * 0.8;
      paint = vec3(0.60, 0.59, 0.55);
    }
    float worn = mask * smoothstep(0.16, 0.42, stones * 0.6 + big.b * 0.5);
    albedo = mix(albedo, paint * (0.78 + 0.3 * stones), worn * 0.92);

    // A few damp patches left by the dawn shower: darker, smoother, and reflective
    float damp = isRoute * smoothstep(0.585, 0.66, texture2D(uNoise, wp * 0.0061 + 0.4).a + (mid.b - 0.5) * 0.16 + edgeDust * 0.03);
    float pool = damp * smoothstep(0.50, 0.62, mid.b * 0.6 + big.b * 0.4 + 0.06 * edgeDust);
    albedo *= 1.0 - 0.48 * damp;
    rough = mix(rough, 0.34, damp);

    float near = 1.0 - smoothstep(12.0, 60.0, distance(cameraPosition, vWorldPos));
    vec3 n = normalize(vec3((grit.r - 0.5) * 0.30 * near, 1.0, (fine.r - 0.5) * 0.30 * near));
    n = normalize(mix(n, vec3(0.0, 1.0, 0.0), pool));

    float vis = sunVisibility(vWorldPos, vec3(0.0, 1.0, 0.0));
    float ao = 1.0;
    vec2 toFrag = wp - uCarPos.xz;
    if (dot(toFrag, toFrag) < 40.0) {
      // Contact shading under the sills and tyres
      vec2 fwd = vec2(-sin(uCarYaw), -cos(uCarYaw));
      vec2 q = abs(vec2(dot(toFrag, vec2(-fwd.y, fwd.x)), dot(toFrag, fwd)));
      vec2 o = max(q - vec2(0.80, 2.02), 0.0);
      ao = 1.0 - 0.86 * exp(-dot(o, o) * 9.0);
    }
    vec3 col = daylight(albedo, n, v, rough, 0.04, vis, ao);

    float fres = 0.02 + 0.98 * pow(1.0 - max(v.y, 0.0), 5.0);
    float mirror = fres * mix(damp * 0.32, 0.95, pool);
    if (mirror > 0.004) {
      vec3 refl = skyRadiance(reflect(-v, n));
      if (uUsePlanar > 0.5 && vReflCoord.w > 0.05) {
        vec2 uv = vReflCoord.xy / vReflCoord.w + n.xz * 0.05;
        float blur = mix(0.022, 0.002, pool);
        refl = vec3(0.0);
        for (int i = 0; i < 5; i++) {
          refl += texture2D(uReflMap, clamp(uv + vec2(0.0, (float(i) - 2.0) * blur), 0.002, 0.998)).rgb;
        }
        refl = min(refl / 5.0, vec3(6.0));
      }
      col = mix(col, refl, mirror * ao);
    }

    gl_FragColor = vec4(min(max(aerial(col, vWorldPos), 0.0), vec3(20.0)), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** Build a smooth closed ribbon BufferGeometry from the racing route centerline. */
function buildRouteGeometry(route: RoutePoint[], routeLength: number, y: number): THREE.BufferGeometry {
  const n = route.length;
  const positions = new Float32Array((n + 1) * 2 * 3);
  const normals = new Float32Array((n + 1) * 2 * 3);
  const uvs = new Float32Array((n + 1) * 2 * 2);
  const meta = new Float32Array((n + 1) * 2 * 4);
  const indices = new Uint32Array(n * 6);

  for (let i = 0; i <= n; i++) {
    const pt = route[i % n];
    const s = i === n ? routeLength : pt.s;
    const hw = Math.max(pt.halfWidth, 8.0);

    // Right vector matching src/types.ts: forward (tx, tz) -> right (-tz, tx).
    const rx = -pt.tz;
    const rz = pt.tx;

    const lx = pt.x - rx * hw;
    const lz = pt.z - rz * hw;
    const rxp = pt.x + rx * hw;
    const rzp = pt.z + rz * hw;

    const vBase = i * 2;
    const pIdx = vBase * 3;
    positions[pIdx + 0] = lx;
    positions[pIdx + 1] = y;
    positions[pIdx + 2] = lz;
    positions[pIdx + 3] = rxp;
    positions[pIdx + 4] = y;
    positions[pIdx + 5] = rzp;

    normals[pIdx + 0] = 0;
    normals[pIdx + 1] = 1;
    normals[pIdx + 2] = 0;
    normals[pIdx + 3] = 0;
    normals[pIdx + 4] = 1;
    normals[pIdx + 5] = 0;

    const uvIdx = vBase * 2;
    uvs[uvIdx + 0] = -1;
    uvs[uvIdx + 1] = s;
    uvs[uvIdx + 2] = 1;
    uvs[uvIdx + 3] = s;

    const mIdx = vBase * 4;
    const isBridge = pt.bridge ? 1 : 0;
    meta[mIdx + 0] = 1;
    meta[mIdx + 1] = hw;
    meta[mIdx + 2] = pt.curvature;
    meta[mIdx + 3] = isBridge;
    meta[mIdx + 4] = 1;
    meta[mIdx + 5] = hw;
    meta[mIdx + 6] = pt.curvature;
    meta[mIdx + 7] = isBridge;

    if (i < n) {
      const l0 = vBase;
      const r0 = vBase + 1;
      const l1 = vBase + 2;
      const r1 = vBase + 3;
      const iIdx = i * 6;
      // CCW winding facing +Y: (right) x (forward) = +Y.
      indices[iIdx + 0] = l0;
      indices[iIdx + 1] = r0;
      indices[iIdx + 2] = r1;
      indices[iIdx + 3] = l0;
      indices[iIdx + 4] = r1;
      indices[iIdx + 5] = l1;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('aRoadMeta', new THREE.BufferAttribute(meta, 4));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  return geo;
}

/** Build a merged dark bridge underside fascia strictly along pt.bridge === true spans. */
function buildBridgeSkirtGeometry(route: RoutePoint[], topY: number, bottomY: number): THREE.BufferGeometry | null {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const n = route.length;

  const pushQuad = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number,
    nx: number, ny: number, nz: number,
  ) => {
    const base = positions.length / 3;
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz);
    for (let k = 0; k < 4; k++) normals.push(nx, ny, nz);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  for (let i = 0; i < n; i++) {
    const p0 = route[i];
    const p1 = route[(i + 1) % n];
    if (!p0.bridge && !p1.bridge) continue;

    const hw0 = Math.max(p0.halfWidth, 8.0) + 0.3;
    const hw1 = Math.max(p1.halfWidth, 8.0) + 0.3;
    const r0x = -p0.tz;
    const r0z = p0.tx;
    const r1x = -p1.tz;
    const r1z = p1.tx;

    const l0x = p0.x - r0x * hw0;
    const l0z = p0.z - r0z * hw0;
    const r0px = p0.x + r0x * hw0;
    const r0pz = p0.z + r0z * hw0;

    const l1x = p1.x - r1x * hw1;
    const l1z = p1.z - r1z * hw1;
    const r1px = p1.x + r1x * hw1;
    const r1pz = p1.z + r1z * hw1;

    // Left outer face (normal points -right)
    pushQuad(
      l0x, bottomY, l0z,
      l1x, bottomY, l1z,
      l1x, topY, l1z,
      l0x, topY, l0z,
      -r0x, 0, -r0z,
    );
    // Right outer face (normal points +right)
    pushQuad(
      r1px, bottomY, r1pz,
      r0px, bottomY, r0pz,
      r0px, topY, r0pz,
      r1px, topY, r1pz,
      r0x, 0, r0z,
    );
    // Underside face (normal points -Y)
    pushQuad(
      r0px, bottomY, r0pz,
      r1px, bottomY, r1pz,
      l1x, bottomY, l1z,
      l0x, bottomY, l0z,
      0, -1, 0,
    );
  }

  if (positions.length === 0) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/** Merge all secondary drivable (non-route, non-elevated) road polylines into one draw call. */
function buildSecondaryRoadsGeometry(roads: CityRoad[], y: number): THREE.BufferGeometry | null {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const meta: number[] = [];
  const indices: number[] = [];

  for (const road of roads) {
    const pts = road.points;
    const count = Math.floor(pts.length / 2);
    if (count < 2) continue;

    const hw = Math.max(road.width * 0.5, 2.2);
    const isBridge = road.bridge ? 1 : 0;
    const baseVertex = positions.length / 3;
    let s = 0;

    // Precompute normalized segment tangents.
    const segTx: number[] = [];
    const segTz: number[] = [];
    const segLen: number[] = [];
    for (let i = 0; i < count - 1; i++) {
      const dx = pts[(i + 1) * 2] - pts[i * 2];
      const dz = pts[(i + 1) * 2 + 1] - pts[i * 2 + 1];
      const len = Math.hypot(dx, dz);
      segLen.push(len);
      if (len > 1e-4) {
        segTx.push(dx / len);
        segTz.push(dz / len);
      } else {
        segTx.push(i > 0 ? segTx[i - 1] : 0);
        segTz.push(i > 0 ? segTz[i - 1] : -1);
      }
    }

    for (let i = 0; i < count; i++) {
      const x = pts[i * 2];
      const z = pts[i * 2 + 1];
      if (i > 0) s += segLen[i - 1];

      let rx: number;
      let rz: number;
      let miter = 1.0;

      if (i === 0) {
        rx = -segTz[0];
        rz = segTx[0];
      } else if (i === count - 1) {
        rx = -segTz[count - 2];
        rz = segTx[count - 2];
      } else {
        const txA = segTx[i - 1];
        const tzA = segTz[i - 1];
        const txB = segTx[i];
        const tzB = segTz[i];
        let bx = txA + txB;
        let bz = tzA + tzB;
        const bLen = Math.hypot(bx, bz);
        if (bLen < 1e-4) {
          rx = -tzA;
          rz = txA;
        } else {
          bx /= bLen;
          bz /= bLen;
          rx = -bz;
          rz = bx;
          const prevRx = -tzA;
          const prevRz = txA;
          const denom = Math.abs(rx * prevRx + rz * prevRz);
          miter = denom > 0.35 ? Math.min(1.65, 1.0 / denom) : 1.65;
        }
      }

      const off = hw * miter;
      positions.push(x - rx * off, y, z - rz * off);
      positions.push(x + rx * off, y, z + rz * off);
      normals.push(0, 1, 0, 0, 1, 0);
      uvs.push(-1, s, 1, s);
      meta.push(0, hw, 0, isBridge, 0, hw, 0, isBridge);

      if (i < count - 1 && segLen[i] > 1e-3) {
        const l0 = baseVertex + i * 2;
        const r0 = l0 + 1;
        const l1 = l0 + 2;
        const r1 = l0 + 3;
        indices.push(l0, r0, r1, l0, r1, l1);
      }
    }
  }

  if (positions.length === 0) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aRoadMeta', new THREE.Float32BufferAttribute(meta, 4));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

export function buildRoadSystem(
  data: CityData,
  reflection: PlanarReflection,
): RoadSystem {
  const group = new THREE.Group();
  group.name = 'RoadSystem';

  const sharedUniforms: Record<string, THREE.IUniform> = {
    ...sunUniforms,
    uReflMap: { value: null },
    uReflMatrix: { value: reflection.reflectionMatrix },
    uUsePlanar: { value: reflection.enabled ? 1.0 : 0.0 },
    uRouteLength: { value: Math.max(data.routeLength, 1) },
    uCarPos: { value: new THREE.Vector3(0, -100, 0) },
    uCarYaw: { value: 0 },
  };

  const material = new THREE.ShaderMaterial({
    name: 'RoadShaderMaterial',
    uniforms: sharedUniforms,
    vertexShader: ROAD_VERT,
    fragmentShader: ROAD_FRAG,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const routeMaterial = material;
  // Construct separately instead of material.clone() and assign uReflMap after construction
  // so UniformsUtils.cloneUniforms never tries to clone a WebGLRenderTarget texture.
  const secondaryMat = new THREE.ShaderMaterial({
    name: 'SecondaryRoadShaderMaterial',
    uniforms: { uReflMap: { value: null } },
    vertexShader: ROAD_VERT,
    fragmentShader: ROAD_FRAG,
    polygonOffset: true,
    polygonOffsetFactor: -0.5,
    polygonOffsetUnits: -0.5,
  });
  material.uniforms = sharedUniforms;
  secondaryMat.uniforms = sharedUniforms;
  sharedUniforms.uReflMap.value = reflection.texture;

  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [material, secondaryMat];
  const hiddenRefs: THREE.Object3D[] = [];

  if (data.route.length >= 3) {
    const routeGeo = buildRouteGeometry(data.route, data.routeLength, 0.035);
    geos.push(routeGeo);
    const routeMesh = new THREE.Mesh(routeGeo, routeMaterial);
    routeMesh.name = 'MainRouteAsphalt';
    routeMesh.matrixAutoUpdate = false;
    routeMesh.updateMatrix();
    routeMesh.renderOrder = 2;
    group.add(routeMesh);
    hiddenRefs.push(routeMesh);

    const skirtGeo = buildBridgeSkirtGeometry(data.route, 0.03, -0.45);
    if (skirtGeo) {
      geos.push(skirtGeo);
      const skirtMat = new THREE.MeshStandardMaterial({
        color: 0x9b958a,
        roughness: 0.9,
      });
      patchDaylight(skirtMat);
      mats.push(skirtMat);
      const skirtMesh = new THREE.Mesh(skirtGeo, skirtMat);
      skirtMesh.name = 'BridgeDeckSkirts';
      skirtMesh.matrixAutoUpdate = false;
      skirtMesh.updateMatrix();
      group.add(skirtMesh);
    }
  }

  const secondaryRoads = data.roads.filter((r) => r.drivable && !r.isRoute && !r.elevated);
  const secondaryGeo = buildSecondaryRoadsGeometry(secondaryRoads, 0.015);
  if (secondaryGeo) {
    geos.push(secondaryGeo);
    const secMesh = new THREE.Mesh(secondaryGeo, secondaryMat);
    secMesh.name = 'SecondaryRoads';
    secMesh.matrixAutoUpdate = false;
    secMesh.updateMatrix();
    secMesh.renderOrder = 1;
    group.add(secMesh);
    hiddenRefs.push(secMesh);
  }

  // Hide flat road surfaces during the planar reflection pass so nothing below y = 0 blocks mirror camera.
  reflection.addHidden(...hiddenRefs);

  const setQuality = (tier: QualityTier) => {
    sharedUniforms.uUsePlanar.value = tier === 'high' && reflection.enabled ? 1 : 0;
  };

  const update = (carPos?: THREE.Vector3, carYaw?: number) => {
    sharedUniforms.uUsePlanar.value = reflection.enabled ? 1 : 0;
    if (carPos) (sharedUniforms.uCarPos.value as THREE.Vector3).copy(carPos);
    if (carYaw !== undefined) sharedUniforms.uCarYaw.value = carYaw;
  };

  const dispose = () => {
    reflection.removeHidden(...hiddenRefs);
    for (const g of geos) g.dispose();
    for (const m of mats) m.dispose();
  };

  return { group, setQuality, update, dispose };
}
