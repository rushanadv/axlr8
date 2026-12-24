import earcut from 'earcut';
import * as THREE from 'three';
import type { CityBuilding, CityData, CityPolygon, CityRoad, FlatRing, RoutePoint } from '../types';

export interface CityMeshHandle {
  group: THREE.Group;
  chunkCount: number;
  setMode: (mode: 'grey' | 'neon') => void;
  update: (time: number, cameraPos: THREE.Vector3) => void;
  dispose: () => void;
}

const CHUNK_SIZE = 240;

const KIND_INDEX: Record<CityBuilding['kind'], number> = {
  tower: 0,
  commercial: 1,
  civic: 2,
  residential: 3,
  heritage: 4,
  other: 5,
};

const BUILDING_VERTEX_SHADER = /* glsl */ `
  attribute float aSeed;
  attribute float aHeight;
  attribute float aKind;
  attribute float aEdge;
  attribute vec2 aFacadeUv;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying vec2 vFacadeUv;
  varying float vSeed;
  varying float vHeight;
  varying float vKind;
  varying float vEdge;

  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vFacadeUv = aFacadeUv;
    vSeed = aSeed;
    vHeight = aHeight;
    vKind = aKind;
    vEdge = aEdge;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const BUILDING_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uMode; // 0.0 = grey clay, 1.0 = neon night
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform vec3 uCameraPos;

  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying vec2 vFacadeUv;
  varying float vSeed;
  varying float vHeight;
  varying float vKind;
  varying float vEdge;

  float hash11(float p) {
    p = fract(p * 0.1031);
    p *= p + 33.33;
    p *= p + p;
    return fract(p);
  }

  float hash21(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.53);
    return fract(p.x * p.y);
  }

  // Analytic anti-aliased box pulse inside [0..1] cell avoiding shimmering at distance
  float aaBox(float u, float center, float halfW, float fw) {
    float d = abs(u - center);
    float edge = max(fw * 0.9, 0.015);
    return 1.0 - smoothstep(halfW - edge, halfW + edge, d);
  }

  vec3 decodeNeonColor(float h) {
    // Palette: cyan #19e3ff, magenta #ff2bd6, violet #6a30ff, cool ice #a7efff
    if (h < 0.44) {
      return vec3(0.025, 0.85, 1.0) * 1.95;   // electric cyan
    } else if (h < 0.78) {
      return vec3(1.0, 0.06, 0.78) * 2.55;    // razor magenta
    } else if (h < 0.93) {
      return vec3(0.32, 0.09, 1.0) * 2.65;    // deep neon violet
    }
    return vec3(0.75, 0.92, 1.0) * 1.65;      // ice white accent
  }

  vec3 shadeGrey(vec3 n) {
    vec3 sunDir = normalize(vec3(0.45, 0.82, 0.35));
    vec3 fillDir = normalize(vec3(-0.55, 0.35, -0.45));
    float ndl = max(dot(n, sunDir), 0.0);
    float fill = max(dot(n, fillDir), 0.0);
    float hemi = n.y * 0.5 + 0.5;

    float isRoof = smoothstep(0.55, 0.85, n.y);
    vec3 wallCol = mix(vec3(0.28, 0.31, 0.38), vec3(0.35, 0.38, 0.45), hash11(vSeed * 19.7));
    vec3 roofCol = vec3(0.42, 0.46, 0.53);
    vec3 base = mix(wallCol, roofCol, isRoof);

    // Subtle height AO and floor band etching for crisp spatial readability
    float ao = mix(0.68, 1.0, smoothstep(0.0, 12.0, vWorldPos.y));
    float band = smoothstep(0.46, 0.5, abs(fract(vWorldPos.y / 3.5) - 0.5));
    if (isRoof < 0.5) {
      base *= 1.0 - band * 0.08;
    }

    vec3 col = base * (0.34 + 0.50 * ndl + 0.16 * fill + 0.18 * hemi) * ao;
    if (vEdge > 0.75) {
      col *= 1.25;
    }
    return col;
  }

  vec3 shadeNeon(vec3 n, vec3 viewDir, float dist) {
    float s1 = hash11(vSeed * 13.37 + 0.17);
    float s2 = hash11(vSeed * 29.11 + 1.43);
    float s3 = hash11(vSeed * 53.79 + 2.91);
    float s4 = hash11(vSeed * 71.13 + 5.19);

    // ----- 1. Restrained architectural LED crown trims -----
    if (vEdge > 0.75) {
      // Lean cooler-white/cyan/magenta architectural lighting like real Singapore CBD crowns
      vec3 neon = decodeNeonColor(s1);
      if (s2 > 0.55) {
        neon = mix(vec3(0.68, 0.84, 1.0) * 1.45, neon, 0.35);
      }
      float slowBreath = 0.92 + 0.08 * sin(uTime * (0.55 + s2 * 0.7) + vSeed * 12.0);
      return neon * (0.85 + 0.25 * s3) * slowBreath;
    }

    // Wet parapet bevel catching storm skylight
    if (vEdge > 0.15 && vEdge <= 0.75) {
      float fres = pow(max(0.0, 1.0 - clamp(dot(viewDir, n), 0.0, 1.0)), 3.2);
      vec3 rimCol = mix(vec3(0.032, 0.052, 0.095), vec3(0.068, 0.036, 0.105), s2);
      return vec3(0.010, 0.012, 0.022) + rimCol * fres * 1.15;
    }

    // ----- 2. Wet rooftop concrete, HVAC & red aviation warning beacons -----
    float isRoof = smoothstep(0.55, 0.85, n.y);
    if (isRoof > 0.5) {
      vec2 rUv = vFacadeUv * 0.09;
      vec2 rFw = fwidth(rUv);
      float grid = max(
        1.0 - smoothstep(0.04, 0.04 + rFw.x, abs(fract(rUv.x) - 0.5)),
        1.0 - smoothstep(0.04, 0.04 + rFw.y, abs(fract(rUv.y) - 0.5))
      );
      float hvac = step(0.84, hash21(floor(rUv * 0.5) + vSeed * 11.0));
      vec3 roofBase = vec3(0.008, 0.010, 0.019);
      roofBase += vec3(0.008, 0.012, 0.022) * grid * smoothstep(900.0, 180.0, dist);
      roofBase += vec3(0.013, 0.016, 0.028) * hvac;

      // Wet rain-slick sky reflection across roof slab
      float skyBounce = pow(max(0.0, 1.0 - clamp(dot(viewDir, n), 0.0, 1.0)), 2.8);
      roofBase += vec3(0.030, 0.038, 0.072) * skyBounce * 0.95;

      // Pulsing red aviation warning beacons on tall towers (vHeight > 105 m)
      if (vHeight > 105.0) {
        vec2 bc = fract(vFacadeUv * 0.06);
        float bd = length(bc - 0.5);
        float isBeaconCorner = step(0.92, hash21(floor(vFacadeUv * 0.06) + vSeed * 7.0));
        float pulse = smoothstep(0.25, 0.95, 0.5 + 0.5 * sin(uTime * 2.2 + vSeed * 18.0));
        float dotGlow = smoothstep(0.14, 0.02, bd) * isBeaconCorner * pulse;
        roofBase += vec3(2.4, 0.14, 0.08) * dotGlow;
      }
      return roofBase;
    }

    // ----- 3. Photoreal curtain-wall glazing & interior office parallax -----
    float isTower = step(vKind, 0.5);
    float isCommercial = step(0.5, vKind) * step(vKind, 1.5);
    float isCivic = step(1.5, vKind) * step(vKind, 2.5);
    float isRes = step(2.5, vKind) * step(vKind, 3.5);
    float isHeritage = step(3.5, vKind) * step(vKind, 4.5);

    // Smoked architectural glass / dark stone base
    vec3 wallTint = mix(
      vec3(0.005, 0.007, 0.014),
      vec3(0.010, 0.012, 0.022),
      s2
    );
    if (isHeritage > 0.5) {
      wallTint = vec3(0.022, 0.018, 0.016); // wet granite/sandstone (Fullerton Hotel feel)
    } else if (isCivic > 0.5) {
      wallTint = vec3(0.010, 0.012, 0.020);
    }

    // Facade UV in real-world metres
    float bayW = mix(2.2, 3.2, s1);
    float floorH = mix(3.1, 3.8, s2);
    if (isTower > 0.5) {
      bayW = mix(2.2, 3.1, s1);
      floorH = mix(3.4, 4.1, s2);
    } else if (isRes > 0.5) {
      bayW = mix(2.6, 3.6, s1);
      floorH = mix(2.9, 3.35, s2);
    } else if (isHeritage > 0.5) {
      bayW = mix(2.8, 3.8, s1);
      floorH = mix(3.7, 4.4, s2);
    }

    vec2 cellCoord = vec2(vFacadeUv.x / bayW, vFacadeUv.y / floorH);
    vec2 cellId = floor(cellCoord);
    vec2 localUv = fract(cellCoord);
    vec2 fw = fwidth(cellCoord);
    float metresPerPx = max(fwidth(vFacadeUv.x), 0.001);

    // Subtle per-pane glass tilt perturbation so reflections break naturally pane-by-pane
    float paneJitter = hash21(cellId + vSeed * 13.7) - 0.5;
    vec3 paneN = normalize(n + vec3(paneJitter * 0.045, (hash21(cellId * 1.9 + vSeed) - 0.5) * 0.032, paneJitter * 0.045));
    float fres = pow(max(0.0, 1.0 - clamp(dot(viewDir, paneN), 0.0, 1.0)), 3.2);
    vec3 reflDir = reflect(-viewDir, paneN);
    float skyH = clamp(reflDir.y * 0.5 + 0.5, 0.0, 1.0);
    // Procedural storm-sky & glowing skyline reflection on wet tower glass
    vec3 envSky = mix(
      mix(vec3(0.075, 0.032, 0.095), vec3(0.015, 0.068, 0.125), smoothstep(-0.6, 0.6, reflDir.x)),
      vec3(0.008, 0.016, 0.038),
      smoothstep(0.45, 0.92, skyH)
    );
    float cbdBand = abs(reflDir.y - 0.06) * 7.5;
    float cityGlowBand = exp(-(cbdBand * cbdBand));
    envSky += vec3(0.09, 0.065, 0.12) * cityGlowBand * (0.5 + 0.5 * sin(reflDir.x * 11.0 + vSeed * 6.0));
    float moon = max(dot(paneN, normalize(vec3(0.45, 0.42, 0.78))), 0.0);
    vec3 facade = wallTint + envSky * fres * (0.38 + 0.72 * isTower) + vec3(0.006, 0.009, 0.018) * moon;

    // Crisp recessed window apertures + dark brushed aluminum spandrels & mullions
    float winHalfW = mix(0.24, 0.34, s3);
    float winHalfH = mix(0.20, 0.29, s4);
    if (isTower > 0.5) {
      winHalfW = mix(0.36, 0.42, s3);
      winHalfH = mix(0.28, 0.34, s4);
    } else if (isCommercial > 0.5 && s4 > 0.42) {
      winHalfW = 0.42;
      winHalfH = 0.22;
    } else if (isHeritage > 0.5) {
      winHalfW = 0.22;
      winHalfH = 0.28;
    }

    float maskX = aaBox(localUv.x, 0.5, winHalfW, fw.x);
    float maskY = aaBox(localUv.y, 0.53, winHalfH, fw.y);
    float winMask = maskX * maskY;
    float shimmerFade = smoothstep(0.68, 0.14, max(fw.x, fw.y));

    // Metallic spandrel edge gleam separating floors on glass skyscrapers
    float spandrel = aaBox(localUv.y, 0.08, 0.04, fw.y) * shimmerFade * (isTower + isCommercial * 0.5);
    facade += vec3(0.025, 0.036, 0.056) * spandrel * (0.4 + 0.8 * fres);

    // Dark mechanical/refuge floors every 12..19 storeys on tall towers
    float mechStep = 12.0 + floor(s4 * 8.0);
    float isMechFloor = step(0.5, isTower) * step(vHeight, 500.0) * step(mod(cellId.y + floor(s1 * 7.0), mechStep), 0.5) * step(4.0, cellId.y);

    float aboveLobby = smoothstep(3.8, 5.8, vFacadeUv.y);
    float belowRoof = smoothstep(vHeight + 0.1, vHeight - 1.8, vFacadeUv.y);

    float floorRand = hash21(vec2(cellId.y, vSeed * 43.7));
    float winRand = hash21(cellId + vec2(vSeed * 91.3, vSeed * 17.9));
    float clusterRand = hash21(vec2(floor(cellId.x * 0.22), cellId.y + vSeed * 19.0));

    float occRate = 0.18 + 0.12 * s2;
    if (isRes > 0.5) occRate = 0.12 + 0.08 * s1;
    if (isHeritage > 0.5) occRate = 0.28;
    if (isCivic > 0.5) occRate = 0.15;

    // Realistic corporate open-plan lit floor bands
    float execBand = step(0.86, floorRand) * (isTower + isCommercial * 0.65);
    float litProb = clamp(occRate + clusterRand * 0.20 + execBand * 0.42, 0.0, 0.88);
    float isLit = step(1.0 - litProb, winRand) * (1.0 - isMechFloor) * aboveLobby * belowRoof;

    // Realistic Singapore night office Kelvin balance (warm tungsten, neutral office, cool LED, rare neon accent!)
    vec3 warm2700 = vec3(1.0, 0.68, 0.34);
    vec3 neut4000 = vec3(0.95, 0.89, 0.78);
    vec3 cool5600 = vec3(0.62, 0.81, 0.98);
    vec3 accentCyan = vec3(0.14, 0.82, 1.0);
    vec3 accentMag = vec3(0.95, 0.24, 0.72);

    float colorPick = hash21(cellId * 1.7 + vec2(vSeed * 37.0, 3.1));
    // Each building keeps one dominant lamp temperature; ~18% of rooms differ. Avoids confetti facades.
    float tempPick = mix(s3, colorPick, step(0.82, hash21(cellId * 2.3 + vSeed * 5.7)));
    vec3 winCol = mix(cool5600, neut4000, step(0.35, tempPick));
    winCol = mix(winCol, warm2700, step(0.62, tempPick));
    // Sparse tasteful architectural signage/feature offices
    winCol = mix(winCol, accentCyan, step(0.972, colorPick) * (isTower + isCommercial));
    winCol = mix(winCol, accentMag, step(0.985, colorPick) * step(vKind, 1.5));
    if (isHeritage > 0.5) {
      winCol = mix(vec3(1.0, 0.70, 0.36), vec3(1.0, 0.84, 0.54), winRand);
    }

    // Parallax interior office depth: bright ceiling wash, softer floor, subtle desk/blind silhouette!
    float ceilingLight = smoothstep(0.42, 0.92, localUv.y);
    float deskBand = 1.0 - smoothstep(0.18, 0.36, localUv.y) * 0.45 * step(0.4, winRand);
    float blinds = 0.88 + 0.12 * sin((localUv.y + winRand) * 26.0);
    float interiorDepth = mix(0.46, 1.12, ceilingLight) * deskBand * blinds;
    float pillarSilhouette = 1.0 - 0.38 * smoothstep(0.06, 0.0, abs(localUv.x - (0.35 + winRand * 0.3))) * step(0.58, winRand);
    float winIntensity = mix(0.24, 1.05, pow(winRand, 1.25)) * interiorDepth * pillarSilhouette;
    if (winRand > 0.96 && (isTower > 0.5 || isCommercial > 0.5)) {
      winIntensity *= 1.38;
    }

    vec3 litWindowCol = winCol * winIntensity;

    // Distant smooth glass reflection ribbon fallback
    float distantFloorBand = 0.5 + 0.5 * sin(vFacadeUv.y * (6.28318 / floorH) * 0.5);
    float distantLit = step(0.76, floorRand) * (0.35 + 0.65 * distantFloorBand) * aboveLobby * belowRoof * (1.0 - isMechFloor);
    vec3 distantColor = mix(cool5600, warm2700, s3) * distantLit * 0.22;

    facade += mix(distantColor, litWindowCol * winMask * isLit, shimmerFade);

    // Unlit glass reflects noticeably brighter than solid mullions/concrete
    float darkGlassSheen = winMask * (1.0 - isLit) * shimmerFade * (0.015 + 0.042 * fres);
    facade += envSky * darkGlassSheen * 1.4;

    // Warm architectural arcade lobby colonnade glow at street level (y = 0.2..4.4 m)
    float lobbyMask = (1.0 - smoothstep(3.4, 4.6, vFacadeUv.y)) * smoothstep(0.08, 0.55, vFacadeUv.y);
    float lobbyBay = aaBox(fract(vFacadeUv.x / 4.2), 0.5, 0.30, fwidth(vFacadeUv.x / 4.2));
    float lobbyLit = step(0.40, hash21(vec2(floor(vFacadeUv.x / 4.2), vSeed * 15.1)));
    vec3 lobbyCol = mix(vec3(0.95, 0.66, 0.30), vec3(0.24, 0.72, 0.95), step(0.66, s1));
    if (isRes > 0.5) lobbyCol *= 0.28;
    facade += lobbyCol * lobbyMask * lobbyBay * lobbyLit * (0.22 + 0.14 * isCommercial);

    // Restrained corporate crown glow band on tall towers
    if (isTower > 0.5 && vHeight > 95.0 && s3 > 0.58) {
      float topBand = smoothstep(vHeight - 8.5, vHeight - 1.2, vFacadeUv.y) * smoothstep(vHeight + 0.2, vHeight - 1.0, vFacadeUv.y);
      facade += mix(vec3(0.55, 0.78, 1.0), decodeNeonColor(s1), 0.45) * topBand * 0.20;
    }

    // Vertical neon fins on roughly half the taller blocks, with a slow pulse climbing each tower.
    // Lines widen to one pixel and dim by coverage when distant, so they never shimmer.
    if (vKind < 1.5 && vHeight > 38.0 && s4 > 0.48) {
      float finPeriod = bayW * (4.0 + floor(s2 * 5.0));
      float finD = abs(fract(vFacadeUv.x / finPeriod) - 0.5) * finPeriod;
      float finHalf = max(0.11, metresPerPx * 0.6);
      float fin = (1.0 - smoothstep(finHalf, finHalf + metresPerPx + 0.04, finD)) * min(1.0, 0.22 / (metresPerPx * 0.6));
      float halo = exp(-finD * finD * 0.9) * 0.07 * shimmerFade;
      float wave = (fract(vFacadeUv.y / max(vHeight, 1.0) * 0.6 - uTime * 0.06 + vSeed * 7.0) - 0.5) * 6.0;
      float climb = 0.38 + 0.85 * exp(-wave * wave);
      facade += decodeNeonColor(s1) * (fin * 0.85 + halo) * climb * aboveLobby * belowRoof;
    }
    // Refuge floors become dim neon belts instead of dead black gaps.
    facade += decodeNeonColor(s2) * isMechFloor * maskY * shimmerFade * 0.16 * step(0.35, s3);

    // Upward streetlamp/neon wet bounce near street level
    float bounceFalloff = exp(-vWorldPos.y * 0.075);
    float sideMix = smoothstep(-0.7, 0.7, sin(vWorldPos.x * 0.018 + vWorldPos.z * 0.014));
    vec3 bounceCol = mix(vec3(0.04, 0.10, 0.16), vec3(0.11, 0.04, 0.14), sideMix);
    if (isHeritage > 0.5) {
      bounceCol = vec3(0.22, 0.14, 0.05);
    }
    facade += bounceCol * bounceFalloff * 0.5;

    return facade;
  }

  void main() {
    vec3 n = normalize(vWorldNormal);
    vec3 toCam = uCameraPos - vWorldPos;
    float dist = length(toCam);
    vec3 viewDir = toCam / max(dist, 0.0001);

    vec3 col = mix(shadeGrey(n), shadeNeon(n, viewDir, dist), uMode);

    // Exponential squared fog matching sky horizon seamlessly
    float fogD = uFogDensity * dist;
    float fogAmount = 1.0 - exp(-(fogD * fogD));
    col = clamp(col, vec3(0.0), vec3(6.0));
    col = mix(col, uFogColor, clamp(fogAmount, 0.0, 1.0));

    gl_FragColor = vec4(col, 1.0);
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

function hashSeed(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

interface ChunkBuffers {
  pos: number[];
  norm: number[];
  uv: number[];
  seed: number[];
  height: number[];
  kind: number[];
  edge: number[];
}

function makeChunkBuffers(): ChunkBuffers {
  return { pos: [], norm: [], uv: [], seed: [], height: [], kind: [], edge: [] };
}

function pushVert(
  buf: ChunkBuffers,
  x: number,
  y: number,
  z: number,
  nx: number,
  ny: number,
  nz: number,
  u: number,
  v: number,
  seed: number,
  height: number,
  kind: number,
  edge: number,
) {
  buf.pos.push(x, y, z);
  buf.norm.push(nx, ny, nz);
  buf.uv.push(u, v);
  buf.seed.push(seed);
  buf.height.push(height);
  buf.kind.push(kind);
  buf.edge.push(edge);
}

function emitBuildingIntoBuffer(buf: ChunkBuffers, b: CityBuilding) {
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
  const totalH = y1;
  const seed = b.seed;
  const kind = KIND_INDEX[b.kind] ?? 5;

  const hVal = hashSeed(seed);
  const hasNeonTrim =
    (b.kind === 'tower' && y1 >= 30 && hVal > 0.42) ||
    (b.kind === 'commercial' && y1 >= 18 && hVal > 0.62) ||
    (y1 >= 90 && hVal > 0.25);

  const emitWallRing = (ring: FlatRing, isOuter: boolean) => {
    const n = ring.length / 2;
    let arc = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const x0 = ring[i * 2];
      const z0 = ring[i * 2 + 1];
      const x1 = ring[j * 2];
      const z1 = ring[j * 2 + 1];
      const dx = x1 - x0;
      const dz = z1 - z0;
      const segLen = Math.hypot(dx, dz);
      if (segLen < 0.05) continue;

      const nx = dz / segLen;
      const nz = -dx / segLen;
      const u0 = arc;
      const u1 = arc + segLen;
      arc = u1;

      // Winding (a, c, b) and (a, d, c) produces outward normal (dz, 0, -dx)
      pushVert(buf, x0, y0, z0, nx, 0, nz, u0, y0, seed, totalH, kind, 0);
      pushVert(buf, x1, y1, z1, nx, 0, nz, u1, y1, seed, totalH, kind, 0);
      pushVert(buf, x1, y0, z1, nx, 0, nz, u1, y0, seed, totalH, kind, 0);

      pushVert(buf, x0, y0, z0, nx, 0, nz, u0, y0, seed, totalH, kind, 0);
      pushVert(buf, x0, y1, z0, nx, 0, nz, u0, y1, seed, totalH, kind, 0);
      pushVert(buf, x1, y1, z1, nx, 0, nz, u1, y1, seed, totalH, kind, 0);

      if (isOuter) {
        if (hasNeonTrim) {
          // Razor-sharp glowing neon perimeter rim strip (outset slightly to avoid z-fighting)
          const rimH = Math.min(0.85, Math.max(0.45, y1 * 0.008));
          const ox = nx * 0.14;
          const oz = nz * 0.14;
          const ry0 = y1 - rimH * 0.25;
          const ry1 = y1 + rimH * 0.75;

          pushVert(buf, x0 + ox, ry0, z0 + oz, nx, 0, nz, u0, ry0, seed, totalH, kind, 1.0);
          pushVert(buf, x1 + ox, ry1, z1 + oz, nx, 0, nz, u1, ry1, seed, totalH, kind, 1.0);
          pushVert(buf, x1 + ox, ry0, z1 + oz, nx, 0, nz, u1, ry0, seed, totalH, kind, 1.0);

          pushVert(buf, x0 + ox, ry0, z0 + oz, nx, 0, nz, u0, ry0, seed, totalH, kind, 1.0);
          pushVert(buf, x0 + ox, ry1, z0 + oz, nx, 0, nz, u0, ry1, seed, totalH, kind, 1.0);
          pushVert(buf, x1 + ox, ry1, z1 + oz, nx, 0, nz, u1, ry1, seed, totalH, kind, 1.0);

          // Thin flat top glow lip so aerial shots catch crisp glowing outlines too
          const lipW = Math.min(0.75, Math.max(0.38, y1 * 0.006));
          const ix = -nx * lipW;
          const iz = -nz * lipW;
          const ty = ry1 + 0.04;
          // Facing +Y
          pushVert(buf, x0 + ox, ty, z0 + oz, 0, 1, 0, u0, 0, seed, totalH, kind, 1.0);
          pushVert(buf, x1 + ox, ty, z1 + oz, 0, 1, 0, u1, 0, seed, totalH, kind, 1.0);
          pushVert(buf, x1 + ix, ty, z1 + iz, 0, 1, 0, u1, 1, seed, totalH, kind, 1.0);

          pushVert(buf, x0 + ox, ty, z0 + oz, 0, 1, 0, u0, 0, seed, totalH, kind, 1.0);
          pushVert(buf, x1 + ix, ty, z1 + iz, 0, 1, 0, u1, 1, seed, totalH, kind, 1.0);
          pushVert(buf, x0 + ix, ty, z0 + iz, 0, 1, 0, u0, 1, seed, totalH, kind, 1.0);

          // Mid-height architectural setback accent strip on ultra-tall skyscrapers
          if (y1 >= 120 && y0 <= 10) {
            const my = y1 * (0.58 + 0.14 * hashSeed(seed * 3.1));
            const mox = nx * 0.16;
            const moz = nz * 0.16;
            const mh = 0.52;
            pushVert(buf, x0 + mox, my, z0 + moz, nx, 0, nz, u0, my, seed, totalH, kind, 1.0);
            pushVert(buf, x1 + mox, my + mh, z1 + moz, nx, 0, nz, u1, my + mh, seed, totalH, kind, 1.0);
            pushVert(buf, x1 + mox, my, z1 + moz, nx, 0, nz, u1, my, seed, totalH, kind, 1.0);

            pushVert(buf, x0 + mox, my, z0 + moz, nx, 0, nz, u0, my, seed, totalH, kind, 1.0);
            pushVert(buf, x0 + mox, my + mh, z0 + moz, nx, 0, nz, u0, my + mh, seed, totalH, kind, 1.0);
            pushVert(buf, x1 + mox, my + mh, z1 + moz, nx, 0, nz, u1, my + mh, seed, totalH, kind, 1.0);
          }
        } else if (y1 >= 10) {
          // Subtle unlit dark bevel parapet edge catching grazing sky tint
          const ph = 0.45;
          const ox = nx * 0.08;
          const oz = nz * 0.08;
          pushVert(buf, x0 + ox, y1, z0 + oz, nx, 0, nz, u0, y1, seed, totalH, kind, 0.35);
          pushVert(buf, x1 + ox, y1 + ph, z1 + oz, nx, 0, nz, u1, y1 + ph, seed, totalH, kind, 0.35);
          pushVert(buf, x1 + ox, y1, z1 + oz, nx, 0, nz, u1, y1, seed, totalH, kind, 0.35);

          pushVert(buf, x0 + ox, y1, z0 + oz, nx, 0, nz, u0, y1, seed, totalH, kind, 0.35);
          pushVert(buf, x0 + ox, y1 + ph, z0 + oz, nx, 0, nz, u0, y1 + ph, seed, totalH, kind, 0.35);
          pushVert(buf, x1 + ox, y1 + ph, z1 + oz, nx, 0, nz, u1, y1 + ph, seed, totalH, kind, 0.35);
        }
      }
    }
  };

  emitWallRing(outer, true);
  for (const h of holes) {
    emitWallRing(h, false);
  }

  // Triangulate roof (and optional soffit for elevated building:part)
  const flatCoords: number[] = outer.slice();
  const holeIndices: number[] = [];
  for (const h of holes) {
    holeIndices.push(flatCoords.length / 2);
    for (let i = 0; i < h.length; i++) flatCoords.push(h[i]);
  }
  const indices = earcut(flatCoords, holeIndices.length > 0 ? holeIndices : undefined, 2);

  for (let i = 0; i < indices.length; i += 3) {
    const i0 = indices[i];
    const i1 = indices[i + 1];
    let i2 = indices[i + 2];
    let t1 = i1;
    const x0 = flatCoords[i0 * 2];
    const z0 = flatCoords[i0 * 2 + 1];
    let x1 = flatCoords[t1 * 2];
    let z1 = flatCoords[t1 * 2 + 1];
    let x2 = flatCoords[i2 * 2];
    let z2 = flatCoords[i2 * 2 + 1];

    // Ensure +Y upward facing winding: crossY = (z1 - z0)*(x2 - x0) - (x1 - x0)*(z2 - z0) > 0
    const crossY = (z1 - z0) * (x2 - x0) - (x1 - x0) * (z2 - z0);
    if (Math.abs(crossY) < 1e-6) continue;
    if (crossY < 0) {
      const tmp = t1;
      t1 = i2;
      i2 = tmp;
      x1 = flatCoords[t1 * 2];
      z1 = flatCoords[t1 * 2 + 1];
      x2 = flatCoords[i2 * 2];
      z2 = flatCoords[i2 * 2 + 1];
    }

    pushVert(buf, x0, y1, z0, 0, 1, 0, x0, z0, seed, totalH, kind, 0);
    pushVert(buf, x1, y1, z1, 0, 1, 0, x1, z1, seed, totalH, kind, 0);
    pushVert(buf, x2, y1, z2, 0, 1, 0, x2, z2, seed, totalH, kind, 0);

    // Floating building:part underside soffit so looking up never sees hollow sky
    if (y0 > 3.0) {
      pushVert(buf, x0, y0, z0, 0, -1, 0, x0, z0, seed, totalH, kind, 0);
      pushVert(buf, x2, y0, z2, 0, -1, 0, x2, z2, seed, totalH, kind, 0);
      pushVert(buf, x1, y0, z1, 0, -1, 0, x1, z1, seed, totalH, kind, 0);
    }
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

function pointInRing(x: number, z: number, ring: FlatRing): boolean {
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

function minDistToRoute(px: number, pz: number, route: RoutePoint[]): number {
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

function minDistToDrivableRoads(px: number, pz: number, roads: CityRoad[]): number {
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

function createLowPolyTreeGeometry(kind: 'raintree' | 'palm'): THREE.BufferGeometry {
  const pos: number[] = [];
  const norm: number[] = [];

  const appendGeo = (g: THREE.BufferGeometry) => {
    const ng = g.index ? g.toNonIndexed() : g;
    const p = ng.attributes.position as THREE.BufferAttribute;
    ng.computeVertexNormals();
    const n = ng.attributes.normal as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      norm.push(n.getX(i), n.getY(i), n.getZ(i));
    }
    if (ng !== g) ng.dispose();
    g.dispose();
  };

  if (kind === 'raintree') {
    const trunk = new THREE.CylinderGeometry(0.32, 0.52, 5.2, 6);
    trunk.translate(0, 2.6, 0);
    appendGeo(trunk);

    const canopy1 = new THREE.DodecahedronGeometry(4.4, 0);
    canopy1.scale(1.18, 0.46, 1.05);
    canopy1.translate(0, 6.2, 0);
    appendGeo(canopy1);

    const canopy2 = new THREE.DodecahedronGeometry(3.2, 0);
    canopy2.scale(1.1, 0.42, 1.0);
    canopy2.translate(1.8, 5.5, -1.1);
    appendGeo(canopy2);

    const canopy3 = new THREE.DodecahedronGeometry(2.8, 0);
    canopy3.scale(1.1, 0.44, 1.0);
    canopy3.translate(-1.9, 5.6, 1.2);
    appendGeo(canopy3);
  } else {
    // Graceful slender tropical palm silhouette
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0.45, 3.6, 0.1),
      new THREE.Vector3(0.95, 7.2, 0.3),
      new THREE.Vector3(1.15, 10.4, 0.45),
    ]);
    const trunk = new THREE.TubeGeometry(curve, 6, 0.24, 5, false);
    appendGeo(trunk);

    const frondCount = 6;
    for (let i = 0; i < frondCount; i++) {
      const ang = (i / frondCount) * Math.PI * 2;
      const f = new THREE.ConeGeometry(0.85, 4.2, 4);
      f.scale(1.0, 1.0, 0.26);
      f.rotateX(Math.PI * 0.56);
      f.translate(0, 0, 2.0);
      f.rotateY(ang);
      f.translate(1.15, 10.3, 0.45);
      appendGeo(f);
    }
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  out.computeBoundingSphere();
  return out;
}

function buildRouteCurbsAndDecks(route: RoutePoint[]): THREE.BufferGeometry {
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
    pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    pos.push(ax, ay, az, cx, cy, cz, dx, dy, dz);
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

function buildGreyRoadRibbons(data: CityData): THREE.BufferGeometry {
  const pos: number[] = [];
  const norm: number[] = [];

  const addRibbon = (pts: Array<{ x: number; z: number; halfW: number }>, closed: boolean, y: number) => {
    const count = closed ? pts.length : pts.length - 1;
    if (count <= 0) return;
    for (let i = 0; i < count; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.05) continue;
      const rx = -dz / len;
      const rz = dx / len;

      const alx = a.x - rx * a.halfW;
      const alz = a.z - rz * a.halfW;
      const arx = a.x + rx * a.halfW;
      const arz = a.z + rz * a.halfW;
      const blx = b.x - rx * b.halfW;
      const blz = b.z - rz * b.halfW;
      const brx = b.x + rx * b.halfW;
      const brz = b.z + rz * b.halfW;

      pos.push(alx, y, alz, arx, y, arz, brx, y, brz);
      pos.push(alx, y, alz, brx, y, brz, blx, y, blz);
      for (let k = 0; k < 6; k++) norm.push(0, 1, 0);
    }
  };

  for (const r of data.roads) {
    if (!r.drivable || r.elevated || r.isRoute) continue;
    const pts: Array<{ x: number; z: number; halfW: number }> = [];
    for (let i = 0; i + 1 < r.points.length; i += 2) {
      pts.push({ x: r.points[i], z: r.points[i + 1], halfW: Math.max(2.5, r.width * 0.5) });
    }
    addRibbon(pts, false, 0.04);
  }

  addRibbon(
    data.route.map((p) => ({ x: p.x, z: p.z, halfW: p.halfWidth })),
    true,
    0.06,
  );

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
  const stripPos: number[] = [];
  const stripNorm: number[] = [];
  const stripSide: number[] = [];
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

      // Glowing neon guardrail edge strips (left = cyan, right = violet/magenta)
      const sy0 = yTop + guardH * 0.72;
      const sy1 = yTop + guardH + 0.14;
      const outL = halfW + 0.08;
      const outR = halfW + 0.08;

      pushQuad(
        stripPos, stripNorm,
        ax - rx * outL, sy1, az - rz * outL,
        bx - rx * outL, sy1, bz - rz * outL,
        bx - rx * outL, sy0, bz - rz * outL,
        ax - rx * outL, sy0, az - rz * outL,
        -rx, 0, -rz,
      );
      for (let k = 0; k < 6; k++) stripSide.push(0);

      pushQuad(
        stripPos, stripNorm,
        ax + rx * outR, sy0, az + rz * outR,
        bx + rx * outR, sy0, bz + rz * outR,
        bx + rx * outR, sy1, bz + rz * outR,
        ax + rx * outR, sy1, az + rz * outR,
        rx, 0, rz,
      );
      for (let k = 0; k < 6; k++) stripSide.push(1);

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
      color: 0x101420,
      roughness: 0.78,
      metalness: 0.18,
    });
    const deckMesh = new THREE.Mesh(deckGeo, deckMat);
    deckMesh.matrixAutoUpdate = false;
    deckMesh.updateMatrix();
    group.add(deckMesh);
    disposables.push(deckGeo, deckMat);
  }

  if (stripPos.length > 0) {
    const stripGeo = new THREE.BufferGeometry();
    stripGeo.setAttribute('position', new THREE.Float32BufferAttribute(stripPos, 3));
    stripGeo.setAttribute('normal', new THREE.Float32BufferAttribute(stripNorm, 3));
    stripGeo.setAttribute('aSide', new THREE.Float32BufferAttribute(stripSide, 1));
    stripGeo.computeBoundingSphere();

    const stripMat = new THREE.ShaderMaterial({
      uniforms: {
        uFogColor: { value: new THREE.Color(0x150b32) },
        uFogDensity: { value: 0.00125 },
      },
      vertexShader: /* glsl */ `
        attribute float aSide;
        varying float vSide;
        varying float vDist;
        void main() {
          vSide = aSide;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vDist = -mv.z;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        varying float vSide;
        varying float vDist;
        void main() {
          vec3 cyan = vec3(0.02, 0.85, 1.0) * 1.65;
          vec3 violet = vec3(0.45, 0.10, 1.0) * 2.1;
          vec3 col = mix(cyan, violet, vSide);
          float fogA = 1.0 - exp(-pow(uFogDensity * vDist, 2.0));
          col = mix(col, uFogColor, clamp(fogA, 0.0, 1.0));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      side: THREE.DoubleSide,
    });
    const stripMesh = new THREE.Mesh(stripGeo, stripMat);
    stripMesh.matrixAutoUpdate = false;
    stripMesh.updateMatrix();
    group.add(stripMesh);
    disposables.push(stripGeo, stripMat);
  }

  if (pierMatrices.length > 0) {
    const pierGeo = new THREE.BoxGeometry(2.6, 1.0, 2.1);
    const pierMat = new THREE.MeshStandardMaterial({
      color: 0x0e121d,
      roughness: 0.88,
      metalness: 0.08,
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
      color: 0x161b2a,
      roughness: 0.65,
      metalness: 0.45,
      emissive: new THREE.Color(0x0c344a),
      emissiveIntensity: 0.7,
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

export function buildCityMeshes(
  data: CityData,
  mode: 'grey' | 'neon' = 'neon',
): CityMeshHandle {
  const group = new THREE.Group();
  group.name = 'cityMeshes';

  const disposables: Array<{ dispose: () => void }> = [];

  // ----- 1. Shared Building ShaderMaterial -----
  const buildingMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uMode: { value: mode === 'neon' ? 1.0 : 0.0 },
      uFogColor: { value: new THREE.Color(mode === 'neon' ? 0x150b32 : 0x232a36) },
      uFogDensity: { value: mode === 'neon' ? 0.00125 : 0.00055 },
      uCameraPos: { value: new THREE.Vector3() },
    },
    vertexShader: BUILDING_VERTEX_SHADER,
    fragmentShader: BUILDING_FRAGMENT_SHADER,
    side: THREE.FrontSide,
  });
  disposables.push(buildingMat);

  // ----- 2. Spatial Chunking (~200 m grid) -----
  const chunkMap = new Map<string, ChunkBuffers>();
  for (const b of data.buildings) {
    const cx = (b.bbox[0] + b.bbox[2]) * 0.5;
    const cz = (b.bbox[1] + b.bbox[3]) * 0.5;
    const key = `${Math.floor(cx / CHUNK_SIZE)},${Math.floor(cz / CHUNK_SIZE)}`;
    let buf = chunkMap.get(key);
    if (!buf) {
      buf = makeChunkBuffers();
      chunkMap.set(key, buf);
    }
    emitBuildingIntoBuffer(buf, b);
  }

  const buildingGroup = new THREE.Group();
  buildingGroup.name = 'buildingChunks';
  let chunkCount = 0;

  for (const [key, buf] of chunkMap.entries()) {
    if (buf.pos.length === 0) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(buf.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(buf.norm, 3));
    geo.setAttribute('aFacadeUv', new THREE.Float32BufferAttribute(buf.uv, 2));
    geo.setAttribute('aSeed', new THREE.Float32BufferAttribute(buf.seed, 1));
    geo.setAttribute('aHeight', new THREE.Float32BufferAttribute(buf.height, 1));
    geo.setAttribute('aKind', new THREE.Float32BufferAttribute(buf.kind, 1));
    geo.setAttribute('aEdge', new THREE.Float32BufferAttribute(buf.edge, 1));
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

  // ----- 3. Parks (dark nocturnal emerald-slate silhouettes + instanced trees) -----
  const parkMat = new THREE.MeshStandardMaterial({
    color: mode === 'neon' ? 0x061318 : 0x3b4942,
    roughness: mode === 'neon' ? 0.42 : 0.92,
    metalness: mode === 'neon' ? 0.16 : 0.0,
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
  });
  disposables.push(parkMat);

  if (data.parks.length > 0) {
    const parkGeo = triangulateFlatPolygons(data.parks, -0.04);
    if (parkGeo.attributes.position.count > 0) {
      const parkMesh = new THREE.Mesh(parkGeo, parkMat);
      parkMesh.name = 'parks';
      parkMesh.matrixAutoUpdate = false;
      parkMesh.updateMatrix();
      group.add(parkMesh);
    }
    disposables.push(parkGeo);
  }

  // Scatter dark low-poly rain trees & palms inside parks (avoiding route & roads)
  const rainMatrices: THREE.Matrix4[] = [];
  const palmMatrices: THREE.Matrix4[] = [];
  const dummy = new THREE.Object3D();

  let rngState = 133791;
  const rand = () => {
    rngState = (rngState * 1664525 + 1013904223) >>> 0;
    return rngState / 4294967296;
  };

  for (const poly of data.parks) {
    const ring = poly.outer;
    if (ring.length < 6) continue;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i + 1 < ring.length; i += 2) {
      const x = ring[i];
      const z = ring[i + 1];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const area = Math.abs(ringSignedArea(ring));
    const target = Math.min(48, Math.max(4, Math.floor(area / 420)));
    let placed = 0;
    for (let attempt = 0; attempt < target * 4 && placed < target; attempt++) {
      const px = minX + rand() * (maxX - minX);
      const pz = minZ + rand() * (maxZ - minZ);
      if (!pointInRing(px, pz, ring)) continue;
      if (poly.holes?.some((h) => pointInRing(px, pz, h))) continue;
      if (minDistToRoute(px, pz, data.route) < 13.0) continue;
      if (minDistToDrivableRoads(px, pz, data.roads) < 6.5) continue;

      const s = 0.72 + rand() * 0.68;
      dummy.position.set(px, -0.05, pz);
      dummy.rotation.set(0, rand() * Math.PI * 2, 0);
      dummy.scale.set(s, s * (0.85 + rand() * 0.35), s);
      dummy.updateMatrix();
      if (rand() < 0.62 && rainMatrices.length < 360) {
        rainMatrices.push(dummy.matrix.clone());
      } else if (palmMatrices.length < 220) {
        palmMatrices.push(dummy.matrix.clone());
      }
      placed++;
    }
  }

  const foliageMat = new THREE.MeshStandardMaterial({
    color: mode === 'neon' ? 0x051418 : 0x2c3b33,
    roughness: 0.72,
    metalness: 0.08,
    emissive: new THREE.Color(0x021218),
    emissiveIntensity: mode === 'neon' ? 0.5 : 0.0,
  });
  disposables.push(foliageMat);

  if (rainMatrices.length > 0) {
    const rainGeo = createLowPolyTreeGeometry('raintree');
    const rainMesh = new THREE.InstancedMesh(rainGeo, foliageMat, rainMatrices.length);
    rainMesh.name = 'parkRainTrees';
    for (let i = 0; i < rainMatrices.length; i++) rainMesh.setMatrixAt(i, rainMatrices[i]);
    rainMesh.instanceMatrix.needsUpdate = true;
    rainMesh.computeBoundingSphere();
    group.add(rainMesh);
    disposables.push(rainGeo);
  }

  if (palmMatrices.length > 0) {
    const palmGeo = createLowPolyTreeGeometry('palm');
    const palmMesh = new THREE.InstancedMesh(palmGeo, foliageMat, palmMatrices.length);
    palmMesh.name = 'parkPalms';
    for (let i = 0; i < palmMatrices.length; i++) palmMesh.setMatrixAt(i, palmMatrices[i]);
    palmMesh.instanceMatrix.needsUpdate = true;
    palmMesh.computeBoundingSphere();
    group.add(palmMesh);
    disposables.push(palmGeo);
  }

  // ----- 4. Sidewalk Curbs & Bridge Deck Thickness -----
  const curbGeo = buildRouteCurbsAndDecks(data.route);
  const curbMat = new THREE.MeshStandardMaterial({
    color: mode === 'neon' ? 0x0c101b : 0x5d6675,
    roughness: mode === 'neon' ? 0.58 : 0.9,
    metalness: 0.14,
  });
  const curbMesh = new THREE.Mesh(curbGeo, curbMat);
  curbMesh.name = 'routeCurbsAndDecks';
  curbMesh.matrixAutoUpdate = false;
  curbMesh.updateMatrix();
  group.add(curbMesh);
  disposables.push(curbGeo, curbMat);

  // ----- 5. Phase 1 Grey Road Fallback Mesh (hidden in neon mode!) -----
  const greyRoadGeo = buildGreyRoadRibbons(data);
  const greyRoadMat = new THREE.MeshStandardMaterial({
    color: 0x3b414d,
    roughness: 0.95,
    metalness: 0.0,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const greyRoadMesh = new THREE.Mesh(greyRoadGeo, greyRoadMat);
  greyRoadMesh.name = 'greyRoadFallback';
  greyRoadMesh.visible = mode === 'grey';
  greyRoadMesh.matrixAutoUpdate = false;
  greyRoadMesh.updateMatrix();
  group.add(greyRoadMesh);
  disposables.push(greyRoadGeo, greyRoadMat);

  // ----- 6. Elevated ECP / Sheares Viaduct Scenery -----
  const viaduct = buildElevatedViaducts(data);
  group.add(viaduct.group);
  for (const d of viaduct.disposables) disposables.push(d);

  const setMode = (next: 'grey' | 'neon') => {
    const isNeon = next === 'neon';
    buildingMat.uniforms.uMode.value = isNeon ? 1.0 : 0.0;
    buildingMat.uniforms.uFogColor.value.setHex(isNeon ? 0x150b32 : 0x232a36);
    buildingMat.uniforms.uFogDensity.value = isNeon ? 0.00125 : 0.00055;
    parkMat.color.setHex(isNeon ? 0x061318 : 0x3b4942);
    parkMat.roughness = isNeon ? 0.42 : 0.92;
    parkMat.metalness = isNeon ? 0.16 : 0.0;
    foliageMat.color.setHex(isNeon ? 0x051418 : 0x2c3b33);
    foliageMat.emissiveIntensity = isNeon ? 0.5 : 0.0;
    curbMat.color.setHex(isNeon ? 0x0c101b : 0x5d6675);
    curbMat.roughness = isNeon ? 0.58 : 0.9;
    greyRoadMesh.visible = !isNeon;
  };

  const update = (time: number, cameraPos: THREE.Vector3) => {
    buildingMat.uniforms.uTime.value = time;
    buildingMat.uniforms.uCameraPos.value.copy(cameraPos);
  };

  const dispose = () => {
    for (const d of disposables) d.dispose();
  };

  return {
    group,
    chunkCount,
    setMode,
    update,
    dispose,
  };
}
