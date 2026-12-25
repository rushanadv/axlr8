import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { CityData } from '../../types';
import { LAYER_CITY_CASTER, castsShadow, patchDaylight, sunUniforms } from '../atmosphere';
import { HeightField } from '../../game/heightField';
import { Ground, SHELF } from './ground';

const BLOCK = 80;
const FINE = 2.5;
const COARSE = 10;
/** Fine ground reaches this far from the road. */
const FINE_REACH = 74;

export interface Land {
  group: THREE.Group;
  dispose: () => void;
}

/** One square of ground with its edges folded down, so that squares of different detail never show a gap. */
function patch(x0: number, z0: number, size: number, cell: number, height: (x: number, z: number) => number, skirt: number, near: (x: number, z: number) => number): THREE.BufferGeometry {
  const n = Math.round(size / cell);
  const w = n + 3;
  const h = new Float32Array(w * w);
  for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) h[j * w + i] = height(x0 + (i - 1) * cell, z0 + (j - 1) * cell);
  const pos: number[] = [];
  const nor: number[] = [];
  const road: number[] = [];
  const idx: number[] = [];
  const row = n + 3;
  for (let j = 0; j < row; j++) {
    for (let i = 0; i < row; i++) {
      const ci = Math.max(1, Math.min(n + 1, i));
      const cj = Math.max(1, Math.min(n + 1, j));
      const fold = ci !== i || cj !== j;
      const x = x0 + (ci - 1) * cell;
      const z = z0 + (cj - 1) * cell;
      pos.push(x, h[cj * w + ci] - (fold ? skirt : 0), z);
      const dx = (h[cj * w + ci - 1] - h[cj * w + ci + 1]) / (2 * cell);
      const dz = (h[(cj - 1) * w + ci] - h[(cj + 1) * w + ci]) / (2 * cell);
      const l = Math.hypot(dx, 1, dz);
      nor.push(dx / l, 1 / l, dz / l);
      road.push(near(x, z));
      if (i < row - 1 && j < row - 1) {
        const a = j * row + i;
        idx.push(a, a + row, a + row + 1, a, a + row + 1, a + 1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aRoad', new THREE.Float32BufferAttribute(road, 1));
  g.setIndex(idx);
  return g;
}

/** Forest floor, grass, bare earth and concrete-framed banks, chosen by steepness and distance from the road. */
function groundMaterial(): THREE.MeshStandardMaterial {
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

/** The volcano on the horizon: forest at the foot, bare cinder above it and the first snow of the year on top. */
function fujiMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...sunUniforms },
    vertexShader: /* glsl */ `
      attribute float aHeight;
      varying vec3 vPos;
      varying vec3 vNor;
      varying float vHigh;
      void main() {
        vPos = position;
        vNor = normal;
        vHigh = aHeight;
        gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform sampler2D uNoise;
      varying vec3 vPos;
      varying vec3 vNor;
      varying float vHigh;
      void main() {
        vec3 n = normalize(vNor);
        float streak = texture2D(uNoise, vPos.xz * 0.0021).b * 0.6 + texture2D(uNoise, vPos.xz * 0.009).g * 0.4;
        vec3 col = mix(vec3(0.045, 0.060, 0.045), vec3(0.120, 0.085, 0.080), smoothstep(1500.0, 2300.0, vHigh + streak * 500.0));
        col = mix(col, vec3(0.80, 0.83, 0.88), smoothstep(2850.0, 3150.0, vHigh + (streak - 0.5) * 1700.0));
        col = col * (uSunColor * 0.30 * max(dot(n, uSunDir), 0.0) + vec3(0.36, 0.44, 0.58));
        // Thinner haze than the game's own, which would swallow it: autumn mornings are that clear
        vec3 haze = mix(vec3(0.62, 0.71, 0.80), vec3(0.42, 0.56, 0.75), smoothstep(400.0, 3600.0, vHigh));
        gl_FragColor = vec4(mix(col, haze, mix(0.84, 0.50, smoothstep(300.0, 3000.0, vHigh))), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

/** How far away the volcano is drawn. Its real distance is 28 km; the size in the sky stays the same. */
const FUJI_AT = 8600;

export function buildLand(data: CityData, ground: Ground): Land {
  const group = new THREE.Group();
  group.name = 'land';
  const own: Array<{ dispose: () => void }> = [];
  const mat = groundMaterial();
  own.push(mat);
  const { near, far, fuji } = data.mountain!;

  const add = (geo: THREE.BufferGeometry, material: THREE.Material, caster: boolean) => {
    const mesh = new THREE.Mesh(geo, material);
    mesh.matrixAutoUpdate = false;
    if (caster) castsShadow(mesh, LAYER_CITY_CASTER);
    group.add(mesh);
    own.push(geo);
    return mesh;
  };
  const toRoad = (x: number, z: number) => {
    const r = ground.road(x, z);
    return r ? r.d - r.half : 90;
  };

  // The mapped square in blocks, fine along the road
  const [west, north] = [near.x0, near.z0];
  const across = Math.floor(((near.cols - 1) * near.cell) / BLOCK);
  const down = Math.floor(((near.rows - 1) * near.cell) / BLOCK);
  const fine = new Set<number>();
  for (const p of ground.circuit) {
    const reach = FINE_REACH + p.halfWidth;
    for (let i = Math.floor((p.x - reach - west) / BLOCK); i <= Math.floor((p.x + reach - west) / BLOCK); i++) {
      for (let j = Math.floor((p.z - reach - north) / BLOCK); j <= Math.floor((p.z + reach - north) / BLOCK); j++) fine.add(j * across + i);
    }
  }
  // Joined up into larger pieces of one kind, which are quicker to draw
  const height = (x: number, z: number) => ground.height(x, z);
  const pieces = new Map<string, THREE.BufferGeometry[]>();
  for (let j = 0; j < down; j++) {
    for (let i = 0; i < across; i++) {
      const cell = fine.has(j * across + i) ? FINE : COARSE;
      const join = cell === FINE ? 3 : 6;
      const key = `${cell},${Math.floor(i / join)},${Math.floor(j / join)}`;
      if (!pieces.has(key)) pieces.set(key, []);
      pieces.get(key)!.push(patch(west + i * BLOCK, north + j * BLOCK, BLOCK, cell, height, 4, toRoad));
    }
  }
  for (const list of pieces.values()) {
    const joined = mergeGeometries(list);
    joined.computeBoundingSphere();
    add(joined, mat, true);
    for (const g of list) g.dispose();
  }

  // Beyond it, coarse hills out to the horizon with a hole where the detailed ground is
  const hills = new HeightField(far);
  const [east, south] = [west + across * BLOCK, north + down * BLOCK];
  const pos: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j < far.rows; j++) {
    for (let i = 0; i < far.cols; i++) {
      const x = far.x0 + i * far.cell;
      const z = far.z0 + j * far.cell;
      const inside = Math.min(x - west, east - x, z - north, south - z);
      // Tucked under the edge of the detailed ground, so that the two overlap
      // The ridges behind stand a third taller than life, growing with distance so that the join stays true
      const y = hills.at(x, z);
      const lift = 1 + 0.34 * THREE.MathUtils.smoothstep(-inside, 0, 1400);
      pos.push(x, (y > 0 ? y * lift : y) - (inside > 0 ? 6 + inside * 0.2 : 0), z);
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
  add(outer, mat, true);

  // The volcano, pulled closer and shrunk to match
  const cone = new HeightField(fuji);
  const gap = Math.hypot(fuji.x, fuji.z);
  const k = FUJI_AT / gap;
  const fp: number[] = [];
  const fh: number[] = [];
  const fi: number[] = [];
  const seaLevel = 726;
  for (let j = 0; j < fuji.rows; j++) {
    for (let i = 0; i < fuji.cols; i++) {
      const x = fuji.x0 + i * fuji.cell;
      const z = fuji.z0 + j * fuji.cell;
      const y = cone.at(x, z);
      fp.push(x * k, (y - 61) * k, z * k); // 61 m of it is behind the curve of the Earth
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
  const fm = fujiMaterial();
  own.push(fm);
  add(fg, fm, false).name = 'fuji';

  add(shoulder(ground), shoulderMaterial(own), false).name = 'shoulder';

  return { group, dispose: () => own.forEach((d) => d.dispose()) };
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
