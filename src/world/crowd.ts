import * as THREE from 'three';

/** Plants on one patch of ground: which kind each is, its place, turn and size (16 numbers) and its tint (3). */
export interface Stand {
  centre: THREE.Vector3;
  radius: number;
  kind: Uint8Array;
  at: Float32Array;
  tint?: Float32Array;
}

/** The patch that holds these plants. */
export function makeStand(kind: Uint8Array, at: Float32Array, tint?: Float32Array): Stand {
  const box = new THREE.Box3();
  const p = new THREE.Vector3();
  for (let k = 0; k < kind.length; k++) box.expandByPoint(p.fromArray(at, k * 16 + 12));
  const { center, radius } = box.getBoundingSphere(new THREE.Sphere());
  return { centre: center, radius, kind, at, tint };
}

/** One thing to draw at every place in the crowd. */
export interface CrowdPart {
  geo: THREE.BufferGeometry;
  mat: THREE.Material;
  layer: number;
  tinted?: boolean;
}

/**
 * One object for every plant of a kind that is shown the same way. Who is in it is worked out afresh each frame, plant
 * by plant, so that nothing is drawn that is out of view or already shown in another version.
 */
export class Crowd {
  readonly meshes: THREE.InstancedMesh[];
  private readonly at: THREE.InstancedBufferAttribute;
  private readonly tint: THREE.InstancedBufferAttribute | null;
  private n = 0;

  constructor(private readonly most: number, parts: CrowdPart[]) {
    const list = (size: number) => new THREE.InstancedBufferAttribute(new Float32Array(most * size), size).setUsage(THREE.DynamicDrawUsage);
    this.at = list(16);
    this.tint = parts.some((p) => p.tinted) ? list(3) : null;
    this.meshes = parts.map(({ geo, mat, layer, tinted }) => {
      const m = new THREE.InstancedMesh(geo, mat, 0);
      m.instanceMatrix = this.at;
      if (tinted) m.instanceColor = this.tint;
      m.frustumCulled = false;
      m.layers.set(layer);
      return m;
    });
  }

  empty(): void {
    this.n = 0;
  }

  add(s: Stand, k: number): void {
    if (this.n === this.most) return;
    const at = this.at.array;
    for (let i = 0, to = this.n * 16, from = k * 16; i < 16; i++) at[to + i] = s.at[from + i];
    if (this.tint && s.tint) {
      const tint = this.tint.array;
      for (let i = 0, to = this.n * 3, from = k * 3; i < 3; i++) tint[to + i] = s.tint[from + i];
    }
    this.n++;
  }

  show(): void {
    for (const m of this.meshes) {
      m.count = this.n;
      m.visible = this.n > 0;
    }
    if (!this.n) return;
    for (const a of [this.at, this.tint]) {
      if (!a) continue;
      a.clearUpdateRanges();
      a.addUpdateRange(0, this.n * a.itemSize);
      a.needsUpdate = true;
    }
  }

  dispose(): void {
    for (const m of this.meshes) m.dispose();
  }
}

/** What a camera can see, for asking about one plant after another. */
export class View {
  private readonly frustum = new THREE.Frustum();
  private readonly matrix = new THREE.Matrix4();
  private readonly ball = new THREE.Sphere();

  aim(camera: THREE.Camera): void {
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  }

  holds(middle: THREE.Vector3, radius: number): boolean {
    this.ball.center.copy(middle);
    this.ball.radius = radius;
    return this.frustum.intersectsSphere(this.ball);
  }
}
