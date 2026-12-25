import * as THREE from 'three';
import type { CityBuilding, CityData, RoutePoint } from '../../types';
import { COVER_GLSL, DAYLIGHT_GLSL, LAYER_CITY_CASTER, LAYER_NEAR_CASTER, castsShadow, patchDaylight, sunUniforms } from '../atmosphere';
import { BRIDGE_CLEAR, BRIDGE_DECK, Ground, SHELF } from './ground';
import { Solids } from './solids';

export interface Structures {
  group: THREE.Group;
  /** Tunnel and shed walls, so that the camera stays inside with the car. */
  walls: CityBuilding[];
  dispose: () => void;
}

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** How far outside the edge of the road the tunnel's lining stands, and its shape. */
const LINING = 1.15;
const WALL_TOP = 3.1;
const CROWN = 7.9;

/** The tunnel's inside from the left foot over the crown to the right: offset across the road and height. */
function archway(half: number): Array<[number, number]> {
  const w = half + LINING;
  const out: Array<[number, number]> = [[-w, -0.2], [-w, WALL_TOP]];
  for (let k = 1; k < 16; k++) {
    const a = Math.PI * (1 - k / 16);
    out.push([Math.cos(a) * w, WALL_TOP + Math.sin(a) * (CROWN - WALL_TOP)]);
  }
  out.push([w, WALL_TOP], [w, -0.2]);
  return out;
}

const INSIDE_VERT = /* glsl */ `
  attribute vec2 aInfo; // metres along the lap, metres around the lining (or -1 for lamps, -2 for plain concrete)
  attribute float aAside;
  varying vec3 vPos;
  varying vec3 vNor;
  varying vec2 vInfo;
  varying float vAside;
  void main() {
    vPos = position;
    vNor = normal;
    vInfo = aInfo;
    vAside = aAside;
    gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
  }
`;

const INSIDE_FRAG = /* glsl */ `
  ${DAYLIGHT_GLSL}
  ${COVER_GLSL}
  varying vec3 vPos;
  varying vec3 vNor;
  varying vec2 vInfo;
  varying float vAside;
  void main() {
    vec3 n = normalize(vNor);
    if (!gl_FrontFacing) n = -n;
    vec3 v = normalize(cameraPosition - vPos);
    if (vInfo.y < -0.5) {
      gl_FragColor = vec4(aerial(vec3(9.0, 5.6, 2.7), vPos), 1.0);
      return;
    }
    float s = vInfo.x;
    float up = vInfo.y; // metres up the wall from the foot
    vec4 big = texture2D(uNoise, vec2(s, up) * 0.045);
    vec4 fine = texture2D(uNoise, vec2(s, up) * 0.9);
    vec3 albedo = vec3(0.25, 0.235, 0.21) * (0.62 + 0.45 * big.b + 0.25 * fine.g);
    // Cast in ten-metre rings
    float sw = fwidth(s);
    float ring = (1.0 - smoothstep(0.03, 0.03 + sw, abs(fract(s / 10.0) - 0.5) * 10.0)) * min(1.0, 0.06 / sw);
    albedo *= 1.0 - 0.55 * ring;
    // Pale enamel panels along the lower wall, as Japanese tunnels have, under a film of soot
    float panel = smoothstep(0.55, 0.60, up) * (1.0 - smoothstep(2.95, 3.0, up));
    vec2 tile = vec2(s / 1.5, (up - 0.58) / 0.8);
    vec2 tw = fwidth(tile);
    vec2 joint = smoothstep(vec2(0.485) - tw, vec2(0.49), abs(fract(tile) - 0.5)) * (1.0 - smoothstep(0.2, 0.5, max(tw.x, tw.y)));
    vec3 enamel = vec3(0.52, 0.52, 0.48) * (0.72 + 0.35 * big.g) * (1.0 - 0.5 * max(joint.x, joint.y));
    enamel *= 0.65 + 0.35 * smoothstep(0.5, 1.8, up);
    albedo = mix(albedo, enamel, panel);
    // Water has run down from the joints
    float run = texture2D(uNoise, vec2(s * 0.35, up * 0.02)).g * smoothstep(0.35, 0.6, big.a);
    albedo = mix(albedo, vec3(0.055, 0.052, 0.042), run * 0.55 * (1.0 - 0.6 * panel));

    float open = coverLight(s);
    float vis = sunVisibility(vPos, n) * step(0.0, -underCover(s).x + 14.0);
    vec3 col = daylight(albedo, n, v, mix(0.9, 0.45, panel), 0.04, vis, open);
    // The nearer row of lamps lights this side, the other row the rest
    float below = 6.3 - up;
    col += albedo * (tunnelLamps(s, abs(vAside) - 5.0, below) + 0.5 * tunnelLamps(s, abs(vAside) + 5.0, below)) * 0.9;
    // Daylight spilling in from the mouths
    float mouth = underCover(s).x;
    if (mouth > 0.0) col += albedo * vec3(0.55, 0.62, 0.70) * exp(-mouth * 0.09) * 0.8;
    gl_FragColor = vec4(min(aerial(col, vPos), vec3(20.0)), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** Weathered concrete, with asphalt, painted steel and grass as other choices of `aInfo.x`. */
function outsideMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 });
  patchDaylight(mat, (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aInfo;\nvarying vec2 vInfo;\nvarying vec3 vFlat;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvInfo = aInfo;\nvFlat = normal;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vInfo;\nvarying vec3 vFlat;').replace(
      '#include <color_fragment>',
      `#include <color_fragment>
      vec3 fn = normalize(vFlat);
      vec2 face = abs(fn.y) > 0.6 ? vDayPos.xz : vec2(dot(vDayPos.xz, normalize(vec2(fn.z, -fn.x) + 1e-5)), vDayPos.y);
      vec4 c0 = texture2D(uNoise, face * 0.06);
      vec4 c1 = texture2D(uNoise, face * 0.8);
      vec3 cement = vec3(0.30, 0.285, 0.255) * (0.62 + 0.45 * c0.b + 0.16 * c1.b);
      // Boards of the formwork, bolt holes, and rain streaks with moss in them
      vec2 fw = fwidth(face);
      float board = (1.0 - smoothstep(0.01, 0.01 + fw.y, abs(fract(face.y / 0.9) - 0.5) * 0.9)) * min(1.0, 0.02 / fw.y);
      cement *= 1.0 - 0.35 * board * step(abs(fn.y), 0.6);
      float streak = texture2D(uNoise, vec2(face.x * 0.55, face.y * 0.035)).g;
      cement = mix(cement, vec3(0.055, 0.058, 0.040), smoothstep(0.46, 0.70, streak) * smoothstep(0.40, 0.65, c0.a + 0.1) * 0.65);
      vec3 paint = cement;
      if (vInfo.x > 0.5 && vInfo.x < 1.5) paint = vec3(0.085, 0.084, 0.082) * (0.7 + 0.6 * c1.r);           // asphalt
      else if (vInfo.x > 1.5 && vInfo.x < 2.5) paint = vec3(0.42, 0.055, 0.028) * (0.75 + 0.4 * c0.b);      // vermilion
      else if (vInfo.x > 2.5) paint = mix(vec3(0.055, 0.085, 0.022), vec3(0.13, 0.125, 0.045), c0.b) * (0.6 + 0.8 * c1.g); // grass
      diffuseColor.rgb = paint;`,
    );
  });
  return mat;
}

export function buildStructures(data: CityData, ground: Ground): Structures {
  const group = new THREE.Group();
  group.name = 'structures';
  const own: Array<{ dispose: () => void }> = [];
  const lap = ground.circuit;
  const walls: CityBuilding[] = [];

  const pointAt = (s: number): RoutePoint => {
    let i = lap.findIndex((p) => p.s > s) - 1;
    if (i < 0) i = lap.length - 1;
    const a = lap[i];
    const b = lap[(i + 1) % lap.length];
    const t = (s - a.s) / ((b.s > a.s ? b.s : ground.length) - a.s);
    const mix = (p: number, q: number) => p + (q - p) * t;
    return { ...a, x: mix(a.x, b.x), z: mix(a.z, b.z), y: mix(a.y!, b.y!), tx: mix(a.tx, b.tx), tz: mix(a.tz, b.tz), s };
  };
  /** A place beside the road: `d` metres right of its middle and `y` above it. */
  const off = (p: RoutePoint, d: number, y: number, forward = 0) => V(p.x - p.tz * d + p.tx * forward, p.y! + y, p.z + p.tx * d + p.tz * forward);

  const inside = new Solids();
  const aside: number[] = [];
  const outside = new Solids();
  const wall = (from: number, to: number, d: number) => {
    for (let s = from; s < to; s += 8) {
      const [p, q] = [pointAt(s), pointAt(Math.min(to, s + 8))];
      const e = d + Math.sign(d) * 0.4;
      const ring = [off(p, d, 0), off(q, d, 0), off(q, e, 0), off(p, e, 0)].flatMap((c) => [c.x, c.z]);
      const xs = ring.filter((_, i) => i % 2 === 0);
      const zs = ring.filter((_, i) => i % 2);
      walls.push({ id: `wall-${s}-${d}`, outer: ring, minHeight: 0, height: 8, kind: 'other', seed: 0, bbox: [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)], collidable: true } as CityBuilding);
    }
  };

  for (const o of data.mountain!.structures) {
    if (o.kind === 'tunnel') {
      const half = pointAt(o.from).halfWidth;
      const arch = archway(half);
      // The lining, ring by ring
      const step = 4;
      for (let s = o.from; s < o.to; s += step) {
        const [p, q] = [pointAt(s), pointAt(Math.min(o.to, s + step))];
        for (let k = 0; k + 1 < arch.length; k++) {
          const [[d0, y0], [d1, y1]] = [arch[k], arch[k + 1]];
          const [i0, i1] = [[p.s, y0 + 0.2], [p.s, y1 + 0.2]];
          inside.quad(off(p, d0, y0), off(p, d1, y1), off(q, d1, y1), off(q, d0, y0), i0, i1, [q.s, y1 + 0.2], [q.s, y0 + 0.2]);
          aside.push(d0, d1, d1, d0, d1, d0);
        }
      }
      // Lamps, a pair every nine metres
      for (let s = o.from + 4.5; s < o.to; s += 9) {
        const p = pointAt(s);
        for (const side of [-1, 1]) {
          const box = [off(p, side * 5.3, 6.38, -0.55), off(p, side * 4.75, 6.6, -0.55), off(p, side * 4.75, 6.6, 0.55), off(p, side * 5.3, 6.38, 0.55)];
          inside.quad(box[0], box[1], box[2], box[3], [s, -1]);
          aside.push(0, 0, 0, 0, 0, 0);
        }
      }
      wall(o.from, o.to, -(half + LINING));
      wall(o.from, o.to, half + LINING);

      // The hill over it
      const lid = new Solids();
      const spread = half + SHELF + 6.5;
      const cols = 12;
      for (let s = o.from; s < o.to; s += step) {
        const e = Math.min(o.to, s + step);
        const [p, q] = [pointAt(s), pointAt(e)];
        const top = (r: RoutePoint, k: number) => off(r, -spread + (2 * spread * k) / cols, (ground.cover(r.s) ?? 9.2) + 0.06 + (k === 0 || k === cols ? -0.7 : 0.25 * Math.sin(k * 2.1 + r.s * 0.3)));
        for (let k = 0; k < cols; k++) lid.quad(top(p, k), top(p, k + 1), top(q, k + 1), top(q, k), [3, 0]);
      }
      outside.pos.push(...lid.pos);
      outside.nor.push(...lid.nor);
      outside.info.push(...lid.info);

      // A concrete face at each end, with the arch cut out of it
      for (const [s, way] of [[o.from, -1], [o.to, 1]] as const) {
        const p = pointAt(s);
        const wide = half + SHELF + 9;
        const high = 10.4;
        const front = way * 0.9;
        const rim = (d: number) => high - Math.max(0, Math.abs(d) - half - 3.5) * 0.62;
        const flip = way < 0;
        const face = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3) => (flip ? outside.quad(d, c, b, a) : outside.quad(a, b, c, d));
        // Above and beside the arch, in strips from it to the rim
        for (let k = 0; k + 1 < arch.length; k++) {
          const [[d0, y0], [d1, y1]] = [arch[k], arch[k + 1]];
          if (d0 === d1) continue;
          face(off(p, d0, y0, front), off(p, d0, rim(d0), front), off(p, d1, rim(d1), front), off(p, d1, y1, front));
        }
        for (const side of [-1, 1]) {
          let last = half + LINING;
          for (const d of [half + 3.5, wide]) {
            const [a, b] = side < 0 ? [-d, -last] : [last, d];
            face(off(p, a, -1.2, front), off(p, a, rim(a), front), off(p, b, rim(b), front), off(p, b, -1.2, front));
            // Coping along the top
            const [ca, cb] = [off(p, a, rim(a), front + way * 0.15), off(p, b, rim(b), front + way * 0.15)];
            const [da, db] = [off(p, a, rim(a) + 0.05, -way * 0.6), off(p, b, rim(b) + 0.05, -way * 0.6)];
            face(ca, da, db, cb);
            last = d;
          }
        }
        const [ca, cb] = [off(p, -(half + LINING), high, front), off(p, half + LINING, high, front)];
        const [da, db] = [off(p, -(half + LINING), high + 0.05, -way * 0.6), off(p, half + LINING, high + 0.05, -way * 0.6)];
        face(ca, da, db, cb);
        // A raised band round the opening, and its thickness
        for (let k = 0; k + 1 < arch.length; k++) {
          const [[d0, y0], [d1, y1]] = [arch[k], arch[k + 1]];
          const grow = (d: number, y: number): [number, number] => {
            const cx = 0;
            const cy = Math.min(y, WALL_TOP);
            const l = Math.hypot(d - cx, y - cy) || 1;
            return [d + ((d - cx) / l) * 0.75, y + ((y - cy) / l) * 0.75];
          };
          const [[g0, h0], [g1, h1]] = [grow(d0, y0), grow(d1, y1)];
          const f2 = front + way * 0.22;
          face(off(p, d0, y0, f2), off(p, g0, h0, f2), off(p, g1, h1, f2), off(p, d1, y1, f2));
          face(off(p, g0, h0, f2), off(p, g0, h0, front), off(p, g1, h1, front), off(p, g1, h1, f2));
          face(off(p, d0, y0, -way * 0.1), off(p, d0, y0, f2), off(p, d1, y1, f2), off(p, d1, y1, -way * 0.1));
        }
      }
    } else if (o.kind === 'shed') {
      // Rockfall shed: a solid wall against the hill, columns on the open side and a roof with a slope on top
      const half = pointAt(o.from).halfWidth;
      const mid = pointAt((o.from + o.to) / 2);
      const hill = ground.height(mid.x - mid.tz * 26, mid.z + mid.tx * 26) > ground.height(mid.x + mid.tz * 26, mid.z - mid.tx * 26) ? 1 : -1;
      const back = hill * (half + 1.1);
      const open = -hill * (half + 1.5);
      const top = 6.5;
      const step = 4;
      const turn = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, solids: Solids, ia: number[], ib: number[], ic: number[], id: number[]) =>
        hill > 0 ? solids.quad(d, c, b, a, id, ic, ib, ia) : solids.quad(a, b, c, d, ia, ib, ic, id);
      for (let s = o.from; s < o.to; s += step) {
        const e = Math.min(o.to, s + step);
        const [p, q] = [pointAt(s), pointAt(e)];
        // Back wall and ceiling, lit as an inside
        turn(off(p, back, -0.3), off(p, back, top), off(q, back, top), off(q, back, -0.3), inside, [s, 3.2], [s, 3.2 + top], [e, 3.2 + top], [e, 3.2]);
        aside.push(...Array<number>(6).fill(back));
        turn(off(p, back, top), off(p, open - hill * 0.9, top), off(q, open - hill * 0.9, top), off(q, back, top), inside, [s, 12], [s, 24], [e, 24], [e, 12]);
        aside.push(...Array<number>(6).fill(0));
        // Roof beams
        const beam = off(p, (back + open) / 2, top - 0.55, step / 2);
        const [along, across] = [V(p.tx, 0, p.tz), V(-p.tz, 0, p.tx)];
        outside.box(beam, along.clone().multiplyScalar(0.3), across.clone().multiplyScalar(Math.abs(open - back) / 2), 0.56);
        // Column
        outside.box(off(p, open, -1.6, step / 2), along.clone().multiplyScalar(0.36), across.clone().multiplyScalar(0.42), top + 1.6);
        // Edge of the roof, and the slope of earth on it
        const lip = open - hill * 0.9;
        turn(off(p, lip, top), off(p, lip, top + 1.1), off(q, lip, top + 1.1), off(q, lip, top), outside, [0, 0], [0, 0], [0, 0], [0, 0]);
        turn(off(p, lip, top + 1.1), off(p, lip + hill * 0.5, top + 1.1), off(q, lip + hill * 0.5, top + 1.1), off(q, lip, top + 1.1), outside, [0, 0], [0, 0], [0, 0], [0, 0]);
        turn(off(p, lip + hill * 0.5, top + 0.8), off(p, back + hill * 9, top + 3.4), off(q, back + hill * 9, top + 3.4), off(q, lip + hill * 0.5, top + 0.8), outside, [3, 0], [3, 0], [3, 0], [3, 0]);
      }
      for (const [s, way] of [[o.from, -1], [o.to, 1]] as const) {
        const p = pointAt(s);
        const side = [off(p, open - hill * 0.9, top, way * 0.02), off(p, open - hill * 0.9, top + 1.1, way * 0.02), off(p, back + hill * 9, top + 3.4, way * 0.02), off(p, back + hill * 9, -2, way * 0.02), off(p, back, -2, way * 0.02), off(p, back, top, way * 0.02)];
        const tri = (a: number, b: number, c: number) => (way * hill < 0 ? outside.triangle(side[a], side[c], side[b]) : outside.triangle(side[a], side[b], side[c]));
        for (const [a, b, c] of [[0, 1, 2], [0, 2, 5], [5, 2, 3], [5, 3, 4]]) tri(a, b, c);
      }
      wall(o.from, o.to, back);
    } else {
      // A lane crossing overhead
      const p = pointAt(o.at);
      const half = p.halfWidth;
      const red = data.mountain!.structures.filter((x) => x.kind === 'bridge').indexOf(o) % 2 === 1;
      const along = V(p.tx, 0, p.tz);
      const across = V(-p.tz, 0, p.tx);
      const reach = half + SHELF + 4.2;
      const deck = BRIDGE_CLEAR + BRIDGE_DECK;
      const wide = 3.6;
      const paint = red ? [2, 0] : [0, 0];
      // Slab, two girders under it, and the walls it rests on
      outside.box(off(p, 0, deck - 0.45), along.clone().multiplyScalar(wide), across.clone().multiplyScalar(reach + 1.5), 0.42);
      for (const f of [-2.6, 0, 2.6]) outside.box(off(p, 0, BRIDGE_CLEAR, f), along.clone().multiplyScalar(f ? 0.22 : 0.18), across.clone().multiplyScalar(reach), BRIDGE_DECK - 0.4, paint);
      for (const side of [-1, 1]) {
        outside.box(off(p, side * (half + SHELF + 1.6), -1), along.clone().multiplyScalar(wide + 1), across.clone().multiplyScalar(0.7), deck + 0.6);
        for (const f of [-1, 1]) {
          // Wing walls hold the earth back on either side
          const root = off(p, side * (half + SHELF + 1.2), 0, f * (wide + 1));
          const tip = off(p, side * (half + SHELF + 5.5), 0, f * (wide + 10));
          const [a, b] = side * f > 0 ? [root, tip] : [tip, root];
          const high = (c: THREE.Vector3) => (c === root ? deck : 1.2);
          outside.quad(V(a.x, p.y! - 1, a.z), V(a.x, p.y! + high(a), a.z), V(b.x, p.y! + high(b), b.z), V(b.x, p.y! - 1, b.z));
        }
      }
      // Parapets: posts and two rails
      for (const f of [-1, 1]) {
        const e = f * (wide - 0.18);
        outside.box(off(p, 0, deck - 0.05, e), along.clone().multiplyScalar(0.18), across.clone().multiplyScalar(reach + 1.5), 0.3);
        for (const y of [0.62, 1.08]) outside.box(off(p, 0, deck + y, e), along.clone().multiplyScalar(0.045), across.clone().multiplyScalar(reach + 9), 0.09, paint);
        for (let d = -(reach + 9); d <= reach + 9.01; d += 1.8) outside.box(off(p, d, deck + 0.1, e), along.clone().multiplyScalar(0.05), across.clone().multiplyScalar(0.05), 1.05, paint);
      }
      // The lane itself, over the bridge and down the bank at both ends
      for (const side of [-1, 1]) {
        const rows: THREE.Vector3[][] = [];
        for (let d = 0; d <= 74; d += 2) {
          const c = off(p, side * d, 0);
          const y = d <= reach + 1 ? p.y! + deck + 0.02 : ground.height(c.x, c.z) + 0.1;
          rows.push([-2.7, 2.7].map((f) => V(c.x + p.tx * f, y, c.z + p.tz * f)));
        }
        for (let i = 0; i + 1 < rows.length; i++) {
          const [a, b, c, d] = [rows[i][0], rows[i][1], rows[i + 1][1], rows[i + 1][0]];
          if (side > 0) outside.quad(a, d, c, b, [1, 0]);
          else outside.quad(b, c, d, a, [1, 0]);
        }
      }
    }
  }

  if (!inside.empty) {
    const g = inside.build();
    g.setAttribute('aAside', new THREE.Float32BufferAttribute(aside, 1));
    const mat = new THREE.ShaderMaterial({ uniforms: { ...sunUniforms }, vertexShader: INSIDE_VERT, fragmentShader: INSIDE_FRAG, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(g, mat);
    group.add(mesh);
    own.push(g, mat);
  }
  const g = outside.build();
  const mat = outsideMaterial();
  mat.side = THREE.DoubleSide;
  group.add(new THREE.Mesh(g, mat));
  own.push(g, mat);
  for (const m of group.children) {
    m.matrixAutoUpdate = false;
    castsShadow(m, LAYER_CITY_CASTER, LAYER_NEAR_CASTER);
  }
  return { group, walls, dispose: () => own.forEach((d) => d.dispose()) };
}
