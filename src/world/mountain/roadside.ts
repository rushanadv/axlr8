import * as THREE from 'three';
import type { RoutePoint } from '../../types';
import { LAYER_NEAR_CASTER, castsShadow, patchDaylight } from '../atmosphere';
import { LAYER_MAIN_ONLY } from '../vegetation';
import type { Ground } from './ground';

export interface Roadside {
  group: THREE.Group;
  posts: Array<{ x: number; z: number }>;
  update: (eye: THREE.Vector3) => void;
  dispose: () => void;
}

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

export function houseMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82 });
  patchDaylight(mat, (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aInfo;\nvarying vec2 vInfo;\nvarying vec3 vFlat;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvInfo = aInfo;\nvFlat = normal;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vInfo;\nvarying vec3 vFlat;\nfloat vGlass = 0.0;\nfloat vLamp = 0.0;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 fn = normalize(vFlat);
        float kind = floor(vInfo.x + 0.001);
        float own = fract(vInfo.x + 0.001);
        vec2 along = normalize(vec2(fn.z, -fn.x) + 1e-5);
        vec4 grime = texture2D(uNoise, vDayPos.xz * 0.07 + vDayPos.y * 0.05);
        if (kind < 1.5) {
          vec2 face = vec2(dot(vDayPos.xz, along), vInfo.y); // vInfo.y: height above the ground floor
          vec2 fw = fwidth(face);
          vec3 wall = kind < 0.5
            ? mix(vec3(0.56, 0.53, 0.46), vec3(0.42, 0.36, 0.28), own) * (0.80 + 0.3 * grime.b)
            : mix(vec3(0.115, 0.070, 0.042), vec3(0.20, 0.15, 0.105), own) * (0.7 + 0.5 * texture2D(uNoise, vec2(face.x * 0.9, face.y * 0.05)).g);
          float slat = abs(fract(face.x / 0.45) - 0.5) * 0.45;
          if (kind > 0.5) wall *= 1.0 - 0.45 * (1.0 - smoothstep(0.012, 0.012 + fw.x, slat)) * min(1.0, 0.024 / fw.x);
          wall *= 0.72 + 0.28 * smoothstep(-0.2, 1.1, face.y);
          // A dark beam at every floor, and posts between the bays of timber houses
          float beam = abs(fract(face.y / 3.0) - 0.965) * 3.0;
          wall = mix(wall, vec3(0.070, 0.048, 0.032), (1.0 - smoothstep(0.075, 0.075 + fw.y, beam)) * 0.8);
          float post = abs(fract(face.x / 2.7) - 0.5) * 2.7;
          wall = mix(wall, vec3(0.060, 0.042, 0.030), smoothstep(1.28 - fw.x, 1.28, post) * step(0.5, kind) * 0.8);
          // Sliding windows in dark frames, one row to a floor
          vec2 bay = vec2(face.x / 2.7, face.y / 3.0);
          vec2 at = (fract(bay) - vec2(0.5, 0.52)) * vec2(2.7, 3.0);
          float r = fract(sin(dot(floor(bay), vec2(12.99, 78.23)) + own * 40.0) * 43758.5);
          vec2 halfSize = r > 0.62 ? vec2(0.86, 0.95) : vec2(0.70, 0.62);
          vec2 d = abs(at) - halfSize;
          float px = max(fw.x, fw.y);
          float frame = 1.0 - smoothstep(-px, px, max(d.x, d.y));
          float glass = 1.0 - smoothstep(-px, px, max(d.x, d.y) + 0.07);
          glass *= smoothstep(0.02, 0.02 + px, abs(at.x));
          float has = step(0.22, r) * step(0.0, face.y);
          wall = mix(wall, vec3(0.045, 0.040, 0.036), frame * has);
          vec3 pane = r > 0.8 ? vec3(0.34, 0.33, 0.29) : vec3(0.030, 0.036, 0.042); // paper screens drawn behind some
          wall = mix(wall, pane, glass * has);
          vGlass = glass * has * step(r, 0.8);
          vLamp = glass * has * (step(0.8, r) * step(r, 0.9) + uNight * step(mix(0.9, 0.42, step(0.3, own)), r));
          diffuseColor.rgb = wall;
        } else if (kind < 2.5) {
          // Rows of glazed tiles running down the slope
          vec2 down = normalize(fn.xz + 1e-5);
          vec2 tile = vec2(dot(vDayPos.xz, vec2(down.y, -down.x)) / 0.27, dot(vDayPos.xz, down) / 0.25);
          vec2 fw = fwidth(tile);
          float fade = 1.0 - smoothstep(0.25, 0.7, max(fw.x, fw.y));
          float rib = 0.62 + 0.55 * abs(fract(tile.x) - 0.5) * 2.0;
          float lip = 1.0 - 0.5 * smoothstep(0.78, 0.98, fract(tile.y));
          vec3 clay = own < 0.62 ? mix(vec3(0.062, 0.066, 0.072), vec3(0.100, 0.102, 0.106), own) : own < 0.85 ? vec3(0.120, 0.062, 0.040) : vec3(0.050, 0.070, 0.082);
          diffuseColor.rgb = clay * mix(0.88, rib * lip, fade) * (0.7 + 0.6 * grime.g);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.060, 0.072, 0.026), smoothstep(0.55, 0.75, grime.a) * 0.5);
        } else if (kind > 3.5) {
          vec4 leaf = texture2D(uNoise, vec2(vDayPos.x + vDayPos.z, vDayPos.y) * 0.9);
          diffuseColor.rgb = mix(vec3(0.018, 0.034, 0.010), vec3(0.085, 0.120, 0.032), leaf.g * 0.8 + fn.y * 0.35) * (0.5 + leaf.r);
        } else {
          diffuseColor.rgb = mix(vec3(0.27, 0.26, 0.24), vec3(0.11, 0.10, 0.09), own) * (0.7 + 0.5 * grime.b);
        }`,
      )
      .replace(
        'outgoingLight = aerial(outgoingLight, vDayPos);',
        `{
          // Panes mirror the sky and the hill across the way; lamps are on behind a few paper screens
          vec3 look = normalize(vDayPos - cameraPosition);
          vec3 back = reflect(look, normalize(vFlat));
          float fres = 0.10 + 0.90 * pow(1.0 - abs(dot(look, normalize(vFlat))), 5.0);
          vec3 seen = mix(vec3(0.07, 0.10, 0.06), skyRadiance(normalize(vec3(back.x, abs(back.y) + 0.03, back.z))), smoothstep(0.02, 0.16, back.y + 0.05 * sin(back.x * 23.0 + back.z * 17.0)));
          outgoingLight += seen * fres * vGlass + vec3(0.55, 0.32, 0.13) * vLamp * (1.0 + uNight * 0.5);
        }
        outgoingLight = aerial(outgoingLight, vDayPos);`,
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(floor(vInfo.x + 0.001) == 2.0 ? 0.5 : roughnessFactor, 0.12, vGlass);');
  });
  return mat;
}

const beside = (p: RoutePoint, d: number) => V(p.x - p.tz * d, 0, p.z + p.tx * d);

/** Yellow warning boards, as they stand on the outside of bends in Japan. */
function chevronPrint(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#d9a406';
  g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#141210';
  g.beginPath();
  for (const [x, y] of [[30, 14], [66, 14], [104, 64], [66, 114], [30, 114], [68, 64]]) g.lineTo(x, y);
  g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Poles, wires, bend signs and mirrors along the whole lap. */
export function buildRoadside(ground: Ground): Roadside {
  const group = new THREE.Group();
  group.name = 'roadside';
  const own: Array<{ dispose: () => void }> = [];
  const keep = <T extends { dispose: () => void }>(x: T): T => {
    own.push(x);
    return x;
  };
  const posts: Roadside['posts'] = [];
  const lap = ground.circuit;

  // ---------------- Power line ----------------
  const poles = ground.poleLine();
  for (const c of poles.flat()) posts.push({ x: c.x, z: c.z });
  const HIGH = 10.6;
  const concrete = keep(new THREE.MeshStandardMaterial({ color: 0x8f8a80, roughness: 0.9 }));
  patchDaylight(concrete);
  const poleGeo = keep(new THREE.CylinderGeometry(0.11, 0.18, HIGH + 1.2, 8).translate(0, HIGH / 2 - 0.6, 0));
  const armGeo = keep(new THREE.BoxGeometry(1.9, 0.1, 0.1));
  const canGeo = keep(new THREE.CylinderGeometry(0.26, 0.26, 0.8, 10));
  const cable = keep(new THREE.LineBasicMaterial({ color: 0x15171a, transparent: true, opacity: 0.55 }));
  patchDaylight(cable);
  const m = new THREE.Matrix4();
  /** Twelve spans at a time, so that only those near the eye are drawn. */
  const stretches: Array<{ group: THREE.Group; wires: THREE.Object3D; x: number; z: number }> = [];
  const string = (run: Array<{ x: number; y: number; z: number }>, from: number) => {
    const part = run.slice(from, from + 12);
    const pole = keep(new THREE.InstancedMesh(poleGeo, concrete, part.length));
    const arms = keep(new THREE.InstancedMesh(armGeo, concrete, part.length * 2));
    const cans = keep(new THREE.InstancedMesh(canGeo, concrete, Math.ceil(part.length / 3)));
    const wire: number[] = [];
    part.forEach((c, i) => {
      const to = run[from + i + 1] ?? run[from + i - 1] ?? c;
      const yaw = Math.atan2(to.x - c.x, to.z - c.z);
      pole.setMatrixAt(i, m.makeRotationY(yaw).setPosition(c.x, c.y, c.z));
      [HIGH - 0.35, HIGH - 1.25].forEach((h, j) => arms.setMatrixAt(i * 2 + j, m.makeRotationY(yaw).setPosition(c.x, c.y + h, c.z)));
      if (i % 3 === 0) cans.setMatrixAt(i / 3, m.makeTranslation(c.x + Math.cos(yaw) * 0.42, c.y + HIGH - 2.4, c.z - Math.sin(yaw) * 0.42));
      const q = run[from + i + 1];
      if (!q) return;
      const [ox, oz] = [Math.cos(yaw), -Math.sin(yaw)];
      for (const [side, h] of [[-0.85, HIGH - 0.2], [0, HIGH - 0.2], [0.85, HIGH - 0.2], [-0.7, HIGH - 1.1], [0.7, HIGH - 1.1], [0.1, HIGH - 3.6]] as const) {
        const n = 8;
        for (let t = 0; t < n; t++) {
          for (const u of [t / n, (t + 1) / n]) wire.push(c.x + (q.x - c.x) * u + ox * side, c.y + (q.y - c.y) * u + h - 3 * u * (1 - u), c.z + (q.z - c.z) * u + oz * side);
        }
      }
    });
    const here = new THREE.Group();
    for (const mesh of [pole, arms, cans]) {
      mesh.computeBoundingSphere();
      castsShadow(mesh, LAYER_NEAR_CASTER);
      mesh.layers.disable(0);
      mesh.layers.enable(LAYER_MAIN_ONLY);
      here.add(mesh);
    }
    const wires = new THREE.LineSegments(keep(new THREE.BufferGeometry()), cable);
    wires.geometry.setAttribute('position', new THREE.Float32BufferAttribute(wire, 3));
    wires.layers.set(LAYER_MAIN_ONLY);
    here.add(wires);
    group.add(here);
    const mid = part[part.length >> 1];
    stretches.push({ group: here, wires, x: mid.x, z: mid.z });
  };
  for (const run of poles) for (let from = 0; from < run.length; from += 12) string(run, from);

  // ---------------- Bend signs and mirrors ----------------
  const boards: THREE.Matrix4[] = [];
  const legs: THREE.Matrix4[] = [];
  const mirrors: THREE.Matrix4[] = [];
  let nextBoard = 0;
  let bending = false;
  for (const p of lap) {
    const sharp = Math.abs(p.curvature) > 0.017;
    if (!sharp) {
      if (Math.abs(p.curvature) < 0.01) bending = false;
      continue;
    }
    if (p.s < nextBoard || ground.toTunnel(p.s) < 6) continue;
    nextBoard = p.s + 9;
    const side = p.curvature > 0 ? -1 : 1; // on the outside of the bend
    const c = beside(p, side * (p.halfWidth + 1.75));
    c.y = p.y! + 1.42;
    // Facing the cars that come toward it
    const x = V(-p.tz, 0, p.tx);
    const face = V(-p.tx, 0, -p.tz).addScaledVector(x, -side * 0.75).normalize();
    const right = V(0, 1, 0).cross(face);
    const flip = side < 0 ? 1 : -1; // points the way the road goes
    m.makeBasis(right.clone().multiplyScalar(flip), V(0, 1, 0), face.clone().multiplyScalar(flip)).setPosition(c);
    boards.push(m.clone());
    legs.push(new THREE.Matrix4().makeTranslation(c.x - face.x * 0.05, p.y! - 0.3, c.z - face.z * 0.05));
    if (!bending && Math.abs(p.curvature) > 0.03) {
      bending = true;
      const at = beside(p, side * (p.halfWidth + 1.9));
      m.makeBasis(right, V(0, 1, 0), face).setPosition(at.x + p.tx * 4.5, p.y! + 2.9, at.z + p.tz * 4.5);
      mirrors.push(m.clone());
      legs.push(new THREE.Matrix4().makeScale(1.3, 1.7, 1.3).setPosition(at.x + p.tx * 4.5 - face.x * 0.12, p.y! - 0.3, at.z + p.tz * 4.5 - face.z * 0.12));
    }
  }
  const print = keep(new THREE.MeshStandardMaterial({ map: keep(chevronPrint()), roughness: 0.5, side: THREE.DoubleSide }));
  const steel = keep(new THREE.MeshStandardMaterial({ color: 0x9a9d9f, roughness: 0.5, metalness: 0.4 }));
  const orange = keep(new THREE.MeshStandardMaterial({ color: 0xc8510f, roughness: 0.55 }));
  const glass = keep(new THREE.MeshStandardMaterial({ color: 0xdfe6ea, roughness: 0.04, metalness: 1 }));
  for (const mat of [print, steel, orange, glass]) patchDaylight(mat);
  const put = (geo: THREE.BufferGeometry, mat: THREE.Material, list: THREE.Matrix4[]) => {
    if (!list.length) return;
    const mesh = keep(new THREE.InstancedMesh(keep(geo), mat, list.length));
    list.forEach((x, k) => mesh.setMatrixAt(k, x));
    mesh.computeBoundingSphere();
    mesh.layers.set(LAYER_MAIN_ONLY);
    mesh.layers.enable(LAYER_NEAR_CASTER);
    group.add(mesh);
  };
  put(new THREE.PlaneGeometry(0.62, 0.62), print, boards);
  put(new THREE.CylinderGeometry(0.035, 0.035, 2.05, 6).translate(0, 1.02, 0), steel, legs);
  put(new THREE.SphereGeometry(0.62, 20, 8, 0, Math.PI * 2, 0, 0.62).rotateX(Math.PI / 2).translate(0, 0, -0.5), glass, mirrors);
  put(new THREE.TorusGeometry(0.38, 0.045, 8, 24), orange, mirrors);

  return {
    group,
    posts,
    update: (eye) => {
      for (const s of stretches) {
        const d = Math.hypot(s.x - eye.x, s.z - eye.z);
        s.group.visible = d < 900;
        s.wires.visible = d < 520;
      }
    },
    dispose: () => own.forEach((d) => d.dispose()),
  };
}
