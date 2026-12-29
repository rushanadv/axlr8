import * as THREE from 'three';
import { AIR } from '../garage/airGrid';
import { AIR_RAMP } from '../garage/airRamp';
import { patchDaylight } from '../world/atmosphere';
import { LAYER_SECONDARY_VIEWS } from '../world/vegetation';

/** What makes a car's skin shine: live reflections of what is around it, its lamps, and the garage's pressure colours. */
export function createGloss(renderer: THREE.WebGLRenderer, group: THREE.Group) {
  // Live reflections: a small cube probe around the car, one face per frame
  const probeRT = new THREE.WebGLCubeRenderTarget(256, {
    type: THREE.HalfFloatType,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
  });
  const probe = new THREE.CubeCamera(0.5, 5000, probeRT);
  probe.coordinateSystem = renderer.coordinateSystem;
  probe.updateCoordinateSystem();
  for (const face of probe.children) face.layers.enable(LAYER_SECONDARY_VIEWS);
  const probeUniforms = { uProbe: { value: probeRT.texture }, uProbeOn: { value: 0 } };
  let probeFace = 0;
  let probeFaces = 0;

  const noAir = new THREE.Data3DTexture(new Uint8Array(4), 1, 1, 1);
  noAir.needsUpdate = true;
  const lampUniforms = { uTail: { value: 0.7 }, uReverse: { value: 0 } };
  const airUniforms = { uAir: { value: noAir }, uAirOn: { value: 0 } };

  const glossy = (mat: THREE.MeshPhysicalMaterial, colorGlsl = '') =>
    patchDaylight(mat, (shader) => {
      Object.assign(shader.uniforms, probeUniforms, lampUniforms, airUniforms);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform samplerCube uProbe;\nuniform float uProbeOn;\nuniform float uTail;\nuniform float uReverse;\nuniform sampler3D uAir;\nuniform float uAirOn;\n' + AIR_RAMP)
        .replace(
          '#include <opaque_fragment>',
          `if (uAirOn > 0.0) {
            // Pressure just outside the skin, with a line at every tenth of the range
            vec3 face = normalize(cross(dFdx(vObjPos), dFdy(vObjPos)));
            vec3 cell = vec3(abs(vObjPos.x + face.x * 0.05), vObjPos.y + face.y * 0.05, vObjPos.z + face.z * 0.05 - ${AIR.z0.toFixed(2)}) / ${AIR.cell.toFixed(3)};
            float cp = mix(${AIR.cpLow.toFixed(2)}, ${AIR.cpHigh.toFixed(2)}, texture(uAir, cell / vec3(${AIR.nx}.0, ${AIR.ny}.0, ${AIR.nz}.0)).a);
            float level = cp * 8.0;
            float line = 1.0 - smoothstep(0.0, 1.4, abs(fract(level + 0.5) - 0.5) / max(fwidth(level), 1e-4)) * smoothstep(0.004, 0.02, fwidth(level));
            vec3 skin = airRamp(cp * (cp < 0.0 ? 1.05 : 1.15)) * (0.34 + 0.42 * (face.y * 0.5 + 0.5)) * (1.0 - 0.28 * line);
            outgoingLight = mix(outgoingLight, skin + outgoingLight * 0.12, uAirOn);
            diffuseColor.a = mix(diffuseColor.a, 1.0, uAirOn);
          }
          #include <opaque_fragment>`,
        )
        .replace('#include <color_fragment>', `#include <color_fragment>\n${colorGlsl}`)
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          // Metal flakes under the lacquer, each lying at its own angle. They blur into the paint further off
          vec3 flake = floor(vObjPos * 1100.0);
          flake = fract(sin(vec3(dot(flake, vec3(12.99, 78.23, 37.72)), dot(flake, vec3(39.35, 11.14, 83.16)), dot(flake, vec3(73.16, 52.24, 9.15)))) * 43758.55) - 0.5;
          normal = normalize(normal + flake * 0.13 * metalness * (1.0 - smoothstep(0.0006, 0.0030, length(fwidth(vObjPos)))));`,
        )
        .replace(
          '#include <lights_fragment_maps>',
          `#include <lights_fragment_maps>
          #ifdef USE_CLEARCOAT
            vec3 lacquer = geometryClearcoatNormal;
          #else
            vec3 lacquer = geometryNormal;
          #endif
          vec3 probeDir = inverseTransformDirection(reflect(-geometryViewDir, lacquer), viewMatrix);
          clearcoatRadiance = mix(clearcoatRadiance, min(textureLod(uProbe, probeDir, clamp(log2(length(fwidth(probeDir)) * 200.0), 0.0, 5.0)).rgb, vec3(12.0)), uProbeOn);
          radiance = mix(radiance, min(textureLod(uProbe, probeDir, 3.5).rgb, vec3(6.0)), uProbeOn);`,
        );
    });

  function renderReflections(scene: THREE.Scene): void {
    probe.position.copy(group.position);
    probe.position.y += 0.9;
    probe.updateMatrixWorld(true);
    group.visible = false;
    const prev = renderer.getRenderTarget();
    probeRT.texture.generateMipmaps = probeFace === 5;
    renderer.setRenderTarget(probeRT, probeFace);
    renderer.clear();
    renderer.render(scene, probe.children[probeFace] as THREE.PerspectiveCamera);
    renderer.setRenderTarget(prev);
    group.visible = true;
    probeFace = (probeFace + 1) % 6;
    if (++probeFaces >= 6) probeUniforms.uProbeOn.value = 1;
  }

  function setPressure(field: THREE.Data3DTexture | null, on: number): void {
    airUniforms.uAir.value = field ?? noAir;
    airUniforms.uAirOn.value = on;
  }

  return {
    glossy,
    lampUniforms,
    renderReflections,
    setPressure,
    setSkin: (on: number) => void (airUniforms.uAirOn.value = on),
    dispose: () => {
      probeRT.dispose();
      noAir.dispose();
    },
  };
}
