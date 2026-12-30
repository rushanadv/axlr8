import * as THREE from 'three';
import { COVER_GLSL, DAYLIGHT_GLSL, patchDaylight, sunUniforms } from '../world/atmosphere';
import type { CityData, CityRoad, RoutePoint } from '../types';
import type { PlanarReflection } from './planarReflection';
import { ASPHALT_TILE, drawAsphalt } from './asphalt';
import { CIRCUIT_DETAIL, smoothCircuit } from '../game/circuit';
import { buildRacingLine } from '../game/racingLine';

export interface RoadSystem {
  group: THREE.Group;
  update: (carPos?: THREE.Vector3, carYaw?: number) => void;
  dispose: () => void;
}

const ROAD_VERT = /* glsl */ `
  attribute vec4 aRoadMeta; // x: isRoute (1/0), y: halfWidth (m), z: curvature (rad/m), w: isBridge (1/0)

  attribute vec3 aLine;     // racing line offset from centre (m), rubber laid down (0..1), marked half-width (m)
                            // on side roads x is the order they are drawn in

  varying vec3 vWorldPos;
  varying vec2 vRoadUv;     // x: -1..1 across width, y: arc length s (m)
  varying vec4 vRoadMeta;
  varying vec3 vLine;

  void main() {
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    vRoadUv = uv;
    vRoadMeta = aRoadMeta;
    vLine = aLine;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
    // Streets overlap at junctions: draw them in a fixed order instead of letting them flicker
    gl_Position.z -= (aRoadMeta.x > 0.5 ? 0.035 : aLine.x) * 4.0e-4 * gl_Position.w;
  }
`;

const ROAD_FRAG = /* glsl */ `
  ${DAYLIGHT_GLSL}
  ${COVER_GLSL}
  uniform float uRouteLength;
  uniform vec3 uCarPos;
  uniform float uCarYaw;
  uniform sampler2D uStone;

  varying vec3 vWorldPos;
  varying vec2 vRoadUv;
  varying vec4 vRoadMeta;
  varying vec3 vLine;

  float band(float coord, float center, float halfW, float fw) {
    float d = abs(coord - center);
    return 1.0 - smoothstep(halfW - fw, halfW + fw, d);
  }

  float hash12(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }

  // A line that repeats every period metres, box-filtered so it fades instead of crawling
  float joint(float u, float halfW, float period, float fw) {
    float d = abs(fract(u / period + 0.5) - 0.5) * period;
    return (1.0 - smoothstep(halfW, halfW + fw, d)) * min(1.0, 2.0 * halfW / fw);
  }

  void main() {
    float isRoute = vRoadMeta.x;
    float halfW = max(vRoadMeta.y, 2.0);
    float isBridge = vRoadMeta.w;
    float x = vRoadUv.x * halfW;       // metres from the centreline, + = right
    float ax = abs(x);
    float s = vRoadUv.y;               // metres along the road
    float xFw = max(fwidth(x), 0.004);
    float sFw = max(fwidth(s), 0.004);
    vec2 wp = vWorldPos.xz;
    vec3 v = normalize(cameraPosition - vWorldPos);
    float dist = distance(cameraPosition, vWorldPos);

    vec4 big = texture2D(uNoise, wp * 0.0093);
    vec4 mid = texture2D(uNoise, wp * 0.083);
    vec4 fine = texture2D(uNoise, wp * 0.71);
    // Crushed stone in tar. A second, turned layer takes over in patches, so that the pattern never shows
    vec4 laid1 = texture2D(uStone, wp / ${ASPHALT_TILE.toFixed(1)});
    vec4 stone = laid1;
    vec2 turned = vec2(wp.x * 0.829 - wp.y * 0.559, wp.x * 0.559 + wp.y * 0.829) / ${(ASPHALT_TILE * 1.13).toFixed(3)} + 0.37;
    vec2 tdx = dFdx(turned);
    vec2 tdy = dFdy(turned);
    float over = smoothstep(0.44, 0.56, mid.a) * (1.0 - smoothstep(28.0, 36.0, dist));
    if (over > 0.0) {
      vec4 laid2 = textureGrad(uStone, turned, tdx, tdy);
      laid2.xy = vec2(0.829 * (laid2.x - 0.5) + 0.559 * (laid2.y - 0.5), -0.559 * (laid2.x - 0.5) + 0.829 * (laid2.y - 0.5)) + 0.5;
      stone = mix(laid1, laid2, over);
    }
    vec4 along = texture2D(uNoise, vec2(x * 0.11, s * 0.0035));   // stretched the way traffic runs

    // Asphalt: pale stones in dark binder, laid in lane-wide strips by the paver
    float lane = isRoute > 0.5 ? 3.4 : halfW;
    float strip = floor((x + halfW) / lane);
    vec3 albedo = mix(vec3(0.078, 0.078, 0.079), vec3(0.108, 0.105, 0.101), big.a * 0.65 + mid.b * 0.35);
    albedo *= 0.94 + 0.12 * hash12(vec2(strip, floor(s / 170.0)));
    float stones = stone.a;
    // Tar in the gaps, stones from dark basalt to pale buff on top of it
    vec3 rock = mix(vec3(0.62, 0.65, 0.70), vec3(1.75, 1.62, 1.44), stone.b * stone.b * 1.25);
    albedo *= mix(vec3(0.40), rock, smoothstep(0.10, 0.42, stones));
    float speck = smoothstep(0.78, 0.92, stone.b) * smoothstep(0.35, 0.6, stones);
    albedo += speck * vec3(0.055, 0.050, 0.042);
    albedo *= 0.88 + 0.24 * along.b;

    // Paving seams between strips, and a day joint across the road now and then
    float seam = joint(x + halfW + 0.12, 0.014, lane, xFw) * step(ax, halfW - 1.0);
    seam = max(seam, joint(s + strip * 17.0, 0.012, 96.0, sFw) * 0.8);
    albedo *= 1.0 - 0.45 * seam * (0.6 + 0.6 * mid.b);

    // Utility trenches: neat rectangles of newer, darker mix with a sealed edge
    vec2 cell = vec2(floor(s / 31.0), strip);
    float h1 = hash12(cell + 3.7);
    if (h1 > 0.80) {
      float h2 = hash12(cell + 11.3);
      float h3 = hash12(cell + 23.9);
      vec2 c = vec2((strip + 0.5) * lane - halfW + (h2 - 0.5) * lane * 0.35, (cell.x + 0.3 + 0.4 * h3) * 31.0);
      vec2 d2 = abs(vec2(x, s) - c) - vec2(0.55 + 0.5 * h3, 1.2 + 5.5 * h2);
      float d = max(d2.x, d2.y);
      float fw = max(xFw, sFw);
      albedo *= 1.0 - 0.26 * (1.0 - smoothstep(-fw, fw, d));
      albedo *= 1.0 - 0.45 * (1.0 - smoothstep(0.018, 0.018 + fw, abs(d)));
    }

    // Cracks across the lanes and along the seams, poured shut with tar that has set to a dull shine
    float px = max(xFw, sFw);
    float tar = 0.0;
    vec2 tc = vec2(floor(s / 23.0), 3.0);
    float t1 = hash12(tc);
    if (t1 > 0.42) {
      float wander = (texture2D(uNoise, vec2(x * 0.031, t1 * 7.0)).b - 0.5) * 3.4 + (texture2D(uNoise, vec2(x * 0.06, t1 * 3.0)).a - 0.5) * 0.9;
      float reach = step(-halfW + 2.0 * halfW * hash12(tc + 2.0) * 0.7, x) * step(x, halfW * (0.1 + 1.4 * hash12(tc + 4.0)));
      tar = (1.0 - smoothstep(0.028, 0.028 + px, abs(s - (tc.x + 0.5) * 23.0 - wander * 1.6))) * reach;
    }
    float run = (texture2D(uNoise, vec2(s * 0.011, strip * 0.37)).b - 0.5) * 1.5 + (texture2D(uNoise, vec2(s * 0.034, strip * 0.71)).a - 0.5) * 0.5;
    float seamed = smoothstep(0.50, 0.56, texture2D(uNoise, vec2(s * 0.0031, strip * 0.23 + 0.4)).a);
    tar = max(tar, (1.0 - smoothstep(0.026, 0.026 + px, abs(x + halfW - (strip + 0.5) * lane - run))) * seamed);
    tar *= min(1.0, 0.07 / px) * step(ax, halfW - 0.5);
    // Hairline crazing where the surface is tired
    float crazed = smoothstep(0.54, 0.68, big.a) * (1.0 - smoothstep(6.0, 24.0, dist));
    float web = min(abs(texture2D(uNoise, wp * 0.19 + 0.3).b - 0.5), abs(texture2D(uNoise, wp * 0.23 + 0.7).b - 0.5));
    albedo *= 1.0 - 0.55 * crazed * (1.0 - smoothstep(0.004, 0.012, web));
    albedo = mix(albedo, vec3(0.018, 0.018, 0.019), tar * 0.9);

    // Wheel tracks polished by daily traffic
    float inLane = abs(mod(ax, lane) - lane * 0.5);
    float track = exp(-pow((inLane - 0.82) / 0.30, 2.0));
    albedo *= 1.0 - 0.10 * track * (0.4 + big.b);
    float rough = mix(0.88 - 0.10 * track, 0.42, tar);

    // Rubber laid down on the racing line, heaviest where cars brake and turn
    float off = x - vLine.x;
    float tyres = exp(-pow((abs(off) - 0.80) / 0.24, 2.0));
    float swept = exp(-pow(off / 2.1, 2.0));
    float streaks = texture2D(uNoise, vec2(off * 0.19, s * 0.0016)).b;
    float rubber = vLine.y * (0.60 * tyres * smoothstep(0.32, 0.62, streaks) + 0.42 * swept * (0.55 + 0.6 * streaks));
    // Individual locked-wheel marks
    vec2 sk = vec2(floor(s / 43.0), 5.0);
    float k1 = hash12(sk);
    float k2 = hash12(sk + 7.0);
    float drift = off + (k1 - 0.5) * 3.2 - (fract(s / 43.0) - 0.5) * (k2 - 0.5) * 2.4;
    float mark = smoothstep(0.13, 0.08, abs(abs(drift) - 0.78)) * smoothstep(0.08, 0.35, fract(s / 43.0)) * smoothstep(0.78, 0.70, fract(s / 43.0));
    rubber = max(rubber, mark * step(0.45, k2) * smoothstep(0.35, 0.6, vLine.y) * (0.45 + 0.4 * fine.g));
    rubber = clamp(rubber, 0.0, 0.85) * isRoute;
    albedo = mix(albedo, vec3(0.020, 0.020, 0.021), rubber);
    rough = mix(rough, 0.62, rubber);

    // Red-brown high-grip bars through the hairpins of a mountain road, and on the way into them
    if (isRoute > 0.5) {
      float bendy = smoothstep(0.014, 0.024, abs(vRoadMeta.z));
      float bars = smoothstep(0.5 - sFw, 0.5 + sFw, abs(fract(s / 3.2) - 0.5) * 2.0);
      float grip = bendy * mix(bars, 0.5, smoothstep(0.4, 1.2, sFw)) * (1.0 - smoothstep(lane * 3.0 - 0.25, lane * 3.0 - 0.2, ax));
      albedo = mix(albedo, vec3(0.118, 0.066, 0.052) * (0.55 + 0.8 * stones), grip * (0.55 - 0.35 * rubber) * smoothstep(0.15, 0.4, stones * 0.6 + big.b * 0.4));
    }

    // Paint
    vec3 paint = vec3(0.62, 0.61, 0.58);
    float mask = 0.0;
    if (isRoute > 0.5) {
      // A double yellow line down the middle bans overtaking
      float yellow = band(ax, 0.15, 0.05, xFw);
      paint = mix(paint, vec3(0.60, 0.37, 0.035), yellow);
      mask = yellow;
      // 2.75 m lane dashes, 5.5 m gaps
      float dash = abs(fract(s / 8.25) - 0.5) * 8.25;
      dash = 1.0 - smoothstep(1.375 - sFw, 1.375 + sFw, dash);
      float lines = max(max(band(ax, lane, 0.06, xFw), band(ax, lane * 2.0, 0.06, xFw)) * dash, band(ax, lane * 3.0, 0.09, xFw));

      float back = uRouteLength - s;
      if (back < 62.0 && back > 0.6) {
        // Staggered grid slots behind the line
        float col = step(0.0, x);
        vec2 g = vec2(ax - lane * 0.75, back - 5.0 - col * 4.5);
        float row = mod(g.y, 9.0);
        float bar = band(row, 0.06, 0.06, sFw) * step(abs(g.x), 1.25);
        float legs = band(abs(g.x), 1.25, 0.05, xFw) * step(row, 0.75);
        lines = max(bar, legs) * step(0.0, g.y);
      }
      float white = lines * (1.0 - yellow);
      mask = max(mask, white);

      // Red and white kerbing through the tight corners
      float corner = smoothstep(0.0095, 0.016, abs(vRoadMeta.z));
      float kerb = smoothstep(halfW - 0.50 - xFw, halfW - 0.50, ax) * corner;
      vec3 kerbCol = mix(vec3(0.46, 0.030, 0.022), vec3(0.66, 0.65, 0.62), smoothstep(0.5 - sFw, 0.5 + sFw, abs(fract(s / 2.4) - 0.5) * 2.0));
      kerbCol *= 0.80 + 0.35 * mid.b;
      paint = mix(paint, kerbCol, kerb);
      mask = max(mask, kerb);

      float sWrap = min(s, max(0.0, uRouteLength - s));
      if (sWrap < 0.6) {
        float checker = mod(floor((x + 40.0) / 0.4) + floor(s / 0.4 + 40.0), 2.0);
        paint = mix(vec3(0.03), vec3(0.66), checker);
        mask = 1.0;
      }
    } else {
      float dash = abs(fract(s / 9.0) - 0.5) * 9.0;
      mask = band(ax, 0.0, 0.055, xFw) * (1.0 - smoothstep(1.5 - sFw, 1.5 + sFw, dash));
    }
    // Paint wears off the high stones first, and under the tyres
    float wear = big.b * 0.55 + mid.b * 0.35 + 0.16 * track;
    float worn = mask * smoothstep(-0.10, 0.12, 0.90 - wear * 0.72 - stones * 0.46) * (1.0 - rubber * 0.6);
    albedo = mix(albedo, paint * (0.80 + 0.28 * stones), worn * 0.94);
    rough = mix(rough, 0.6, worn);

    // Concrete gutter with iron grates, dust gathering against the kerb
    float gutter = smoothstep(halfW - 0.36 - xFw, halfW - 0.36 + xFw, ax) * (1.0 - mask);
    albedo = mix(albedo, vec3(0.20, 0.19, 0.175) * (0.72 + 0.4 * mid.b), gutter * 0.9);
    vec2 gr = vec2(ax - (halfW - 0.19), mod(s, 14.0) - 7.0);
    float grate = (1.0 - smoothstep(0.15, 0.15 + xFw, abs(gr.x))) * (1.0 - smoothstep(0.30, 0.30 + sFw, abs(gr.y)));
    albedo = mix(albedo, vec3(0.035) + 0.05 * joint(gr.y, 0.012, 0.06, sFw), grate * (1.0 - smoothstep(0.0095, 0.012, abs(vRoadMeta.z))));
    albedo = mix(albedo, vec3(0.17, 0.15, 0.12), smoothstep(halfW - 0.9, halfW - 0.3, ax) * 0.30 * mid.b);

    // Studs that throw headlights back, between the lane dashes
    if (isRoute > 0.5 && dist < 90.0) {
      vec2 st = vec2(min(abs(ax - lane), abs(ax - lane * 2.0)), abs(fract((s + 4.125) / 16.5) - 0.5) * 16.5);
      float body = 1.0 - smoothstep(-px, px, max(abs(st.x) - 0.055, abs(st.y) - 0.05));
      albedo = mix(albedo, vec3(0.42, 0.40, 0.36), body);
      albedo = mix(albedo, vec3(0.85, 0.30, 0.03), (1.0 - smoothstep(-px, px, max(abs(st.x) - 0.04, abs(abs(st.y) - 0.043) - 0.01))) * body);
      rough = mix(rough, 0.35, body);
    }

    // Damp that lingers in the low places and along the edge, dark and with a shine
    float damp = smoothstep(0.56, 0.72, big.b * 0.6 + big.a * 0.4 + 0.10 * smoothstep(halfW - 3.0, halfW, ax)) * (1.0 - 0.5 * track);
    albedo *= 1.0 - 0.36 * damp;
    rough = mix(rough, 0.40, damp * (0.6 + 0.4 * mid.g));

    // Autumn leaves, blown to the sides
    float fallen = 0.0;
    if (dist < 60.0 && isBridge < 0.5) {
      float drifts = smoothstep(halfW - 3.6, halfW - 0.2, ax) * smoothstep(0.35, 0.65, mid.a) * 0.55 + 0.012;
      if (isRoute > 0.5) drifts *= smoothstep(0.25, 0.95, coverLight(s));   // few blow into the tunnels
      for (int k = 0; k < 2; k++) {
        vec2 q = wp / (0.19 + 0.05 * float(k)) + float(k) * 17.3;
        vec2 id = floor(q);
        float p1 = hash12(id + 0.5);
        if (p1 >= drifts) continue;
        float p2 = hash12(id + 9.1);
        float turn = p2 * 6.283;
        vec2 o = fract(q) - 0.5 - (vec2(hash12(id + 3.3), hash12(id + 5.7)) - 0.5) * 0.4;
        o = vec2(o.x * cos(turn) - o.y * sin(turn), o.x * sin(turn) + o.y * cos(turn));
        float leaf = 1.0 - smoothstep(0.9, 1.1 + px * 4.0, length(o * vec2(3.4, 5.6 + 5.0 * abs(o.x))));
        vec3 hue = p2 < 0.4 ? vec3(0.42, 0.17, 0.035) : p2 < 0.62 ? vec3(0.36, 0.055, 0.025) : p2 < 0.82 ? vec3(0.50, 0.32, 0.05) : vec3(0.16, 0.09, 0.045);
        albedo = mix(albedo, hue * (0.7 + 0.5 * p1 / drifts), leaf);
        fallen = max(fallen, leaf);
      }
      rough = mix(rough, 0.75, fallen);
    }

    // Steel expansion joints across the bridges
    float steel = isBridge * joint(s, 0.10, 32.0, sFw);
    albedo = mix(albedo, vec3(0.055), steel);
    rough = mix(rough, 0.5, steel);

    // Relief from the stones; the finest scale only near the eye
    float near = 1.0 - smoothstep(6.0, 40.0, dist);
    vec2 slope = (stone.xy - 0.5) * (1.0 - 0.75 * tar) * (1.0 - 0.35 * worn) * (1.0 - 0.5 * damp) * (1.0 - fallen);
    // Long waves left by the roller and by years of lorries, which bend the light far down the road
    vec2 roll = vec2(texture2D(uNoise, wp * 0.021 + 0.2).b, texture2D(uNoise, wp * 0.021 + 0.7).b) - 0.5;
    vec3 n = normalize(vec3(slope.x * 1.5 * near + roll.x * 0.035, 1.0, slope.y * 1.5 * near + roll.y * 0.035));

    float vis = sunVisibility(vWorldPos, vec3(0.0, 1.0, 0.0));
    float ao = mix(1.0, 0.72, smoothstep(halfW - 0.5, halfW, ax));
    vec2 toFrag = wp - uCarPos.xz;
    if (dot(toFrag, toFrag) < 40.0) {
      // Contact shading under the sills and tyres
      vec2 fwd = vec2(-sin(uCarYaw), -cos(uCarYaw));
      vec2 q = abs(vec2(dot(toFrag, vec2(-fwd.y, fwd.x)), dot(toFrag, fwd)));
      vec2 o = max(q - vec2(0.80, 2.02), 0.0);
      ao *= 1.0 - 0.86 * exp(-dot(o, o) * 9.0);
    }
    float open = isRoute > 0.5 ? coverLight(s) : 1.0;
    vec3 col = daylight(albedo, n, v, rough, 0.04, vis, ao * open);
    if (open < 0.999) col += albedo * ao * 1.7 * tunnelLamps(s, ax - 6.7, 6.0);

    // Dry tarmac still picks up the sky at a low angle, more so where it is polished
    float graze = pow(1.0 - max(v.y, 0.0), 6.0);
    col = mix(col, skyRadiance(normalize(vec3(-v.x, max(v.y, 0.04) + 0.10, -v.z))), graze * (0.14 + 0.10 * track + 0.14 * rubber + 0.20 * tar + 0.42 * damp) * (1.0 - fallen) * ao * open);

    gl_FragColor = vec4(min(max(aerial(col, vWorldPos), 0.0), vec3(20.0)), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const COLUMNS = 6;

/** The circuit as a closed ribbon, split across its width so markings stay smooth through corners. */
function buildRouteGeometry(route: RoutePoint[], routeLength: number, y: number): THREE.BufferGeometry {
  const n = route.length;
  const line = buildRacingLine(route);
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const meta: number[] = [];
  const lines: number[] = [];
  const indices: number[] = [];
  const row = COLUMNS + 1;

  const rubberAt = (i: number) => {
    let sum = 0;
    for (let k = -2; k <= 2; k++) {
      const a = (i + k + n) % n;
      const b = (a + 1) % n;
      const ds = Math.max(1, Math.hypot(line.x[b] - line.x[a], line.z[b] - line.z[a]));
      const braking = Math.max(0, (line.speed[a] ** 2 - line.speed[b] ** 2) / (2 * ds)) / 9.3;
      const turning = Math.max(0, (48 - line.speed[a]) / 30);
      sum += Math.min(1, 0.22 + braking * 0.6 + turning * 0.7);
    }
    return sum / 5;
  };

  // Lane lines ease between widths instead of following every small change in the street
  const markedAt = (i: number) => {
    let sum = 0;
    for (let k = -14; k <= 14; k++) sum += route[(i + k + n) % n].halfWidth;
    return sum / 29;
  };
  const laid = route.map((_, i) => [line.offset[i], rubberAt(i), markedAt(i)]);
  const curve = smoothCircuit(route, routeLength);
  const total = curve.length;

  for (let i = 0; i <= total; i++) {
    const pt = curve[i % total];
    const s = i === total ? routeLength : pt.s;
    const hw = pt.halfWidth;
    const from = laid[Math.floor(i / CIRCUIT_DETAIL) % n];
    const to = laid[(Math.floor(i / CIRCUIT_DETAIL) + 1) % n];
    const mix = (i % CIRCUIT_DETAIL) / CIRCUIT_DETAIL;
    for (let c = 0; c <= COLUMNS; c++) {
      const across = (c / COLUMNS) * 2 - 1;
      // Right vector matching src/types.ts: forward (tx, tz) -> right (-tz, tx).
      positions.push(pt.x - pt.tz * hw * across, y + (pt.y ?? 0), pt.z + pt.tx * hw * across);
      normals.push(0, 1, 0);
      uvs.push(across, s);
      meta.push(1, hw, pt.curvature, pt.bridge ? 1 : 0);
      lines.push(...from.map((v, k) => v + (to[k] - v) * mix));
      if (i < total && c < COLUMNS) {
        const a = i * row + c;
        indices.push(a, a + 1, a + row + 1, a, a + row + 1, a + row);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aRoadMeta', new THREE.Float32BufferAttribute(meta, 4));
  geo.setAttribute('aLine', new THREE.Float32BufferAttribute(lines, 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/** Build a merged dark bridge underside fascia strictly along pt.bridge === true spans. */
function buildBridgeSkirtGeometry(route: RoutePoint[], topY: number, bottomY: number): THREE.BufferGeometry | null {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const n = route.length;

  const pushQuad = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number,
    nx: number, ny: number, nz: number,
  ) => {
    const base = positions.length / 3;
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz);
    for (let k = 0; k < 4; k++) normals.push(nx, ny, nz);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };

  for (let i = 0; i < n; i++) {
    const p0 = route[i];
    const p1 = route[(i + 1) % n];
    if (!p0.bridge && !p1.bridge) continue;

    const hw0 = p0.halfWidth + 0.3;
    const hw1 = p1.halfWidth + 0.3;
    const r0x = -p0.tz;
    const r0z = p0.tx;
    const r1x = -p1.tz;
    const r1z = p1.tx;

    const l0x = p0.x - r0x * hw0;
    const l0z = p0.z - r0z * hw0;
    const r0px = p0.x + r0x * hw0;
    const r0pz = p0.z + r0z * hw0;

    const l1x = p1.x - r1x * hw1;
    const l1z = p1.z - r1z * hw1;
    const r1px = p1.x + r1x * hw1;
    const r1pz = p1.z + r1z * hw1;

    // Left outer face (normal points -right)
    pushQuad(
      l0x, bottomY, l0z,
      l1x, bottomY, l1z,
      l1x, topY, l1z,
      l0x, topY, l0z,
      -r0x, 0, -r0z,
    );
    // Right outer face (normal points +right)
    pushQuad(
      r1px, bottomY, r1pz,
      r0px, bottomY, r0pz,
      r0px, topY, r0pz,
      r1px, topY, r1pz,
      r0x, 0, r0z,
    );
    // Underside face (normal points -Y)
    pushQuad(
      r0px, bottomY, r0pz,
      r1px, bottomY, r1pz,
      l1x, bottomY, l1z,
      l0x, bottomY, l0z,
      0, -1, 0,
    );
  }

  if (positions.length === 0) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/** Merge all secondary drivable (non-route, non-elevated) road polylines into one draw call. */
function buildSecondaryRoadsGeometry(roads: CityRoad[], baseY: number, ground?: (x: number, z: number) => number): THREE.BufferGeometry | null {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const meta: number[] = [];
  const order: number[] = [];
  const indices: number[] = [];

  for (const [index, road] of roads.entries()) {
    const y = baseY + (index % 24) * 0.0007;
    const pts = road.points;
    const count = Math.floor(pts.length / 2);
    if (count < 2) continue;

    const hw = Math.max(road.width * 0.5, 2.2);
    const isBridge = road.bridge ? 1 : 0;
    const baseVertex = positions.length / 3;
    let s = 0;

    // Precompute normalized segment tangents.
    const segTx: number[] = [];
    const segTz: number[] = [];
    const segLen: number[] = [];
    for (let i = 0; i < count - 1; i++) {
      const dx = pts[(i + 1) * 2] - pts[i * 2];
      const dz = pts[(i + 1) * 2 + 1] - pts[i * 2 + 1];
      const len = Math.hypot(dx, dz);
      segLen.push(len);
      if (len > 1e-4) {
        segTx.push(dx / len);
        segTz.push(dz / len);
      } else {
        segTx.push(i > 0 ? segTx[i - 1] : 0);
        segTz.push(i > 0 ? segTz[i - 1] : -1);
      }
    }

    for (let i = 0; i < count; i++) {
      const x = pts[i * 2];
      const z = pts[i * 2 + 1];
      if (i > 0) s += segLen[i - 1];

      let rx: number;
      let rz: number;
      let miter = 1.0;

      if (i === 0) {
        rx = -segTz[0];
        rz = segTx[0];
      } else if (i === count - 1) {
        rx = -segTz[count - 2];
        rz = segTx[count - 2];
      } else {
        const txA = segTx[i - 1];
        const tzA = segTz[i - 1];
        const txB = segTx[i];
        const tzB = segTz[i];
        let bx = txA + txB;
        let bz = tzA + tzB;
        const bLen = Math.hypot(bx, bz);
        if (bLen < 1e-4) {
          rx = -tzA;
          rz = txA;
        } else {
          bx /= bLen;
          bz /= bLen;
          rx = -bz;
          rz = bx;
          const prevRx = -tzA;
          const prevRz = txA;
          const denom = Math.abs(rx * prevRx + rz * prevRz);
          miter = denom > 0.35 ? Math.min(1.65, 1.0 / denom) : 1.65;
        }
      }

      const off = hw * miter;
      const h = y + (ground ? ground(x, z) + 0.13 : 0);
      positions.push(x - rx * off, h, z - rz * off);
      positions.push(x + rx * off, h, z + rz * off);
      order.push(y, 0, 0, y, 0, 0);
      normals.push(0, 1, 0, 0, 1, 0);
      uvs.push(-1, s, 1, s);
      meta.push(0, hw, 0, isBridge, 0, hw, 0, isBridge);

      if (i < count - 1 && segLen[i] > 1e-3) {
        const l0 = baseVertex + i * 2;
        const r0 = l0 + 1;
        const l1 = l0 + 2;
        const r1 = l0 + 3;
        indices.push(l0, r0, r1, l0, r1, l1);
      }
    }
  }

  if (positions.length === 0) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aRoadMeta', new THREE.Float32BufferAttribute(meta, 4));
  geo.setAttribute('aLine', new THREE.Float32BufferAttribute(order, 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

export function buildRoadSystem(
  renderer: THREE.WebGLRenderer,
  data: CityData,
  reflection: PlanarReflection,
  ground?: (x: number, z: number) => number,
): RoadSystem {
  const group = new THREE.Group();
  group.name = 'RoadSystem';

  const asphalt = drawAsphalt(renderer);
  const sharedUniforms: Record<string, THREE.IUniform> = {
    ...sunUniforms,
    uRouteLength: { value: Math.max(data.routeLength, 1) },
    uCarPos: { value: new THREE.Vector3(0, -100, 0) },
    uCarYaw: { value: 0 },
    uStone: { value: asphalt.texture },
  };

  const material = new THREE.ShaderMaterial({
    name: 'RoadShaderMaterial',
    uniforms: sharedUniforms,
    vertexShader: ROAD_VERT,
    fragmentShader: ROAD_FRAG,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [material];
  const hiddenRefs: THREE.Object3D[] = [];

  if (data.route.length >= 3) {
    const routeGeo = buildRouteGeometry(data.route, data.routeLength, 0.035);
    geos.push(routeGeo);
    const routeMesh = new THREE.Mesh(routeGeo, material);
    routeMesh.name = 'MainRouteAsphalt';
    routeMesh.matrixAutoUpdate = false;
    routeMesh.updateMatrix();
    routeMesh.renderOrder = 2;
    group.add(routeMesh);
    hiddenRefs.push(routeMesh);

    const skirtGeo = buildBridgeSkirtGeometry(smoothCircuit(data.route, data.routeLength), 0.03, -0.45);
    if (skirtGeo) {
      geos.push(skirtGeo);
      const skirtMat = new THREE.MeshStandardMaterial({
        color: 0x9b958a,
        roughness: 0.9,
      });
      patchDaylight(skirtMat);
      mats.push(skirtMat);
      const skirtMesh = new THREE.Mesh(skirtGeo, skirtMat);
      skirtMesh.name = 'BridgeDeckSkirts';
      skirtMesh.matrixAutoUpdate = false;
      skirtMesh.updateMatrix();
      group.add(skirtMesh);
    }
  }

  const secondaryRoads = data.roads.filter((r) => r.drivable && !r.isRoute && !r.elevated);
  const secondaryGeo = buildSecondaryRoadsGeometry(secondaryRoads, 0.01, ground);
  if (secondaryGeo) {
    geos.push(secondaryGeo);
    const secMesh = new THREE.Mesh(secondaryGeo, material);
    secMesh.name = 'SecondaryRoads';
    secMesh.matrixAutoUpdate = false;
    secMesh.updateMatrix();
    secMesh.renderOrder = 1;
    group.add(secMesh);
    hiddenRefs.push(secMesh);
  }

  // Hide flat road surfaces during the planar reflection pass so nothing below y = 0 blocks mirror camera.
  reflection.addHidden(...hiddenRefs);

  const update = (carPos?: THREE.Vector3, carYaw?: number) => {
    if (carPos) (sharedUniforms.uCarPos.value as THREE.Vector3).copy(carPos);
    if (carYaw !== undefined) sharedUniforms.uCarYaw.value = carYaw;
  };

  const dispose = () => {
    reflection.removeHidden(...hiddenRefs);
    asphalt.dispose();
    for (const g of geos) g.dispose();
    for (const m of mats) m.dispose();
  };

  return { group, update, dispose };
}
