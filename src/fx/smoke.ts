import * as THREE from 'three';
import type { CarState } from '../types';
import { GRASS } from '../car/surface';
import { DAYLIGHT_GLSL, sunUniforms } from '../world/atmosphere';
import { LAYER_MAIN_ONLY } from '../world/vegetation';

const MAX = 300;
const TILE = 128;

export interface WheelSpot {
  x: number;
  z: number;
}

/** Four billows, 2x2. Red is how thick the smoke is; green and blue are the way its surface faces. */
function billowAtlas(): THREE.DataTexture {
  const size = TILE * 2;
  const thick = new Float32Array(size * size);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  for (let tile = 0; tile < 4; tile++) {
    // Smoke is made of lumps on lumps: a few big ones, each budding smaller ones
    const lumps: Array<[number, number, number, number]> = [];
    const bud = (x: number, y: number, r: number, depth: number) => {
      lumps.push([x, y, r, depth === 0 ? 0.55 : 0.34]);
      if (depth === 3) return;
      for (let i = 0; i < 5; i++) {
        const a = rnd() * Math.PI * 2;
        const d = r * (0.55 + rnd() * 0.4);
        bud(x + Math.cos(a) * d, y + Math.sin(a) * d, r * (0.42 + rnd() * 0.16), depth + 1);
      }
    };
    bud(0, 0, 0.5, 0);
    for (let j = 0; j < TILE; j++) {
      for (let i = 0; i < TILE; i++) {
        const px = ((i + 0.5) / TILE) * 2 - 1;
        const py = ((j + 0.5) / TILE) * 2 - 1;
        let h = 0;
        for (const [x, y, r, gain] of lumps) {
          const q = 1 - ((px - x) ** 2 + (py - y) ** 2) / (r * r);
          if (q > 0) h += (1 - h) * q * gain;
        }
        const edge = Math.min(1, Math.max(0, (0.98 - Math.hypot(px, py)) / 0.4));
        thick[(j + (tile >> 1) * TILE) * size + i + (tile & 1) * TILE] = h * edge * edge * (3 - 2 * edge);
      }
    }
  }
  const data = new Uint8Array(size * size * 4);
  const at = (i: number, j: number) => thick[Math.min(size - 1, Math.max(0, j)) * size + Math.min(size - 1, Math.max(0, i))];
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const o = (j * size + i) * 4;
      const nx = (at(i - 2, j) - at(i + 2, j)) * 5;
      const ny = (at(i, j - 2) - at(i, j + 2)) * 5;
      const l = Math.hypot(nx, ny, 1);
      data[o] = at(i, j) * 255;
      data[o + 1] = (nx / l) * 127 + 128;
      data[o + 2] = (ny / l) * 127 + 128;
      data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

const VERT = /* glsl */ `
  attribute vec4 aPuff; // centre, width
  attribute vec4 aLook; // turn, seed, opacity, age 0..1
  attribute vec2 aDust; // dust or smoke, height of the road under it
  varying vec2 vUv;
  varying vec3 vWorld;
  varying float vAbove;
  varying vec4 vLook;
  varying float vDust;
  varying float vSun;
  varying float vWidth;
  varying mat3 vFrame;
  ${DAYLIGHT_GLSL}
  void main() {
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    float c = cos(aLook.x), s = sin(aLook.x);
    vec3 px = right * c + up * s;
    vec3 py = up * c - right * s;
    vWorld = aPuff.xyz + (px * position.x + py * position.y) * aPuff.w;
    vAbove = vWorld.y - aDust.y;
    vFrame = mat3(px, py, normalize(cross(right, up)));
    float tile = floor(aLook.y * 4.0);
    vUv = (uv + vec2(mod(tile, 2.0), floor(tile / 2.0))) * 0.5;
    vLook = aLook;
    vDust = aDust.x;
    vWidth = aPuff.w;
    // Smoke drifting out of a building's shade lights up
    vSun = sunVisibility(aPuff.xyz + vec3(0.0, 0.3 * aPuff.w, 0.0), vec3(0.0));
    gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
  }
`;

const FRAG = /* glsl */ `
  uniform sampler2D uBillow;
  uniform float uShelter;
  varying vec2 vUv;
  varying vec3 vWorld;
  varying float vAbove;
  varying vec4 vLook;
  varying float vDust;
  varying float vSun;
  varying float vWidth;
  varying mat3 vFrame;
  ${DAYLIGHT_GLSL}
  void main() {
    vec4 t = texture2D(uBillow, vUv);
    if (t.r < 0.03) discard; // the empty corners, before the costly part
    float age = vLook.w;
    // It tears into wisps as it thins out
    vec2 p = vUv * 0.9 + vLook.y * 7.3;
    float n = texture2D(uNoise, p + age * 0.05).b * 0.8 + texture2D(uNoise, p * 2.1 - age * 0.08).g * 0.2;
    float body = t.r * t.r * (3.0 - 2.0 * t.r);
    float thick = smoothstep(0.0, 1.0, mix(t.r, body, 0.6) * 1.3 - n * (0.22 + 0.6 * age));
    float a = thick * vLook.z;
    a *= smoothstep(0.0, 0.10 + 0.14 * vWidth, vAbove); // no hard line where it meets the road
    if (a < 0.004) discard;

    vec3 bump = vec3((t.gb * 2.0 - 1.0) * 0.5, 0.0);
    bump.z = sqrt(max(0.05, 1.0 - dot(bump.xy, bump.xy)));
    vec3 nrm = normalize(vFrame * bump);
    vec3 v = normalize(cameraPosition - vWorld);
    vec3 albedo = mix(vec3(0.80, 0.81, 0.83), vec3(0.42, 0.33, 0.22), vDust);
    // Light soaks in, so the dark side never goes black, and thin edges glow against the sun
    float wrap = clamp((dot(nrm, uSunDir) + 0.8) / 1.8, 0.0, 1.0);
    float through = pow(max(dot(-v, uSunDir), 0.0), 5.0) * (1.0 - thick) * 0.7;
    float deep = mix(1.0, 0.72, thick * (1.0 - smoothstep(0.0, 0.9 * vWidth, vAbove)));
    vec3 col = albedo * (uSunColor * 0.3183 * vSun * (wrap * 0.8 + through) + skyIrradiance(nrm) * 0.95 * uShelter) * deep;
    gl_FragColor = vec4(aerial(col, vWorld), a);
  }
`;

interface Puff {
  x: number;
  y: number;
  z: number;
  /** Height of the road where it was made. */
  floor: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  span: number;
  from: number;
  to: number;
  turn: number;
  spin: number;
  seed: number;
  opacity: number;
  dust: number;
  depth: number;
}

/** Smoke from tyres sliding on tarmac, and dust from grass. It hangs in the street where it was made. */
export class TyreSmoke {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly puffs: Puff[] = [];
  private readonly spare: Puff[] = [];
  private readonly puffAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
  private readonly lookAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
  private readonly dustAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 2), 2);
  private readonly heat = [0, 0, 0, 0];
  private readonly due = [0, 0, 0, 0];
  private readonly lastX = [NaN, NaN, NaN, NaN];
  private readonly lastZ = [NaN, NaN, NaN, NaN];
  private amount = 1;
  private clock = 0;

  constructor() {
    const quad = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = quad.index;
    geo.setAttribute('position', quad.getAttribute('position'));
    geo.setAttribute('uv', quad.getAttribute('uv'));
    for (const a of [this.puffAttr, this.lookAttr, this.dustAttr]) a.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aPuff', this.puffAttr);
    geo.setAttribute('aLook', this.lookAttr);
    geo.setAttribute('aDust', this.dustAttr);
    geo.instanceCount = 0;
    this.mesh = new THREE.Mesh(
      geo,
      new THREE.ShaderMaterial({
        vertexShader: VERT,
        fragmentShader: FRAG,
        uniforms: { ...sunUniforms, uBillow: { value: billowAtlas() } },
        transparent: true,
        depthWrite: false,
      }),
    );
    this.mesh.name = 'tyreSmoke';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5; // after the car's glass
    this.mesh.layers.set(LAYER_MAIN_ONLY);
  }

  setAmount(amount: number): void {
    this.amount = amount;
  }

  clear(): void {
    this.spare.push(...this.puffs.splice(0));
    this.heat.fill(0);
    this.lastX.fill(NaN);
  }

  /** With dt = 0 the smoke hangs still, and only turns to face the camera. */
  update(car: CarState, wheels: readonly WheelSpot[], dt: number, camera: THREE.Camera): void {
    const step = Math.min(dt, 0.1);
    this.clock += step;
    if (step > 0) {
      this.emit(car, wheels, step);
      this.move(step);
    }
    this.upload(camera);
  }

  private emit(car: CarState, wheels: readonly WheelSpot[], dt: number): void {
    const sin = Math.sin(car.yaw);
    const cos = Math.cos(car.yaw);
    const grass = car.surface === GRASS;
    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      const x = car.x + w.x * cos + w.z * sin;
      const z = car.z - w.x * sin + w.z * cos;
      const floor = car.y + (x - car.x) * car.slopeX + (z - car.z) * car.slopeZ;
      const px = Math.hypot(x - this.lastX[i], z - this.lastZ[i]) < 6 ? this.lastX[i] : x;
      const pz = px === x ? z : this.lastZ[i];
      this.lastX[i] = x;
      this.lastZ[i] = z;

      const over = Math.min(1, Math.max(0, (car.wheelSlip[i] - 1.2) / 1.3));
      // Rubber has to get hot before it smokes, and goes on smoking for a moment afterwards
      this.heat[i] += ((grass ? 0 : over) - this.heat[i]) * (1 - Math.exp(-dt * (over > this.heat[i] ? 4.5 : 3)));
      const dust = grass ? Math.min(1, Math.max(0, car.speedAbs - 4) / 22) : 0;
      const strength = grass ? dust * 0.8 : this.heat[i];
      if (strength < 0.08) continue;
      this.due[i] += dt * (14 + 34 * strength) * (0.6 + Math.min(1, car.speedAbs / 25)) * this.amount;
      const n = Math.floor(this.due[i]);
      this.due[i] -= n;
      for (let k = 0; k < n; k++) {
        const f = (k + Math.random()) / n; // spread along the path, so fast slides leave a trail and not dots
        const kick = Math.random() * Math.PI * 2;
        const throwOut = 0.3 + Math.random() * 1.1;
        this.add({
          x: px + (x - px) * f + (Math.random() - 0.5) * 0.22,
          y: floor + 0.1 + Math.random() * 0.12,
          floor,
          z: pz + (z - pz) * f + (Math.random() - 0.5) * 0.22,
          // The car's wake drags new smoke along behind it
          vx: car.vx * 0.26 + Math.cos(kick) * throwOut,
          vy: 0.25 + Math.random() * 0.7,
          vz: car.vz * 0.26 + Math.sin(kick) * throwOut,
          life: 0,
          span: (grass ? 0.9 : 1.5) + Math.random() * 1.5 * (0.5 + strength * 0.5),
          from: 0.7 + Math.random() * 0.4,
          to: (grass ? 1.4 : 1.9) + Math.random() * 1.9 * strength,
          turn: Math.random() * Math.PI * 2,
          spin: (Math.random() - 0.5) * 1.3,
          seed: Math.random() * 0.999,
          opacity: (grass ? 0.26 : 0.42) * (0.35 + 0.65 * strength) * (0.75 + Math.random() * 0.4),
          dust: grass ? 1 : 0,
          depth: 0,
        });
      }
    }
  }

  private add(p: Puff): void {
    if (this.puffs.length >= MAX) this.spare.push(this.puffs.shift()!);
    const slot = this.spare.pop();
    this.puffs.push(slot ? Object.assign(slot, p) : p);
  }

  private move(dt: number): void {
    const drag = Math.exp(-2.1 * dt);
    let kept = 0;
    for (const p of this.puffs) {
      p.life += dt;
      if (p.life >= p.span) {
        this.spare.push(p);
        continue;
      }
      // A light sea breeze, with eddies the size of the puff
      const wx = 0.55 + Math.sin(p.z * 0.9 + this.clock * 1.1 + p.seed * 6) * 0.45;
      const wz = 0.25 + Math.cos(p.x * 0.9 - this.clock * 0.9 + p.seed * 9) * 0.45;
      p.vx = wx + (p.vx - wx) * drag;
      p.vz = wz + (p.vz - wz) * drag;
      p.vy = 0.34 + (p.vy - 0.34) * drag;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.turn += p.spin * dt * (1 - p.life / p.span);
      this.puffs[kept++] = p;
    }
    this.puffs.length = kept;
  }

  private upload(camera: THREE.Camera): void {
    const cam = camera.position;
    for (const p of this.puffs) p.depth = (p.x - cam.x) ** 2 + (p.y - cam.y) ** 2 + (p.z - cam.z) ** 2;
    const order = this.puffs.slice().sort((a, b) => b.depth - a.depth);
    let i = 0;
    for (const p of order) {
      const age = p.life / p.span;
      const size = p.from + (p.to - p.from) * (1 - Math.exp(-p.life * 2.1));
      const fade = Math.min(1, p.life / 0.2) * (1 - age) ** 1.5;
      // Smoke right in front of the camera thins out, so the car and the road stay in sight
      const near = Math.min(1, Math.max(0, (Math.sqrt(p.depth) - 2.2) / 5.3));
      const opacity = p.opacity * fade * near * near * (3 - 2 * near);
      if (opacity < 0.006) continue;
      this.puffAttr.setXYZW(i, p.x, p.y + size * 0.26, p.z, size * 1.35);
      this.lookAttr.setXYZW(i, p.turn, p.seed, opacity, age);
      this.dustAttr.setXY(i, p.dust, p.floor);
      i++;
    }
    this.mesh.geometry.instanceCount = i;
    this.mesh.visible = i > 0;
    for (const a of [this.puffAttr, this.lookAttr, this.dustAttr]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, i * a.itemSize);
      a.needsUpdate = true;
    }
  }

  dispose(): void {
    (this.mesh.material.uniforms.uBillow.value as THREE.Texture).dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
