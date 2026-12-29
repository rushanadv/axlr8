import * as THREE from 'three';
import type { EffectComposer } from 'postprocessing';

/**
 * Hands every shader to the graphics driver at once, so that it can compile them side by side while the loading sign
 * is up. Left alone, each would be compiled the first time it is drawn, one after another, with the page frozen.
 */
export async function warmUp(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, composer: EffectComposer): Promise<void> {
  const jobs: Promise<unknown>[] = [];
  const was = renderer.getRenderTarget();
  // Programs differ between drawing to a texture and to the screen, so ask for the kind that will be used
  renderer.setRenderTarget(composer.inputBuffer);
  jobs.push(renderer.compileAsync(scene, camera));
  // The passes draw a shape without normals; one that had them would ask for another variant of every shader
  const shape = new THREE.PlaneGeometry();
  shape.deleteAttribute('normal');
  for (const toScreen of [false, true]) {
    // Effects that only switch on at speed as well: compiling one then would stop the game for half a second
    const passes = composer.passes.filter((p) => p.fullscreenMaterial && p.renderToScreen === toScreen);
    if (!passes.length) continue;
    const quads = new THREE.Scene();
    for (const p of passes) quads.add(new THREE.Mesh(shape, p.fullscreenMaterial as THREE.Material));
    renderer.setRenderTarget(toScreen ? null : composer.inputBuffer);
    jobs.push(renderer.compileAsync(quads, camera));
  }
  renderer.setRenderTarget(was);
  // A driver that never reports back must not keep anyone from the game
  await Promise.race([Promise.all(jobs), new Promise((done) => setTimeout(done, 8000))]);
  // The first question put to a program waits for everything the graphics card still has to draw. Ask it here
  for (const program of renderer.info.programs ?? []) program.getUniforms();
  shape.dispose();
}
