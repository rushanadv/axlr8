import type { FileCar } from './fileCar';

/** The three cars made from other artists' models, packed by scripts/pack-cars.mjs. Credits are in the README. */
export const KESTREL: FileCar = {
  file: './cars/kestrel.glb',
  front: { x: 0.99, z: -1.485, radius: 0.383 },
  rear: { x: 0.985, z: 1.314, radius: 0.383 },
  paint: { color: 0x7c0a10, metalness: 0.4, roughness: 0.34 },
  glass: { color: 0x07090a, opacity: 0.82 },
  lean: 0.03,
};

export const VANDAL: FileCar = {
  file: './cars/vandal.glb',
  front: { x: 0.773, z: -1.224, radius: 0.334 },
  rear: { x: 0.878, z: 1.344, radius: 0.353 },
  // Its corners and vents are darkened in the model itself
  paint: { color: 0x14246b, metalness: 0.55, roughness: 0.32, vertexColors: true },
  glass: { color: 0x030404, opacity: 0.97 }, // there is no cabin behind it
  lean: 0.032,
};

export const RAZOR: FileCar = {
  file: './cars/razor.glb',
  front: { x: 0.81, z: -1.209, radius: 0.335 },
  rear: { x: 0.847, z: 1.469, radius: 0.35 },
  paint: { color: 0xf0a000, metalness: 0.1, roughness: 0.34 },
  glass: { color: 0x07090a, opacity: 0.8 },
  lean: 0.024,
};
