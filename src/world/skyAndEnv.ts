import * as THREE from 'three';
import { DAYLIGHT_GLSL, sunUniforms } from './atmosphere';

export interface SkyAndEnvHandle {
  skyMesh: THREE.Mesh;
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
  void main() {
    vec3 d = normalize(vDir);
    vec3 col;
    if (d.y < 0.0) {
      // Below the horizon only matters for the environment map: warm paving bounce.
      col = mix(skyRadiance(vec3(d.x, 0.0, d.z)), vec3(0.24, 0.21, 0.18), smoothstep(0.0, -0.06, d.y));
    } else {
      vec4 cloud = cloudLayer(d);
      float disc = smoothstep(0.99985, 0.99994, dot(d, uSunDir)) * uSunDisc;
      col = mix(skyRadiance(d) + uSunColor * 9.0 * disc, cloud.rgb, cloud.a);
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
  const envRT = pmrem.fromScene(envScene, 0, 0.1, 100);
  pmrem.dispose();
  envGeo.dispose();
  envMat.dispose();
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.85;

  return {
    skyMesh,
    dispose: () => {
      scene.remove(skyMesh);
      skyGeo.dispose();
      skyMat.dispose();
      scene.environment = null;
      envRT.dispose();
    },
  };
}
