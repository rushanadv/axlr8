import * as THREE from 'three';

export interface SkyAndEnvHandle {
  skyMesh: THREE.Mesh;
  setMode: (mode: 'grey' | 'neon') => void;
  update: (time: number) => void;
  envDispose: () => void;
  dispose: () => void;
}

const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldDir;

  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uMode; // 0.0 = grey clay studio, 1.0 = neon tropical storm night

  varying vec3 vWorldDir;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
    for (int i = 0; i < 4; i++) {
      v += a * noise(p);
      p = rot * p * 2.04 + vec2(11.3, 7.1);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    float elev = clamp(dir.y, -0.2, 1.0);
    float h = max(elev, 0.0);

    // ----- Photoreal stormy Singapore night sky -----
    vec3 zenith = vec3(0.003, 0.005, 0.015);
    vec3 upperSky = vec3(0.008, 0.014, 0.032);
    vec3 horizonViolet = vec3(0.098, 0.036, 0.190);   // restrained humid haze
    vec3 horizonCyan = vec3(0.026, 0.090, 0.190);     // Marina Bay glow
    vec3 horizonWarm = vec3(0.165, 0.070, 0.090);     // sodium port / CBD city-dome haze

    float westBias = smoothstep(-0.1, -0.92, dir.x);
    float eastBias = smoothstep(-0.1, 0.9, dir.x);
    vec3 horizonCol = mix(horizonViolet, horizonCyan, eastBias * 0.58);
    horizonCol = mix(horizonCol, horizonWarm, westBias * 0.42);

    float hazeBand = pow(max(0.0, 1.0 - h), 4.0);
    vec3 neonSky = mix(zenith, upperSky, smoothstep(0.92, 0.10, h));
    neonSky = mix(neonSky, horizonCol, hazeBand);

    if (elev < 0.0) {
      neonSky = mix(horizonCol, vec3(0.0033, 0.0018, 0.012), smoothstep(0.0, -0.22, elev));
    }

    // Billowing multi-octave tropical cumulonimbus rain clouds with city light pollution underlighting
    if (elev > -0.02) {
      vec2 cloudUv = dir.xz / (h + 0.16);
      float drift = uTime * 0.012;
      float c1 = fbm(cloudUv * 0.58 + vec2(drift, drift * 0.30));
      float c2 = fbm(cloudUv * 1.65 - vec2(drift * 0.6, -drift * 0.45) + c1 * 0.65);
      float c3 = fbm(cloudUv * 3.4 + vec2(-drift * 0.35, drift * 0.5) + c2 * 0.35);
      float clouds = smoothstep(0.28, 0.80, c1 * 0.52 + c2 * 0.34 + c3 * 0.14);
      float cloudFade = smoothstep(-0.02, 0.14, elev) * smoothstep(0.99, 0.30, h);

      vec3 cloudDark = vec3(0.004, 0.005, 0.014);
      vec3 underglow = mix(
        vec3(0.215, 0.070, 0.235),
        vec3(0.050, 0.150, 0.250),
        smoothstep(-0.55, 0.55, dir.x + dir.z * 0.25)
      );
      underglow = mix(underglow, vec3(0.135, 0.075, 0.040), westBias * 0.35 * c3);
      float glowMask = pow(max(0.0, 1.0 - h), 2.1) * smoothstep(0.32, 0.86, c2);

      // Subtle distant tropical sheet lightning illuminating cloud pockets periodically
      float lPhase = fract(uTime * 0.09);
      float lBurst = smoothstep(0.92, 0.945, lPhase) * (1.0 - smoothstep(0.945, 0.985, lPhase));
      float lPocket = smoothstep(0.58, 0.92, c1) * smoothstep(0.55, 0.85, sin(dir.x * 2.2 - 0.8));
      vec3 lightning = vec3(0.32, 0.46, 0.82) * lBurst * lPocket * 0.55;

      vec3 cloudColor = mix(cloudDark, underglow + lightning, glowMask * 0.95);
      neonSky = mix(neonSky, cloudColor, clouds * cloudFade * 0.90);
    }

    // Soft atmospheric horizon light dome hugging skyline silhouettes
    float hd = abs(elev - 0.014) * 16.0;
    float horizonRibbon = exp(-(hd * hd));
    vec3 ribbonTint = mix(vec3(0.105, 0.052, 0.125), vec3(0.032, 0.095, 0.165), eastBias * 0.55);
    neonSky += ribbonTint * horizonRibbon * 0.42;

    // Subtle filmic grain to prevent dark gradient banding
    float grain = (hash21(gl_FragCoord.xy + fract(uTime) * 17.0) - 0.5) * 0.004;
    neonSky = max(neonSky + grain, vec3(0.0));

    // ----- Grey clay architectural studio sky -----
    vec3 greyZenith = vec3(0.045, 0.055, 0.080);
    vec3 greyHorizon = vec3(0.135, 0.160, 0.205);
    vec3 greySky = mix(greyZenith, greyHorizon, pow(1.0 - max(elev, 0.0), 2.2));
    if (elev < 0.0) {
      greySky = mix(greyHorizon, vec3(0.06, 0.07, 0.095), smoothstep(0.0, -0.25, elev));
    }

    vec3 col = mix(greySky, neonSky, uMode);
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function createNeonEnvMap(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x04050b);

  const disposables: Array<{ dispose: () => void }> = [];

  const addPanel = (
    w: number,
    h: number,
    pos: [number, number, number],
    lookAt: [number, number, number],
    hex: number,
    intensity: number,
  ) => {
    const geo = new THREE.PlaneGeometry(w, h);
    const col = new THREE.Color(hex).multiplyScalar(intensity);
    const mat = new THREE.MeshBasicMaterial({
      color: col,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.lookAt(lookAt[0], lookAt[1], lookAt[2]);
    envScene.add(mesh);
    disposables.push(geo, mat);
  };

  // Enclosing dark studio shell so lower reflections stay deep obsidian-indigo
  const shellGeo = new THREE.BoxGeometry(24, 14, 24);
  const shellMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0x04050d),
    side: THREE.BackSide,
    toneMapped: false,
  });
  envScene.add(new THREE.Mesh(shellGeo, shellMat));
  disposables.push(shellGeo, shellMat);

  // Subtle indigo floor bounce so metal undersides aren't clipped to dead black
  addPanel(20, 20, [0, -6.5, 0], [0, 0, 0], 0x0b1024, 0.55);

  // Overhead sweeping wet-night studio light tubes for glossy obsidian car clearcoat
  addPanel(16, 1.1, [-4.2, 6.4, 0], [0, 0, 0], 0xdff4ff, 4.2);
  addPanel(16, 1.1, [4.2, 6.4, 0], [0, 0, 0], 0x9fe4ff, 3.6);
  addPanel(14, 1.8, [0, 6.6, -5.5], [0, 0, 0], 0xff5fd8, 2.6);
  addPanel(12, 0.85, [0, 6.3, 6.0], [0, 0, 0], 0x19e3ff, 3.0);

  // Lateral skyline reflection bands (amber highlights pop cleanly off curved fenders)
  addPanel(18, 1.0, [-10.5, 1.8, 0], [0, 1.5, 0], 0xffb020, 2.1);
  addPanel(18, 1.2, [10.5, 2.0, 0], [0, 1.5, 0], 0x19e3ff, 2.6);
  addPanel(16, 1.1, [0, 1.4, -10.5], [0, 1.2, 0], 0xff2bd6, 2.4);
  addPanel(16, 0.8, [0, 1.0, 10.5], [0, 1.0, 0], 0x5a30ff, 2.2);

  // Crisp cool-white zenith rim bars for glass curtain walls & chrome exhausts
  addPanel(8, 0.55, [-3.0, 4.8, -8.5], [0, 0, 0], 0xdff6ff, 3.2);
  addPanel(8, 0.55, [3.0, 4.8, 8.5], [0, 0, 0], 0xdff6ff, 2.8);

  const envRT = pmrem.fromScene(envScene, 0.035);

  for (const d of disposables) d.dispose();
  pmrem.dispose();
  return envRT;
}

export function buildSkyAndEnv(
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
): SkyAndEnvHandle {
  const skyGeo = new THREE.SphereGeometry(2800, 48, 28);
  const skyMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uMode: { value: 1.0 },
    },
    vertexShader: SKY_VERTEX_SHADER,
    fragmentShader: SKY_FRAGMENT_SHADER,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });

  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.name = 'skyDome';
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = -20;
  skyMesh.matrixAutoUpdate = false;
  skyMesh.updateMatrix();
  scene.add(skyMesh);

  const envRT = createNeonEnvMap(renderer);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 1.2;

  const neonFogColor = new THREE.Color(0x150b32);
  const greyFogColor = new THREE.Color(0x232a36);
  const fog = new THREE.FogExp2(neonFogColor.getHex(), 0.00125);
  scene.fog = fog;
  scene.background = new THREE.Color(0x05060d);

  const setMode = (mode: 'grey' | 'neon') => {
    const isNeon = mode === 'neon';
    skyMat.uniforms.uMode.value = isNeon ? 1.0 : 0.0;
    if (isNeon) {
      fog.color.copy(neonFogColor);
      fog.density = 0.00125;
      scene.background = new THREE.Color(0x05060d);
      scene.environmentIntensity = 1.2;
    } else {
      fog.color.copy(greyFogColor);
      fog.density = 0.00055;
      scene.background = new THREE.Color(0x1f2530);
      scene.environmentIntensity = 0.55;
    }
  };

  const update = (time: number) => {
    skyMat.uniforms.uTime.value = time;
  };

  const envDispose = () => {
    if (scene.environment === envRT.texture) {
      scene.environment = null;
    }
    envRT.dispose();
  };

  const dispose = () => {
    scene.remove(skyMesh);
    skyGeo.dispose();
    skyMat.dispose();
    envDispose();
  };

  return {
    skyMesh,
    setMode,
    update,
    envDispose,
    dispose,
  };
}
