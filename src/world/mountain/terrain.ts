import * as THREE from 'three';
import type { CityData } from '../../types';
import { LAYER_CITY_CASTER, castsShadow, patchDaylight, sunUniforms } from '../atmosphere';
import { HeightField } from '../../game/heightField';
import { pieces } from '../pieces';
import { Ground, SHELF } from './ground';
import type { Piece } from './landShape';

export interface Land {
  group: THREE.Group;
  update: (camera: THREE.Camera) => void;
  dispose: () => void;
}

export function landGeometry(p: Piece): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p.pos as number[], 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(p.nor as number[], 3));
  g.setAttribute('aRoad', new THREE.Float32BufferAttribute(p.road as number[], 1));
  g.setIndex(new THREE.BufferAttribute(p.idx instanceof Uint32Array ? p.idx : Uint32Array.from(p.idx), 1));
  g.computeBoundingSphere();
  return g;
}

/** Forest floor, grass, bare earth and concrete-framed banks, chosen by steepness and distance from the road. */
export function groundMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.96 });
  patchDaylight(mat, (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aRoad;\nvarying float vRoad;\nvarying vec3 vUpN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRoad = aRoad;\nvUpN = normal;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vRoad;\nvarying vec3 vUpN;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 gn = normalize(vUpN);
        vec2 gp = vDayPos.xz;
        vec4 n0 = texture2D(uNoise, gp * 0.0041);
        vec4 n1 = texture2D(uNoise, gp * 0.037);
        vec4 n2 = texture2D(uNoise, gp * 0.31);
        vec4 n3 = texture2D(uNoise, gp * 1.7);
        float away = distance(cameraPosition, vDayPos);
        float steep = 1.0 - gn.y;
        vec3 grass = mix(vec3(0.060, 0.098, 0.022), vec3(0.150, 0.158, 0.048), clamp(n1.b * 1.3 - 0.2 + (n0.a - 0.5) * 0.7, 0.0, 1.0));
        grass *= 0.55 + 0.55 * n2.g + 0.45 * n3.r;
        vec3 litter = mix(vec3(0.060, 0.045, 0.024), vec3(0.135, 0.085, 0.040), n2.b * 0.7 + n3.g * 0.4);
        litter *= 0.6 + 0.7 * n3.r;
        // Moss and shade-loving green under the trees
        litter = mix(litter, vec3(0.045, 0.070, 0.020), smoothstep(0.45, 0.62, n1.b) * 0.7);
        float wood = smoothstep(5.0, 12.0, vRoad + (n2.b - 0.5) * 6.0);
        vec3 ground = mix(grass, litter, wood * (1.0 - smoothstep(180.0, 420.0, away)));
        // Seen from far off the trees are the ground
        vec3 crowns = mix(vec3(0.034, 0.066, 0.016), vec3(0.120, 0.155, 0.034), n1.b);
        // Stands of dark cedar among lighter mixed wood, and drifts of autumn colour
        float stand = smoothstep(0.52, 0.56, texture2D(uNoise, gp * 0.0123 + 0.4).b);
        crowns = mix(crowns, vec3(0.020, 0.040, 0.018), stand * 0.75);
        crowns = mix(crowns, vec3(0.190, 0.085, 0.022), smoothstep(0.50, 0.66, n1.a) * 0.6 * (1.0 - stand));
        // Each crown catches the light on its own
        vec4 crown = texture2D(uNoise, gp * 0.105);
        crowns *= 0.35 + 1.25 * smoothstep(0.25, 0.8, crown.g);
        crowns *= 0.70 + 0.75 * n0.b;
        ground = mix(ground, crowns * (0.6 + 0.8 * n2.g), smoothstep(260.0, 620.0, away) * wood);
        // Bare earth and rock where a bank is too steep to hold grass
        vec3 rock = mix(vec3(0.115, 0.092, 0.066), vec3(0.200, 0.180, 0.150), texture2D(uNoise, vec2(gp.x + gp.y, vDayPos.y * 2.6) * 0.11).b);
        rock *= 0.55 + 0.9 * texture2D(uNoise, vec2(gp.x - gp.y, vDayPos.y) * 0.9).g;
        ground = mix(ground, rock, smoothstep(0.17, 0.30, steep + (n2.b - 0.5) * 0.16) * (1.0 - 0.85 * smoothstep(200.0, 700.0, away)));
        // Cut banks beside the road are held by a lattice of concrete beams with grass in the panels
        float bank = smoothstep(0.075, 0.105, steep) * (1.0 - smoothstep(13.0, 15.0, vRoad)) * smoothstep(2.6, 3.0, vRoad) * smoothstep(0.50, 0.53, n0.b + 0.08);
        if (bank > 0.0) {
          vec2 across = normalize(vec2(gn.z, -gn.x) + 1e-5);
          vec2 cell = vec2(dot(gp, across), vDayPos.y / max(length(gn.xz), 0.3)) / 2.0;
          vec2 fw = fwidth(cell);
          vec2 beam = smoothstep(vec2(0.36) - fw, vec2(0.37) + fw, abs(fract(cell) - 0.5));
          float frame = max(beam.x, beam.y) * (1.0 - smoothstep(0.25, 0.7, max(fw.x, fw.y)));
          vec3 cement = vec3(0.30, 0.29, 0.26) * (0.55 + 0.7 * n2.b) * (0.75 + 0.4 * n3.g);
          cement = mix(cement, vec3(0.075, 0.085, 0.045), smoothstep(0.45, 0.70, n1.g) * 0.7);
          ground = mix(ground, mix(grass * 0.9, cement, frame), bank);
        }
        diffuseColor.rgb = ground;`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          // Crowns stand up out of far hillsides; close up it is clods and tussocks
          float far = smoothstep(250.0, 800.0, distance(cameraPosition, vDayPos));
          vec2 q = vDayPos.xz * mix(0.31, 0.047, far);
          float e = 0.02;
          float h = texture2D(uNoise, q).g;
          vec3 bump = vec3(h - texture2D(uNoise, q + vec2(e, 0.0)).g, 0.0, h - texture2D(uNoise, q + vec2(0.0, e)).g);
          normal = normalize(normal + (viewMatrix * vec4(bump * mix(1.6, 3.0, far), 0.0)).xyz);
          // Gullies too small for the height data
          vec2 w = vDayPos.xz * 0.0052;
          float g0 = texture2D(uNoise, w).b;
          vec3 fold = vec3(g0 - texture2D(uNoise, w + vec2(0.012, 0.0)).b, 0.0, g0 - texture2D(uNoise, w + vec2(0.0, 0.012)).b);
          normal = normalize(normal + (viewMatrix * vec4(fold * 4.0 * far, 0.0)).xyz);
        }`,
      );
  });
  return mat;
}

/** The volcano on the horizon: forest at the foot, bare cinder above it and deep snow on top. */
function fujiMaterial(summit: THREE.Vector2): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...sunUniforms, uSummit: { value: summit } },
    depthWrite: false,
    // Its foot melts into the mist. Blended by hand, as it has to be drawn before the hills in front of it
    blending: THREE.CustomBlending,
    vertexShader: /* glsl */ `
      attribute float aHeight;
      varying vec3 vPos;
      varying vec3 vNor;
      varying float vHigh;
      void main() {
        vPos = position;
        vNor = normal;
        vHigh = aHeight;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uSkyMid;
      uniform vec3 uSkyLow;
      uniform vec3 uSkyShare;
      uniform sampler2D uNoise;
      uniform vec2 uSummit;
      varying vec3 vPos;
      varying vec3 vNor;
      varying float vHigh;
      void main() {
        vec3 n = normalize(vNor);
        // Snow lies in the gullies, which all run down from the summit
        vec2 out2 = vPos.xz - uSummit;
        float round = atan(out2.x, -out2.y);
        float streak = texture2D(uNoise, vec2(round * 0.9, vHigh * 0.00006)).b * 0.55 + texture2D(uNoise, vec2(round * 2.7, vHigh * 0.00016)).b * 0.45;
        vec3 col = mix(vec3(0.045, 0.060, 0.045), vec3(0.120, 0.085, 0.080), smoothstep(1500.0, 2300.0, vHigh + streak * 500.0));
        col = mix(col, vec3(0.90, 0.93, 0.98), smoothstep(2350.0, 2750.0, vHigh + (streak - 0.5) * 1900.0));
        col = col * (uSunColor * 0.30 * max(dot(n, uSunDir), 0.0) + vec3(0.36, 0.44, 0.58) * uSkyShare);
        // Thinner haze than the game's own, which would swallow it: autumn mornings are that clear
        vec3 haze = mix(uSkyLow * 0.96, mix(uSkyLow, uSkyMid, 0.6), smoothstep(400.0, 3600.0, vHigh));
        gl_FragColor = vec4(mix(col, haze, mix(0.90, 0.22, smoothstep(900.0, 2700.0, vHigh))), smoothstep(1250.0, 2500.0, vHigh));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

/**
 * How much nearer the volcano is drawn than it stands. It is moved with the camera so that it always appears exactly
 * where and as large as the real one would, 17 km away, without the far end of the view having to reach that far.
 */
const NEARER = 0.2;

/** What never leaves: far hills, the volcano and the concrete along the road. */
export function buildLand(data: CityData, ground: Ground, mat: THREE.Material, mapped: { west: number; east: number; north: number; south: number }): Land {
  const group = new THREE.Group();
  group.name = 'land';
  const own: Array<{ dispose: () => void }> = [];
  const { far, fuji, seaLevel } = data.mountain!;
  const add = (geo: THREE.BufferGeometry, material: THREE.Material) => {
    const mesh = new THREE.Mesh(geo, material);
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
    own.push(geo);
    return mesh;
  };

  // Coarse hills out to the horizon with a hole where the mapped squares are
  const hills = new HeightField(far);
  const { west, east, north, south } = mapped;
  const pos: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j < far.rows; j++) {
    for (let i = 0; i < far.cols; i++) {
      const x = far.x0 + i * far.cell;
      const z = far.z0 + j * far.cell;
      const inside = Math.min(x - west, east - x, z - north, south - z);
      // Tucked under the edge of the mapped ground, so that the two overlap
      pos.push(x, hills.at(x, z) - (inside > 0 ? 6 + inside * 0.2 : 0), z);
      if (i && j && inside < far.cell * 1.5) {
        const d = j * far.cols + i;
        idx.push(d - far.cols - 1, d - 1, d, d - far.cols - 1, d, d - far.cols);
      }
    }
  }
  const outer = new THREE.BufferGeometry();
  outer.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  outer.setAttribute('aRoad', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3).fill(90), 1));
  outer.setIndex(idx);
  outer.computeVertexNormals();
  own.push(outer);
  for (const piece of pieces(outer, 3000)) castsShadow(add(piece, mat), LAYER_CITY_CASTER);

  const cone = new HeightField(fuji);
  const fp: number[] = [];
  const fh: number[] = [];
  const fi: number[] = [];
  for (let j = 0; j < fuji.rows; j++) {
    for (let i = 0; i < fuji.cols; i++) {
      const x = fuji.x0 + i * fuji.cell;
      const z = fuji.z0 + j * fuji.cell;
      const y = cone.at(x, z);
      fp.push(x, y - 20, z); // 20 m of it is behind the curve of the Earth
      fh.push(y + seaLevel);
      if (i && j) {
        const d = j * fuji.cols + i;
        fi.push(d - fuji.cols - 1, d - 1, d, d - fuji.cols - 1, d, d - fuji.cols);
      }
    }
  }
  const fg = new THREE.BufferGeometry();
  fg.setAttribute('position', new THREE.Float32BufferAttribute(fp, 3));
  fg.setAttribute('aHeight', new THREE.Float32BufferAttribute(fh, 1));
  fg.setIndex(fi);
  fg.computeVertexNormals();
  const fm = fujiMaterial(new THREE.Vector2(fuji.x, fuji.z));
  own.push(fm);
  const volcano = add(fg, fm);
  volcano.name = 'fuji';
  volcano.renderOrder = -10; // straight after the sky; everything else is in front of it
  volcano.frustumCulled = false;
  const at = new THREE.Vector3();
  const place = (camera: THREE.Camera) => {
    at.setFromMatrixPosition(camera.matrixWorld).multiplyScalar(1 - NEARER);
    volcano.matrix.makeScale(NEARER, NEARER, NEARER).setPosition(at);
    volcano.matrixWorld.copy(volcano.matrix);
  };
  volcano.onBeforeRender = (_r, _s, camera) => {
    place(camera);
    volcano.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, volcano.matrixWorld);
  };

  const edge = shoulder(ground);
  const concrete = shoulderMaterial(own);
  own.push(edge);
  for (const piece of pieces(edge, 700)) add(piece, concrete);

  return { group, update: place, dispose: () => own.forEach((d) => d.dispose()) };
}

function shoulderMaterial(own: Array<{ dispose: () => void }>): THREE.Material {
  const mat = new THREE.MeshStandardMaterial({ color: 0x8d877b, roughness: 0.93 });
  patchDaylight(mat, (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vEdge;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvEdge = uv;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vEdge;').replace(
      '#include <color_fragment>',
      `#include <color_fragment>
      vec4 s0 = texture2D(uNoise, vDayPos.xz * 0.6);
      vec4 s1 = texture2D(uNoise, vDayPos.xz * 0.07);
      float sw = fwidth(vEdge.y);
      float gap = (1.0 - smoothstep(0.012, 0.012 + sw, abs(fract(vEdge.y / 2.0) - 0.5) * 2.0)) * min(1.0, 0.024 / sw);
      diffuseColor.rgb *= (0.55 + 0.35 * s1.b + 0.35 * s0.r) * (1.0 - 0.6 * gap);
      // Weeds and leaves creep in from the verge
      vec3 weeds = mix(vec3(0.075, 0.095, 0.030), vec3(0.150, 0.095, 0.040), s1.a);
      diffuseColor.rgb = mix(diffuseColor.rgb, weeds * (0.5 + 0.8 * s0.g), smoothstep(0.45, 0.62, vEdge.x + (s0.b - 0.5) * 0.7));`,
    );
  });
  own.push(mat);
  return mat;
}

/** Strip of concrete from the edge of the tarmac to the grass, under the rails. */
function shoulder(ground: Ground): THREE.BufferGeometry {
  const lap = ground.circuit;
  const n = lap.length;
  const pos: number[] = [];
  const nor: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const steps = [
    [-0.15, 0.0, 0],
    [1.0, -0.01, 0.35],
    [SHELF - 0.2, -0.16, 0.8],
    [SHELF + 1.0, -0.62, 1],
  ];
  for (const side of [-1, 1]) {
    const base = pos.length / 3;
    for (let i = 0; i <= n; i++) {
      const p = lap[i % n];
      for (const [out, drop, t] of steps) {
        const d = side * (p.halfWidth + out);
        pos.push(p.x - p.tz * d, p.y! + drop, p.z + p.tx * d);
        nor.push(0, 1, 0);
        uv.push(t, i === n ? ground.length : p.s);
      }
    }
    const w = steps.length;
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < w - 1; c++) {
        const a = base + i * w + c;
        if (side > 0) idx.push(a, a + 1, a + w + 1, a, a + w + 1, a + w);
        else idx.push(a, a + w + 1, a + 1, a, a + w, a + w + 1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}
