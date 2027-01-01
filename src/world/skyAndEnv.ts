import * as THREE from 'three';
import { DAYLIGHT_GLSL, sunUniforms } from './atmosphere';

export interface SkyAndEnvHandle {
  skyMesh: THREE.Mesh;
  /** Takes the sky's light again after its colours have changed. */
  refresh: () => void;
  dispose: () => void;
}

const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
  ${DAYLIGHT_GLSL}
  uniform float uSunDisc;
  varying vec3 vDir;
  // A star in some of the cells of a grid over the sky
  float stars(vec3 d) {
    vec3 p = d * 130.0;
    vec3 cell = floor(p);
    vec3 r = fract(sin(vec3(dot(cell, vec3(127.1, 311.7, 74.7)), dot(cell, vec3(269.5, 183.3, 246.1)), dot(cell, vec3(113.5, 271.9, 124.6)))) * 43758.5);
    float near = length(fract(p) - 0.25 - 0.5 * r);
    return step(0.965, r.x) * (1.0 - smoothstep(0.05, 0.16, near)) * (0.25 + r.y * r.y);
  }
  void main() {
    vec3 d = normalize(vDir);
    vec3 col;
    if (d.y < 0.0) {
      // Below the horizon only matters for the environment map: warm paving bounce.
      col = mix(skyRadiance(vec3(d.x, 0.0, d.z)), vec3(0.24, 0.21, 0.18) * uSkyShare, smoothstep(0.0, -0.06, d.y));
    } else {
      vec4 cloud = cloudLayer(d);
      float toSun = dot(d, uSunDir);
      // The moon is drawn larger than it is, as everyone remembers it
      float disc = mix(smoothstep(0.99985, 0.99994, toSun), smoothstep(0.99962, 0.99968, toSun) * 0.55, step(0.95, uNight)) * uSunDisc;
      vec3 open = skyRadiance(d);
      if (uNight > 0.3 && uSunDisc > 0.0) open += vec3(0.55, 0.62, 0.75) * stars(d) * smoothstep(0.3, 1.0, uNight) * smoothstep(0.02, 0.3, d.y) * (1.0 - disc);
      col = mix(open + uSunColor * 9.0 * disc, cloud.rgb, cloud.a);
      // The mist over the lake reaches a little way up the sky
      col = mix(col, mistColor(d), min(1.0, uMist.x * 220.0) * exp(-d.y * 26.0) * 0.85);
    }
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function buildSkyAndEnv(scene: THREE.Scene, renderer: THREE.WebGLRenderer): SkyAndEnvHandle {
  const makeMat = (disc: number) =>
    new THREE.ShaderMaterial({
      uniforms: { ...sunUniforms, uSunDisc: { value: disc } },
      vertexShader: SKY_VERTEX_SHADER,
      fragmentShader: SKY_FRAGMENT_SHADER,
      side: THREE.BackSide,
      depthWrite: false,
    });

  const skyGeo = new THREE.SphereGeometry(4200, 48, 28);
  const skyMat = makeMat(1);
  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.name = 'skyDome';
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = -20;
  skyMesh.matrixAutoUpdate = false;
  scene.add(skyMesh);

  // Image-based light from the same sky. The sun disc is left out: the directional light owns it.
  const envMat = makeMat(0);
  const envGeo = new THREE.SphereGeometry(50, 48, 28);
  const envScene = new THREE.Scene();
  envScene.add(new THREE.Mesh(envGeo, envMat));
  const pmrem = new THREE.PMREMGenerator(renderer);
  let envRT = pmrem.fromScene(envScene, 0, 0.1, 100);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.85;

  return {
    skyMesh,
    refresh: () => {
      const old = envRT;
      envRT = pmrem.fromScene(envScene, 0, 0.1, 100);
      scene.environment = envRT.texture;
      old.dispose();
    },
    dispose: () => {
      pmrem.dispose();
      envGeo.dispose();
      envMat.dispose();
      scene.remove(skyMesh);
      skyGeo.dispose();
      skyMat.dispose();
      scene.environment = null;
      envRT.dispose();
    },
  };
}
