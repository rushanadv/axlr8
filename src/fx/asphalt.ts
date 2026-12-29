import * as THREE from 'three';

/** Side of the square of road that the texture covers, in metres. */
export const ASPHALT_TILE = 2;

/**
 * Crushed stone set in tar, seen from straight above. Drawn once on the graphics card at load, so there is nothing to
 * download. Red and green hold the slope, blue how pale each stone is, alpha the height.
 */
export function drawAsphalt(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const size = 1024;
  const target = new THREE.WebGLRenderTarget(size, size, {
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: true,
    anisotropy: Math.min(4, renderer.capabilities.getMaxAnisotropy()),
    depthBuffer: false,
  });
  const material = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
    vertexShader: /* glsl */ `
      varying vec2 vAt;
      void main() {
        vAt = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec2 vAt;
      vec4 hash4(vec2 p) {
        vec4 q = fract(vec4(p.xyxy) * vec4(0.1031, 0.1030, 0.0973, 0.1099));
        q += dot(q, q.wzxy + 33.33);
        return fract((q.xxyz + q.yzzw) * q.zywx);
      }
      // One size of stone, cells to a side: height, and how pale the stone on top is
      vec2 stones(vec2 at, float cells, float share, float seed) {
        vec2 p = at * cells;
        vec2 id = floor(p);
        vec2 best = vec2(0.0);
        for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
          vec2 c = id + vec2(float(i), float(j));
          vec4 h = hash4(mod(c, cells) + seed);
          if (h.z > share) continue;
          vec4 k = hash4(mod(c, cells) + seed + 57.0);
          vec2 d = p - c - 0.5 - (h.xy - 0.5) * 0.7;
          // Broken rock: a few straight faces instead of a circle
          float turn = k.x * 6.283;
          d = vec2(d.x * cos(turn) - d.y * sin(turn), d.x * sin(turn) + d.y * cos(turn)) * vec2(1.0, 0.75 + 0.5 * k.y);
          vec2 e = abs(d);
          float edge = max(max(e.x, e.y), (e.x + e.y) * (0.68 + 0.12 * k.z));
          float size = 0.34 + 0.26 * h.w;
          float top = (0.55 + 0.45 * k.w) * (1.0 - smoothstep(size * 0.62, size, edge)) + dot(d, k.zw - 0.5) * 0.25 * step(edge, size);
          if (top > best.x) best = vec2(top, h.w * 0.6 + k.y * 0.4);
        }
        return best;
      }
      vec2 road(vec2 at) {
        vec2 a = stones(at, 150.0, 0.66, 3.0);
        vec2 b = stones(at, 262.0, 0.80, 71.0) * vec2(0.62, 1.0);
        return a.x > b.x ? a : b;
      }
      void main() {
        vec2 c = road(vAt);
        float e = 1.0 / ${size}.0;
        float dx = road(vAt + vec2(e, 0.0)).x - road(vAt - vec2(e, 0.0)).x;
        float dy = road(vAt + vec2(0.0, e)).x - road(vAt - vec2(0.0, e)).x;
        gl_FragColor = vec4(clamp(vec2(0.5) - vec2(dx, dy) * 0.42, 0.0, 1.0), c.y, clamp(c.x, 0.0, 1.0));
      }`,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(quad);
  const before = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  renderer.render(scene, new THREE.Camera());
  renderer.setRenderTarget(before);
  quad.geometry.dispose();
  material.dispose();
  return target;
}
