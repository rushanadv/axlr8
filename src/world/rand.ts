export type Rand = () => number;

/** The same numbers in the same order for the same seed, so that a place looks the same every time. */
export function makeRand(seed: number): Rand {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Kinds of undergrowth. */
export const PLANT = { pampas: 0, bamboo: 1, fern: 2, grass: 3, flowers: 4, ginger: 5, thicket: 6 } as const;
