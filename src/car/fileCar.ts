import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import type { CarState } from '../types';
import { LAYER_NEAR_CASTER, castsShadow, patchDaylight } from '../world/atmosphere';
import type { CarModelHandle } from './carModel';
import { createGloss } from './carPaint';

interface Axle {
  /** Middle of the right-hand wheel. */
  x: number;
  z: number;
  radius: number;
}
export interface FileCar {
  file: string;
  front: Axle;
  rear: Axle;
  paint: { color: number; metalness: number; roughness: number; vertexColors?: boolean };
  glass: { color: number; opacity: number };
  /** GLSL that draws on the paint by position: lamps, stripes, panels. */
  livery?: string;
  /** The most it leans in a corner, in radians. */
  lean: number;
  /** Pieces the model lacks, in the car's paint and in flat black. */
  painted?: () => THREE.BufferGeometry[];
  dark?: () => THREE.BufferGeometry[];
}

const loading = new Map<string, Promise<Map<string, THREE.BufferGeometry>>>();

/** Fetches the file ahead of time; a failure shows up when the car is built. */
export const fetchCar = (car: FileCar): void => void load(car).catch(() => undefined);

function load(car: FileCar): Promise<Map<string, THREE.BufferGeometry>> {
  const under = loading.get(car.file);
  if (under) return under;
  const parts = new GLTFLoader()
    .setMeshoptDecoder(MeshoptDecoder)
    .loadAsync(car.file)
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
        const axle = o.name.endsWith('front') ? car.front : o.name.endsWith('rear') ? car.rear : null;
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
      loading.delete(car.file); // so that choosing it again tries again
      throw err;
    });
  loading.set(car.file, parts);
  return parts;
}

/** A car that comes from a model file: see scripts/pack-car.mjs and scripts/pack-cars.mjs. */
export async function createFileCar(renderer: THREE.WebGLRenderer, car: FileCar): Promise<CarModelHandle> {
  const source = await load(car);
  const lean = car.lean;
  const group = new THREE.Group();
  group.name = 'axlr8-car';
  const body = new THREE.Group();
  group.add(body);
  const gloss = createGloss(renderer, group);
  const { uTail, uReverse } = gloss.lampUniforms;

  const paint = new THREE.MeshPhysicalMaterial({ ...car.paint, clearcoat: 1, clearcoatRoughness: 0.03, side: THREE.DoubleSide });
  gloss.glossy(paint, car.livery);
  const glass = new THREE.MeshPhysicalMaterial({ ...car.glass, metalness: 0, roughness: 0.05, transparent: true, clearcoat: 1, clearcoatRoughness: 0.01, side: THREE.DoubleSide });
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

  for (const [name, mat] of [['paint', paint], ['solid', solid], ['glass', glass], ['lamps', lamps]] as const) if (source.has(name)) body.add(new THREE.Mesh(source.get(name), mat));
  const dark = new THREE.MeshBasicMaterial({ color: 0x040505, side: THREE.DoubleSide });
  const painted = car.painted?.() ?? [];
  const lining = car.dark?.() ?? [];
  for (const g of painted) body.add(new THREE.Mesh(g, paint));
  for (const g of lining) body.add(new THREE.Mesh(g, dark));

  const axles = [car.front, car.rear].map((axle, i) => {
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
    const roll = lean * Math.tanh(state.roll / (lean * 1.8));
    body.rotation.set(state.pitch * 0.7, 0, roll, 'YXZ');
    body.position.y = state.heave - Math.abs(roll) * 0.85;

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
      for (const g of [...painted, ...lining, ...source.values()]) g.dispose();
      loading.delete(car.file);
    },
  };
}
