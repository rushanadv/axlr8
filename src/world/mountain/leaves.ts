import * as THREE from 'three';
import { DAYLIGHT_GLSL, sunUniforms } from '../atmosphere';
import { makeRand } from '../rand';
import { LAYER_MAIN_ONLY } from '../vegetation';

const COUNT = 420;
/** Side of the box of air around the camera that the leaves fall through. */
const ROOM = 46;

/** Autumn leaves coming down across the road. They fall through a box of air that repeats as the camera moves. */
export class FallingLeaves {
  readonly mesh: THREE.Mesh;
  private readonly geo = new THREE.InstancedBufferGeometry();
  private readonly mat = new THREE.ShaderMaterial({
    uniforms: { ...sunUniforms, uTime: { value: 0 }, uEye: { value: new THREE.Vector3() } },
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec4 aSeed;
      uniform float uTime;
      uniform vec3 uEye;
      varying vec3 vPos;
      varying vec3 vNorm;
      varying float vTone;
      void main() {
        const float room = ${ROOM.toFixed(1)};
        vec3 start = aSeed.xyz * room;
        start.y -= uTime * (0.7 + aSeed.w * 0.6);
        start.x += uTime * 0.9 + sin(uTime * 1.3 + aSeed.w * 40.0) * 0.6;
        start.z += cos(uTime * 1.1 + aSeed.w * 70.0) * 0.6;
        vec3 at = uEye + mod(start - uEye, room) - room * 0.5;
        float a = uTime * (1.6 + aSeed.w * 2.0) + aSeed.x * 40.0;
        float b = uTime * 1.1 + aSeed.z * 40.0;
        vec3 u = vec3(cos(a), sin(a) * 0.7, sin(b));
        vec3 v = normalize(cross(u, vec3(sin(b), 0.4, cos(a))));
        u = normalize(u);
        float size = 0.035 + aSeed.w * 0.035;
        // Gone before they reach the lens, or the far side of the box
        float away = distance(at, uEye);
        size *= smoothstep(2.5, 5.0, away) * (1.0 - smoothstep(room * 0.38, room * 0.5, away));
        vPos = at + (u * position.x + v * position.y) * size;
        vNorm = normalize(cross(u, v));
        vTone = aSeed.w;
        gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      ${DAYLIGHT_GLSL}
      varying vec3 vPos;
      varying vec3 vNorm;
      varying float vTone;
      void main() {
        vec3 col = vTone < 0.4 ? vec3(0.55, 0.13, 0.03) : vTone < 0.75 ? vec3(0.62, 0.28, 0.04) : vec3(0.60, 0.42, 0.08);
        float facing = abs(dot(normalize(vNorm), uSunDir));
        float vis = sunVisibility(vPos, vec3(0.0, 1.0, 0.0));
        gl_FragColor = vec4(col * (skyIrradiance(vec3(0.0, 1.0, 0.0)) + uSunColor * 0.3183 * vis * (0.35 + 0.65 * facing)), 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });

  constructor() {
    const rand = makeRand(5501);
    // A leaf: two triangles either side of its rib
    this.geo.setAttribute('position', new THREE.Float32BufferAttribute([0, -1, 0, 0.62, 0, 0, 0, 1, 0, 0, -1, 0, 0, 1, 0, -0.62, 0, 0], 3));
    this.geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(Float32Array.from({ length: COUNT * 4 }, () => rand()), 4));
    this.geo.instanceCount = COUNT;
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.layers.set(LAYER_MAIN_ONLY);
  }

  update(time: number, camera: THREE.PerspectiveCamera, fine: boolean): void {
    this.mat.uniforms.uTime.value = time;
    this.mat.uniforms.uEye.value.copy(camera.position);
    // None indoors
    this.mesh.visible = fine && sunUniforms.uShelter.value > 0.9;
  }

  dispose(): void {
    this.geo.dispose();
    this.mat.dispose();
  }
}
