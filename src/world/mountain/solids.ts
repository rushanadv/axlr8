import * as THREE from 'three';

/** Collects flat-sided pieces into one mesh. Every point carries two numbers for its material to use. */
export class Solids {
  readonly pos: number[] = [];
  readonly nor: number[] = [];
  readonly info: number[] = [];

  /** Corners in order around the face, seen from its front. */
  quad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, ia = [0, 0], ib = ia, ic = ia, id = ia): void {
    const n = c.clone().sub(a).cross(d.clone().sub(b)).normalize();
    for (const [p, i] of [[a, ia], [b, ib], [c, ic], [a, ia], [c, ic], [d, id]] as const) {
      this.pos.push(p.x, p.y, p.z);
      this.nor.push(n.x, n.y, n.z);
      this.info.push(i[0], i[1]);
    }
  }

  triangle(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, info = [0, 0]): void {
    const n = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
    for (const p of [a, b, c]) {
      this.pos.push(p.x, p.y, p.z);
      this.nor.push(n.x, n.y, n.z);
      this.info.push(info[0], info[1]);
    }
  }

  /** A block between two heights whose sides follow the given outline (seen from above, clockwise). */
  prism(outline: THREE.Vector3[], low: number, high: number, info = [0, 0], top = true, bottom = false): void {
    const n = outline.length;
    const at = (i: number, y: number) => new THREE.Vector3(outline[i % n].x, y, outline[i % n].z);
    for (let i = 0; i < n; i++) this.quad(at(i, low), at(i, high), at(i + 1, high), at(i + 1, low), info);
    for (let i = 1; i < n - 1; i++) {
      if (top) this.triangle(at(0, high), at(i + 1, high), at(i, high), info);
      if (bottom) this.triangle(at(0, low), at(i, low), at(i + 1, low), info);
    }
  }

  /** A box standing at `foot`, `along` and `across` being its horizontal half-sizes as vectors. */
  box(foot: THREE.Vector3, along: THREE.Vector3, across: THREE.Vector3, height: number, info = [0, 0]): void {
    const c = (i: number, j: number) => foot.clone().addScaledVector(along, i).addScaledVector(across, j);
    const corners = [c(-1, -1), c(1, -1), c(1, 1), c(-1, 1)];
    // Clockwise from above whichever way the two axes lie
    if (along.x * across.z - along.z * across.x < 0) corners.reverse();
    this.prism(corners, foot.y, foot.y + height, info, true, true);
  }

  get empty(): boolean {
    return this.pos.length === 0;
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('aInfo', new THREE.Float32BufferAttribute(this.info, 2));
    g.computeBoundingSphere();
    return g;
  }
}
