/**
 * Blows air over each car and saves the average flow, which the garage draws as smoke and surface pressure.
 *
 *   npm run airflow            every car
 *   npm run airflow -- gt      one of them
 *
 * Lattice Boltzmann (D3Q19) with a Smagorinsky eddy viscosity, on half the car: left and right are mirror images.
 * Seven-centimetre cells are enough to show where air speeds up, slows down and breaks away. They are far too
 * coarse for drag figures, so none are taken from it.
 */
import fs from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { APEX } from '../src/car/apexModel';
import type { FileCar } from '../src/car/fileCar';
import { KESTREL, RAZOR, VANDAL } from '../src/car/guestCars';
import { AIR, type AirCar } from '../src/garage/airGrid';
import { GT_SHAPE, WEDGE_SHAPE, bodyPanels, hoopWing } from '../src/car/bodySurface';

const D = AIR.cell;
// The tunnel is longer, wider and taller than the part that is kept
const NX = 38;
const NY = 44;
const NZ = 190;
const Z0 = AIR.z0 - 26 * D;
const N = NX * NY * NZ;
const at = (x: number, y: number, z: number) => x + NX * (y + NY * z);

/** The cars whose shape comes from a model file. */
const FILES: Partial<Record<AirCar, FileCar>> = { apex: APEX, kestrel: KESTREL, vandal: VANDAL, razor: RAZOR };
async function loadParts(id: AirCar): Promise<Map<string, THREE.BufferGeometry> | null> {
  if (!FILES[id]) return null;
  const parts = new Map<string, THREE.BufferGeometry>();
  const file = fs.readFileSync(`public/cars/${id}.glb`);
  const { scene } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer, '');
  scene.updateMatrixWorld(true);
  scene.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    const g = o.geometry as THREE.BufferGeometry;
    const p = g.getAttribute('position');
    const v = new THREE.Vector3();
    const metres = new THREE.Float32BufferAttribute(new Float32Array(p.count * 3), 3);
    for (let i = 0; i < p.count; i++) metres.setXYZ(i, ...v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld).toArray());
    g.setAttribute('position', metres);
    parts.set(o.name, g);
  });
  return parts;
}

/** Which cells the car fills. */
function voxels(id: AirCar, parts: Map<string, THREE.BufferGeometry> | null): Uint8Array {
  const shape = id === 'gt' ? GT_SHAPE : WEDGE_SHAPE;
  const panels = bodyPanels(shape);
  const solid = new Uint8Array(N);
  const top = new Float32Array(NX * NZ);
  const eachTriangle = (g: THREE.BufferGeometry, fn: (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => void) => {
    const p = (g.index ? g.toNonIndexed() : g).getAttribute('position');
    const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] as const;
    for (let i = 0; i < p.count; i += 3) {
      v.forEach((q, k) => q.fromBufferAttribute(p, i + k));
      fn(...v);
    }
  };
  // Body and cabin: everything between the floor pan and the highest skin above it
  for (const g of parts ? [parts.get('paint')!, parts.get('glass')!] : [panels.buildHull(), panels.buildCabinPatch(-0.98, id === 'gt' ? 1.95 : 1.82, 0, 1, 0)]) {
    eachTriangle(g, (a, b, c) => {
      const det = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z);
      if (Math.abs(det) < 1e-9) return;
      const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x) / D - 0.5));
      const x1 = Math.min(NX - 1, Math.ceil(Math.max(a.x, b.x, c.x) / D - 0.5));
      const z0 = Math.floor((Math.min(a.z, b.z, c.z) - Z0) / D - 0.5);
      const z1 = Math.ceil((Math.max(a.z, b.z, c.z) - Z0) / D - 0.5);
      for (let i = x0; i <= x1; i++) {
        for (let k = z0; k <= z1; k++) {
          const x = (i + 0.5) * D;
          const z = Z0 + (k + 0.5) * D;
          const u = ((b.z - c.z) * (x - c.x) + (c.x - b.x) * (z - c.z)) / det;
          const v = ((c.z - a.z) * (x - c.x) + (a.x - c.x) * (z - c.z)) / det;
          if (u < -1e-4 || v < -1e-4 || u + v > 1.0001) continue;
          const h = u * a.y + v * b.y + (1 - u - v) * c.y;
          if (h > top[i + NX * k]) top[i + NX * k] = h;
        }
      }
    });
  }
  const fill = (test: (x: number, y: number, z: number) => boolean) => {
    for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) if (test((i + 0.5) * D, (j + 0.5) * D, Z0 + (k + 0.5) * D)) solid[at(i, j, k)] = 1;
  };
  for (let k = 0; k < NZ; k++) {
    for (let i = 0; i < NX; i++) {
      const z = Z0 + (k + 0.5) * D;
      const floor = 0.16 + Math.max(0, z - 1.75) * 0.17; // the diffuser rises
      for (let j = 0; j < NY; j++) if ((j + 0.5) * D > floor && (j + 0.5) * D < top[i + NX * k]) solid[at(i, j, k)] = 1;
    }
  }
  const file = FILES[id];
  const axles = file ? [file.front, file.rear].map((a) => [a.z, a.radius, a.x - 0.14, a.x + 0.16]) : [[shape.front.z, 0.34, 0.71, 0.99], [shape.rear.z, 0.355, 0.71, 0.99]];
  for (const [az, r, inner, outer] of axles) fill((x, y, z) => x > inner && x < outer && Math.hypot(y - r, z - az) < r);
  fill((x, y, z) => x > 0.78 && x < 1.0 && Math.abs(y - 0.84) < 0.05 && Math.abs(z + 0.56) < 0.05); // mirror
  if (id !== 'gt') {
    // Wings are thin: mark every cell their skin passes through
    const p = new THREE.Vector3();
    eachTriangle(parts ? parts.get('solid')! : hoopWing(), (a, b, c) => {
      if (parts && Math.min(a.y, b.y, c.y) < 1.07 && Math.max(a.z, b.z, c.z) < 1.8 && Math.min(a.z, b.z, c.z) > -1.9) return;
      for (let u = 0; u <= 1; u += 0.1) {
        for (let v = 0; u + v <= 1; v += 0.1) {
          p.set(0, 0, 0).addScaledVector(a, u).addScaledVector(b, v).addScaledVector(c, 1 - u - v);
          if (p.x >= 0) solid[at(Math.floor(p.x / D), Math.floor(p.y / D), Math.floor((p.z - Z0) / D))] = 1;
        }
      }
    });
  }
  return solid;
}

const E: Array<[number, number, number]> = [];
for (let z = -1; z <= 1; z++) for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) if (Math.abs(x) + Math.abs(y) + Math.abs(z) <= 2) E.push([x, y, z]);
const Q = E.length;
const W = E.map(([x, y, z]) => [1 / 3, 1 / 18, 1 / 36][Math.abs(x) + Math.abs(y) + Math.abs(z)]);
const find = (x: number, y: number, z: number) => E.findIndex((e) => e[0] === x && e[1] === y && e[2] === z);
const U = 0.09; // wind speed in cells per step
const TAU = 0.508;
const SMAGORINSKY = 0.03;

async function run(id: AirCar): Promise<void> {
  const began = Date.now();
  const solid = voxels(id, await loadParts(id));
  // Where each population comes from: a neighbour, the cell's own opposite off a surface, or its mirror image off a wall
  const from = new Int32Array(Q * N);
  for (let k = 0; k < NZ; k++) for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const c = at(i, j, k);
    for (let q = 0; q < Q; q++) {
      let [ex, ey] = E[q];
      const ez = E[q][2];
      let x = i - ex;
      let y = j - ey;
      const z = Math.max(0, Math.min(NZ - 1, k - ez));
      if (x < 0 || x >= NX) { x = i; ex = -ex; }
      if (y < 0 || y >= NY) { y = j; ey = -ey; }
      const s = at(x, y, z);
      from[c * Q + q] = solid[s] ? c * Q + find(-E[q][0], -E[q][1], -ez) : s * Q + find(ex, ey, ez);
    }
  }
  const eq = (q: number, rho: number, x: number, y: number, z: number) => {
    const eu = E[q][0] * x + E[q][1] * y + E[q][2] * z;
    return W[q] * rho * (1 + 3 * eu + 4.5 * eu * eu - 1.5 * (x * x + y * y + z * z));
  };
  let f = new Float32Array(Q * N);
  let g = new Float32Array(Q * N);
  const rest = Float32Array.from(E, (_, q) => eq(q, 1, 0, 0, U));
  for (let c = 0; c < N; c++) f.set(rest, c * Q);
  const mean = new Float32Array(N * 4);
  const EX = Float64Array.from(E, (e) => e[0]);
  const EY = Float64Array.from(E, (e) => e[1]);
  const EZ = Float64Array.from(E, (e) => e[2]);
  const WD = Float64Array.from(W);
  const h = new Float64Array(Q);
  const ne = new Float64Array(Q);
  const settle = 2600;
  const steps = settle + 1800;
  for (let t = 0; t < steps; t++) {
    for (let c = NX * NY; c < N; c++) {
      if (solid[c]) continue;
      const o = c * Q;
      let rho = 0, x = 0, y = 0, z = 0;
      for (let q = 0; q < Q; q++) {
        const v = f[from[o + q]];
        h[q] = v;
        rho += v;
        x += v * EX[q];
        y += v * EY[q];
        z += v * EZ[q];
      }
      x /= rho; y /= rho; z /= rho;
      const uu = 1 - 1.5 * (x * x + y * y + z * z);
      let xx = 0, yy = 0, zz = 0, xy = 0, xz = 0, yz = 0;
      for (let q = 0; q < Q; q++) {
        const eu = 3 * (EX[q] * x + EY[q] * y + EZ[q] * z);
        const e = WD[q] * rho * (uu + eu + 0.5 * eu * eu);
        const d = h[q] - e;
        h[q] = e;
        ne[q] = d;
        xx += d * EX[q] * EX[q]; yy += d * EY[q] * EY[q]; zz += d * EZ[q] * EZ[q];
        xy += d * EX[q] * EY[q]; xz += d * EX[q] * EZ[q]; yz += d * EY[q] * EZ[q];
      }
      const stress = Math.sqrt(xx * xx + yy * yy + zz * zz + 2 * (xy * xy + xz * xz + yz * yz));
      // Thicker air towards the outlet soaks up anything that would bounce back
      const base = TAU + Math.max(0, Math.floor(c / (NX * NY)) - NZ + 24) * 0.012;
      const keep = 1 - 1 / (0.5 * (base + Math.sqrt(base * base + (18 * 1.4142 * SMAGORINSKY * stress) / rho)));
      // Only the stress part of what is out of balance is carried over, which keeps it steady at this little viscosity
      const third = (xx + yy + zz) / 3;
      for (let q = 0; q < Q; q++) {
        const a = EX[q], b = EY[q], d = EZ[q];
        const p = xx * a * a + yy * b * b + zz * d * d + 2 * (xy * a * b + xz * a * d + yz * b * d) - third;
        g[o + q] = h[q] + keep * 4.5 * WD[q] * p;
      }
      if (t >= settle) {
        const m = c * 4;
        mean[m] += x; mean[m + 1] += y; mean[m + 2] += z; mean[m + 3] += rho;
      }
    }
    for (let c = 0; c < NX * NY; c++) g.set(rest, c * Q);
    [f, g] = [g, f];
    if (t % 400 === 0) {
      const probe = f[at(5, 30, 60) * Q];
      if (!Number.isFinite(probe)) throw new Error(`${id}: the flow blew up at step ${t}`);
      console.log(id, t, `${((Date.now() - began) / 1000).toFixed(0)} s`);
    }
  }

  // Keep the part around the car: velocity as a share of the wind speed, and pressure coefficient
  const { nx, ny, nz } = AIR;
  const count = steps - settle;
  const kz = Math.round((AIR.z0 - Z0) / D);
  const v = new Float32Array(nx * ny * nz * 4);
  let known = new Uint8Array(nx * ny * nz);
  const calm = mean[at(NX - 2, NY - 2, 14) * 4 + 3] / count;
  let fastest = 0;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const o = i + nx * (j + ny * k);
    const c = at(i, j, k + kz);
    if (solid[c]) continue;
    known[o] = 1;
    for (let a = 0; a < 3; a++) v[o * 4 + a] = mean[c * 4 + a] / count / U;
    v[o * 4 + 3] = (mean[c * 4 + 3] / count - calm) / 3 / (0.5 * U * U);
    fastest = Math.max(fastest, Math.hypot(v[o * 4], v[o * 4 + 1], v[o * 4 + 2]));
  }
  // The skin lies between cells, so carry pressure a little way into the car
  for (let pass = 0; pass < 4; pass++) {
    const next = known.slice();
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const o = i + nx * (j + ny * k);
      if (known[o]) continue;
      let sum = 0;
      let n = 0;
      for (const [x, y, z] of E) {
        const [a, b, c] = [i + x, j + y, k + z];
        if (a < 0 || b < 0 || c < 0 || a >= nx || b >= ny || c >= nz) continue;
        const s = a + nx * (b + ny * c);
        if (known[s]) { sum += v[s * 4 + 3]; n++; }
      }
      if (n) { v[o * 4 + 3] = sum / n; next[o] = 1; }
    }
    known = next;
  }
  const out = new Uint8Array(v.length);
  let low = 0;
  let high = 0;
  for (let i = 0; i < v.length; i++) {
    const pressure = i % 4 === 3;
    if (pressure) { low = Math.min(low, v[i]); high = Math.max(high, v[i]); }
    out[i] = Math.max(0, Math.min(255, Math.round(pressure ? ((v[i] - AIR.cpLow) / (AIR.cpHigh - AIR.cpLow)) * 255 : 128 + v[i] * AIR.unit)));
  }
  fs.mkdirSync('public/garage', { recursive: true });
  fs.writeFileSync(`public/garage/air-${id}.bin`, out);
  console.log(`${id}: fastest ${fastest.toFixed(2)}x, pressure ${low.toFixed(2)} to ${high.toFixed(2)}, ${((Date.now() - began) / 1000).toFixed(0)} s`);
}

const asked = process.argv.slice(2) as AirCar[];
for (const id of asked.length ? asked : (['wedge', 'gt', 'apex', 'kestrel', 'vandal', 'razor'] as const)) await run(id);
