import type * as THREE from 'three';
import type { CityBuilding } from '../types';

/** What surrounds the road: a city or a mountain. */
export interface Place {
  group: THREE.Group;
  /** Left out of the mirrored view in the water. */
  notReflected: THREE.Object3D[];
  /** Things that could stand between the car and the pause screen's camera. */
  posts: Array<{ x: number; z: number; low?: boolean }>;
  chunkCount: number;
  update: (time: number, camera: THREE.PerspectiveCamera, fine: boolean) => void;
  dispose: () => void;

  /** The rest is only given where the ground is not flat. */
  ground?: (x: number, z: number) => number;
  /** Whether any water can be in the picture; the mirrored view is only drawn when it is. */
  showsWater?: (camera: THREE.PerspectiveCamera) => boolean;
  /** Walls the camera must stay inside of. */
  walls?: CityBuilding[];
  /** Share of the sky's light that reaches the car this far along the lap. */
  shelter?: (along: number) => number;
  shadowArea?: { center: THREE.Vector3; across: number; up: number };
  /** Called once the fixed shadows are drawn. */
  afterShadows?: () => void;
  viewDistance?: number;
}
