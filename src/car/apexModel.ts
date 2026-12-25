import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import type { CarState } from '../types';
import { LAYER_NEAR_CASTER, castsShadow, patchDaylight } from '../world/atmosphere';
import type { CarModelHandle } from './carModel';
import { createGloss } from './carPaint';

const FRONT = { x: 0.845, z: -1.28, radius: 0.355 };
const REAR = { x: 0.86, z: 1.235, radius: 0.375 };
const ARCH = 0.05; // room between tyre and bodywork
const LEAN = 0.022; // race springs: it hardly leans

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

let loading: Promise<Map<string, THREE.BufferGeometry>> | null = null;

function load(): Promise<Map<string, THREE.BufferGeometry>> {
  loading ??= new GLTFLoader()
    .setMeshoptDecoder(MeshoptDecoder)
    .loadAsync('./cars/apex.glb')
    .then(({ scene }) => {
      const parts = new Map<string, THREE.BufferGeometry>();
      scene.updateMatrixWorld(true);
      scene.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        // Out of the file's packed units and into metres, which is what the paint is drawn in
        const geo = o.geometry as THREE.BufferGeometry;
        const packed = geo.getAttribute('position');
        const metres = new THREE.Float32BufferAttribute(new Float32Array(packed.count * 3), 3);
        const v = new THREE.Vector3();
        // Wheels turn about their own middle, and are put in place every frame
        const axle = o.name.endsWith('front') ? FRONT : o.name.endsWith('rear') ? REAR : null;
        const middle = axle ? new THREE.Vector3(axle.x, axle.radius, axle.z) : new THREE.Vector3();
        for (let i = 0; i < packed.count; i++) metres.setXYZ(i, ...v.fromBufferAttribute(packed, i).applyMatrix4(o.matrixWorld).sub(middle).toArray());
        geo.setAttribute('position', metres);
        geo.computeBoundingSphere();
        geo.computeBoundingBox();
        parts.set(o.name, geo);
      });
      return parts;
    })
    .catch((err: unknown) => {
      loading = null; // so that choosing it again tries again
      throw err;
    });
  return loading;
}

/** The race car. Unlike the other two it comes from a model file: see scripts/pack-car.mjs. */
export async function createApexModel(renderer: THREE.WebGLRenderer): Promise<CarModelHandle> {
  const source = await load();
  const group = new THREE.Group();
  group.name = 'axlr8-car';
  const body = new THREE.Group();
  group.add(body);
  const gloss = createGloss(renderer, group);
  const { uTail, uReverse } = gloss.lampUniforms;

  const paint = new THREE.MeshPhysicalMaterial({ color: 0x09583a, metalness: 0.15, roughness: 0.36, clearcoat: 1, clearcoatRoughness: 0.03, side: THREE.DoubleSide });
  gloss.glossy(paint, LIVERY);
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x0a0d0e, metalness: 0, roughness: 0.05, transparent: true, opacity: 0.72, clearcoat: 1, clearcoatRoughness: 0.01, side: THREE.DoubleSide });
  gloss.glossy(glass);
  // Everything else shares one material; how metallic each part is comes with its colour
  const solid = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0, roughness: 0.6, side: THREE.DoubleSide });
  patchDaylight(solid, (shader) => {
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= mix(0.45, 1.0, vColor.a);')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(0.78, 0.24, vColor.a);')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = 0.92 * vColor.a;');
  });
  const lamps = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
  patchDaylight(lamps, (shader) => {
    shader.uniforms.uTail = uTail;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uTail;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= vColor.a > 0.2 ? 1.6 : uTail;');
  });

  for (const [name, mat] of [['paint', paint], ['solid', solid], ['glass', glass], ['lamps', lamps]] as const) body.add(new THREE.Mesh(source.get(name), mat));
  const panel = tailPanel();
  const nose = new THREE.PlaneGeometry(0.21, 0.26).rotateY(Math.PI).translate(0, 0.31, -2.2395); // and a slot in its nose
  const liners = archLiners();
  const dark = new THREE.MeshBasicMaterial({ color: 0x040505, side: THREE.DoubleSide });
  body.add(new THREE.Mesh(panel, paint), new THREE.Mesh(nose, paint), new THREE.Mesh(liners, dark));

  const axles = [FRONT, REAR].map((axle, i) => {
    const end = i ? 'rear' : 'front';
    const wheel = new THREE.InstancedMesh(source.get(`wheel-${end}`), solid, 2);
    const upright = new THREE.InstancedMesh(source.get(`upright-${end}`), solid, 2);
    for (const mesh of [wheel, upright]) {
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      group.add(mesh);
    }
    return { ...axle, wheel, upright };
  });
  castsShadow(group, LAYER_NEAR_CASTER);
  const wheels = axles.flatMap((a) => [{ x: -a.x, z: a.z }, { x: a.x, z: a.z }]);

  const one = new THREE.Vector3(1, 1, 1);
  const pos = new THREE.Vector3();
  const turn = new THREE.Quaternion();
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const matrix = new THREE.Matrix4();

  function update(state: CarState, dt: number): void {
    group.position.set(state.x, state.y, state.z);
    group.rotation.set(0, state.yaw, 0);
    const lean = LEAN * Math.tanh(state.roll / (LEAN * 1.8));
    body.rotation.set(state.pitch * 0.7, 0, lean, 'YXZ');
    body.position.y = state.heave - Math.abs(lean) * 0.85;

    axles.forEach((a, end) => {
      for (let side = 0; side < 2; side++) {
        const i = end * 2 + side;
        const left = side === 0;
        const yaw = (left ? Math.PI : 0) + (end ? 0 : state.steerAngle);
        pos.set(left ? -a.x : a.x, a.radius + state.wheelLift[i], a.z);
        a.wheel.setMatrixAt(side, matrix.compose(pos, turn.setFromEuler(euler.set(left ? state.wheelSpin[i] : -state.wheelSpin[i], yaw, 0)), one));
        a.upright.setMatrixAt(side, matrix.compose(pos, turn.setFromEuler(euler.set(0, yaw, 0)), one));
      }
      a.wheel.instanceMatrix.needsUpdate = true;
      a.upright.instanceMatrix.needsUpdate = true;
    });

    uTail.value += ((state.braking ? 6 : 0.7) - uTail.value) * (1 - Math.exp(-14 * Math.min(dt, 0.05)));
    uReverse.value = state.reversing ? 1 : 0;
  }

  return {
    group,
    wheels,
    renderReflections: gloss.renderReflections,
    update,
    setPressure: gloss.setPressure,
    setSkin: gloss.setSkin,
    dispose: () => {
      gloss.dispose();
      for (const m of [paint, glass, solid, lamps, dark]) m.dispose();
      panel.dispose();
      nose.dispose();
      liners.dispose();
      for (const g of source.values()) g.dispose();
      loading = null;
    },
  };
}
