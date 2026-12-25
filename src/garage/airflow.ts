import * as THREE from 'three';
import { AIR, type AirCar } from './airGrid';
import { AIR_RAMP } from './airRamp';

/** The average wind around one car, as saved by scripts/airflow.ts. */
export interface AirField {
  bytes: Uint8Array;
  texture: THREE.Data3DTexture;
}

export async function loadAir(id: AirCar): Promise<AirField> {
  const res = await fetch(`./garage/air-${id}.bin`);
  if (!res.ok) throw new Error(`Could not load the airflow (${res.status})`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length !== AIR.nx * AIR.ny * AIR.nz * 4) throw new Error('The airflow file has the wrong size');
  const texture = new THREE.Data3DTexture(bytes, AIR.nx, AIR.ny, AIR.nz);
  texture.format = THREE.RGBAFormat;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return { bytes, texture };
}

/** Wind at a point, as a share of the wind speed. */
function wind(f: AirField, p: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  const { cell, nx, ny, nz, z0, unit } = AIR;
  const side = p.x < 0 ? -1 : 1;
  const gx = Math.max(0, Math.min(nx - 1.001, Math.abs(p.x) / cell - 0.5));
  const gy = Math.max(0, Math.min(ny - 1.001, p.y / cell - 0.5));
  const gz = Math.max(0, Math.min(nz - 1.001, (p.z - z0) / cell - 0.5));
  const [i, j, k] = [Math.floor(gx), Math.floor(gy), Math.floor(gz)];
  const [a, b, c] = [gx - i, gy - j, gz - k];
  const v = [0, 0, 0];
  for (let n = 0; n < 8; n++) {
    const [di, dj, dk] = [n & 1, (n >> 1) & 1, n >> 2];
    const w = (di ? a : 1 - a) * (dj ? b : 1 - b) * (dk ? c : 1 - c);
    const o = (i + di + nx * (j + dj + ny * (k + dk))) * 4;
    for (let q = 0; q < 3; q++) v[q] += (f.bytes[o + q] - 128) * w;
  }
  return out.set((v[0] / unit) * side, v[1] / unit, v[2] / unit);
}

interface Line {
  points: THREE.Vector3[];
  /** Metres the open wind would have covered by each point, and the local speed as a share of it. */
  time: number[];
  speed: number[];
}

const END = AIR.z0 + AIR.nz * AIR.cell - 0.1;

/** Follows the wind from a point until it leaves the tunnel or stalls. */
function trace(f: AirField, from: THREE.Vector3, length: number): Line {
  const line: Line = { points: [], time: [], speed: [] };
  const p = from.clone();
  const v = new THREE.Vector3();
  const mid = new THREE.Vector3();
  const step = 0.035;
  let t = 0;
  for (let i = 0; i * step < length; i++) {
    wind(f, p, v);
    let s = v.length();
    if (s < 0.06 || p.z > END || Math.abs(p.x) > 1.78 || p.y > 2.06) break;
    if (i % 2 === 0) {
      line.points.push(p.clone());
      line.time.push(t);
      line.speed.push(s);
    }
    wind(f, mid.copy(p).addScaledVector(v, (0.5 * step) / s), v);
    s = Math.max(0.03, v.length());
    p.addScaledVector(v, step / s);
    p.y = Math.max(0.03, p.y);
    t += step / s;
  }
  return line;
}

/** Smoke lines drawn as soft ribbons that always face the camera. */
export class Smoke {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;

  constructor(field: AirField) {
    const lines: Line[] = [];
    const p = new THREE.Vector3();
    // A rake of nozzles ahead of the nose, closer together low down where the car is
    for (const y of [0.11, 0.27, 0.42, 0.6, 0.84, 1.14]) {
      for (const x of [-0.84, -0.58, -0.34, -0.11, 0.11, 0.34, 0.58, 0.84]) lines.push(trace(field, p.set(x, y, AIR.z0 + 0.1), 12));
    }
    // And a few behind the tail, which the oncoming wind never reaches
    for (const y of [0.3, 0.5, 0.72]) for (const x of [-0.62, -0.25, 0.25, 0.62]) lines.push(trace(field, p.set(x, y, 2.42), 5));

    const position: number[] = [];
    const along: number[] = [];
    const data: number[] = [];
    const index: number[] = [];
    const dir = new THREE.Vector3();
    lines.forEach((l, n) => {
      const count = l.points.length;
      if (count < 8) return;
      const seed = (n * 0.618) % 1;
      l.points.forEach((q, i) => {
        dir.subVectors(l.points[Math.min(count - 1, i + 1)], l.points[Math.max(0, i - 1)]).normalize();
        const base = position.length / 3;
        const fade = Math.min(1, i / 8, (count - 1 - i) / 14);
        for (const side of [-1, 1]) {
          position.push(q.x, q.y, q.z);
          along.push(dir.x, dir.y, dir.z, side);
          data.push(l.time[i], l.speed[i], seed, fade);
        }
        if (i < count - 1) index.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
      });
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    g.setAttribute('along', new THREE.Float32BufferAttribute(along, 4));
    g.setAttribute('flow', new THREE.Float32BufferAttribute(data, 4));
    g.setIndex(index);
    const m = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: { uTime: { value: 0 }, uOn: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute vec4 along;
        attribute vec4 flow;
        uniform float uTime;
        varying vec4 vFlow;
        varying float vSide;
        void main() {
          vec3 p = position;
          // Slowed air tumbles, and the smoke spreads as it does
          float loose = clamp(1.0 - flow.y, 0.0, 1.0) * smoothstep(-0.5, 2.5, p.z);
          float a = flow.x * 5.0 - uTime * 5.0 + flow.z * 40.0;
          p += vec3(sin(a), cos(a * 1.31), 0.0) * 0.022 * loose;
          vec4 w = modelMatrix * vec4(p, 1.0);
          vec3 across = normalize(cross(mat3(modelMatrix) * along.xyz, cameraPosition - w.xyz));
          w.xyz += across * along.w * (0.009 + 0.026 * loose + 0.004 * smoothstep(-3.0, 4.0, p.z));
          vFlow = flow;
          vSide = along.w;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: /* glsl */ `
        ${AIR_RAMP}
        uniform float uTime;
        uniform float uOn;
        varying vec4 vFlow;
        varying float vSide;
        void main() {
          float t = vFlow.x - uTime + vFlow.z * 9.0;
          float puff = 0.62 + 0.24 * sin(t * 5.1 + 2.0 * sin(t * 1.7)) + 0.14 * sin(t * 13.0 + vFlow.z * 20.0);
          float soft = 1.0 - vSide * vSide;
          float alpha = soft * puff * vFlow.w * uOn * mix(0.12, 0.85, smoothstep(0.12, 0.85, vFlow.y));
          gl_FragColor = vec4(airRamp((vFlow.y - 1.0) * 1.9) * 0.95, alpha);
        }`,
    });
    this.mesh = new THREE.Mesh(g, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
