import type * as THREE from 'three';
import type { CityBuilding } from '../types';
import type { CarPark } from './mountain/carPark';

/** What surrounds the road. */
export interface Place {
  group: THREE.Group;
  /** Where a drive begins. */
  carPark: CarPark;
  /** Left out of the mirrored view in the water. */
  notReflected: THREE.Object3D[];
  /** Things that could stand between the car and the pause screen's camera. */
  posts: Array<{ x: number; z: number; low?: boolean }>;
  /** How many squares of the map are there in full. */
  ready: () => number;
  /** Counts up whenever something that casts a shadow has come or gone. */
  changes: () => number;
  /** Resolves once everything around a point is there in full. */
  fill: (at: THREE.Vector3, fine: boolean) => Promise<void>;
  update: (time: number, camera: THREE.PerspectiveCamera, fine: boolean, along: number) => void;
  dispose: () => void;
  ground: (x: number, z: number) => number;
  /** Whether any water can be in the picture; the mirrored view is only drawn when it is. */
  showsWater: (camera: THREE.PerspectiveCamera) => boolean;
  /** Walls the camera must stay inside of. */
  walls: CityBuilding[];
  /** Share of the sky's light that reaches the car this far along the lap. */
  shelter: (along: number) => number;
  viewDistance: number;
}
