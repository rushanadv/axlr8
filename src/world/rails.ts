import * as THREE from 'three';
import { railEdges, smoothCircuit, type RailPoint } from '../game/circuit';
import { Lot } from '../game/lot';
import { buildRacingLine } from '../game/racingLine';
import type { CityData } from '../types';
import { COVER_GLSL, DAYLIGHT_GLSL, LAYER_NEAR_CASTER, patchDaylight, sunUniforms } from './atmosphere';
import { LAYER_MAIN_ONLY } from './vegetation';

export interface RailsHandle {
  /** Opens or closes the way out of the car park. */
  setGate: (open: boolean) => void;
  group: THREE.Group;
  update: (car: THREE.Vector3, eye: THREE.Vector3, all?: boolean) => void;
  dispose: () => void;
}

const FOOT = 0.3;
const TOP = 1.2;
const THICK = 0.09;
const CHUNK = 96; // points per mesh
const REACH = 800; // stretches closer than this to the eye are built (m)

const GLASS_VERT = /* glsl */ `
  attribute vec3 aRail; // metres along the lap, how hard to brake here (0..1), height above the road
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vRail;
  void main() {
    vWorldPos = position;
    vNormal = normal;
    vRail = aRail;
    gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
  }
`;

const GLASS_FRAG = /* glsl */ `
  ${DAYLIGHT_GLSL}
  ${COVER_GLSL}
  uniform vec3 uCar;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying vec3 vRail;

  void main() {
    vec3 n = normalize(vNormal);
    vec3 v = normalize(cameraPosition - vWorldPos);
    if (!gl_FrontFacing) n = -n;
    float h = (vRail.z - ${FOOT.toFixed(2)}) / ${(TOP - FOOT).toFixed(2)};
    float s = vRail.x;
    float sFw = max(fwidth(s), 0.003);

    // Laminated panels: pale green body, brighter where the light runs out through the cut edges
    float seam = abs(fract(s / 2.4 + 0.5) - 0.5) * 2.4;
    float edge = 1.0 - smoothstep(0.02, 0.03 + sFw, seam);
    edge = max(edge * min(1.0, 0.05 / sFw), smoothstep(0.93, 1.0, h) * 0.8);
    float ndv = abs(dot(n, v));
    float fresnel = 0.05 + 0.5 * pow(1.0 - ndv, 3.0);
    vec3 sky = skyRadiance(normalize(reflect(-v, n) + vec3(0.0, 0.12, 0.0)));
    float sun = sunVisibility(vWorldPos, n);
    float open = coverLight(s);
    vec3 light = skyIrradiance(n) * open + uSunColor * 0.10 * sun + tunnelLamps(s, 3.0, 4.5) * 0.12;
    sky *= open;

    // Chevrons printed in the glass, pointing along the lap and turning red where the road asks for brakes
    float u = s + abs(h - 0.5) * 0.62;
    float arrow = abs(fract(u / 1.2) - 0.5) * 1.2;
    float print = 1.0 - smoothstep(0.15 - sFw * 0.5, 0.15 + sFw, arrow);
    print = mix(print, 0.25, smoothstep(0.3, 1.2, sFw));
    print *= smoothstep(0.16, 0.20, h) * smoothstep(0.84, 0.80, h);
    float hot = smoothstep(0.12, 0.5, vRail.y);
    vec3 ink = mix(vec3(0.86, 0.88, 0.86), mix(vec3(0.95, 0.50, 0.08), vec3(0.80, 0.07, 0.04), smoothstep(0.35, 0.8, vRail.y)), hot);

    vec2 gap = vWorldPos.xz - uCar.xz;
    float near = exp(-dot(gap, gap) / 42.0);
    float printed = print * (0.10 + 0.50 * hot + 0.35 * near);

    vec3 body = vec3(0.50, 0.68, 0.66) * light;
    vec3 col = mix(body, sky, fresnel / (fresnel + 0.16));
    float a = 0.12 + fresnel * 0.55 + 0.05 * (1.0 - h);
    col = mix(col, vec3(0.72, 0.90, 0.86) * light * 1.25, edge);
    a = mix(a, 0.62, edge);
    col = mix(col, ink * (light * 1.1 + 0.12 * hot), printed / (printed + a * (1.0 - printed) + 0.001));
    a = a + printed * (1.0 - a);

    gl_FragColor = vec4(min(max(aerial(col, vWorldPos), 0.0), vec3(20.0)), a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** Glass rails on a steel foot along both sides of the lap, across every side street and bridge. */
export function buildRails(data: CityData): RailsHandle {
  const group = new THREE.Group();
  group.name = 'rails';
  const own: Array<{ dispose: () => void }> = [];
  const pts = smoothCircuit(data.route, data.routeLength);
  const n = pts.length;
  const mapped = data.route.length;
  const line = buildRacingLine(data.route);

  // Braking asked of a car on the racing line, spread over a few points so the colour builds up
  const braking = data.route.map((_, i) => {
    const j = (i + 1) % mapped;
    const ds = Math.max(1, Math.hypot(line.x[j] - line.x[i], line.z[j] - line.z[i]));
    return Math.max(0, (line.speed[i] ** 2 - line.speed[j] ** 2) / (2 * ds)) / 9.3;
  });
  const asked = (i: number) => {
    const at = (i / n) * mapped;
    let sum = 0;
    for (let k = -3; k <= 3; k++) sum += braking[(Math.round(at) + k + mapped) % mapped];
    return Math.min(1, sum / 7);
  };

  const uCar = { value: new THREE.Vector3(0, -100, 0) };
  const glass = new THREE.ShaderMaterial({
    name: 'RailGlass',
    uniforms: { ...sunUniforms, uCar },
    vertexShader: GLASS_VERT,
    fragmentShader: GLASS_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const steel = new THREE.MeshStandardMaterial({ color: 0xa9afb2, roughness: 0.42, metalness: 0.55 });
  patchDaylight(steel);
  own.push(glass, steel);

  const edges = railEdges(pts);

  /** One stretch of both rails. */
  const lot = new Lot(data.route);
  const gate = edges[0].map((e) => lot.isGate(e.x, e.z));
  let open = false;
  const build = (from: number): THREE.Mesh[] => {
    const to = Math.min(n, from + CHUNK);
    const gPos: number[] = [];
    const gNor: number[] = [];
    const gRail: number[] = [];
    const mPos: number[] = [];
    const mNor: number[] = [];
    edges.forEach((edge, left) => {
      const away = (i: number) => open && left === 0 && gate[i];
      const quad = (a: RailPoint, b: RailPoint, o0: number, y0: number, o1: number, y1: number, nx: number, ny: number, nz: number) => {
        const c = [
          [a.x + a.ox * o0, a.y + y0, a.z + a.oz * o0], [b.x + b.ox * o0, b.y + y0, b.z + b.oz * o0],
          [b.x + b.ox * o1, b.y + y1, b.z + b.oz * o1], [a.x + a.ox * o1, a.y + y1, a.z + a.oz * o1],
        ];
        // Wound so that the front of the face is the side its normal points to
        const ux = c[1][0] - c[0][0], uz = c[1][2] - c[0][2];
        const vx = c[2][0] - c[0][0], vy = c[2][1] - c[0][1], vz = c[2][2] - c[0][2];
        const facing = -uz * vy * nx + (uz * vx - ux * vz) * ny + ux * vy * nz;
        for (const k of facing >= 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]) {
          mPos.push(...c[k]);
          mNor.push(nx, ny, nz);
        }
      };
      for (let i = from; i < to; i++) {
        if (away(i)) continue;
        const a = edge[i];
        const b = edge[(i + 1) % n];
        const s0 = pts[i].s;
        const s1 = i + 1 === n ? data.routeLength : pts[i + 1].s;
        const h0 = asked(i);
        const h1 = asked((i + 1) % n);
        const corner = (e: RailPoint, y: number, s: number, hot: number) => {
          gPos.push(e.x + e.ox * THICK * 0.5, e.y + y, e.z + e.oz * THICK * 0.5);
          gNor.push(-e.ox, 0, -e.oz);
          gRail.push(s, hot, y);
        };
        for (const [e, y, s, hot] of [[a, FOOT, s0, h0], [b, FOOT, s1, h1], [b, TOP, s1, h1], [a, FOOT, s0, h0], [b, TOP, s1, h1], [a, TOP, s0, h0]] as const) corner(e, y, s, hot);

        const w = 0.07;
        quad(a, b, -w, 0.0, -w * 0.4, FOOT, -a.ox, 0.1, -a.oz); // foot: road side, top, back
        quad(a, b, -w * 0.4, FOOT, THICK + w * 0.4, FOOT, 0, 1, 0);
        quad(a, b, THICK + w, 0.0, THICK + w * 0.4, FOOT, a.ox, 0.1, a.oz);
        quad(a, b, -0.02, TOP, -0.02, TOP + 0.05, -a.ox, 0, -a.oz); // handrail
        quad(a, b, -0.02, TOP + 0.05, THICK + 0.02, TOP + 0.05, 0, 1, 0);
        quad(a, b, THICK + 0.02, TOP, THICK + 0.02, TOP + 0.05, a.ox, 0, a.oz);
      }
      // Posts behind the glass, one to a panel
      for (let s = Math.ceil(pts[from].s / 4.8) * 4.8, i = from; i < to; i++) {
        const s1 = i + 1 === n ? data.routeLength : pts[i + 1].s;
        for (; s < s1; s += 4.8) {
          if (away(i)) continue;
          const t = (s - pts[i].s) / (s1 - pts[i].s || 1);
          const a = edge[i];
          const b = edge[(i + 1) % n];
          const x = a.x + (b.x - a.x) * t + a.ox * (THICK + 0.02);
          const z = a.z + (b.z - a.z) * t + a.oz * (THICK + 0.02);
          const post = new THREE.BoxGeometry(0.06, TOP - FOOT, 0.05).toNonIndexed();
          post.rotateY(Math.atan2(a.ox, a.oz)).translate(x, a.y + (b.y - a.y) * t + (TOP + FOOT) / 2, z);
          mPos.push(...post.getAttribute('position').array);
          mNor.push(...post.getAttribute('normal').array);
          post.dispose();
        }
      }
    });

    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', new THREE.Float32BufferAttribute(gPos, 3));
    gg.setAttribute('normal', new THREE.Float32BufferAttribute(gNor, 3));
    gg.setAttribute('aRail', new THREE.Float32BufferAttribute(gRail, 3));
    const panels = new THREE.Mesh(gg, glass);
    panels.renderOrder = 4; // over the road paint, under tyre smoke
    panels.layers.set(LAYER_MAIN_ONLY);
    const mg = new THREE.BufferGeometry();
    mg.setAttribute('position', new THREE.Float32BufferAttribute(mPos, 3));
    mg.setAttribute('normal', new THREE.Float32BufferAttribute(mNor, 3));
    const frame = new THREE.Mesh(mg, steel);
    frame.layers.set(LAYER_MAIN_ONLY);
    frame.layers.enable(LAYER_NEAR_CASTER);
    for (const m of [panels, frame]) {
      m.geometry.computeBoundingSphere();
      m.matrixAutoUpdate = false;
      group.add(m);
    }
    return [panels, frame];
  };

  // Only the stretches near the eye exist: one is made per frame, before it can be seen
  const starts = Array.from({ length: Math.ceil(n / CHUNK) }, (_, i) => i * CHUNK);
  const near = starts.map((from) => pts[Math.min(n - 1, from + CHUNK / 2)]);
  const made = new Map<number, THREE.Mesh[]>();
  const look = (eye: THREE.Vector3, all: boolean) => {
    for (const from of starts) {
      const p = near[from / CHUNK];
      const d = Math.hypot(p.x - eye.x, p.z - eye.z);
      const has = made.get(from);
      if (has && d > REACH + 250) {
        for (const m of has) {
          group.remove(m);
          m.geometry.dispose();
        }
        made.delete(from);
      } else if (!has && d < REACH) {
        made.set(from, build(from));
        if (!all) return;
      }
    }
  };

  return {
    group,
    setGate: (next) => {
      if (open === next) return;
      open = next;
      for (const [from, meshes] of made) {
        if (!gate.slice(from, from + CHUNK).some(Boolean)) continue;
        for (const m of meshes) {
          group.remove(m);
          m.geometry.dispose();
        }
        made.set(from, build(from));
      }
    },
    update: (car, eye, all = false) => {
      uCar.value.copy(car);
      look(eye, all);
    },
    dispose: () => {
      own.forEach((d) => d.dispose());
      for (const m of [...made.values()].flat()) m.geometry.dispose();
    },
  };
}
