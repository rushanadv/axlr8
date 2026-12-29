import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { FileCar } from './fileCar';

const FRONT = { x: 0.845, z: -1.28, radius: 0.355 };
const REAR = { x: 0.86, z: 1.235, radius: 0.375 };
const ARCH = 0.05; // room between tyre and bodywork

/** Lamps and grille, drawn by position on the skin like the other cars' details. The rest is plain green. */
const LIVERY = /* glsl */ `
  vec3 op = vObjPos;
  float ax = abs(op.x);
  float px = max(fwidth(op.y) + fwidth(op.x) + fwidth(op.z), 0.002) * 0.6;
  #define CUT(d) (1.0 - smoothstep(-px, px, d))
  // The model's skin runs across the wheels, so the arches are cut here. The front wings are low: only their sides
  if (ax > (op.z < 0.0 ? 0.94 : 0.6)) {
    float arch = op.z < 0.0
      ? length(op.yz - vec2(${FRONT.radius}, ${FRONT.z})) - ${FRONT.radius + ARCH}
      : length(op.yz - vec2(${REAR.radius}, ${REAR.z})) - ${REAR.radius + ARCH};
    if (arch < 0.0) discard;
  }
  if (op.z < -1.6) {
    vec2 l = vec2(ax - 0.62, op.y - 0.535 - (0.62 - ax) * -0.12);
    float housing = length(max(abs(l) - vec2(0.2, 0.028), 0.0)) - 0.02;
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.01), CUT(housing));
    vec2 cell = vec2(mod(l.x + 0.2, 0.133) - 0.0665, l.y);
    totalEmissiveRadiance += vec3(2.8, 2.9, 3.0) * CUT(length(cell) - 0.022) * CUT(housing);
  }
  if (op.z > 1.78 && op.y < 0.84) {
    // One lamp from side to side, round both corners, with a second bar at each end
    float housing = abs(op.y - 0.735) - 0.045;
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.006), CUT(housing));
    float bar = abs(op.y - 0.752) - 0.008;
    float ends = max(abs(op.y - 0.718) - 0.008, 0.56 - ax);
    totalEmissiveRadiance += vec3(1.0, 0.015, 0.025) * uTail * CUT(min(bar, ends));
    totalEmissiveRadiance += vec3(2.0) * uReverse * CUT(max(abs(op.y - 0.718) - 0.008, abs(ax - 0.47) - 0.06));
    // An open mesh below it, narrower at the bottom, with a rain light in the middle
    float slope = (ax - 0.72 - (op.y - 0.64) * 0.45) * 0.9;
    float mesh = max(max(op.y - 0.64, 0.4 - op.y), slope);
    if (op.z > 2.0 && mesh < px) {
      vec2 c = vec2(op.x, op.y) / 0.034;
      c.x += 0.5 * mod(floor(c.y), 2.0);
      vec2 hole = abs(fract(c) - 0.5);
      float wire = smoothstep(0.34, 0.42, max(hole.x, hole.y)) * (1.0 - smoothstep(0.1, 0.5, px / 0.034));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.004) + 0.03 * wire, CUT(mesh));
      float rain = max(abs(op.x) - 0.05, abs(op.y - 0.47) - 0.022);
      totalEmissiveRadiance += vec3(0.8, 0.01, 0.02) * uTail * CUT(rain);
    }
  }`;

/** The model has a hole down the middle of its tail. This is a new panel over the whole width, following its curve. */
function tailPanel(): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(1.72, 0.56, 48, 14);
  geo.translate(0, 0.575, 0);
  const p = geo.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    // The edges dip under the skin, so that no edge shows
    const top = ((p.getY(i) - 0.8) / 0.055) * THREE.MathUtils.smoothstep(Math.abs(x), 0.12, 0.25);
    const dip = Math.max(0, (Math.abs(x) - 0.72) / 0.14, top);
    p.setZ(i, 2.223 - 0.1 * x * x - 0.05 * dip * dip);
  }
  const n = geo.getAttribute('normal');
  for (let i = 0; i < n.count; i++) n.setXYZ(i, 0.2 * p.getX(i), 0, 1);
  return geo;
}

/** Dark linings behind the four wheels. */
function archLiners(): THREE.BufferGeometry {
  const parts = [FRONT, REAR].flatMap((a) => [-1, 1].flatMap((side) => {
    const r = a.radius + (a === FRONT ? 0.015 : ARCH);
    const wall = new THREE.CylinderGeometry(r, r, 0.42, 36, 1, true);
    const back = new THREE.CircleGeometry(r, 36);
    wall.rotateZ(Math.PI / 2).translate(side * 0.79, a.radius, a.z);
    back.rotateY(Math.PI / 2).translate(side * 0.58, a.radius, a.z);
    return [wall, back];
  }));
  const all = mergeGeometries(parts);
  for (const g of parts) g.dispose();
  return all;
}

/** The race car: see scripts/pack-car.mjs. */
export const APEX: FileCar = {
  file: './cars/apex.glb',
  front: FRONT,
  rear: REAR,
  paint: { color: 0x09583a, metalness: 0.15, roughness: 0.36 },
  glass: { color: 0x0a0d0e, opacity: 0.72 },
  livery: LIVERY,
  lean: 0.022, // race springs: it hardly leans
  // A new tail, a slot in its nose, and the linings
  painted: () => [tailPanel(), new THREE.PlaneGeometry(0.21, 0.26).rotateY(Math.PI).translate(0, 0.31, -2.2395)],
  dark: () => [archLiners()],
};
