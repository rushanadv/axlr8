import * as THREE from 'three';

export interface PlanarReflectionOptions {
  /** World-space Y height of the reflection plane (default 0 for road). */
  planeY?: number;
  /** Resolution scale relative to the drawing buffer (default 0.5). */
  scale?: number;
  /** Maximum width/height cap in pixels to keep fill-rate bounded on 4K/HiDPI screens (default 960). */
  maxDimension?: number;
}

/**
 * Single half-resolution planar reflection pass shared across both the wet road
 * (y = 0) and Marina Bay water (y = -2.2 via equivalent ray-plane projection).
 *
 * Uses a right-handed mirrored PerspectiveCamera plus an explicit hiddenObjects
 * list (roads, water, rain, etc.) instead of oblique clipping planes so custom
 * ShaderMaterials and fog render cleanly with zero state-churn overhead.
 */
export class PlanarReflection {
  readonly renderTarget: THREE.WebGLRenderTarget;
  readonly mirrorCamera: THREE.PerspectiveCamera;
  readonly reflectionMatrix = new THREE.Matrix4();

  planeY: number;
  enabled = true;

  private readonly scale: number;
  private readonly maxDimension: number;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly hiddenObjects = new Set<THREE.Object3D>();
  private readonly savedVisibilities: Array<[THREE.Object3D, boolean]> = [];

  // Scratch vectors to keep per-frame render() completely allocation-free.
  private readonly _pos = new THREE.Vector3();
  private readonly _forward = new THREE.Vector3();
  private readonly _up = new THREE.Vector3();
  private readonly _target = new THREE.Vector3();
  private readonly _drawSize = new THREE.Vector2();

  constructor(renderer: THREE.WebGLRenderer, options: PlanarReflectionOptions = {}) {
    this.renderer = renderer;
    this.planeY = options.planeY ?? 0;
    this.scale = options.scale ?? 0.5;
    this.maxDimension = options.maxDimension ?? 960;

    renderer.getDrawingBufferSize(this._drawSize);
    const { width, height } = this.computeTargetSize(
      Math.max(this._drawSize.x, 2),
      Math.max(this._drawSize.y, 2),
      1,
    );

    const canRenderHalfFloat =
      renderer.capabilities.isWebGL2 &&
      (renderer.extensions.has('EXT_color_buffer_float') ||
        renderer.extensions.has('EXT_color_buffer_half_float'));

    this.renderTarget = new THREE.WebGLRenderTarget(width, height, {
      type: canRenderHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: true,
      stencilBuffer: false,
      generateMipmaps: false,
    });
    this.renderTarget.texture.name = 'PlanarReflectionTexture';

    this.mirrorCamera = new THREE.PerspectiveCamera();
    this.mirrorCamera.name = 'PlanarReflectionCamera';
    this.reflectionMatrix.identity();
  }

  get texture(): THREE.Texture {
    return this.renderTarget.texture;
  }

  /** Register objects (road, water, rain, etc.) to hide during the mirror pass. */
  addHidden(...objects: THREE.Object3D[]): void {
    for (const obj of objects) {
      this.hiddenObjects.add(obj);
    }
  }

  removeHidden(...objects: THREE.Object3D[]): void {
    for (const obj of objects) {
      this.hiddenObjects.delete(obj);
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  /**
   * Resize the half-res reflection buffer. Pass CSS pixels with pixelRatio
   * (defaults to renderer pixelRatio capped at 1.5), or pass physical pixels with pixelRatio = 1.
   */
  resize(width: number, height: number, pixelRatio?: number): void {
    const dpr = pixelRatio ?? Math.min(this.renderer.getPixelRatio(), 1.5);
    const target = this.computeTargetSize(width, height, dpr);
    if (this.renderTarget.width !== target.width || this.renderTarget.height !== target.height) {
      this.renderTarget.setSize(target.width, target.height);
    }
  }

  /**
   * Render the mirrored scene into the half-res render target.
   * Skips cleanly when disabled or when the camera is below the reflection plane.
   */
  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    if (!this.enabled) return;

    camera.updateMatrixWorld();
    this._pos.setFromMatrixPosition(camera.matrixWorld);

    // Avoid inverted/underground reflections if the camera dips below the plane.
    if (this._pos.y <= this.planeY + 0.05) return;

    // Extract camera basis from world matrix (column 2 negated is forward, column 1 is up).
    this._forward.set(0, 0, -1).transformDirection(camera.matrixWorld);
    this._up.set(0, 1, 0).transformDirection(camera.matrixWorld);

    // Mirror position, forward, and up across horizontal plane y = planeY.
    const mirrorY = 2 * this.planeY - this._pos.y;
    this.mirrorCamera.position.set(this._pos.x, mirrorY, this._pos.z);

    this._forward.y = -this._forward.y;
    this._up.y = -this._up.y;
    this._target.copy(this.mirrorCamera.position).add(this._forward);

    this.mirrorCamera.up.copy(this._up).normalize();
    this.mirrorCamera.fov = camera.fov;
    this.mirrorCamera.aspect = camera.aspect;
    this.mirrorCamera.near = camera.near;
    this.mirrorCamera.far = camera.far;
    this.mirrorCamera.zoom = camera.zoom;
    this.mirrorCamera.updateProjectionMatrix();
    this.mirrorCamera.lookAt(this._target);
    this.mirrorCamera.updateMatrixWorld(true);

    // Bias * P * V maps world coordinates directly to [0, 1] texture UV.
    this.reflectionMatrix.set(
      0.5, 0.0, 0.0, 0.5,
      0.0, 0.5, 0.0, 0.5,
      0.0, 0.0, 0.5, 0.5,
      0.0, 0.0, 0.0, 1.0,
    );
    this.reflectionMatrix.multiply(this.mirrorCamera.projectionMatrix);
    this.reflectionMatrix.multiply(this.mirrorCamera.matrixWorldInverse);

    const prevTarget = this.renderer.getRenderTarget();
    const prevXr = this.renderer.xr.enabled;
    const prevShadowAuto = this.renderer.shadowMap.autoUpdate;

    this.savedVisibilities.length = 0;
    for (const obj of this.hiddenObjects) {
      this.savedVisibilities.push([obj, obj.visible]);
      obj.visible = false;
    }

    try {
      this.renderer.xr.enabled = false;
      this.renderer.shadowMap.autoUpdate = false;
      this.renderer.setRenderTarget(this.renderTarget);
      this.renderer.clear();
      this.renderer.render(scene, this.mirrorCamera);
    } finally {
      this.renderer.setRenderTarget(prevTarget);
      this.renderer.xr.enabled = prevXr;
      this.renderer.shadowMap.autoUpdate = prevShadowAuto;
      for (let i = 0; i < this.savedVisibilities.length; i++) {
        const [obj, wasVisible] = this.savedVisibilities[i];
        obj.visible = wasVisible;
      }
      this.savedVisibilities.length = 0;
    }
  }

  dispose(): void {
    this.hiddenObjects.clear();
    this.savedVisibilities.length = 0;
    this.renderTarget.dispose();
  }

  private computeTargetSize(width: number, height: number, dpr: number): { width: number; height: number } {
    const rawW = Math.max(64, Math.round(width * dpr * this.scale));
    const rawH = Math.max(64, Math.round(height * dpr * this.scale));
    const maxDim = Math.max(rawW, rawH);
    if (maxDim <= this.maxDimension) {
      return { width: rawW, height: rawH };
    }
    const fit = this.maxDimension / maxDim;
    return {
      width: Math.max(64, Math.round(rawW * fit)),
      height: Math.max(64, Math.round(rawH * fit)),
    };
  }
}
