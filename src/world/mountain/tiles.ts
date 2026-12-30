import * as THREE from 'three';
import type { CityData } from '../../types';
import { LAYER_CITY_CASTER, LAYER_NEAR_CASTER, castsShadow, patchDaylight } from '../atmosphere';
import type { Forest } from './forest';
import type { Ground } from './ground';
import { houseMaterial } from './roadside';
import { dressing, patch } from './landShape';
import { landGeometry } from './terrain';
import type { TileJob, TileParts } from './tile.worker';

/** Side of one square of the map (m). */
export const TILE = 480;
/** Squares are fetched when they come this close, and given up when they are left this far behind. */
const REACH = { fine: 700, light: 520 };
const KEEP = 160;
/** Time each frame may spend putting finished squares on screen (ms). */
const BUDGET = 2.5;

interface Tile {
  id: number;
  x0: number;
  z0: number;
  /** The whole square in a few hundred triangles, shown until the detail is there. */
  plain: THREE.Object3D[];
  detail: THREE.Group | null;
  own: Array<{ dispose: () => void }>;
  state: 'plain' | 'asked' | 'building' | 'ready';
}

/**
 * Only the squares around the car exist in detail. A worker shapes them, they are put on screen a few milliseconds
 * at a time, and once left behind their memory is given back.
 */
export class Tiles {
  readonly group = new THREE.Group();
  /** Counts up whenever something that casts a shadow has come or gone. */
  changes = 0;
  readonly mapped: { west: number; east: number; north: number; south: number };
  private readonly list: Tile[] = [];
  private readonly worker = new Worker(new URL('./tile.worker.ts', import.meta.url), { type: 'module' });
  private readonly walls = houseMaterial();
  private readonly own: Array<{ dispose: () => void }> = [this.walls];
  private readonly steps: Array<{ tile: Tile; run: () => void; heavy: boolean }> = [];
  private busy = 0;
  private failed: ((e: Error) => void) | null = null;

  constructor(data: CityData, ground: Ground, private readonly forest: Forest, private readonly land: THREE.Material) {
    this.group.name = 'tiles';
    const { near } = data.mountain!;
    const cols = Math.floor(((near.cols - 1) * near.cell) / TILE);
    const rows = Math.floor(((near.rows - 1) * near.cell) / TILE);
    this.mapped = { west: near.x0, north: near.z0, east: near.x0 + cols * TILE, south: near.z0 + rows * TILE };
    const roofs = this.roofs(data, ground);
    const dress = dressing(ground);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const [x0, z0] = [near.x0 + i * TILE, near.z0 + j * TILE];
        const geo = landGeometry(patch(x0, z0, TILE, 40, (x, z) => ground.height(x, z), 12, dress));
        const mesh = new THREE.Mesh(geo, land);
        mesh.matrixAutoUpdate = false;
        castsShadow(mesh, LAYER_CITY_CASTER);
        this.own.push(geo);
        const id = j * cols + i;
        const boxes = roofs(x0, z0);
        const plain = boxes ? [mesh, boxes] : [mesh];
        this.group.add(...plain);
        this.list.push({ id, x0, z0, plain, detail: null, own: [], state: 'plain' });
      }
    }
    this.worker.onmessage = (e: MessageEvent<TileParts>) => this.arrived(e.data);
    this.worker.onerror = (e) => {
      console.error('[axlr8] the scenery worker failed:', e.message);
      this.failed?.(new Error('The scenery could not be built'));
      this.busy = Infinity; // the plain ground stays, and the race goes on
    };
    this.worker.postMessage(data);
  }

  /** Resolves once everything within reach of a place is on screen. */
  async fill(x: number, z: number, fine: boolean): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.failed = reject;
      const look = () => {
        this.update(x, z, fine, 30);
        if (this.busy === Infinity) return;
        const reach = fine ? REACH.fine : REACH.light;
        if (this.list.every((t) => t.state === 'ready' || this.gap(t, x, z) > reach)) resolve();
        else setTimeout(look, 0);
      };
      look();
    }).catch(() => undefined);
    this.failed = null;
  }

  update(x: number, z: number, fine: boolean, budget = BUDGET): void {
    const reach = fine ? REACH.fine : REACH.light;
    let next: Tile | null = null;
    let nearest = reach;
    for (const t of this.list) {
      const gap = this.gap(t, x, z);
      if (t.state === 'plain' && gap < nearest) [next, nearest] = [t, gap];
      if (gap > reach + KEEP && (t.state === 'ready' || t.state === 'building')) this.drop(t);
    }
    // Two at a time, so that a turn of the car changes what is worked out next
    if (next && this.busy < 2) {
      next.state = 'asked';
      this.busy++;
      this.worker.postMessage({ id: next.id, x0: next.x0, z0: next.z0, size: TILE } satisfies TileJob);
    }
    const until = performance.now() + budget;
    while (this.steps.length && performance.now() < until) {
      const s = this.steps.shift()!;
      if (s.tile.state !== 'building') continue;
      s.run();
      // Big pieces go to the graphics card one frame at a time while driving
      if (s.heavy && budget === BUDGET) break;
    }
  }

  dispose(): void {
    this.worker.terminate();
    for (const t of this.list) if (t.state === 'building' || t.state === 'ready') this.drop(t);
    for (const o of this.own) o.dispose();
  }

  get ready(): number {
    return this.list.filter((t) => t.state === 'ready').length;
  }

  private gap(t: Tile, x: number, z: number): number {
    return Math.hypot(Math.max(t.x0 - x, 0, x - t.x0 - TILE), Math.max(t.z0 - z, 0, z - t.z0 - TILE));
  }

  private arrived(p: TileParts): void {
    this.busy--;
    const tile = this.list[p.id];
    tile.state = 'building';
    const detail = new THREE.Group();
    tile.detail = detail;
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, ...layers: number[]) => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.matrixAutoUpdate = false;
      castsShadow(mesh, ...layers);
      // It is sent to the graphics card straight away, but nothing of it is drawn until the whole square is there
      geo.setDrawRange(0, 0);
      mesh.frustumCulled = false;
      detail.add(mesh);
      tile.own.push(geo);
    };
    const todo: Array<() => void> = p.land.map((piece) => () => add(landGeometry(piece), this.land, LAYER_CITY_CASTER));
    for (const h of p.houses) {
      todo.push(() => {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(h.pos, 3));
        g.setAttribute('normal', new THREE.BufferAttribute(h.nor, 3));
        g.setAttribute('aInfo', new THREE.BufferAttribute(h.info, 2));
        g.computeBoundingSphere();
        add(g, this.walls, LAYER_CITY_CASTER, LAYER_NEAR_CASTER);
      });
    }
    const heavy = todo.length;
    this.group.add(detail);
    todo.push(...this.forest.plant(tile.id, p.trees, p.low), () => {
      for (const o of detail.children as THREE.Mesh[]) {
        o.geometry.setDrawRange(0, Infinity);
        o.frustumCulled = true;
      }
      for (const o of tile.plain) o.visible = false;
      tile.state = 'ready';
      this.changes++;
    });
    this.steps.push(...todo.map((run, i) => ({ tile, run, heavy: i < heavy })));
  }

  private drop(t: Tile): void {
    this.forest.clear(t.id);
    if (t.detail) this.group.remove(t.detail);
    for (const o of t.own) o.dispose();
    t.own.length = 0;
    t.detail = null;
    t.state = 'plain';
    for (const o of t.plain) o.visible = true;
  }

  /** Every building as a box under a pitched roof, for the towns across the lake. */
  private roofs(data: CityData, ground: Ground): (x0: number, z0: number) => THREE.Object3D | null {
    const raw = atob(data.mountain!.roofs);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    const v = new Int16Array(bytes.buffer);
    const p = [[-1, 0, -1], [1, 0, -1], [1, 0, 1], [-1, 0, 1], [-1, 0.68, -1], [1, 0.68, -1], [1, 0.68, 1], [-1, 0.68, 1], [-0.7, 1, 0], [0.7, 1, 0]];
    const wall = [0.62, 0.59, 0.53];
    const tile = [0.17, 0.18, 0.2];
    const pos: number[] = [];
    const col: number[] = [];
    for (const [q, c] of [[[0, 4, 5, 1], wall], [[1, 5, 6, 2], wall], [[2, 6, 7, 3], wall], [[3, 7, 4, 0], wall], [[4, 8, 9, 5], tile], [[6, 9, 8, 7], tile], [[5, 9, 6, 6], tile], [[7, 8, 4, 4], tile]] as const) {
      for (const k of [0, 1, 2, 0, 2, 3]) {
        pos.push(...p[q[k]]);
        col.push(...c);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, side: THREE.DoubleSide });
    patchDaylight(mat);
    this.own.push(geo, mat);

    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const make = (list: number[]) => {
      const mesh = new THREE.InstancedMesh(geo, mat, list.length);
      const tint = new THREE.Color();
      list.forEach((i, k) => {
        const [x, z, long, wide, high] = [v[i] / 5, v[i + 1] / 5, v[i + 2] / 10, v[i + 3] / 10, Math.abs(v[i + 4]) / 10];
        const y = ground.height(x, z) - 1;
        mesh.setMatrixAt(k, m.compose(new THREE.Vector3(x, y, z), q.setFromAxisAngle(up, -v[i + 5] / 1000), new THREE.Vector3(long, high + 2.5, wide)));
        const t = ((i * 7919) % 100) / 100;
        mesh.setColorAt(k, tint.setRGB(0.8 + 0.4 * t, 0.8 + 0.34 * t, 0.8 + 0.25 * t));
      });
      mesh.computeBoundingSphere();
      mesh.matrixAutoUpdate = false;
      this.own.push(mesh);
      return mesh;
    };
    const far = new Map<string, number[]>();
    const byTile = new Map<string, number[]>();
    for (let i = 0; i < v.length; i += 6) {
      if (v[i + 4] > 0) {
        const key = `${Math.floor(v[i] / 5 / 1500)},${Math.floor(v[i + 1] / 5 / 1500)}`;
        (far.get(key) ?? far.set(key, []).get(key)!).push(i);
        continue;
      }
      const key = `${Math.floor((v[i] / 5 - this.mapped.west) / TILE)},${Math.floor((v[i + 1] / 5 - this.mapped.north) / TILE)}`;
      (byTile.get(key) ?? byTile.set(key, []).get(key)!).push(i);
    }
    for (const town of far.values()) this.group.add(make(town));
    return (x0, z0) => {
      const list = byTile.get(`${Math.round((x0 - this.mapped.west) / TILE)},${Math.round((z0 - this.mapped.north) / TILE)}`);
      return list ? make(list) : null;
    };
  }
}
