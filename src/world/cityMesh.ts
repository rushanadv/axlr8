import earcut from 'earcut';
import * as THREE from 'three';
import { DAYLIGHT_GLSL, LAYER_CITY_CASTER, castsShadow, patchDaylight, sunUniforms } from './atmosphere';
import { smoothCircuit } from '../game/circuit';
import type { CityBuilding, CityData, CityPolygon, CityRoad, FlatRing, RoutePoint } from '../types';

/** One ground-floor bay that faces the circuit. */
export interface ShopFront {
  x: number;
  z: number;
  /** Outward normal of the wall. */
  nx: number;
  nz: number;
  w: number;
  seed: number;
  /** Height of the sign above the pavement (m). */
  signY: number;
  awning: boolean;
}

export interface CityMeshHandle {
  group: THREE.Group;
  fronts: ShopFront[];
  chunkCount: number;
  dispose: () => void;
}

const CHUNK_SIZE = 240;

const BUILDING_VERTEX_SHADER = /* glsl */ `
  attribute vec4 aFacade; // bay width (m), floor height (m), style, surface (0 facade, 1 trim, 2 plant room, 3 tiled roof)
  attribute vec4 aInfo;   // seed, height, depth rank, ground-floor flag
  attribute float aTint;  // colour from the map as 0xrrggbb, or -1

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying vec2 vFacadeUv; // x in bays, y in metres
  varying vec4 vFacade;
  varying vec3 vInfo;
  varying vec4 vTint;

  void main() {
    vTint = aTint < 0.0 ? vec4(0.0) : vec4(pow(vec3(floor(aTint / 65536.0), floor(mod(aTint, 65536.0) / 256.0), mod(aTint, 256.0)) / 255.0, vec3(2.2)), 1.0);
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vFacadeUv = uv;
    vFacade = aFacade;
    vInfo = vec3(aInfo.x, aInfo.y, aInfo.w);
    gl_Position = projectionMatrix * viewMatrix * wp;
    // OSM draws a tower and its parts with walls in the same plane. A fixed order stops them fighting.
    gl_Position.z -= aInfo.z * 5.0e-7 * gl_Position.w;
  }
`;

const BUILDING_FRAGMENT_SHADER = /* glsl */ `
  ${DAYLIGHT_GLSL}

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying vec2 vFacadeUv;
  varying vec4 vFacade;
  varying vec3 vInfo;
  varying vec4 vTint;

  float hash11(float p) {
    p = fract(p * 0.1031);
    p *= p + 33.33;
    p *= p + p;
    return fract(p);
  }
  float hash21(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }

  // Coverage of a stripe [lo, hi] over the pixel's footprint: exact box filter, so nothing shimmers.
  float stripe(float u, float lo, float hi, float fw) {
    float w = max(fw, 1e-4);
    float a = u - 0.5 * w;
    float b = u + 0.5 * w;
    vec2 k = floor(vec2(a, b));
    vec2 f = clamp(vec2(a, b) - k, lo, hi) - lo;
    vec2 area = k * (hi - lo) + f;
    return clamp((area.y - area.x) / w, 0.0, 1.0);
  }

  // The room behind a pane, found by following the eye ray to its walls, floor or ceiling.
  vec3 room(vec2 p, vec3 d, vec2 size, float rnd) {
    float deep = 5.0;
    vec3 t = vec3(
      (d.x > 0.0 ? size.x - p.x : p.x) / max(abs(d.x), 1e-4),
      (d.y > 0.0 ? size.y - p.y : p.y) / max(abs(d.y), 1e-4),
      deep / max(d.z, 1e-4));
    float hit = min(t.x, min(t.y, t.z));
    vec3 at = vec3(p, 0.0) + d * hit;
    vec3 wall = mix(vec3(0.42, 0.40, 0.37), vec3(0.34, 0.37, 0.40), rnd);
    vec3 c = wall * 0.75;
    if (t.y <= hit) {
      vec2 lamp = abs(fract(at.xz * vec2(0.6, 0.45)) - 0.5);
      c = d.y > 0.0 ? vec3(0.50) + vec3(1.3, 1.2, 1.0) * step(max(lamp.x * 0.7, lamp.y * 2.4), 0.16) * step(0.35, rnd) : vec3(0.13, 0.12, 0.11);
    } else if (t.z <= hit) {
      c = wall * (at.y < size.y * (0.25 + 0.2 * rnd) ? 0.35 : 0.9);
    }
    return c * exp(-at.z * 0.30) * 0.42;
  }

  // An air-conditioner's outdoor unit: rgb and coverage. p is in metres from its middle.
  vec4 condenser(vec2 p, float aa) {
    vec2 a = abs(p) - vec2(0.43, 0.30);
    float body = 1.0 - smoothstep(-aa, aa, max(a.x, a.y));
    float d = length(p + vec2(0.11, 0.0));
    float fan = 1.0 - smoothstep(0.23 - aa, 0.23 + aa, d);
    float rings = 0.5 + 0.5 * smoothstep(0.3, 0.7, abs(fract(d / 0.055) - 0.5) * 2.0 + aa * 12.0);
    float edge = smoothstep(-0.055 - aa, -0.02, max(a.x, a.y));
    vec3 shell = vec3(0.64, 0.635, 0.60) * (1.0 - 0.35 * edge) * (0.86 + 0.3 * p.y);
    return vec4(mix(shell, vec3(0.30) * rings, fan * 0.85), body);
  }

  void main() {
    vec3 n = normalize(vWorldNormal);
    vec3 v = normalize(cameraPosition - vWorldPos);
    // Walls turned away from the sun are in their own shade: no need to look the shadow up
    float vis = dot(n, uSunDir) > 0.0 ? sunVisibility(vWorldPos, n) : 0.0;
    float seed = vInfo.x;
    float height = vInfo.y;
    float style = floor(vFacade.z + 0.5);
    float s1 = hash11(seed * 13.37 + 0.17);
    float s2 = hash11(seed * 29.11 + 1.43);
    float s3 = hash11(seed * 53.79 + 2.91);
    float dist = distance(cameraPosition, vWorldPos);

    // Cladding: limestone, sand render, brick, terracotta tile, brown granite, grey granite or plain concrete
    vec3 stone = mix(vec3(0.60, 0.57, 0.51), vec3(0.66, 0.655, 0.635), s1);
    vec2 unit = vec2(1.5, 0.75); // size of one stone, tile or brick (m)
    float clad = 0.0;            // how much neighbouring units differ
    if (s2 < 0.26) { clad = 0.10; }
    else if (s2 < 0.40) { stone = mix(vec3(0.56, 0.45, 0.31), vec3(0.60, 0.51, 0.40), s3); unit = vec2(40.0, 3.6); }
    else if (s2 < 0.52) { stone = mix(vec3(0.33, 0.145, 0.085), vec3(0.40, 0.22, 0.13), s3); unit = vec2(0.24, 0.085); clad = 0.42; }
    else if (s2 < 0.64) { stone = mix(vec3(0.46, 0.235, 0.13), vec3(0.50, 0.31, 0.20), s3); unit = vec2(0.9, 0.3); clad = 0.16; }
    else if (s2 < 0.76) { stone = mix(vec3(0.21, 0.145, 0.115), vec3(0.30, 0.23, 0.19), s3); unit = vec2(1.2, 0.8); clad = 0.14; }
    else if (s2 < 0.87) { stone = mix(vec3(0.17, 0.18, 0.19), vec3(0.27, 0.285, 0.30), s3); unit = vec2(1.2, 0.8); clad = 0.12; }
    else { stone = mix(vec3(0.42, 0.41, 0.385), vec3(0.50, 0.49, 0.47), s3); unit = vec2(3.0, 1.85); clad = 0.07; }
    if (style > 3.5 && style < 4.5) { unit = vec2(1.1, 0.46); clad = 0.08; }
    bool shophouse = style > 6.5 && style < 7.5;
    bool housing = style > 7.5 && style < 8.5;
    bool mall = style > 8.5;
    vec3 accent = stone;
    if (shophouse) {
      // Limewash: every house on the terrace its own colour
      float k = s1 * 9.0;
      stone = k < 1.6 ? vec3(0.68, 0.64, 0.55) : k < 2.6 ? vec3(0.72, 0.56, 0.30) : k < 3.6 ? vec3(0.42, 0.60, 0.58) : k < 4.6 ? vec3(0.66, 0.36, 0.28)
        : k < 5.6 ? vec3(0.38, 0.50, 0.66) : k < 6.4 ? vec3(0.70, 0.50, 0.50) : k < 7.4 ? vec3(0.46, 0.58, 0.38)  : vec3(0.69, 0.68, 0.645);
      accent = s3 < 0.25 ? vec3(0.035, 0.12, 0.085) : s3 < 0.45 ? vec3(0.03, 0.13, 0.17) : s3 < 0.62 ? vec3(0.16, 0.065, 0.03) : s3 < 0.8 ? vec3(0.62, 0.61, 0.57) : vec3(0.03, 0.055, 0.14);
      unit = vec2(60.0, 40.0);
      clad = 0.0;
    } else if (housing) {
      stone = mix(vec3(0.60, 0.595, 0.565), vec3(0.65, 0.615, 0.545), s1);
      accent = s2 < 0.2 ? vec3(0.60, 0.24, 0.09) : s2 < 0.38 ? vec3(0.20, 0.36, 0.52) : s2 < 0.54 ? vec3(0.62, 0.44, 0.14) : s2 < 0.7 ? vec3(0.28, 0.40, 0.26) : s2 < 0.86 ? vec3(0.42, 0.13, 0.12) : vec3(0.32, 0.33, 0.36);
      unit = vec2(60.0, 2.8);
      clad = 0.0;
    } else if (mall) {
      stone = s2 < 0.4 ? vec3(0.62, 0.60, 0.56) : s2 < 0.7 ? vec3(0.50, 0.42, 0.34) : vec3(0.30, 0.30, 0.31);
      unit = vec2(2.4, 1.2);
      clad = 0.06;
    }
    // Colours in the map are flat swatches: paint and cladding are duller in daylight
    vec3 mapped = mix(vec3(dot(vTint.rgb, vec3(0.3, 0.6, 0.1))), vTint.rgb, shophouse || housing ? 0.85 : 0.5) * 0.92;
    stone = mix(stone, mapped, vTint.a * (shophouse ? 0.45 : 0.75));
    vec3 col;

    if (vFacade.w > 2.5) {
      // Clay tile: ribs running down the slope, a shadow line at every course
      vec2 fall = normalize(n.xz + vec2(1e-4, 0.0));
      float across = dot(vWorldPos.xz, vec2(-fall.y, fall.x)) / 0.26;
      float down = vWorldPos.y / 0.14;
      float aw = fwidth(across);
      float near = 1.0 - smoothstep(0.25, 0.8, aw);
      vec3 clay = mix(vec3(0.27, 0.085, 0.045), vec3(0.36, 0.165, 0.095), s1);
      clay = mix(clay, vTint.rgb * 0.7, vTint.a * 0.14);
      clay *= 0.62 + 0.55 * texture2D(uNoise, vWorldPos.xz * 0.09).b + 0.12 * texture2D(uNoise, vWorldPos.xz * 0.6).g;
      clay *= 1.0 + (hash21(floor(vec2(across, down)) + seed * 31.0) - 0.5) * 0.25 * near;
      float rib = cos((across - floor(across) - 0.5) * 3.14159);
      clay *= mix(0.82, 0.5 + 0.55 * rib, near);
      clay *= 1.0 - 0.3 * near * stripe(down, 0.0, 0.2, fwidth(down));
      vec3 rn = normalize(n + vec3(-fall.y, 0.0, fall.x) * (fract(across) - 0.5) * 0.9 * near);
      col = daylight(clay, rn, v, 0.85, 0.03, vis, 0.95);
    } else if (vFacade.w > 1.5) {
      // Plant rooms and screens: louvred metal
      float louvre = stripe(vWorldPos.y / 0.32, 0.0, 0.45, fwidth(vWorldPos.y / 0.32));
      vec3 metal = mix(vec3(0.46, 0.47, 0.47), stone * 0.8, 0.4) * (n.y > 0.5 ? 0.9 : 1.0 - 0.45 * louvre);
      col = daylight(metal, n, v, 0.6, 0.05, vis, 0.9);
    } else if (n.y > 0.55) {
      vec2 r = vWorldPos.xz;
      float stain = texture2D(uNoise, r * 0.013).a;
      vec3 roof = mix(vec3(0.30, 0.295, 0.28), vec3(0.45, 0.44, 0.41), stain);
      vec2 g = r / 6.0;
      vec2 gw = fwidth(g);
      roof *= 1.0 - 0.16 * max(stripe(g.x, 0.0, 0.02, gw.x), stripe(g.y, 0.0, 0.02, gw.y));
      col = daylight(roof, n, v, 0.92, 0.03, vis, 0.9);
    } else if (vFacade.w > 0.5 || n.y < -0.5) {
      vec4 worn = texture2D(uNoise, vec2(dot(vWorldPos.xz, vec2(0.031, 0.027)), vWorldPos.y * 0.02) + seed);
      col = daylight((0.70 + 0.24 * worn.a + 0.16 * worn.b) * (shophouse || housing ? mix(stone, vec3(0.70, 0.69, 0.65), 0.5) : style < 0.5 ? vec3(0.30, 0.31, 0.32) : stone * 0.92), n, v, 0.75, 0.04, vis, 0.9);
    } else {
      vec2 size = vec2(vFacade.x, vFacade.y);
      float base = shophouse ? 3.8 : housing ? 3.6 : mall ? 6.6 : 5.4; // height of the ground floor
      bool ground = vInfo.z > 0.5 && vFacadeUv.y < base;
      float y = vFacadeUv.y - base;
      if (shophouse) size.x /= 3.0;
      if (ground) {
        size = vec2(vFacade.x * max(1.0, floor(5.0 / vFacade.x + 0.5)), base);
        y = vFacadeUv.y;
      }
      vec2 cell = vec2(vFacadeUv.x * vFacade.x / size.x, y / size.y);
      vec2 fw = fwidth(cell);
      fw = min(fw, vec2(4.0));
      vec2 id = floor(cell);
      vec2 q = cell - id;
      float rnd = hash21(id + floor(seed * 977.0));
      // 1 close up, 0 once a bay is only a couple of pixels wide
      float detail = 1.0 - smoothstep(0.12, 0.45, max(fw.x, fw.y));

      vec3 tangent = normalize(vec3(-n.z, 0.0, n.x));
      if (dot(cross(vec3(0.0, 1.0, 0.0), n), tangent) < 0.0) tangent = -tangent;
      // Facade u runs along the ring; find which way that is in world space
      float along = sign(dot(dFdx(vWorldPos), tangent) * dFdx(vFacadeUv.x) + dot(dFdy(vWorldPos), tangent) * dFdy(vFacadeUv.x));
      tangent *= along == 0.0 ? 1.0 : along;
      vec3 eye = vec3(dot(-v, tangent), -v.y, max(dot(v, n), 0.06));
      vec3 sunT = vec3(dot(uSunDir, tangent), uSunDir.y, max(dot(uSunDir, n), 0.05));

      // Opening within each bay (as fractions) and how deep the glass sits behind the wall face
      vec4 open;   // x0, x1, y0, y1
      float deep;
      vec3 wall = stone;
      float rough = 0.85;
      float coat = 0.10;
      vec3 tint = vec3(0.86, 0.95, 0.96);
      if (style < 0.5) {            // unitised glass curtain wall
        float fin = 0.035 / size.x + 0.012;
        open = vec4(fin, 1.0 - fin, 0.012, 0.988);
        deep = 0.05;
        wall = mix(vec3(0.62, 0.63, 0.63), vec3(0.22, 0.23, 0.24), step(0.55, s2));
        rough = 0.35;
        coat = mix(0.20, 0.38, s3);
        tint = s1 < 0.45 ? vec3(0.66, 0.84, 0.94) : s1 < 0.8 ? vec3(0.68, 0.87, 0.82) : vec3(0.86, 0.80, 0.70);
      } else if (style < 1.5) {     // ribbon windows between pale spandrels
        open = vec4(0.02, 0.98, 0.30, 0.86);
        deep = 0.28;
        coat = 0.16;
      } else if (style < 2.5) {     // punched windows in a masonry grid
        open = vec4(0.17, 0.83, 0.22, 0.84);
        deep = 0.38;
      } else if (style < 3.5) {     // apartments: recessed balconies
        open = vec4(0.05, 0.95, 0.05, 0.90);
        deep = 1.25;
        wall = mix(stone, vec3(0.68, 0.67, 0.65), 0.6);
      } else if (style < 4.5) {     // colonial stone
        open = vec4(0.27, 0.73, 0.16, 0.82);
        deep = 0.45;
        wall = mix(vec3(0.66, 0.61, 0.51), mix(vec3(0.52, 0.60, 0.58), vec3(0.64, 0.50, 0.33), step(0.5, s3)), step(0.45, s1) * 0.7);
      } else if (style < 5.5) {     // tall stone piers with full-height glass between
        open = vec4(0.14, 0.86, 0.0, 1.0);
        deep = 0.7;
        coat = 0.20;
        tint = vec3(0.74, 0.86, 0.90);
      } else if (shophouse) {       // three tall shuttered windows to a house
        open = vec4(0.17, 0.83, 0.20, 0.86);
        deep = 0.16;
        wall = stone;
      } else if (housing) {         // public housing: flats read as repeating stacks of rooms
        float stack = hash11(id.x * 0.37 + seed * 57.0);
        float corridor = step(s3, 0.34);
        open = corridor > 0.5 ? vec4(0.0, 1.0, 0.38, 0.93) : stack < 0.48 ? vec4(0.05, 0.95, 0.33, 0.84) : stack < 0.74 ? vec4(0.12, 0.88, 0.06, 0.95) : vec4(0.30, 0.70, 0.42, 0.82);
        deep = corridor > 0.5 ? 1.4 : stack < 0.48 ? 0.14 : stack < 0.74 ? 1.1 : 0.12;
        float painted = max(step(hash11(floor(id.x / 4.0) + seed * 17.0), 0.30), step(height - 7.0, vFacadeUv.y));
        wall = mix(stone, accent, painted * (1.0 - vTint.a * 0.5));
        coat = 0.10;
      } else if (mall) {            // big panels: glass, metal screen, stone or a lit poster
        open = vec4(0.012, 0.988, 0.02, 0.98);
        deep = 0.12;
        coat = 0.20;
        tint = vec3(0.72, 0.84, 0.88);
      } else {                      // projecting frame around wide windows
        open = vec4(0.07, 0.93, 0.13, 0.90);
        deep = 0.95;
        coat = 0.15;
      }
      if (ground) {
        open = vec4(0.07, 0.93, 0.02, 0.76);
        deep = style > 3.5 ? 1.5 : 0.6;
        coat = 0.12;
        if (shophouse) { open = vec4(0.09, 0.91, 0.0, 0.84); deep = 2.2; }        // the five-foot way
        else if (housing) { open = vec4(0.06, 0.94, 0.0, 0.88); deep = 4.0; }     // the open void deck
        else if (mall) { open = vec4(0.03, 0.97, 0.015, 0.84); deep = 0.25; coat = 0.10; }
      }
      bool blank = vFacade.x < 0.7 || (!ground && vFacadeUv.y > height - 1.1 && style > 0.5);

      // Weathering in a wet climate: broad tone shifts, algae running down from the parapet and the sills,
      // and splashed dirt along the foot of the wall
      float xM = vFacade.x > 0.0 ? vFacadeUv.x * vFacade.x : dot(vWorldPos.xz, vec2(-n.z, n.x));
      float tone = texture2D(uNoise, vec2(xM * 0.02, vFacadeUv.y * 0.012) + seed).a;
      float streak = texture2D(uNoise, vec2(xM * 0.10, vFacadeUv.y * 0.005) + seed).b;
      float drip = texture2D(uNoise, vec2(xM * 0.055, vFacadeUv.y * 0.0025) + seed * 3.0).g;
      wall *= 0.84 + 0.20 * tone + 0.10 * streak;
      float fromTop = max(height - vFacadeUv.y, 0.0);
      float run = smoothstep(0.36, 0.86, drip) * smoothstep(0.30, 0.62, tone + 0.25 * streak);
      float grime = run * (0.75 * exp(-fromTop * 0.22) + 0.22 * streak);
      if (!blank && !ground) grime += run * 0.45 * smoothstep(open.z - 0.26, open.z, q.y) * step(q.y, open.z) * detail;
      grime += 0.55 * exp(-max(vWorldPos.y - 0.1, 0.0) * 1.5) * (0.5 + drip);
      grime = clamp(grime * (style < 0.5 ? 0.15 : housing ? 0.5 : shophouse || clad == 0.0 ? 0.65 : 0.5), 0.0, 0.7);
      wall = mix(wall, wall * vec3(0.40, 0.41, 0.36), grime);
      // Nothing is perfectly flat: render and stone catch the light unevenly
      vec3 wn = normalize(n + (tangent * (drip - 0.5) + vec3(0.0, streak - 0.5, 0.0)) * 0.16 * step(0.5, style));
      vec2 lean = sunT.xy / sunT.z;
      float metre = fwidth(vFacadeUv.y) + 0.004;
      float close = 1.0 - smoothstep(0.08, 0.26, metre);
      if (vFacade.x < 0.7 && vFacadeUv.y < height - 1.0 && vWorldPos.y > 2.6) {
        // Side walls: floor lines, squares of newer paint, a downpipe, and the odd bathroom window or air-conditioner
        float lvl = vFacadeUv.y / 3.3;
        wall *= 1.0 - 0.10 * stripe(lvl, 0.0, 0.03, fwidth(lvl)) * step(0.5, style);
        wall *= 1.0 + (hash21(floor(vec2(xM / 5.2, lvl)) + seed * 53.0) - 0.5) * 0.09;
        if (style > 0.5) {
          float pipe = xM / 9.4 + seed * 7.0;
          float pw = fwidth(pipe);
          wall = mix(wall, wall * 0.62, stripe(pipe, 0.508, 0.522, pw));
          wall = mix(wall, vec3(0.50, 0.49, 0.46), stripe(pipe, 0.495, 0.509, pw) * 0.8);
          vec2 at = vec2(xM / 4.7 + seed * 3.0, lvl);
          float pick = hash21(floor(at) + seed * 19.0);
          vec2 m = (fract(at) - vec2(0.5, 0.52)) * vec2(4.7, 3.3);
          if (pick > 0.62 && close > 0.0) {
            vec2 wa = abs(m - vec2(0.9, 0.35)) - vec2(0.32, 0.45);
            float hole = 1.0 - smoothstep(-metre, metre, max(wa.x, wa.y));
            float trim = 1.0 - smoothstep(-metre, metre, max(wa.x, wa.y) - 0.07);
            wall = mix(wall, vec3(0.50), trim * close);
            wall = mix(wall, vec3(0.045, 0.055, 0.06), hole * close);
            if (pick > 0.78) {
              vec2 c = m + vec2(0.7, 0.35);
              wall *= 1.0 - 0.55 * condenser(c + lean * 0.3, metre + 0.03).a * vis * close;
              vec4 unitBox = condenser(c, metre);
              wall = mix(wall, unitBox.rgb, unitBox.a * close);
            }
          }
        }
      }
      // Courses of the cladding itself, only while they are large enough to see
      vec2 course = vec2(vFacadeUv.x * vFacade.x, vFacadeUv.y) / unit;
      course.x += 0.5 * mod(floor(course.y), 2.0);
      vec2 cw = fwidth(course);
      float seen = (1.0 - smoothstep(0.25, 0.7, max(cw.x, cw.y))) * step(0.5, style);
      vec2 gap = vec2(0.012) / unit;
      wall *= 1.0 + (hash21(floor(course) + seed * 91.0) - 0.5) * clad * seen;
      wall *= 1.0 - 0.30 * seen * max(stripe(course.x, 0.0, gap.x, cw.x), stripe(course.y, 0.0, gap.y, cw.y));
      if (shophouse && !ground) {
        // Pilasters between houses, a string course at each floor, glazed tiles under the windows
        float unitU = fract(vFacadeUv.x);
        float pil = max(stripe(vFacadeUv.x, 0.0, 0.055, fwidth(vFacadeUv.x)), stripe(vFacadeUv.x, 0.945, 1.0, fwidth(vFacadeUv.x)));
        wall = mix(wall, mix(wall, vec3(0.80, 0.79, 0.75), 0.75), max(pil, stripe(cell.y, 0.0, 0.05, fw.y)));
        vec2 tile = vec2(unitU * vFacade.x, q.y * size.y) / 0.15;
        float band = stripe(q.y, 0.075, 0.165, fw.y) * (1.0 - pil) * (1.0 - smoothstep(0.2, 0.7, fwidth(tile.x)));
        vec2 tq = abs(fract(tile) - 0.5);
        vec3 glaze = mix(vec3(0.70, 0.70, 0.64), accent * 2.2 + vec3(0.05), smoothstep(0.30, 0.26, tq.x + tq.y) + smoothstep(0.42, 0.46, max(tq.x, tq.y)) * 0.6);
        wall = mix(wall, glaze, band * step(0.35, s2));
      }
      if (housing && !ground && !blank && close > 0.0) {
        // Under the windows of about half the flats hangs an outdoor unit, on a ledge with its own shadow
        float flat_ = hash21(id + seed * 71.0);
        if (flat_ > 0.5 && open.z > 0.3) {
          vec2 c = vec2((q.x - (flat_ > 0.75 ? 0.32 : 0.66)) * size.x, q.y * size.y - 0.42);
          wall *= 1.0 - 0.5 * condenser(c + lean * 0.35, metre + 0.03).a * vis * close;
          wall = mix(wall, vec3(0.42), stripe((c.y + 0.36) / 3.0 + 0.5, 0.49, 0.507, metre / 3.0) * step(abs(c.x), 0.55) * close);
          vec4 unitBox = condenser(c, metre);
          wall = mix(wall, unitBox.rgb, unitBox.a * close);
        }
      }
      float ao = mix(0.62, 1.0, smoothstep(0.0, 16.0, vWorldPos.y));
      ao *= 1.0 - 0.35 * exp(-fromTop * 2.2);
      if (shophouse) ao = mix(0.8, 1.0, smoothstep(0.0, 9.0, vWorldPos.y));
      float joint = stripe(cell.y, 0.0, 0.012, fw.y);
      vec3 wallCol = daylight(wall * (1.0 - 0.25 * joint), wn, v, rough, 0.04, vis, ao);

      float cover = blank ? 0.0 : stripe(cell.x, open.x, open.y, fw.x) * stripe(cell.y, open.z, open.w, fw.y);
      if (cover < 0.002) {
        col = wallCol;
      } else {
        // Slide the view ray back to the glass plane; if it lands outside the opening we see the reveal
        vec2 shift = eye.xy / eye.z * deep / size;
        vec2 g = q + shift;
        vec2 soft = max(fw, 1e-3);
        vec2 inx = smoothstep(open.xz - soft, open.xz + soft, g) * (1.0 - smoothstep(open.yw - soft, open.yw + soft, g));
        bool walkway = shophouse && ground;
        if (walkway) { inx.x = 1.0; g.x = fract(g.x); } // the covered walkway runs on from house to house
        float pane = mix(1.0, inx.x * inx.y, detail);
        vec2 sh = g + sunT.xy / sunT.z * deep / size;
        vec2 ins = smoothstep(open.xz - 0.02, open.xz + 0.02, sh) * (1.0 - smoothstep(open.yw - 0.02, open.yw + 0.02, sh));
        float sunIn = vis * mix(0.55, ins.x * ins.y, detail);

        // Glass is very slightly bowed; the bow is broad, so reflections bend rather than sparkle
        vec2 bow = texture2D(uNoise, (id + 0.5) * vec2(0.13, 0.09) + q * 0.02 + seed).ba - 0.5;
        vec3 gn = normalize(n + (tangent * bow.x + vec3(0.0, bow.y, 0.0)) * 0.022 * (1.0 - smoothstep(120.0, 500.0, dist)));
        // No two panes hang at quite the same angle or have quite the same coating
        float pv = hash21(id * 1.7 + seed * 311.0);
        float pv2 = fract(pv * 57.3);
        gn = normalize(gn + (tangent * (pv - 0.5) + vec3(0.0, pv2 - 0.5, 0.0)) * 0.030 * (1.0 - smoothstep(150.0, 600.0, dist)));
        vec3 r = reflect(-v, gn);
        float fres = 0.04 + 0.96 * pow(1.0 - max(dot(v, gn), 0.0), 5.0);
        vec3 inside = vec3(0.045, 0.050, 0.052);
        if (detail > 0.01) {
          vec3 rm = room(clamp(g, 0.0, 1.0) * size, eye, size, rnd);
          if (ground) {
            // Lit shop interiors, each with its own wall colour and shelves of stock
            vec3 decor = rnd < 0.3 ? vec3(1.25, 0.95, 0.65) : rnd < 0.55 ? vec3(0.75, 1.0, 0.95) : rnd < 0.8 ? vec3(1.1, 1.05, 1.0) : vec3(1.2, 0.7, 0.55);
            rm = rm * 1.9 * decor + vec3(0.05, 0.036, 0.02);
            vec2 shelf = vec2(g.x * size.x + eye.x / eye.z * 2.0, g.y * size.y + eye.y / eye.z * 2.0) / vec2(0.19, 0.40);
            float stock = step(shelf.y, 4.9) * step(0.12, fract(shelf.y)) * step(0.3, rnd);
            rm = mix(rm, decor * (0.05 + 0.20 * hash21(floor(shelf) + id * 7.0)), stock * 0.45 * (1.0 - smoothstep(0.3, 0.9, fwidth(shelf.x))));
          }
          // Roller blinds at whatever height people left them
          float drop = rnd > 0.56 && !ground ? 1.0 - 0.75 * fract(rnd * 9.7) : 1.0;
          float blind = smoothstep(drop - 0.01, drop + 0.01, (g.y - open.z) / (open.w - open.z));
          rm = mix(rm, vec3(0.30, 0.29, 0.27) * (0.25 + 0.6 * sunIn), blind * step(drop, 0.99));
          inside = mix(inside, rm, detail);
        }
        vec3 mirrored = cityReflection(r, seed); // the costly part, so everything below shares it
        vec3 glass = inside * tint * (1.0 - fres) + mirrored * mix(tint * coat * (0.80 + 0.40 * pv2), vec3(1.0), fres);
        float glint = pow(max(dot(r, uSunDir), 0.0), 420.0) * 9.0 + pow(max(dot(r, uSunDir), 0.0), 40.0) * 0.25;
        glass += uSunColor * glint * sunIn * (coat + fres);

        if (style < 0.5 && !ground) {
          // Opaque spandrel glass hides each floor slab
          float slab = stripe(cell.y, 0.0, 0.23, fw.y);
          glass = mix(glass, daylight(tint * 0.10, n, v, 0.3, 0.05, vis, ao) + mirrored * tint * coat * 0.8, slab * 0.75);
        } else {
          float frame = housing && ground ? 0.0 : stripe(g.x * (style > 2.5 ? 3.0 : 2.0), 0.0, 0.05, fw.x * 2.0);
          glass = mix(glass, daylight(vec3(0.16), n, v, 0.5, 0.04, sunIn, 0.6), frame * 0.85);
        }
        if (height > 70.0 && !ground && (style < 0.5 || (style > 0.5 && style < 2.5) || (style > 4.5 && style < 6.5)) && mod(id.y + floor(s3 * 9.0), 17.0) > 15.5) {
          // Plant floors: louvres instead of glass
          float slat = stripe(vFacadeUv.y / 0.28, 0.0, 0.5, fwidth(vFacadeUv.y / 0.28));
          glass = daylight(vec3(0.27, 0.275, 0.28) * (1.0 - 0.6 * slat), n, v, 0.6, 0.05, vis, ao);
        }
        // The head of a deep opening shades the glass below it
        if (style > 0.5 && !mall) glass *= mix(1.0, 0.55 + 0.45 * smoothstep(0.0, 0.16, open.w - g.y), detail);
        // Reveal: lit where the sun reaches it, otherwise in its own shade
        float under = g.y > open.w ? 0.35 : 0.6;
        vec3 reveal = wall * (skyIrradiance(n) * under * ao + uSunColor * 0.12 * vis * step(g.y, open.z));
        glass = mix(reveal, glass, walkway && g.y < open.z ? 1.0 : pane);

        if (shophouse && !ground) {
          // Timber shutters, louvred; most closed against the sun, some standing open
          float louvre = stripe(vFacadeUv.y / 0.075, 0.0, 0.42, fwidth(vFacadeUv.y / 0.075));
          float leaf = stripe(q.x, 0.485, 0.515, fw.x);
          bool ajar = rnd > 0.68;
          float shut = ajar ? 1.0 - stripe(q.x, 0.33, 0.67, fw.x) : 1.0;
          float fan = smoothstep(0.70, 0.72, q.y);                       // fanlight above the shutters
          vec3 timber = accent * (1.0 - 0.45 * louvre * (1.0 - fan)) * (1.0 - 0.6 * leaf * (1.0 - fan)) * (0.85 + 0.3 * hash21(id + 3.0));
          vec3 board = daylight(timber, n, v, 0.7, 0.04, sunIn, ao);
          glass = mix(glass, board, shut * (1.0 - fan * 0.75));
          // Round head to each window
          float head = 0.86 - 0.42 * pow(abs(q.x - 0.5), 2.0) * 2.2;
          cover *= 1.0 - smoothstep(head - 0.01, head + 0.01, q.y) * detail;
        } else if (shophouse) {
          // Shop front at the back of the walkway: folding doors or a lit shop, in the shade of the floor above
          float side = 1.0 - stripe(g.x, 0.12, 0.88, fw.x);
          float grille = stripe(g.x * size.x / 0.12, 0.0, 0.25, fwidth(q.x) * size.x / 0.12) * step(0.55, rnd) * step(0.02, g.x) * step(g.y, 0.62);
          vec3 back = wall * 0.7 * (skyIrradiance(n) * 0.42 + uSunColor * 0.10 * sunIn);
          glass = mix(glass * 0.8, back, side);
          glass = mix(glass, accent * (skyIrradiance(n) * 0.4 + uSunColor * 0.10 * sunIn), max(grille, stripe(g.x, 0.115, 0.14, fw.x) + stripe(g.x, 0.86, 0.885, fw.x)) * (1.0 - side * 0.0) * detail);
          if (g.y < 0.0) glass = vec3(0.30, 0.15, 0.10) * (skyIrradiance(n) * 0.5 + uSunColor * 0.25 * vis * smoothstep(-0.5, 0.0, g.y));
        } else if (housing && ground) {
          vec3 deck = room(clamp(g, 0.0, 1.0) * size, eye, size, 0.8) * 1.5 + vec3(0.035, 0.036, 0.034);
          glass = deck;
        } else if (housing) {
          float t = hash11(id.x * 0.37 + seed * 57.0);
          if (s3 < 0.34) {
            // Common corridor: a door and a window to each flat, seen over the parapet
            float door = stripe(g.x, 0.12, 0.38, fw.x) * step(g.y, 0.86);
            vec3 back = mix(stone * 0.55, vec3(0.16, 0.085, 0.05) * (0.6 + rnd), door * detail);
            glass = back * (skyIrradiance(n) * 0.55 + uSunColor * 0.10 * sunIn);
          } else if (t >= 0.48 && t < 0.74) {
            // Kitchen side: washing on bamboo poles, and an air-conditioner
            float pole = stripe(q.y, 0.40, 0.68, fw.y) * step(0.45, rnd);
            float cloth = step(0.25, hash21(vec2(floor(q.x * 7.0), id.y) + id.x)) * stripe(q.x * 7.0, 0.1, 0.9, fw.x * 7.0);
            vec3 dye = 0.12 + 0.5 * vec3(hash21(vec2(floor(q.x * 7.0), id.x)), hash21(vec2(floor(q.x * 7.0) + 9.0, id.y)), hash21(vec2(floor(q.x * 7.0) + 4.0, id.x + id.y)));
            glass = mix(glass, daylight(dye, n, v, 0.9, 0.03, vis, 0.9), pole * cloth * detail * 0.9);
          }
        } else if (mall && !ground) {
          float kind = hash21(floor(id / vec2(3.0, 2.0)) + seed * 41.0);
          vec2 m = (cell / vec2(3.0, 2.0));
          m -= floor(m);
          if (kind < 0.30) {
            // Perforated metal screen
            vec2 hole = vec2(vFacadeUv.x * vFacade.x, vFacadeUv.y) / 0.32;
            vec2 hw = fwidth(hole);
            float dots = mix(0.32, 1.0 - smoothstep(0.26, 0.32, length(fract(hole) - 0.5)), 1.0 - smoothstep(0.3, 0.8, max(hw.x, hw.y)));
            glass = mix(daylight(mix(stone, vec3(0.62, 0.58, 0.50), 0.5), n, v, 0.4, 0.25, vis, ao), vec3(0.03), dots * 0.7);
          } else if (kind < 0.52) {
            glass = wallCol;
          } else if (kind > 0.90 && vFacadeUv.y < 34.0) {
            // Poster: plain bands of colour, no real brands
            vec3 a = 0.5 + 0.5 * cos(6.2831 * (hash11(kind * 91.0) + vec3(0.0, 0.33, 0.67)));
            vec3 b = 0.5 + 0.5 * cos(6.2831 * (hash11(kind * 57.0) + vec3(0.1, 0.4, 0.75)));
            float arc = smoothstep(0.0, 0.01, length(m - vec2(0.2 + kind * 0.3, 0.1)) - 0.55 - 0.3 * hash11(kind * 13.0));
            glass = mix(a, b, arc) * (0.35 + 0.35 * m.y) + mirrored * 0.05;
          }
        }

        if (style > 2.5 && style < 3.5 && !ground) {
          // Balustrade at the front edge of the balcony
          float rail = stripe(cell.y, 0.05, 0.34, fw.y);
          float solid = step(0.5, s2);
          vec3 bal = mix(mirrored * 0.16 + glass * 0.62, daylight(wall * 1.05, n, v, 0.8, 0.04, vis, ao), solid);
          glass = mix(glass, bal, rail);
        }
        col = mix(wallCol, glass, cover);
      }
    }

    col = aerial(max(col, 0.0), vWorldPos);
    gl_FragColor = vec4(min(col, vec3(12.0)), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function ringSignedArea(ring: FlatRing): number {
  let area = 0;
  const n = Math.floor(ring.length / 2);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    area += ring[i * 2] * ring[j * 2 + 1] - ring[j * 2] * ring[i * 2 + 1];
  }
  return area * 0.5;
}

function cleanRing(ring: FlatRing): FlatRing {
  const out: number[] = [];
  const n = Math.floor(ring.length / 2);
  for (let i = 0; i < n; i++) {
    const x = ring[i * 2];
    const z = ring[i * 2 + 1];
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    if (out.length >= 2) {
      const dx = x - out[out.length - 2];
      const dz = z - out[out.length - 1];
      if (dx * dx + dz * dz < 0.0025) continue;
    }
    out.push(x, z);
  }
  if (out.length >= 4) {
    const dx = out[0] - out[out.length - 2];
    const dz = out[1] - out[out.length - 1];
    if (dx * dx + dz * dz < 0.0025) {
      out.pop();
      out.pop();
    }
  }
  return out;
}

function ensureWinding(ring: FlatRing, wantPositiveArea: boolean): FlatRing {
  const area = ringSignedArea(ring);
  if ((wantPositiveArea && area < 0) || (!wantPositiveArea && area > 0)) {
    const rev: number[] = new Array(ring.length);
    const n = ring.length / 2;
    for (let i = 0; i < n; i++) {
      rev[i * 2] = ring[(n - 1 - i) * 2];
      rev[i * 2 + 1] = ring[(n - 1 - i) * 2 + 1];
    }
    return rev;
  }
  return ring;
}

interface ChunkBuffers {
  pos: number[];
  norm: number[];
  uv: number[];
  facade: number[];
  info: number[];
  tint: number[];
}

function makeChunkBuffers(): ChunkBuffers {
  return { pos: [], norm: [], uv: [], facade: [], info: [], tint: [] };
}

/** How a building looks. Shared by every part of the same building so its pieces match. */
interface Look {
  seed: number;
  style: number; // 0 curtain wall, 1 ribbon windows, 2 punched windows, 3 balconies, 4 colonial, 5 piers, 6 frames, 7 shophouse, 8 public housing, 9 mall
  bay: number;
  floor: number;
  tint: number;
  roof: number;
}

function chooseLook(b: CityBuilding, tallest: number, seed: number): Look {
  const r = (k: number) => {
    const v = Math.sin(seed * 127.1 + k * 311.7) * 43758.5453;
    return v - Math.floor(v);
  };
  const base = { seed, tint: b.color ?? -1, roof: b.roofColor ?? -1 };
  if (b.use === 'shophouse') {
    // Fit whole storeys between the walkway and the parapet
    const upper = Math.max(2.6, b.height - 4.5);
    return { ...base, style: 7, bay: 5, floor: upper / Math.max(1, Math.round(upper / 3.3)) };
  }
  if (b.use === 'hdb') return { ...base, style: 8, bay: 3.1 + r(1) * 0.5, floor: 2.8 };
  if (b.use === 'mall' && tallest < 60) return { ...base, style: 9, bay: 4.2 + r(1) * 1.4, floor: 4.4 };
  if (b.kind === 'heritage') return { ...base, style: 4, bay: 3.4, floor: 4.6 };
  if (b.kind === 'residential') return { ...base, style: 3, bay: 3.6 + r(1), floor: 3.1 };
  const glass = tallest > 60 ? 0.62 : tallest > 25 ? 0.3 : 0.12;
  if (r(2) < glass) return { ...base, style: 0, bay: 1.5 + r(3) * 0.4, floor: 3.9 };
  if (tallest < 45 && r(4) < 0.28) return { ...base, style: 3, bay: 3.8, floor: 3.2 };
  const pick = r(5);
  if (pick < 0.24) return { ...base, style: 1, bay: 3 + r(6), floor: 3.7 };
  if (pick < 0.5) return { ...base, style: 2, bay: 2.7 + r(6), floor: 3.6 };
  if (pick < 0.76) return { ...base, style: 5, bay: 2.1 + r(6) * 0.9, floor: 3.8 };
  return { ...base, style: 6, bay: 4.2 + r(6) * 1.6, floor: 3.8 };
}

/**
 * Finds footprints that belong to one building (overlapping outlines and parts), so they share a look,
 * and gives each a rank that decides which wall wins where two lie in the same plane.
 */
function groupBuildings(list: CityBuilding[]): Array<{ look: Look; rank: number; top: boolean }> {
  const parent = list.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const order = list.map((_, i) => i).sort((a, b) => list[a].bbox[0] - list[b].bbox[0]);
  const covered = list.map(() => false);
  const within = (a: CityBuilding, b: CityBuilding) => {
    let hits = 0;
    const cx = (a.bbox[0] + a.bbox[2]) / 2;
    const cz = (a.bbox[1] + a.bbox[3]) / 2;
    const n = a.outer.length / 2;
    // Pull each corner a little toward the middle so walls that merely touch do not count
    for (let i = 0; i < n; i++) {
      const x = a.outer[i * 2];
      const z = a.outer[i * 2 + 1];
      const d = Math.hypot(cx - x, cz - z) || 1;
      if (pointInRing(x + ((cx - x) / d) * 0.4, z + ((cz - z) / d) * 0.4, b.outer)) hits++;
    }
    return hits / n;
  };
  for (let i = 0; i < order.length; i++) {
    const a = list[order[i]];
    for (let j = i + 1; j < order.length; j++) {
      const b = list[order[j]];
      if (b.bbox[0] > a.bbox[2]) break;
      if (b.bbox[1] > a.bbox[3] || b.bbox[3] < a.bbox[1]) continue;
      const ab = within(a, b);
      const ba = within(b, a);
      if (ab < 0.3 && ba < 0.3) continue;
      parent[find(order[i])] = find(order[j]);
      if (ab > 0.95 && b.height > a.height - 0.5) covered[order[i]] = true;
      if (ba > 0.95 && a.height > b.height - 0.5) covered[order[j]] = true;
    }
  }
  const members = new Map<number, number[]>();
  list.forEach((_, i) => (members.get(find(i)) ?? members.set(find(i), []).get(find(i))!).push(i));
  const out: Array<{ look: Look; rank: number; top: boolean }> = new Array(list.length);
  for (const ids of members.values()) {
    ids.sort((a, b) => list[a].height - list[b].height || a - b);
    const main = list[ids[ids.length - 1]];
    const look = chooseLook(main, main.height, main.seed);
    ids.forEach((id, k) => (out[id] = { look, rank: k % 12, top: !covered[id] }));
  }
  return out;
}

/** A number painted on a wall. */
interface WallNumber {
  text: string;
  x: number;
  y: number;
  z: number;
  nx: number;
  nz: number;
  size: number;
}

/** What to add to a building besides its walls. */
interface Extras {
  fronts?: ShopFront[];
  numbers?: WallNumber[];
  /** Close enough to the circuit to deserve real fins, slabs and canopies. */
  relief?: boolean;
}

function emitBuildingIntoBuffer(buf: ChunkBuffers, b: CityBuilding, look: Look, rank: number, top: boolean, { fronts, numbers, relief }: Extras = {}) {
  const outerClean = cleanRing(b.outer);
  if (outerClean.length < 6) return;
  const rawArea = Math.abs(ringSignedArea(outerClean));
  if (rawArea < 1.0) return;

  const outer = ensureWinding(outerClean, true); // CW in (x,z) viewed from +Y -> outward normal = (dz, 0, -dx)
  const holes: FlatRing[] = [];
  if (b.holes) {
    for (const h of b.holes) {
      const hc = cleanRing(h);
      if (hc.length >= 6 && Math.abs(ringSignedArea(hc)) >= 1.0) {
        holes.push(ensureWinding(hc, false));
      }
    }
  }

  const y0 = b.minHeight;
  const y1 = Math.max(b.height, y0 + 1.5);
  const shophouse = look.style === 7;
  const onGround = y0 < 1 && y1 > (shophouse ? 5.5 : 8) ? 1 : 0;
  const base = shophouse ? 3.8 : look.style === 8 ? 3.6 : look.style === 9 ? 6.6 : 5.4;

  const vert = (x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, bay: number, surface: number) => {
    buf.pos.push(x, y, z);
    buf.norm.push(nx, ny, nz);
    buf.uv.push(u, y);
    buf.facade.push(bay, look.floor, look.style, surface);
    buf.info.push(look.seed, y1, rank, onGround);
    buf.tint.push(surface === 3 ? look.roof : look.tint);
  };

  const wall = (x0: number, z0: number, x1: number, z1: number, lo: number, hi: number, u0: number, u1: number, bay: number, surface: number, out = 0) => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len < 0.05) return;
    const nx = (z1 - z0) / len;
    const nz = -(x1 - x0) / len;
    const ax = x0 + nx * out;
    const az = z0 + nz * out;
    const bx = x1 + nx * out;
    const bz = z1 + nz * out;
    vert(ax, lo, az, nx, 0, nz, u0, bay, surface);
    vert(bx, hi, bz, nx, 0, nz, u1, bay, surface);
    vert(bx, lo, bz, nx, 0, nz, u1, bay, surface);
    vert(ax, lo, az, nx, 0, nz, u0, bay, surface);
    vert(ax, hi, az, nx, 0, nz, u0, bay, surface);
    vert(bx, hi, bz, nx, 0, nz, u1, bay, surface);
  };

  const emitWallRing = (ring: FlatRing) => {
    const n = ring.length / 2;
    const px = (i: number) => ring[(((i % n) + n) % n) * 2];
    const pz = (i: number) => ring[(((i % n) + n) % n) * 2 + 1];
    const heading = (i: number) => Math.atan2(pz(i + 1) - pz(i), px(i + 1) - px(i));
    const isCorner = (i: number) => {
      const d = heading(i) - heading(i - 1);
      return Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) > 0.4;
    };
    let first = 0;
    while (first < n && !isCorner(first)) first++;
    if (first === n) first = 0;
    // Work corner to corner: each face gets a whole number of bays, so no window is sliced at an edge
    for (let i = first; i < first + n; ) {
      let end = i + 1;
      while (end < first + n && !isCorner(end)) end++;
      let run = 0;
      for (let k = i; k < end; k++) run += Math.hypot(px(k + 1) - px(k), pz(k + 1) - pz(k));
      // The long sides of a shophouse are party walls: plain render. Its ends are one house front each.
      const bays = shophouse ? (run > 2.4 && run < 11 ? 1 : 0) : Math.round(run / look.bay);
      const bay = bays > 0 ? run / bays : 0;
      if (relief) {
        const straight = end === i + 1;
        const ax = px(i), az = pz(i), bx = px(end), bz = pz(end);
        const dx = (bx - ax) / run, dz = (bz - az) / run;
        // A projecting slab or fin along part of this face
        const slab = (from: number, to: number, lo: number, hi: number, out: number, surface = 1) => {
          const p0x = ax + dx * from, p0z = az + dz * from, p1x = ax + dx * to, p1z = az + dz * to;
          const nx = dz, nz = -dx;
          wall(p0x, p0z, p1x, p1z, lo, hi, 0, 0, 0, surface, out);
          wall(p0x, p0z, p0x + nx * out, p0z + nz * out, lo, hi, 0, 0, 0, surface);
          wall(p1x + nx * out, p1z + nz * out, p1x, p1z, lo, hi, 0, 0, 0, surface);
          const q = [p0x, p0z, p1x, p1z, p1x + nx * out, p1z + nz * out, p0x + nx * out, p0z + nz * out];
          for (const [y, ny, order] of [[hi, 1, [0, 1, 2, 0, 2, 3]], [lo, -1, [0, 2, 1, 0, 3, 2]]] as const) {
            for (const k of order) vert(q[k * 2], y, q[k * 2 + 1], 0, ny, 0, 0, 0, surface);
          }
        };
        if (straight && run > 2.5 && bays > 0) {
          const roofline = y1 - (look.style === 7 ? 0.3 : 0.5);
          if (shophouse && onGround) {
            slab(0, run, base - 0.12, base + 0.1, 0.16);
            slab(0, run, y1 - 0.42, y1 - 0.12, 0.3);
            slab(0, 0.32, 0, y1, 0.1);
            slab(run - 0.32, run, 0, y1, 0.1);
          } else if (look.style === 8) {
            // Sunshades over each floor of windows
            const first = Math.max(y0, onGround ? base : y0);
            for (let y = first + look.floor; y < Math.min(roofline, first + 34); y += look.floor) slab(0, run, y - 0.1, y, 0.42);
          } else if (look.style === 3) {
            const first = onGround ? base : y0;
            for (let y = first; y < Math.min(roofline, first + 40); y += look.floor) slab(0.4, run - 0.4, y - 0.14, y + 0.08, 0.7);
          } else if (look.style === 5 || look.style === 0) {
            // Real fins between the bays
            const w = look.style === 5 ? 0.34 : 0.07;
            const out = look.style === 5 ? 0.42 : 0.2;
            if (run / bay < 60) for (let k = 0; k <= bays; k++) slab(Math.max(0, k * bay - w / 2), Math.min(run, k * bay + w / 2), onGround ? base : y0, roofline, out);
          } else if (look.style === 1 || look.style === 6 || look.style === 4) {
            const first = onGround ? base : y0;
            for (let y = first; y < Math.min(roofline, first + 40); y += look.floor) slab(0, run, y - 0.12, y + 0.12, look.style === 6 ? 0.5 : 0.28);
          }
          if (onGround && !shophouse && look.style !== 8 && y1 > base + 2) {
            // Canopy over the pavement, broken so it does not run the whole block
            slab(0, run, base - 0.3, base + 0.12, 0.3);
            if (run > 12) slab(run * 0.18, run * (0.45 + look.seed * 0.4), base - 0.75, base - 0.5, look.style === 9 ? 3 : 1.9, 2);
          }
        }
      }
      if (numbers && b.block && end === i + 1 && run > 5 && run < 19 && y1 > 18) {
        const dx = (px(end) - px(i)) / run;
        const dz = (pz(end) - pz(i)) / run;
        const size = Math.min(4.6, run * 0.42);
        numbers.push({ text: b.block, x: px(i) + dx * run / 2 + dz * 0.5, y: y1 - 3.4, z: pz(i) + dz * run / 2 - dx * 0.5, nx: dz, nz: -dx, size });
      }
      if (fronts && onGround && end === i + 1 && bays > 0) {
        // Same bay grouping as the ground floor in the facade shader
        const group = Math.max(1, Math.floor(5 / bay + 0.5));
        const w = bay * group;
        const dx = (px(end) - px(i)) / run;
        const dz = (pz(end) - pz(i)) / run;
        for (let g = 0; g + group <= bays; g += group) {
          const mid = (g + group / 2) * bay;
          fronts.push({ x: px(i) + dx * mid, z: pz(i) + dz * mid, nx: dz, nz: -dx, w, seed: look.seed, signY: shophouse ? 3.52 : look.style === 9 ? 6.05 : 4.62, awning: !shophouse });
        }
      }
      let at = 0;
      for (let k = i; k < end; k++) {
        const len = Math.hypot(px(k + 1) - px(k), pz(k + 1) - pz(k));
        const u0 = bay > 0 ? at / bay : 0;
        const u1 = bay > 0 ? (at + len) / bay : 0;
        at += len;
        wall(px(k), pz(k), px(k + 1), pz(k + 1), y0, y1, u0, u1, bay, 0);
      }
      i = end;
    }
  };

  emitWallRing(outer);
  for (const h of holes) emitWallRing(h);

  const cap = (ring: number[], holeAt: number[], y: number, surface: number, below = 0) => {
    const tri = earcut(ring, holeAt.length > 0 ? holeAt : undefined, 2);
    for (let i = 0; i < tri.length; i += 3) {
      const [a, m, c] = [tri[i], tri[i + 1], tri[i + 2]];
      const cross = (ring[m * 2 + 1] - ring[a * 2 + 1]) * (ring[c * 2] - ring[a * 2]) - (ring[m * 2] - ring[a * 2]) * (ring[c * 2 + 1] - ring[a * 2 + 1]);
      if (Math.abs(cross) < 1e-6) continue;
      const up = cross > 0 ? [a, m, c] : [a, c, m];
      for (const k of up) vert(ring[k * 2], y, ring[k * 2 + 1], 0, 1, 0, 0, 0, surface);
      // Underside of raised parts, so looking up never shows open sky
      if (below > 3) for (const k of [up[0], up[2], up[1]]) vert(ring[k * 2], below, ring[k * 2 + 1], 0, -1, 0, 0, 0, 1);
    }
  };
  const flat = outer.slice();
  const holeIndices: number[] = [];
  for (const h of holes) {
    holeIndices.push(flat.length / 2);
    for (let i = 0; i < h.length; i++) flat.push(h[i]);
  }
  if (b.pitched && holes.length === 0 && top && outer.length <= 40) {
    // Gabled tile roof. The ridge runs across the longest side, so terraces slope to the street and the back.
    let long = 0;
    let ux = 1;
    let uz = 0;
    for (let i = 0; i < outer.length; i += 2) {
      const j = (i + 2) % outer.length;
      const len = Math.hypot(outer[j] - outer[i], outer[j + 1] - outer[i + 1]);
      if (len > long) {
        long = len;
        ux = (outer[j] - outer[i]) / len;
        uz = (outer[j + 1] - outer[i + 1]) / len;
      }
    }
    if (!shophouse) [ux, uz] = [-uz, ux];
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < outer.length; i += 2) {
      const t = outer[i] * ux + outer[i + 1] * uz;
      lo = Math.min(lo, t);
      hi = Math.max(hi, t);
    }
    const mid = (lo + hi) / 2;
    const half = (hi - lo) / 2;
    const rise = Math.min(half * 0.5, shophouse ? 3.4 : 5);
    const at = (x: number, z: number) => y1 + rise * Math.max(0, 1 - Math.abs(x * ux + z * uz - mid) / half);
    const slope = rise / half;
    const nl = Math.hypot(1, slope);
    for (const side of [-1, 1]) {
      // Keep the half of the outline on this side of the ridge
      const part: number[] = [];
      for (let i = 0; i < outer.length; i += 2) {
        const j = (i + 2) % outer.length;
        const a = (outer[i] * ux + outer[i + 1] * uz - mid) * side;
        const c = (outer[j] * ux + outer[j + 1] * uz - mid) * side;
        if (a >= 0) part.push(outer[i], outer[i + 1]);
        if (a >= 0 !== c >= 0) {
          const f = a / (a - c);
          part.push(outer[i] + (outer[j] - outer[i]) * f, outer[i + 1] + (outer[j + 1] - outer[i + 1]) * f);
        }
      }
      if (part.length < 6) continue;
      const tri = earcut(part);
      for (let i = 0; i < tri.length; i += 3) {
        const [p, m, c] = [tri[i], tri[i + 1], tri[i + 2]];
        const cross = (part[m * 2 + 1] - part[p * 2 + 1]) * (part[c * 2] - part[p * 2]) - (part[m * 2] - part[p * 2]) * (part[c * 2 + 1] - part[p * 2 + 1]);
        if (Math.abs(cross) < 1e-6) continue;
        for (const k of cross > 0 ? [p, m, c] : [p, c, m]) {
          vert(part[k * 2], at(part[k * 2], part[k * 2 + 1]), part[k * 2 + 1], (ux * side * slope) / nl, 1 / nl, (uz * side * slope) / nl, 0, 0, 3);
        }
      }
      // Gable ends, up to the slope
      for (let i = 0; i < part.length; i += 2) {
        const j = (i + 2) % part.length;
        const ha = at(part[i], part[i + 1]);
        const hb = at(part[j], part[j + 1]);
        const len = Math.hypot(part[j] - part[i], part[j + 1] - part[i + 1]);
        const onRidge = Math.abs(part[i] * ux + part[i + 1] * uz - mid) < 0.02 && Math.abs(part[j] * ux + part[j + 1] * uz - mid) < 0.02;
        if (len < 0.05 || onRidge || Math.max(ha, hb) < y1 + 0.02) continue;
        const nx = (part[j + 1] - part[i + 1]) / len;
        const nz = -(part[j] - part[i]) / len;
        const p = [[part[i], y1, part[i + 1]], [part[j], hb, part[j + 1]], [part[j], y1, part[j + 1]], [part[i], y1, part[i + 1]], [part[i], ha, part[i + 1]], [part[j], hb, part[j + 1]]];
        for (const [x, y, z] of p) vert(x, y, z, nx, 0, nz, 0, 0, 1);
      }
    }
    return;
  }
  cap(flat, holeIndices, y1, 0, y0);
  if (!top || y1 < 10) return;

  // Parapet: a real upstand with an outer face, inner face and coping
  const n = outer.length / 2;
  const ph = Math.min(1.4, 0.7 + y1 * 0.005);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const x0 = outer[i * 2];
    const z0 = outer[i * 2 + 1];
    const x1 = outer[j * 2];
    const z1 = outer[j * 2 + 1];
    const len = Math.hypot(x1 - x0, z1 - z0);
    if (len < 0.05) continue;
    wall(x0, z0, x1, z1, y1 - 0.35, y1 + ph, 0, 0, 0, 1, 0.16);
    wall(x1, z1, x0, z0, y1, y1 + ph, 0, 0, 0, 1, 0.24);
    const nx = (z1 - z0) / len;
    const nz = -(x1 - x0) / len;
    const quad = [[x0 + nx * 0.16, z0 + nz * 0.16], [x1 + nx * 0.16, z1 + nz * 0.16], [x1 - nx * 0.24, z1 - nz * 0.24], [x0 - nx * 0.24, z0 - nz * 0.24]].flat();
    cap(quad, [], y1 + ph, 1);
  }

  // Rooftop: a set-back plant screen on towers, plus lift overruns and chillers
  const cx = (b.bbox[0] + b.bbox[2]) / 2;
  const cz = (b.bbox[1] + b.bbox[3]) / 2;
  let salt = look.seed * 91.7 + rank;
  const rnd = () => {
    salt = Math.sin(salt * 12.9898 + 4.1) * 43758.5453;
    salt -= Math.floor(salt);
    return salt;
  };
  const clear = (x: number, z: number) => pointInRing(x, z, outer) && !holes.some((h) => pointInRing(x, z, h));
  if (y1 > 55 && rawArea > 350 && holes.length === 0 && n < 40 && clear(cx, cz)) {
    const k = 0.62 + rnd() * 0.16;
    const inner = outer.map((c, i) => (i % 2 ? cz + (c - cz) * k : cx + (c - cx) * k));
    const h = 3.5 + rnd() * 5;
    let fits = true;
    for (let i = 0; i < n; i++) if (!clear(inner[i * 2], inner[i * 2 + 1])) fits = false;
    if (fits) {
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        wall(inner[i * 2], inner[i * 2 + 1], inner[j * 2], inner[j * 2 + 1], y1, y1 + h, 0, 0, 0, 2);
      }
      cap(inner, [], y1 + h, 2);
      return;
    }
  }
  if (rawArea < 180) return;
  // Line the boxes up with the longest wall
  let best = 0;
  let ang = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const dx = outer[j * 2] - outer[i * 2];
    const dz = outer[j * 2 + 1] - outer[i * 2 + 1];
    if (Math.hypot(dx, dz) > best) {
      best = Math.hypot(dx, dz);
      ang = Math.atan2(dz, dx);
    }
  }
  const count = Math.min(5, 1 + Math.floor(rawArea / 500));
  for (let c = 0; c < count; c++) {
    const w = 1.6 + rnd() * 2.6;
    const d = 1.4 + rnd() * 1.8;
    const x = b.bbox[0] + rnd() * (b.bbox[2] - b.bbox[0]);
    const z = b.bbox[1] + rnd() * (b.bbox[3] - b.bbox[1]);
    const h = 1.4 + rnd() * 2;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const box: number[] = [];
    for (const [i, j] of [[-w, -d], [w, -d], [w, d], [-w, d]]) box.push(x + i * ca - j * sa, z + i * sa + j * ca);
    let ok = true;
    for (let i = 0; i < 8; i += 2) if (!clear(x + (box[i] - x) * 1.5, z + (box[i + 1] - z) * 1.5)) ok = false;
    if (!ok) continue;
    const ring = ensureWinding(box, true);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      wall(ring[i * 2], ring[i * 2 + 1], ring[j * 2], ring[j * 2 + 1], y1, y1 + h, 0, 0, 0, 2);
    }
    cap(ring, [], y1 + h, 2);
  }
}

function triangulateFlatPolygons(polys: CityPolygon[], y: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const norm: number[] = [];
  for (const poly of polys) {
    const outer = cleanRing(poly.outer);
    if (outer.length < 6) continue;
    const flatCoords = outer.slice();
    const holeIndices: number[] = [];
    if (poly.holes) {
      for (const h of poly.holes) {
        const hc = cleanRing(h);
        if (hc.length < 6) continue;
        holeIndices.push(flatCoords.length / 2);
        for (let i = 0; i < hc.length; i++) flatCoords.push(hc[i]);
      }
    }
    const indices = earcut(flatCoords, holeIndices.length > 0 ? holeIndices : undefined, 2);
    for (let i = 0; i < indices.length; i += 3) {
      const i0 = indices[i];
      let i1 = indices[i + 1];
      let i2 = indices[i + 2];
      const x0 = flatCoords[i0 * 2];
      const z0 = flatCoords[i0 * 2 + 1];
      let x1 = flatCoords[i1 * 2];
      let z1 = flatCoords[i1 * 2 + 1];
      let x2 = flatCoords[i2 * 2];
      let z2 = flatCoords[i2 * 2 + 1];
      const crossY = (z1 - z0) * (x2 - x0) - (x1 - x0) * (z2 - z0);
      if (Math.abs(crossY) < 1e-6) continue;
      if (crossY < 0) {
        const t = i1;
        i1 = i2;
        i2 = t;
        x1 = flatCoords[i1 * 2];
        z1 = flatCoords[i1 * 2 + 1];
        x2 = flatCoords[i2 * 2];
        z2 = flatCoords[i2 * 2 + 1];
      }
      pos.push(x0, y, z0, x1, y, z1, x2, y, z2);
      norm.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.computeBoundingSphere();
  return geo;
}

export function pointInRing(x: number, z: number, ring: FlatRing): boolean {
  let inside = false;
  const n = ring.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2];
    const zi = ring[i * 2 + 1];
    const xj = ring[j * 2];
    const zj = ring[j * 2 + 1];
    const intersect = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distToSegmentSq(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax;
  const vz = bz - az;
  const wx = px - ax;
  const wz = pz - az;
  const lenSq = vx * vx + vz * vz;
  if (lenSq < 1e-8) return wx * wx + wz * wz;
  const t = Math.max(0, Math.min(1, (wx * vx + wz * vz) / lenSq));
  const cx = ax + vx * t;
  const cz = az + vz * t;
  const dx = px - cx;
  const dz = pz - cz;
  return dx * dx + dz * dz;
}

export function minDistToRoute(px: number, pz: number, route: RoutePoint[]): number {
  let minSq = Infinity;
  const n = route.length;
  for (let i = 0; i < n; i++) {
    const a = route[i];
    const b = route[(i + 1) % n];
    const dSq = distToSegmentSq(px, pz, a.x, a.z, b.x, b.z);
    if (dSq < minSq) minSq = dSq;
  }
  return Math.sqrt(minSq);
}

export function minDistToDrivableRoads(px: number, pz: number, roads: CityRoad[]): number {
  let minSq = Infinity;
  for (const r of roads) {
    if (!r.drivable || r.elevated) continue;
    const pts = r.points;
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const dSq = distToSegmentSq(px, pz, pts[i], pts[i + 1], pts[i + 2], pts[i + 3]);
      if (dSq < minSq) minSq = dSq;
    }
  }
  return Math.sqrt(minSq);
}

function buildRouteCurbsAndDecks(route: RoutePoint[], sideRoads: CityRoad[]): THREE.BufferGeometry {
  const pos: number[] = [];
  const norm: number[] = [];
  const n = route.length;

  const pushQuad = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number,
    nx: number, ny: number, nz: number,
  ) => {
    // Wind each face toward its stated normal, or it is culled
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const facing = (uy * vz - uz * vy) * nx + (uz * vx - ux * vz) * ny + (ux * vy - uy * vx) * nz;
    if (facing >= 0) pos.push(ax, ay, az, bx, by, bz, cx, cy, cz, ax, ay, az, cx, cy, cz, dx, dy, dz);
    else pos.push(ax, ay, az, cx, cy, cz, bx, by, bz, ax, ay, az, dx, dy, dz, cx, cy, cz);
    for (let k = 0; k < 6; k++) norm.push(nx, ny, nz);
  };

  for (let i = 0; i < n; i++) {
    const a = route[i];
    const b = route[(i + 1) % n];

    // Right normals from tangent (tx, tz) -> right = (-tz, tx)
    const arx = -a.tz;
    const arz = a.tx;
    const brx = -b.tz;
    const brz = b.tx;

    const isBridge = a.bridge || b.bridge;
    const curbTop = isBridge ? 0.38 : 0.16;
    const curbBottom = isBridge ? -0.95 : -0.05;
    const innerOff = a.halfWidth + 0.12;
    const outerOff = a.halfWidth + (isBridge ? 1.55 : 2.15);
    const bInnerOff = b.halfWidth + 0.12;
    const bOuterOff = b.halfWidth + (isBridge ? 1.55 : 2.15);

    for (const side of [-1, 1]) {
      // The pavement stops where a side street comes in
      if (!isBridge) {
        const mx = (a.x + b.x) / 2 + arx * side * (a.halfWidth + 1.2);
        const mz = (a.z + b.z) / 2 + arz * side * (a.halfWidth + 1.2);
        if (minDistToDrivableRoads(mx, mz, sideRoads) < 3) continue;
      }
      const a0x = a.x + arx * side * innerOff;
      const a0z = a.z + arz * side * innerOff;
      const a1x = a.x + arx * side * outerOff;
      const a1z = a.z + arz * side * outerOff;
      const b0x = b.x + brx * side * bInnerOff;
      const b0z = b.z + brz * side * bInnerOff;
      const b1x = b.x + brx * side * bOuterOff;
      const b1z = b.z + brz * side * bOuterOff;

      // Top sidewalk/deck slab
      if (side > 0) {
        pushQuad(a0x, curbTop, a0z, b0x, curbTop, b0z, b1x, curbTop, b1z, a1x, curbTop, a1z, 0, 1, 0);
        // Inner curb face toward road
        pushQuad(a0x, curbBottom, a0z, b0x, curbBottom, b0z, b0x, curbTop, b0z, a0x, curbTop, a0z, -arx, 0, -arz);
        // Outer drop skirt / bridge fascia
        pushQuad(a1x, curbTop, a1z, b1x, curbTop, b1z, b1x, curbBottom, b1z, a1x, curbBottom, a1z, arx, 0, arz);
      } else {
        pushQuad(a1x, curbTop, a1z, b1x, curbTop, b1z, b0x, curbTop, b0z, a0x, curbTop, a0z, 0, 1, 0);
        pushQuad(a0x, curbTop, a0z, b0x, curbTop, b0z, b0x, curbBottom, b0z, a0x, curbBottom, a0z, arx, 0, arz);
        pushQuad(a1x, curbBottom, a1z, b1x, curbBottom, b1z, b1x, curbTop, b1z, a1x, curbTop, a1z, -arx, 0, -arz);
      }
    }

    // Bridge structural deck soffit slab underneath y = 0 so boats/water views see solid bridge underside
    if (isBridge) {
      const sy = -0.95;
      const alx = a.x - arx * (a.halfWidth + 1.55);
      const alz = a.z - arz * (a.halfWidth + 1.55);
      const arpx = a.x + arx * (a.halfWidth + 1.55);
      const arpz = a.z + arz * (a.halfWidth + 1.55);
      const blx = b.x - brx * (b.halfWidth + 1.55);
      const blz = b.z - brz * (b.halfWidth + 1.55);
      const brpx = b.x + brx * (b.halfWidth + 1.55);
      const brpz = b.z + brz * (b.halfWidth + 1.55);
      pushQuad(alx, sy, alz, blx, sy, blz, brpx, sy, brpz, arpx, sy, arpz, 0, -1, 0);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.computeBoundingSphere();
  return geo;
}

function buildElevatedViaducts(data: CityData): {
  group: THREE.Group;
  disposables: Array<{ dispose: () => void }>;
} {
  const group = new THREE.Group();
  group.name = 'ecpViaduct';
  const disposables: Array<{ dispose: () => void }> = [];

  const elevatedRoads = data.roads.filter((r) => r.elevated);
  if (elevatedRoads.length === 0) return { group, disposables };

  const deckPos: number[] = [];
  const deckNorm: number[] = [];
  const pierMatrices: THREE.Matrix4[] = [];
  const archMatrices: THREE.Matrix4[] = [];

  const pushQuad = (
    pArr: number[],
    nArr: number[],
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number,
    nx: number, ny: number, nz: number,
  ) => {
    pArr.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    pArr.push(ax, ay, az, cx, cy, cz, dx, dy, dz);
    for (let k = 0; k < 6; k++) nArr.push(nx, ny, nz);
  };

  const placedPiers: Array<[number, number]> = [];
  const dummy = new THREE.Object3D();

  for (const r of elevatedRoads) {
    const pts = r.points;
    if (pts.length < 4) continue;
    const elev = Math.max(12.5, r.elevation ?? 14);
    const halfW = Math.max(5.5, r.width * 0.5);
    const thickness = 1.6;
    const guardH = 0.95;

    let distSincePier = 22;
    let distSinceArch = 16;

    for (let i = 0; i + 3 < pts.length; i += 2) {
      const ax = pts[i];
      const az = pts[i + 1];
      const bx = pts[i + 2];
      const bz = pts[i + 3];
      const dx = bx - ax;
      const dz = bz - az;
      const segLen = Math.hypot(dx, dz);
      if (segLen < 0.2) continue;

      const tx = dx / segLen;
      const tz = dz / segLen;
      const rx = -tz;
      const rz = tx;

      // Deck top, underside tapered box girder, outer fascias & parapet walls
      const alx = ax - rx * halfW;
      const alz = az - rz * halfW;
      const arx = ax + rx * halfW;
      const arz = az + rz * halfW;
      const blx = bx - rx * halfW;
      const blz = bz - rz * halfW;
      const brx = bx + rx * halfW;
      const brz = bz + rz * halfW;

      const soffitW = halfW * 0.72;
      const salx = ax - rx * soffitW;
      const salz = az - rz * soffitW;
      const sarx = ax + rx * soffitW;
      const sarz = az + rz * soffitW;
      const sblx = bx - rx * soffitW;
      const sblz = bz - rz * soffitW;
      const sbrx = bx + rx * soffitW;
      const sbrz = bz + rz * soffitW;

      const yTop = elev;
      const yBot = elev - thickness;

      // Roadway top
      pushQuad(deckPos, deckNorm, alx, yTop, alz, blx, yTop, blz, brx, yTop, brz, arx, yTop, arz, 0, 1, 0);
      // Girder underside
      pushQuad(deckPos, deckNorm, salx, yBot, salz, sarx, yBot, sarz, sbrx, yBot, sbrz, sblx, yBot, sblz, 0, -1, 0);
      // Angled belly flanks
      pushQuad(deckPos, deckNorm, alx, yTop, alz, salx, yBot, salz, sblx, yBot, sblz, blx, yTop, blz, -rx, -0.5, -rz);
      pushQuad(deckPos, deckNorm, arx, yTop, arz, brx, yTop, brz, sbrx, yBot, sbrz, sarx, yBot, sarz, rx, -0.5, rz);

      // Guardrail sides
      pushQuad(deckPos, deckNorm, alx, yTop + guardH, alz, blx, yTop + guardH, blz, blx, yTop, blz, alx, yTop, alz, -rx, 0, -rz);
      pushQuad(deckPos, deckNorm, arx, yTop, arz, brx, yTop, brz, brx, yTop + guardH, brz, arx, yTop + guardH, arz, rx, 0, rz);

      // Step along segment for overhead arches and safe concrete piers
      const yaw = Math.atan2(-tx, -tz);
      let s = 0;
      while (s < segLen) {
        const remPier = 46 - distSincePier;
        const remArch = 50 - distSinceArch;
        const step = Math.min(remPier, remArch, segLen - s);
        s += step;
        distSincePier += step;
        distSinceArch += step;
        const px = ax + tx * s;
        const pz = az + tz * s;

        if (distSinceArch >= 50) {
          distSinceArch = 0;
          dummy.position.set(px, elev, pz);
          dummy.rotation.set(0, yaw, 0);
          dummy.scale.set(halfW * 2.0 + 0.4, 1, 1);
          dummy.updateMatrix();
          archMatrices.push(dummy.matrix.clone());
        }

        if (distSincePier >= 46) {
          distSincePier = 0;
          // Ensure pier is NEVER on/near the drivable racing route OR any drivable surface road!
          const tooClose = placedPiers.some(([ox, oz]) => (ox - px) ** 2 + (oz - pz) ** 2 < 24 * 24);
          if (
            !tooClose &&
            minDistToRoute(px, pz, data.route) >= 15.0 &&
            minDistToDrivableRoads(px, pz, data.roads) >= 10.0
          ) {
            placedPiers.push([px, pz]);
            const pierH = elev - thickness + 3.2;
            dummy.position.set(px, elev - thickness - pierH * 0.5, pz);
            dummy.rotation.set(0, yaw, 0);
            dummy.scale.set(1, pierH, 1);
            dummy.updateMatrix();
            pierMatrices.push(dummy.matrix.clone());
          }
        }
      }
    }
  }

  if (deckPos.length > 0) {
    const deckGeo = new THREE.BufferGeometry();
    deckGeo.setAttribute('position', new THREE.Float32BufferAttribute(deckPos, 3));
    deckGeo.setAttribute('normal', new THREE.Float32BufferAttribute(deckNorm, 3));
    deckGeo.computeBoundingSphere();
    const deckMat = new THREE.MeshStandardMaterial({
      color: 0xa39c90,
      roughness: 0.9,
      metalness: 0,
      side: THREE.DoubleSide,
    });
    const deckMesh = new THREE.Mesh(deckGeo, deckMat);
    deckMesh.matrixAutoUpdate = false;
    deckMesh.updateMatrix();
    group.add(deckMesh);
    disposables.push(deckGeo, deckMat);
  }

  if (pierMatrices.length > 0) {
    const pierGeo = new THREE.BoxGeometry(2.6, 1.0, 2.1);
    const pierMat = new THREE.MeshStandardMaterial({
      color: 0x9a9388,
      roughness: 0.92,
      metalness: 0,
    });
    const piers = new THREE.InstancedMesh(pierGeo, pierMat, pierMatrices.length);
    for (let i = 0; i < pierMatrices.length; i++) piers.setMatrixAt(i, pierMatrices[i]);
    piers.instanceMatrix.needsUpdate = true;
    piers.computeBoundingSphere();
    group.add(piers);
    disposables.push(pierGeo, pierMat);
  }

  if (archMatrices.length > 0) {
    // Sleek overhead highway lamp arch portal (normalized width = 1.0)
    const archGeoParts: THREE.BufferGeometry[] = [];
    const postL = new THREE.BoxGeometry(0.025, 6.8, 0.28);
    postL.translate(-0.5, 3.4, 0);
    const postR = new THREE.BoxGeometry(0.025, 6.8, 0.28);
    postR.translate(0.5, 3.4, 0);
    const beam = new THREE.BoxGeometry(1.04, 0.24, 0.24);
    beam.translate(0, 6.75, 0);
    archGeoParts.push(postL, postR, beam);

    const apos: number[] = [];
    const anorm: number[] = [];
    for (const part of archGeoParts) {
      const ng = part.index ? part.toNonIndexed() : part;
      const p = ng.attributes.position as THREE.BufferAttribute;
      ng.computeVertexNormals();
      const n = ng.attributes.normal as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) {
        apos.push(p.getX(i), p.getY(i), p.getZ(i));
        anorm.push(n.getX(i), n.getY(i), n.getZ(i));
      }
      if (ng !== part) ng.dispose();
      part.dispose();
    }
    const archGeo = new THREE.BufferGeometry();
    archGeo.setAttribute('position', new THREE.Float32BufferAttribute(apos, 3));
    archGeo.setAttribute('normal', new THREE.Float32BufferAttribute(anorm, 3));
    archGeo.computeBoundingSphere();

    const archMat = new THREE.MeshStandardMaterial({
      color: 0x8d9296,
      roughness: 0.5,
      metalness: 0.6,
    });
    const arches = new THREE.InstancedMesh(archGeo, archMat, archMatrices.length);
    for (let i = 0; i < archMatrices.length; i++) arches.setMatrixAt(i, archMatrices[i]);
    arches.instanceMatrix.needsUpdate = true;
    arches.computeBoundingSphere();
    group.add(arches);
    disposables.push(archGeo, archMat);
  }

  return { group, disposables };
}

/** Plain blocks beyond the mapped square, so the city runs on to the horizon instead of ending at a line. */
function outskirts(data: CityData): CityBuilding[] {
  const out: CityBuilding[] = [];
  const { minX, maxX, minZ, maxZ } = data.bounds;
  const rnd = (a: number, b: number) => {
    const v = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
    return v - Math.floor(v);
  };
  const cell = 92;
  for (let gx = -27; gx <= 27; gx++) {
    for (let gz = -27; gz <= 27; gz++) {
      const x = gx * cell + (rnd(gx, gz) - 0.5) * 30;
      const z = gz * cell + (rnd(gz, gx) - 0.5) * 30;
      if (x > minX - 45 && x < maxX + 45 && z > minZ - 45 && z < maxZ + 45) continue;
      if (rnd(gx + 5, gz) < 0.36 + Math.max(0, z / 6000)) continue;
      const w = 14 + rnd(gx, gz + 9) * 22;
      const d = 11 + rnd(gx + 9, gz) * 14;
      const tall = rnd(gx + 3, gz + 7);
      const height = tall > 0.93 && x < 0 ? 90 + tall * 60 : 12 + tall * tall * 48;
      const a = rnd(Math.floor(gx / 4), Math.floor(gz / 4)) * Math.PI;
      const outer = [[-w, -d], [w, -d], [w, d], [-w, d]].flatMap(([i, j]) => [x + i * Math.cos(a) - j * Math.sin(a), z + i * Math.sin(a) + j * Math.cos(a)]);
      out.push({ id: `far_${gx}_${gz}`, outer, minHeight: 0, height, kind: tall < 0.7 && tall > 0.45 ? 'residential' : 'commercial', seed: rnd(gx, gz + 31), bbox: [x - w, z - w, x + w, z + w], collidable: false });
    }
  }
  return out;
}

/** Block numbers, as painted high on the end walls of housing blocks. */
function paintNumbers(list: WallNumber[]): { mesh: THREE.Mesh; disposables: Array<{ dispose: () => void }> } {
  const texts = [...new Set(list.map((n) => n.text))];
  const cols = 8;
  const rows = Math.ceil(texts.length / cols);
  const cw = 128;
  const ch = 64;
  const canvas = document.createElement('canvas');
  canvas.width = cols * cw;
  canvas.height = rows * ch;
  const c = canvas.getContext('2d')!;
  c.font = '700 54px "Arial Narrow", Arial, sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = '#fff';
  texts.forEach((t, i) => c.fillText(t, ((i % cols) + 0.5) * cw, (Math.floor(i / cols) + 0.54) * ch, cw - 10));
  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 8;
  const pos: number[] = [];
  const norm: number[] = [];
  const uv: number[] = [];
  for (const n of list) {
    const i = texts.indexOf(n.text);
    const u0 = (i % cols) / cols;
    const v1 = 1 - Math.floor(i / cols) / rows;
    // Reading direction: left to right for someone facing the wall
    const rx = n.nz * n.size;
    const rz = -n.nx * n.size;
    const h = n.size / 3.2;
    const corner = (a: number, b: number) => {
      pos.push(n.x + rx * a, n.y + h * b, n.z + rz * a);
      norm.push(n.nx, 0, n.nz);
      uv.push(u0 + (a + 0.5) / cols, v1 - (0.5 - b / 2) / rows);
    };
    for (const [a, b] of [[-0.5, -1], [0.5, -1], [0.5, 1], [-0.5, -1], [0.5, 1], [-0.5, 1]]) corner(a, b);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  const mat = new THREE.MeshStandardMaterial({ color: 0x23282c, alphaMap: tex, alphaTest: 0.4, roughness: 0.9 });
  patchDaylight(mat);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'blockNumbers';
  return { mesh, disposables: [geo, mat, tex] };
}

export function buildCityMeshes(data: CityData): CityMeshHandle {
  const group = new THREE.Group();
  group.name = 'cityMeshes';

  const disposables: Array<{ dispose: () => void }> = [];

  // ----- 1. Shared Building ShaderMaterial -----
  const buildingMat = new THREE.ShaderMaterial({
    uniforms: { ...sunUniforms },
    vertexShader: BUILDING_VERTEX_SHADER,
    fragmentShader: BUILDING_FRAGMENT_SHADER,
    side: THREE.FrontSide,
  });
  disposables.push(buildingMat);

  // ----- 2. Spatial Chunking (~200 m grid) -----
  const chunkMap = new Map<string, ChunkBuffers>();
  const grouped = groupBuildings(data.buildings);
  const fronts: ShopFront[] = [];
  const numbers: WallNumber[] = [];
  data.buildings.forEach((b, index) => {
    const cx = (b.bbox[0] + b.bbox[2]) * 0.5;
    const cz = (b.bbox[1] + b.bbox[3]) * 0.5;
    const key = `${Math.floor(cx / CHUNK_SIZE)},${Math.floor(cz / CHUNK_SIZE)}`;
    let buf = chunkMap.get(key);
    if (!buf) {
      buf = makeChunkBuffers();
      chunkMap.set(key, buf);
    }
    const { look, rank, top } = grouped[index];
    const reach = Math.hypot(b.bbox[2] - b.bbox[0], b.bbox[3] - b.bbox[1]) / 2;
    const away = data.route.reduce((m, p) => Math.min(m, Math.hypot(p.x - cx, p.z - cz)), Infinity) - reach;
    const shops = look.style > 0 && look.style !== 4 && look.style !== 8 && b.kind !== 'civic' && away < 70;
    emitBuildingIntoBuffer(buf, b, look, rank, top, { fronts: shops ? fronts : undefined, numbers: away < 320 ? numbers : undefined, relief: away < 75 });
  });
  for (const [i, b] of outskirts(data).entries()) {
    const key = `far${Math.floor(b.bbox[0] / 900)},${Math.floor(b.bbox[1] / 900)}`;
    let buf = chunkMap.get(key);
    if (!buf) chunkMap.set(key, (buf = makeChunkBuffers()));
    emitBuildingIntoBuffer(buf, b, chooseLook(b, b.height, b.seed), i % 3, false);
  }

  const buildingGroup = new THREE.Group();
  buildingGroup.name = 'buildingChunks';
  let chunkCount = 0;

  for (const [key, buf] of chunkMap.entries()) {
    if (buf.pos.length === 0) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(buf.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(buf.norm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(buf.uv, 2));
    geo.setAttribute('aFacade', new THREE.Float32BufferAttribute(buf.facade, 4));
    geo.setAttribute('aInfo', new THREE.Float32BufferAttribute(buf.info, 4));
    geo.setAttribute('aTint', new THREE.Float32BufferAttribute(buf.tint, 1));
    geo.computeBoundingSphere();
    geo.computeBoundingBox();

    const mesh = new THREE.Mesh(geo, buildingMat);
    mesh.name = `cityChunk_${key}`;
    mesh.frustumCulled = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    buildingGroup.add(mesh);
    disposables.push(geo);
    chunkCount++;
  }
  group.add(buildingGroup);

  // Two numbers to a block, on opposite ends, so that they read as signs and not as wallpaper
  const ends = numbers.filter((n) => {
    const same = numbers.filter((m) => m.text === n.text && Math.hypot(m.x - n.x, m.z - n.z) < 160);
    const far = same.reduce((a, m) => (m.x + m.z * 0.3 > a.x + a.z * 0.3 ? m : a));
    const near = same.reduce((a, m) => (m.x + m.z * 0.3 < a.x + a.z * 0.3 ? m : a));
    return n === far || n === near;
  });
  if (ends.length > 0) {
    const painted = paintNumbers(ends);
    group.add(painted.mesh);
    disposables.push(...painted.disposables);
  }

  // ----- 3. Parks -----
  const parkMat = new THREE.MeshStandardMaterial({
    color: 0x4c6b26,
    roughness: 0.95,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
  });
  patchDaylight(parkMat, (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
      vec4 g1 = texture2D(uNoise, vDayPos.xz * 0.011);
      vec4 g2 = texture2D(uNoise, vDayPos.xz * 0.34);
      diffuseColor.rgb = mix(vec3(0.075, 0.145, 0.030), vec3(0.20, 0.24, 0.065), g1.a * 1.3 - 0.2);
      diffuseColor.rgb *= 0.62 + 0.5 * g2.r + 0.3 * g2.g;`,
    );
  });
  disposables.push(parkMat);
  if (data.parks.length > 0) {
    const parkGeo = triangulateFlatPolygons(data.parks, -0.04);
    const parkMesh = new THREE.Mesh(parkGeo, parkMat);
    parkMesh.name = 'parks';
    group.add(parkMesh);
    disposables.push(parkGeo);
  }

  // ----- 4. Pavements & bridge decks -----
  const curbGeo = buildRouteCurbsAndDecks(smoothCircuit(data.route, data.routeLength), data.roads.filter((r) => !r.isRoute));
  const curbMat = new THREE.MeshStandardMaterial({ color: 0xa8a196, roughness: 0.88 });
  patchDaylight(curbMat, (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
      vec2 slab = vDayPos.xz / 0.9;
      vec2 sw = fwidth(slab);
      vec2 joint = smoothstep(vec2(0.47) - sw, vec2(0.49), abs(fract(slab) - 0.5)) * (1.0 - smoothstep(0.2, 0.6, max(sw.x, sw.y)));
      diffuseColor.rgb *= 0.80 + 0.34 * texture2D(uNoise, vDayPos.xz * 0.05).b;
      diffuseColor.rgb *= 1.0 - 0.28 * max(joint.x, joint.y);`,
    );
  });
  const curbMesh = new THREE.Mesh(curbGeo, curbMat);
  curbMesh.name = 'routeCurbsAndDecks';
  group.add(curbMesh);
  disposables.push(curbGeo, curbMat);

  // ----- 6. Elevated ECP / Sheares Viaduct Scenery -----
  const viaduct = buildElevatedViaducts(data);
  group.add(viaduct.group);
  for (const d of viaduct.disposables) disposables.push(d);

  viaduct.group.traverse((o) => {
    if (o instanceof THREE.Mesh) patchDaylight(o.material as THREE.Material);
  });
  castsShadow(buildingGroup, LAYER_CITY_CASTER);
  castsShadow(viaduct.group, LAYER_CITY_CASTER);

  const dispose = () => {
    for (const d of disposables) d.dispose();
  };

  return {
    group,
    fronts: fronts.filter((f) => minDistToRoute(f.x, f.z, data.route) < 46),
    chunkCount,
    dispose,
  };
}
