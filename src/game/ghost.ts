import * as THREE from 'three';
import type { CarState } from '../types';
import { LAYER_MAIN_ONLY } from '../world/vegetation';

const EVERY = 0.1; // seconds between samples
const SIZE = 4; // x, y, z, yaw
const MOST = 6000;

function key(track: string): string {
  return `axlr8.ghost.${track}`;
}

/** Your best lap, driven again beside you by a see-through car. */
export class Ghost {
  readonly group = new THREE.Group();
  private readonly material = new THREE.ShaderMaterial({
    transparent: true,
    uniforms: { uOn: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        vec4 p = vec4(position, 1.0);
        vec3 n = normal;
        #ifdef USE_INSTANCING
          p = instanceMatrix * p;
          n = mat3(instanceMatrix) * n;
        #endif
        vec4 mv = modelViewMatrix * p;
        vN = normalMatrix * n;
        vV = -mv.xyz;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uOn;
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        float rim = 1.0 - abs(dot(normalize(vN), normalize(vV)));
        gl_FragColor = vec4(mix(vec3(0.42, 0.5, 0.52), vec3(1.0), rim), uOn * (0.22 + 0.6 * rim * rim));
      }`,
  });
  private lap: Float32Array | null = null;
  private lapMs = 0;
  private taking: number[] = [];
  private near = 0;
  private lost = false;
  private before: { ms: number; at: [number, number, number, number] } | null = null;

  constructor(private readonly track: string, private readonly best: number | null) {
    this.group.visible = false;
    this.read();
  }

  /** Takes on the shape of a car. */
  setShape(car: THREE.Object3D): void {
    this.group.clear();
    car.updateWorldMatrix(true, true);
    const inverse = car.matrixWorld.clone().invert();
    car.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const copy = o instanceof THREE.InstancedMesh ? new THREE.InstancedMesh(o.geometry, this.material, o.count) : new THREE.Mesh(o.geometry, this.material);
      if (o instanceof THREE.InstancedMesh) {
        (copy as THREE.InstancedMesh).instanceMatrix.copy(o.instanceMatrix as THREE.InstancedBufferAttribute);
        copy.frustumCulled = false;
      }
      copy.applyMatrix4(inverse.clone().multiply(o.matrixWorld));
      copy.layers.set(LAYER_MAIN_ONLY);
      copy.renderOrder = 5;
      this.group.add(copy);
    });
  }

  start(): void {
    this.taking = [];
    this.near = 0;
    this.lost = false;
    this.before = null;
  }

  record(car: CarState, lapMs: number): void {
    const now: [number, number, number, number] = [car.x, car.y, car.z, car.yaw];
    const was = this.before ?? { ms: lapMs, at: now };
    // Frames do not fall on the tenths, so each sample is worked out from the frames either side
    for (let n = this.taking.length / SIZE; n < MOST && n * EVERY * 1000 <= lapMs; n++) {
      const k = lapMs > was.ms ? Math.max(0, (n * EVERY * 1000 - was.ms) / (lapMs - was.ms)) : 1;
      const turn = Math.atan2(Math.sin(now[3] - was.at[3]), Math.cos(now[3] - was.at[3]));
      this.taking.push(...[0, 1, 2].map((c) => was.at[c] + (now[c] - was.at[c]) * k), was.at[3] + turn * k);
    }
    this.before = { ms: lapMs, at: now };
  }

  /** The lap just driven becomes the one to chase. */
  keep(car: CarState, lapMs: number): void {
    this.taking.push(car.x, car.y, car.z, car.yaw);
    this.lap = Float32Array.from(this.taking);
    this.lapMs = lapMs;
    const bytes = new Uint8Array(this.lap.buffer);
    let text = '';
    for (let i = 0; i < bytes.length; i += 4096) text += String.fromCharCode(...bytes.subarray(i, i + 4096));
    try {
      localStorage.setItem(key(this.track), `${lapMs}:${btoa(text)}`);
    } catch {
      // Storage is full or blocked: it still runs until the page closes
    }
  }

  private read(): void {
    try {
      const [ms, data] = (localStorage.getItem(key(this.track)) ?? '').split(':');
      if (!data || Number(ms) !== this.best) return; // a different lap than the best one
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const lap = new Float32Array(bytes.buffer, 0, Math.floor(bytes.length / 4));
      if (lap.length < SIZE * 20 || lap.length > SIZE * (MOST + 1) || lap.length % SIZE || !lap.every(Number.isFinite)) return;
      this.lap = lap;
      this.lapMs = Number(ms);
    } catch {
      // Unreadable: no ghost until the next best lap
    }
  }

  /** Puts the ghost where it was at this point of its lap. */
  update(lapMs: number, racing: boolean, car: CarState, eye: THREE.Vector3): void {
    const lap = this.lap;
    this.group.visible = racing && lap !== null && lapMs < this.lapMs;
    if (!lap || !this.group.visible) return;
    const last = lap.length / SIZE - 1;
    const at = Math.min(last - 0.001, lapMs / 1000 / EVERY);
    const i = Math.floor(at);
    const k = at - i;
    const a = i * SIZE;
    const b = a + SIZE;
    const mix = (c: number) => lap[a + c] + (lap[b + c] - lap[a + c]) * k;
    const turn = Math.atan2(Math.sin(lap[b + 3] - lap[a + 3]), Math.cos(lap[b + 3] - lap[a + 3]));
    this.group.position.set(mix(0), mix(1), mix(2));
    const ground = Math.hypot(lap[b] - lap[a], lap[b + 2] - lap[a + 2]);
    this.group.rotation.set(ground > 0.3 ? Math.atan2(lap[b + 1] - lap[a + 1], ground) : 0, lap[a + 3] + turn * k, 0, 'YXZ');
    // Never in the way: it fades out as it comes close to the car or the camera
    const clear = Math.min(this.group.position.distanceTo(eye) - 3, Math.hypot(car.x - this.group.position.x, car.z - this.group.position.z) - 1.5);
    this.material.uniforms.uOn.value = Math.max(0, Math.min(1, clear / 7));
    if (clear <= 0) this.group.visible = false;
  }

  /** Milliseconds behind the ghost at this spot on the road (negative = ahead), or null without one. */
  gap(car: CarState, lapMs: number): number | null {
    const lap = this.lap;
    if (!lap || lapMs < 1500) return null;
    const last = lap.length / SIZE - 1;
    let best = Infinity;
    let at = this.near;
    // Look around where it was last found, so that a road which comes back past itself does not confuse it
    const [from, to] = this.lost ? [0, last] : [Math.max(0, this.near - 30), Math.min(last, this.near + 60)];
    for (let i = from; i < to; i++) {
      const o = i * SIZE;
      const [dx, dz] = [lap[o + SIZE] - lap[o], lap[o + SIZE + 2] - lap[o + 2]];
      const long = dx * dx + dz * dz;
      const k = long > 1e-4 ? Math.max(0, Math.min(1, ((car.x - lap[o]) * dx + (car.z - lap[o + 2]) * dz) / long)) : 0;
      const away = (car.x - lap[o] - dx * k) ** 2 + (car.z - lap[o + 2] - dz * k) ** 2;
      if (away < best) {
        best = away;
        at = i + k;
      }
    }
    this.lost = best > 900;
    if (this.lost) return null;
    this.near = Math.floor(at);
    return lapMs - at * EVERY * 1000;
  }

  dispose(): void {
    this.material.dispose();
  }
}
