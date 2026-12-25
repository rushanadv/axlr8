import * as THREE from 'three';

/**
 * One sun, one sky, one haze: every material in the game (custom shaders and patched three.js
 * built-ins alike) samples the functions below, so nothing can drift out of the same daylight.
 */

const SUN_AZIMUTH = THREE.MathUtils.degToRad(115); // compass bearing: low morning sun over the bay
const SUN_ELEVATION = THREE.MathUtils.degToRad(27);

export const SUN_DIR = new THREE.Vector3(
  Math.sin(SUN_AZIMUTH) * Math.cos(SUN_ELEVATION),
  Math.sin(SUN_ELEVATION),
  -Math.cos(SUN_AZIMUTH) * Math.cos(SUN_ELEVATION),
).normalize();
export const SUN_COLOR = new THREE.Color(1.0, 0.8, 0.56);
export const SUN_INTENSITY = 4.6;

/** Tiling RGBA noise (R white, G/B/A progressively softer). Mipmapped, so detail never shimmers. */
function createNoiseTexture(size = 256): THREE.DataTexture {
  let s = 90211;
  const rand = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const layer = (cells: number, octaves: number): Float32Array => {
    const out = new Float32Array(size * size);
    let amp = 1;
    let total = 0;
    for (let o = 0; o < octaves; o++) {
      const c = Math.min(size, cells << o);
      const grid = Float32Array.from({ length: c * c }, rand);
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          const fx = (x / size) * c;
          const fy = (y / size) * c;
          const x0 = Math.floor(fx);
          const y0 = Math.floor(fy);
          let u = fx - x0;
          let v = fy - y0;
          u = u * u * (3 - 2 * u);
          v = v * v * (3 - 2 * v);
          const x1 = (x0 + 1) % c;
          const y1 = (y0 + 1) % c;
          const a = grid[y0 * c + x0] * (1 - u) + grid[y0 * c + x1] * u;
          const b = grid[y1 * c + x0] * (1 - u) + grid[y1 * c + x1] * u;
          out[y * size + x] += (a * (1 - v) + b * v) * amp;
        }
      }
      total += amp;
      amp *= 0.55;
    }
    for (let i = 0; i < out.length; i++) out[i] /= total;
    return out;
  };
  const layers = [layer(size, 1), layer(64, 2), layer(16, 4), layer(5, 5)];
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    for (let k = 0; k < 4; k++) data[i * 4 + k] = Math.round(layers[k][i] * 255);
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/** Uniform objects shared by reference between every material. */
export const sunUniforms = {
  uSunDir: { value: SUN_DIR },
  uSunColor: { value: new THREE.Vector3(SUN_COLOR.r, SUN_COLOR.g, SUN_COLOR.b).multiplyScalar(SUN_INTENSITY) },
  uNoise: { value: createNoiseTexture() as THREE.Texture },
  uCityShadow: { value: null as THREE.Texture | null },
  uCityTreeShadow: { value: null as THREE.Texture | null },
  uCityShadowMat: { value: new THREE.Matrix4() },
  uNearShadow: { value: null as THREE.Texture | null },
  uNearShadowMat: { value: new THREE.Matrix4() },
  /** Where the lap runs under cover, in metres: tunnel from and to, rock shed from and to. */
  uCover: { value: new THREE.Vector4(-9, -9, -9, -9) },
  /** Where the clouds have drifted to (x, z) and how much sun their shadows take away. */
  uClouds: { value: new THREE.Vector3(0, 0, 0.5) },
  /** How thick the haze is, how much thicker it lies in valleys, and the height its top fades out at. */
  uHaze: { value: new THREE.Vector3(0.00025, 0, 1) },
  /** Share of the sky's light where the car is. */
  uShelter: { value: 1 },
};

/** Sky radiance, haze, sun shadows and a compact PBR sun+sky lighting model. */
export const DAYLIGHT_GLSL = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform sampler2D uNoise;
  uniform sampler2DShadow uCityShadow;
  uniform sampler2DShadow uCityTreeShadow;
  uniform mat4 uCityShadowMat;
  uniform sampler2DShadow uNearShadow;
  uniform mat4 uNearShadowMat;
  uniform vec3 uClouds;
  uniform vec3 uHaze;

  vec3 skyRadiance(vec3 d) {
    float h = max(d.y, 0.0);
    float mu = max(dot(d, uSunDir), 0.0);
    vec3 zenith = vec3(0.085, 0.21, 0.50);
    vec3 mid = vec3(0.25, 0.44, 0.72);
    vec3 horizon = vec3(0.66, 0.74, 0.80);
    vec3 sky = mix(horizon, mid, 1.0 - exp(-h * 5.5));
    sky = mix(sky, zenith, 1.0 - exp(-h * 1.7));
    float low = exp(-h * 4.2);
    sky += vec3(1.0, 0.56, 0.24) * (0.16 * pow(mu, 2.0) + 0.45 * pow(mu, 9.0)) * low;
    sky += vec3(1.0, 0.80, 0.52) * (0.22 * pow(mu, 28.0) + 0.9 * pow(mu, 320.0));
    return sky;
  }

  vec4 cloudLayer(vec3 d) {
    if (d.y < 0.015) return vec4(0.0);
    vec2 p = d.xz / (d.y + 0.16);
    vec2 warp = texture2D(uNoise, p * 0.05).ba - 0.5;
    float n = texture2D(uNoise, p * 0.055 + warp * 0.07 + 0.31).a * 0.62
            + texture2D(uNoise, p * 0.17 + warp * 0.10).b * 0.27
            + texture2D(uNoise, p * 0.62).b * 0.11;
    vec2 toSun = uSunDir.xz * 0.028;
    float nSun = texture2D(uNoise, p * 0.055 + warp * 0.07 + 0.31 + toSun).a * 0.62
               + texture2D(uNoise, p * 0.17 + warp * 0.10 + toSun * 2.0).b * 0.27 + 0.055;
    float cover = smoothstep(0.50, 0.68, n);
    float wisps = smoothstep(0.42, 0.80, texture2D(uNoise, p * vec2(0.035, 0.11) + 0.7).b) * 0.25;
    float lit = clamp(0.62 + (n - nSun) * 5.0, 0.0, 1.0);
    float mu = max(dot(d, uSunDir), 0.0);
    vec3 shade = vec3(0.46, 0.50, 0.60);
    vec3 sunny = vec3(1.18, 1.02, 0.84);
    vec3 col = mix(shade, sunny, lit) + vec3(1.0, 0.72, 0.42) * pow(mu, 12.0) * (1.0 - cover * 0.5) * 0.8;
    float a = max(cover * 0.94, wisps) * smoothstep(0.015, 0.16, d.y);
    return vec4(col, a);
  }

  vec3 skyWithClouds(vec3 d) {
    vec3 sky = skyRadiance(d);
    vec4 c = cloudLayer(d);
    return mix(sky, c.rgb, c.a);
  }

  // Distance haze takes the colour of the sky behind it, so skylines recede instead of greying out.
  vec3 aerial(vec3 col, vec3 worldPos) {
    vec3 ray = worldPos - cameraPosition;
    float dist = length(ray);
    vec3 d = ray / max(dist, 0.001);
    float thick = uHaze.x + uHaze.y * (1.0 - smoothstep(uHaze.z - 90.0, uHaze.z, worldPos.y));
    float f = 1.0 - exp(-max(dist - 30.0, 0.0) * thick);
    vec3 haze = skyRadiance(normalize(vec3(d.x, abs(d.y) * 0.35 + 0.035, d.z)));
    return mix(col, min(haze, vec3(1.05)), f * 0.92);
  }

  float tapShadow(sampler2DShadow map, vec3 c, vec2 r) {
    float s = texture(map, c) * 2.0;
    s += texture(map, c + vec3(r.x, r.y * 0.4, 0.0));
    s += texture(map, c + vec3(-r.x, -r.y * 0.4, 0.0));
    s += texture(map, c + vec3(-r.x * 0.4, r.y, 0.0));
    s += texture(map, c + vec3(r.x * 0.4, -r.y, 0.0));
    return s / 6.0;
  }

  // Shadows of clouds passing over, a few hundred metres across
  float cloudShade(vec3 wp) {
    vec2 p = wp.xz - uSunDir.xz / uSunDir.y * wp.y;
    float c = texture2D(uNoise, p * 0.00036 + uClouds.xy).a * 0.75 + texture2D(uNoise, p * 0.0011 + uClouds.xy * 2.0).b * 0.25;
    return 1.0 - uClouds.z * smoothstep(0.50, 0.60, c);
  }

  float sunVisibility(vec3 wp, vec3 n) {
    vec3 c = (uCityShadowMat * vec4(wp + n * 0.75 + uSunDir * 0.35, 1.0)).xyz;
    vec3 k = (uNearShadowMat * vec4(wp + n * 0.035 + uSunDir * 0.02, 1.0)).xyz;
    vec2 edge = abs(k.xy - 0.5) * 2.0;
    float nearW = 1.0 - smoothstep(0.80, 0.97, max(edge.x, edge.y));
    if (k.z <= 0.0 || k.z >= 1.0) nearW = 0.0;
    float far = 1.0;
    if (all(greaterThan(c.xy, vec2(0.001))) && all(lessThan(c.xy, vec2(0.999)))) {
      vec2 r = vec2(1.0 / 4096.0, 1.0 / 2048.0);
      far = nearW > 0.5 ? tapShadow(uCityShadow, c, r) : tapShadow(uCityTreeShadow, c, r);
    }
    if (nearW > 0.001) {
      far = min(far, mix(1.0, tapShadow(uNearShadow, k, vec2(0.8 / 2048.0)), nearW));
    }
    return far * cloudShade(wp);
  }

  vec3 skyIrradiance(vec3 n) {
    vec3 up = vec3(0.45, 0.54, 0.68);
    vec3 side = vec3(0.40, 0.44, 0.50);
    vec3 ground = vec3(0.30, 0.25, 0.20);
    vec3 a = n.y > 0.0 ? mix(side, up, n.y) : mix(side, ground, -n.y);
    // Warm bounce from the sunlit side of the city
    return a + vec3(0.13, 0.085, 0.045) * max(dot(n, normalize(vec3(uSunDir.x, -0.15, uSunDir.z))), 0.0);
  }

  // GGX sun highlight + Lambert diffuse + hemispherical sky light.
  vec3 daylight(vec3 albedo, vec3 n, vec3 v, float rough, float f0, float vis, float ao) {
    float ndl = max(dot(n, uSunDir), 0.0);
    vec3 h = normalize(uSunDir + v);
    float ndh = max(dot(n, h), 0.0);
    float ndv = max(dot(n, v), 0.02);
    float a = max(rough * rough, 0.004);
    float dd = ndh * ndh * (a * a - 1.0) + 1.0;
    float D = a * a / (3.14159 * dd * dd);
    float vf = 0.25 / max(mix(ndl, 1.0, a * 0.5) * mix(ndv, 1.0, a * 0.5), 0.05);
    float F = f0 + (1.0 - f0) * pow(1.0 - max(dot(v, h), 0.0), 5.0);
    vec3 direct = uSunColor * ndl * vis * (albedo * 0.3183 + min(D * vf * F, 24.0));
    return direct + albedo * skyIrradiance(n) * ao;
  }

  // One row of reflected buildings: x = how much of it covers this direction, y = its brightness
  vec2 blockRow(float az, float up, float count, float low, float tall, float seed) {
    float u = az * count + seed * 17.0;
    float id = floor(u);
    float h1 = fract(sin(id * 91.7 + seed * 13.1) * 4375.5);
    float h2 = fract(sin(id * 47.3 + seed * 29.7) * 2731.3);
    float edge = min(fract(u), 1.0 - fract(u));
    float top = low + tall * h1 * h1;
    float body = smoothstep(top + 0.008, top - 0.008, up) * smoothstep(0.02 + 0.10 * h2, 0.05 + 0.10 * h2, edge);
    float floors = 0.88 + 0.12 * smoothstep(0.3, 0.6, abs(fract(up * 90.0) - 0.5) * 2.0);
    return vec2(body, (0.65 + 0.7 * h2) * floors);
  }

  // What a mirror facade sees: sky and clouds above rows of square-topped buildings.
  vec3 cityReflection(vec3 r, float seed) {
    float az = atan(r.x, r.z);
    vec3 sky = skyWithClouds(normalize(vec3(r.x, abs(r.y) + 0.02, r.z)));
    float toSun = max(dot(normalize(vec3(r.x, 0.0, r.z) + 1e-4), -normalize(vec3(uSunDir.x, 0.0, uSunDir.z))), 0.0);
    vec3 blocks = mix(vec3(0.17, 0.20, 0.24), vec3(0.55, 0.46, 0.36), toSun);
    vec2 back = blockRow(az, r.y, 7.0, 0.05, 0.26, seed);
    vec2 front = blockRow(az, r.y, 4.0, 0.02, 0.13, seed + 0.37);
    vec3 c = mix(sky, mix(blocks, sky, 0.35) * back.y, back.x);
    c = mix(c, blocks * front.y * 0.85, front.x);
    return mix(vec3(0.13, 0.14, 0.12), c, smoothstep(-0.02, 0.03, r.y));
  }
`;

/** Light under the tunnel and the rock shed, for materials that know how far along the lap they are. */
export const COVER_GLSL = /* glsl */ `
  uniform vec4 uCover;
  // Metres in from the nearer mouth of the tunnel (x) and of the shed (y); negative outside
  vec2 underCover(float s) {
    return min(vec2(s - uCover.x, s - uCover.z), vec2(uCover.y - s, uCover.w - s));
  }
  // Share of the sky's light that still gets in
  float coverLight(float s) {
    vec2 d = underCover(s);
    return mix(1.0, 0.05, smoothstep(-3.0, 16.0, d.x)) * mix(1.0, 0.42, smoothstep(-2.0, 4.0, d.y));
  }
  // Lamps along both sides of the tunnel roof
  vec3 tunnelLamps(float s, float aside, float below) {
    float d = underCover(s).x;
    if (d < 0.0) return vec3(0.0);
    float along = (fract((s - uCover.x) / 9.0) - 0.5) * 9.0;
    float r2 = along * along + aside * aside + below * below;
    return vec3(1.0, 0.72, 0.40) * 26.0 / (6.0 + r2);
  }
`;

/** Gives a three.js built-in material our sun shadows and haze. Safe to call once per material. */
export function patchDaylight(
  mat: THREE.Material,
  extra?: (shader: THREE.WebGLProgramParametersWithUniforms) => void,
): void {
  if (mat.userData.daylight) return;
  mat.userData.daylight = true;
  const lit = (mat as THREE.MeshStandardMaterial).isMeshStandardMaterial === true;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, sunUniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vDayPos;\nvarying vec3 vObjPos;')
      .replace(
        '#include <fog_vertex>',
        `vObjPos = position;
        vDayPos = (vec4(mvPosition.xyz, 0.0) * viewMatrix).xyz + cameraPosition;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vDayPos;\nvarying vec3 vObjPos;\n${DAYLIGHT_GLSL}`)
      .replace('#include <opaque_fragment>', 'outgoingLight = aerial(outgoingLight, vDayPos);\n#include <opaque_fragment>');
    if (lit) {
      // The scene has exactly one directional light, the sun, so its colour can carry the shadow term.
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <lights_fragment_begin>',
        THREE.ShaderChunk.lights_fragment_begin.replace(
          'getDirectionalLightInfo( directionalLight, directLight );',
          `getDirectionalLightInfo( directionalLight, directLight );
          directLight.color *= sunVisibility(vDayPos, inverseTransformDirection(geometryNormal, viewMatrix));`,
        ),
      );
    }
    extra?.(shader);
  };
  mat.customProgramCacheKey = () => `daylight-${extra ? mat.uuid : 'std'}`;
}

/** Layers used by the shadow cameras: solid casters, leaf cards (alpha tested) and moving casters. */
export const LAYER_CITY_CASTER = 1;
export const LAYER_NEAR_CASTER = 2;
export const LAYER_LEAF_CASTER = 3;

export function castsShadow(obj: THREE.Object3D, ...layers: number[]): void {
  obj.traverse((o) => {
    for (const l of layers) o.layers.enable(l);
  });
}

function makeDepthTarget(w: number, h: number): THREE.WebGLRenderTarget {
  const depth = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
  depth.compareFunction = THREE.LessEqualCompare;
  depth.magFilter = THREE.LinearFilter;
  depth.minFilter = THREE.LinearFilter;
  return new THREE.WebGLRenderTarget(w, h, { depthTexture: depth, depthBuffer: true, generateMipmaps: false });
}

const BIAS = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);

/**
 * Sun shadows in two parts: the whole city is baked once at load, and a small sharp map
 * follows the car for everything close to the camera.
 */
export class SunShadows {
  private readonly cityRT = makeDepthTarget(4096, 2048);
  private readonly cityTreeRT = makeDepthTarget(4096, 2048);
  private readonly nearRT = makeDepthTarget(2048, 2048);
  private readonly cityCam = new THREE.OrthographicCamera(-1420, 1420, 830, -660, 100, 5200);
  private readonly nearCam = new THREE.OrthographicCamera(-46, 46, 46, -46, 10, 420);
  private readonly solid = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, colorWrite: false });
  private readonly leaf: THREE.MeshBasicMaterial;
  private readonly tmp = new THREE.Vector3();

  constructor(private readonly renderer: THREE.WebGLRenderer, leafMap: THREE.Texture) {
    this.leaf = new THREE.MeshBasicMaterial({
      side: THREE.DoubleSide,
      colorWrite: false,
      map: leafMap,
      alphaTest: 0.4,
    });
    sunUniforms.uCityShadow.value = this.cityRT.depthTexture;
    sunUniforms.uCityTreeShadow.value = this.cityTreeRT.depthTexture;
    sunUniforms.uNearShadow.value = this.nearRT.depthTexture;
  }

  /** Bake static shadows for the whole map (call once, after the world is built). */
  bakeCity(scene: THREE.Scene, area?: { center: THREE.Vector3; across: number; up: number }): void {
    const cam = this.cityCam;
    const center = area?.center ?? new THREE.Vector3();
    if (area) {
      [cam.left, cam.right, cam.top, cam.bottom] = [-area.across, area.across, area.up, -area.up];
    }
    cam.position.copy(center).addScaledVector(SUN_DIR, 2600);
    cam.lookAt(center);
    this.sync(cam, sunUniforms.uCityShadowMat.value);
    this.draw(scene, cam, this.cityRT, [[LAYER_CITY_CASTER, this.solid]]);
    this.draw(scene, cam, this.cityTreeRT, [
      [LAYER_CITY_CASTER, this.solid],
      [LAYER_LEAF_CASTER, this.leaf],
    ]);
  }

  /** Re-render the sharp map around the car, biased toward where the camera is looking. */
  updateNear(scene: THREE.Scene, x: number, y: number, z: number, camera: THREE.Camera): void {
    const cam = this.nearCam;
    this.tmp.set(0, 0, -1).transformDirection(camera.matrixWorld);
    this.tmp.y = 0;
    if (this.tmp.lengthSq() > 1e-4) this.tmp.normalize().multiplyScalar(26);
    this.tmp.x += x;
    this.tmp.y = y;
    this.tmp.z += z;
    cam.position.copy(this.tmp).addScaledVector(SUN_DIR, 200);
    cam.lookAt(this.tmp);
    cam.updateMatrixWorld(true);
    // Snap to whole texels so shadow edges don't crawl while driving.
    const texel = 92 / 2048;
    const e = cam.matrixWorld.elements;
    const px = cam.position.x * e[0] + cam.position.y * e[1] + cam.position.z * e[2];
    const py = cam.position.x * e[4] + cam.position.y * e[5] + cam.position.z * e[6];
    const dx = Math.round(px / texel) * texel - px;
    const dy = Math.round(py / texel) * texel - py;
    cam.position.x += e[0] * dx + e[4] * dy;
    cam.position.y += e[1] * dx + e[5] * dy;
    cam.position.z += e[2] * dx + e[6] * dy;
    this.sync(cam, sunUniforms.uNearShadowMat.value);
    this.draw(scene, cam, this.nearRT, [
      [LAYER_NEAR_CASTER, this.solid],
      [LAYER_LEAF_CASTER, this.leaf],
    ]);
  }

  private sync(cam: THREE.OrthographicCamera, out: THREE.Matrix4): void {
    cam.updateMatrixWorld(true);
    cam.updateProjectionMatrix();
    out.copy(BIAS).multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse);
  }

  private draw(
    scene: THREE.Scene,
    cam: THREE.Camera,
    target: THREE.WebGLRenderTarget,
    passes: Array<[number, THREE.Material]>,
  ): void {
    const r = this.renderer;
    const prevTarget = r.getRenderTarget();
    const prevAuto = r.autoClear;
    const prevBg = scene.background;
    const prevOverride = scene.overrideMaterial;
    scene.background = null;
    r.autoClear = false;
    r.setRenderTarget(target);
    r.clear(true, true, false);
    for (const [layer, mat] of passes) {
      cam.layers.set(layer);
      scene.overrideMaterial = mat;
      r.render(scene, cam);
    }
    scene.overrideMaterial = prevOverride;
    scene.background = prevBg;
    r.autoClear = prevAuto;
    r.setRenderTarget(prevTarget);
  }

  dispose(): void {
    this.cityRT.dispose();
    this.cityTreeRT.dispose();
    this.nearRT.dispose();
    this.solid.dispose();
    this.leaf.dispose();
  }
}
