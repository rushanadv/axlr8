import * as THREE from 'three';

/** Smooth keyframed curve along the car (nose at -z, tail at +z). */
type Curve = ReadonlyArray<readonly [number, number]>;

function at(curve: Curve, z: number): number {
  if (z <= curve[0][0]) return curve[0][1];
  for (let i = 0; i < curve.length - 1; i++) {
    const [z0, a] = curve[i];
    const [z1, b] = curve[i + 1];
    if (z > z1) continue;
    // Catmull-Rom through the neighbours keeps highlights flowing across keyframes
    const p = curve[Math.max(0, i - 1)][1];
    const n = curve[Math.min(curve.length - 1, i + 2)][1];
    const t = (z - z0) / (z1 - z0);
    return 0.5 * (2 * a + (b - p) * t + (2 * p - 5 * a + 4 * b - n) * t * t + (3 * a - p - 3 * b + n) * t * t * t);
  }
  return curve[curve.length - 1][1];
}

export const FRONT_AXLE = { z: -1.32, y: 0.33, arch: 0.368 };
export const REAR_AXLE = { z: 1.3, y: 0.35, arch: 0.392 };

const HULL_W: Curve = [[-2.27, 0.8], [-2.05, 0.9], [-1.32, 0.985], [-0.45, 0.925], [0.35, 0.94], [1.3, 1.02], [2.05, 0.99], [2.28, 0.94]];
const HULL_TOP: Curve = [[-2.27, 0.47], [-2.0, 0.545], [-1.35, 0.69], [-0.8, 0.735], [0.1, 0.775], [1.2, 0.825], [2.0, 0.85], [2.28, 0.83]];
const HULL_MID: Curve = [[-2.27, 0.34], [-1.32, 0.555], [-0.4, 0.53], [0.8, 0.56], [2.28, 0.6]];
const CABIN_W: Curve = [[-0.98, 0.66], [-0.4, 0.76], [0.4, 0.78], [1.1, 0.74], [1.82, 0.6]];
const CABIN_TOP: Curve = [[-0.98, 0.7], [-0.55, 0.925], [-0.16, 1.09], [0.25, 1.155], [0.7, 1.135], [1.25, 0.985], [1.82, 0.8]];

const bump = (d: number, w: number) => Math.exp(-(d * d) / (w * w));
const spow = (v: number, e: number) => Math.sign(v) * Math.pow(Math.abs(v), e);

/** Lower body: v = 0 at the sill, 1 on the centreline of the deck. */
function hullPoint(z: number, v: number, side: number): THREE.Vector3 {
  const w = at(HULL_W, z);
  const top = at(HULL_TOP, z);
  const mid = at(HULL_MID, z);
  const bottom = 0.165 + 0.05 * bump(z + 2.3, 0.3) + 0.09 * bump(z - 2.35, 0.35);
  const haunch = 0.125 * bump(z - FRONT_AXLE.z, 0.46) + 0.095 * bump(z - REAR_AXLE.z, 0.5);
  let x: number;
  let y: number;
  if (v < 0.34) {
    const t = v / 0.34;
    // Side: tucked sill, then a scooped flank between the wheels
    const scoop = 0.05 * Math.sin(Math.PI * t) * bump(z - 0.05, 0.62);
    x = w * (0.925 + 0.075 * Math.sin((t * Math.PI) / 2)) - scoop;
    y = bottom + (mid - bottom) * t;
  } else {
    const f = ((v - 0.34) / 0.66) * (Math.PI / 2);
    const cx = spow(Math.cos(f), 0.5);
    x = w * cx;
    y = mid + (top - mid) * spow(Math.sin(f), 0.62) + haunch * bump(cx - 0.84, 0.2);
  }
  return new THREE.Vector3(x * side, y, z);
}

function cabinPoint(z: number, v: number, side: number, inflate: number): THREE.Vector3 {
  const f = v * (Math.PI / 2);
  const w = at(CABIN_W, z) + inflate;
  const top = at(CABIN_TOP, z) + inflate;
  const tumble = 1 - 0.17 * Math.sin(f);
  return new THREE.Vector3(w * spow(Math.cos(f), 0.56) * tumble * side, 0.66 + (top - 0.66) * spow(Math.sin(f), 0.74), z);
}

function patch(nz: number, nv: number, point: (i: number, j: number) => THREE.Vector3, flip: boolean): THREE.BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= nz; i++) for (let j = 0; j <= nv; j++) pos.push(...point(i / nz, j / nv).toArray());
  for (let i = 0; i < nz; i++) {
    for (let j = 0; j < nv; j++) {
      const a = i * (nv + 1) + j;
      const b = a + nv + 1;
      if (flip) idx.push(a, a + 1, b, a + 1, b + 1, b);
      else idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Whole lower body as one continuous skin, with rounded nose and tail. */
export function buildHull(): THREE.BufferGeometry {
  const z0 = -2.27;
  const z1 = 2.28;
  const cap = 0.1; // share of the length parameter spent rounding each end
  return patch(
    96,
    56,
    (u, q) => {
      const side = q < 0.5 ? -1 : 1;
      const v = 1 - Math.abs(q * 2 - 1);
      const shaped = side < 0 ? q * 2 : 2 - q * 2;
      let z: number;
      let shrink = 0;
      if (u < cap) {
        const a = (1 - u / cap) * (Math.PI / 2);
        z = z0 + 0.1 - Math.sin(a) * 0.1;
        shrink = 1 - Math.cos(a);
      } else if (u > 1 - cap) {
        const a = ((u - 1 + cap) / cap) * (Math.PI / 2);
        z = z1 - 0.07 + Math.sin(a) * 0.07;
        shrink = 1 - Math.cos(a);
      } else {
        z = z0 + 0.1 + ((u - cap) / (1 - 2 * cap)) * (z1 - z0 - 0.17);
      }
      const p = hullPoint(z, Math.min(v, shaped), side);
      const cy = at(HULL_MID, z);
      // Ends curl in by a hand's width, then close flat
      const k = shrink > 0.999 ? 1 : shrink * 0.12;
      p.x *= 1 - k;
      p.y = cy + (p.y - cy) * (1 - (shrink > 0.999 ? 1 : shrink * 0.3));
      return p;
    },
    false,
  );
}

/** A piece of the greenhouse surface between two stations and two heights on one or both sides. */
export function buildCabinPatch(z0: number, z1: number, v0: number, v1: number, inflate: number, side?: number): THREE.BufferGeometry {
  if (side !== undefined) {
    return patch(24, 8, (u, q) => cabinPoint(z0 + (z1 - z0) * u, v0 + (v1 - v0) * q, side, inflate), side > 0);
  }
  return patch(
    40,
    40,
    (u, q) => {
      const s = q < 0.5 ? -1 : 1;
      const v = q < 0.5 ? q * 2 : 2 - q * 2;
      return cabinPoint(z0 + (z1 - z0) * u, v0 + (1 - v0) * v, s, inflate);
    },
    false,
  );
}

/** Outermost x of the body skin at a given station and height. */
function flankX(z: number, y: number): number {
  let best = 0;
  for (let v = 0; v <= 0.9; v += 0.01) {
    const p = hullPoint(z, v, 1);
    const q = hullPoint(z, v + 0.01, 1);
    if (y >= Math.min(p.y, q.y) && y <= Math.max(p.y, q.y)) best = Math.max(best, p.x);
  }
  return best || at(HULL_W, z) * 0.925;
}

/** Rolled wheel-arch lip that follows the flank it sits on. */
export function buildArchLip(axle: { z: number; y: number; arch: number }, side: number): THREE.BufferGeometry {
  return patch(
    30,
    8,
    (u, q) => {
      const a = -0.36 + u * (Math.PI + 0.72);
      const ring = q * Math.PI * 2;
      const r = axle.arch + Math.cos(ring) * 0.014;
      const z = axle.z - Math.cos(a) * r;
      const y = axle.y + Math.sin(a) * r;
      const flank = flankX(axle.z - Math.cos(a) * axle.arch, axle.y + Math.sin(a) * axle.arch);
      return new THREE.Vector3(side * (flank + Math.sin(ring) * 0.016), y, z);
    },
    side < 0,
  );
}
