import * as THREE from 'three';
import { SUN_DIR, sunUniforms } from './atmosphere';

type Rgb = readonly [number, number, number];

/** The light at one moment of the day. */
interface Hour {
  /** Seconds of driving until the next one. */
  lasts: number;
  /** Where the sun stands, or the moon after dark: compass bearing and height in degrees. */
  bearing: number;
  height: number;
  light: Rgb;
  high: Rgb;
  mid: Rgb;
  low: Rgb;
  /** Around the sun, near the horizon and close to it. */
  glow: Rgb;
  halo: Rgb;
  cloudLit: Rgb;
  cloudDark: Rgb;
  mist: Rgb;
  mistLit: Rgb;
  /** Share of a bright morning's light that comes from the whole sky. */
  sky: Rgb;
  /** 0 by day, 1 when headlights, windows and stars are out. */
  night: number;
}

const MORNING: Hour = {
  lasts: 150, bearing: 115, height: 27, light: [4.6, 3.68, 2.576],
  high: [0.085, 0.21, 0.5], mid: [0.25, 0.44, 0.72], low: [0.66, 0.74, 0.8], glow: [1, 0.56, 0.24], halo: [1, 0.8, 0.52],
  cloudLit: [1.18, 1.02, 0.84], cloudDark: [0.46, 0.5, 0.6], mist: [0.57, 0.64, 0.71], mistLit: [1, 0.82, 0.62], sky: [1, 1, 1], night: 0,
};
const SUNSET: Hour = {
  lasts: 55, bearing: 261, height: 6, light: [4.2, 1.75, 0.6],
  high: [0.07, 0.12, 0.3], mid: [0.34, 0.29, 0.4], low: [0.92, 0.52, 0.32], glow: [1.25, 0.46, 0.12], halo: [1.2, 0.62, 0.26],
  cloudLit: [1.3, 0.62, 0.36], cloudDark: [0.32, 0.25, 0.33], mist: [0.54, 0.42, 0.4], mistLit: [1.1, 0.58, 0.3], sky: [0.72, 0.62, 0.64], night: 0.25,
};
const NIGHT: Hour = {
  lasts: 200, bearing: 150, height: 38, light: [0.52, 0.72, 1.08],
  high: [0.01, 0.018, 0.046], mid: [0.024, 0.043, 0.094], low: [0.07, 0.1, 0.165], glow: [0.02, 0.03, 0.05], halo: [0.05, 0.07, 0.1],
  cloudLit: [0.12, 0.155, 0.23], cloudDark: [0.03, 0.043, 0.075], mist: [0.06, 0.084, 0.13], mistLit: [0.11, 0.14, 0.2], sky: [0.15, 0.2, 0.3], night: 1,
};

/** One day, which starts over when it is done. Sun and moon change places while neither gives any light. */
const DAY: readonly Hour[] = [
  MORNING,
  {
    ...MORNING, lasts: 110, bearing: 180, height: 46, light: [4.9, 4.4, 3.75], high: [0.07, 0.2, 0.52], low: [0.62, 0.76, 0.88],
    glow: [0.7, 0.5, 0.3], cloudLit: [1.2, 1.14, 1.05], mist: [0.6, 0.68, 0.76], mistLit: [0.95, 0.88, 0.76], sky: [1.08, 1.06, 1.02],
  },
  {
    ...MORNING, lasts: 100, bearing: 244, height: 17, light: [4.5, 2.75, 1.35], high: [0.08, 0.17, 0.42], mid: [0.3, 0.4, 0.6], low: [0.84, 0.7, 0.58],
    glow: [1.2, 0.56, 0.2], halo: [1.1, 0.76, 0.42], cloudLit: [1.3, 0.92, 0.62], mistLit: [1.1, 0.74, 0.46], sky: [0.9, 0.84, 0.84],
  },
  SUNSET,
  {
    ...SUNSET, lasts: 30, bearing: 264, height: 4.5, light: [0, 0, 0], high: [0.03, 0.045, 0.14], mid: [0.12, 0.11, 0.24], low: [0.5, 0.26, 0.24], glow: [0.7, 0.24, 0.1], halo: [0, 0, 0],
    cloudLit: [0.5, 0.24, 0.26], cloudDark: [0.1, 0.09, 0.17], mist: [0.2, 0.17, 0.25], mistLit: [0.42, 0.24, 0.22], sky: [0.33, 0.32, 0.42], night: 0.75,
  },
  { ...NIGHT, lasts: 1, bearing: 264, height: 4.5, light: [0, 0, 0], glow: [0, 0, 0], halo: [0, 0, 0], mid: [0.04, 0.06, 0.13], low: [0.11, 0.115, 0.19], sky: [0.19, 0.22, 0.32] },
  { ...NIGHT, lasts: 30, bearing: 128, height: 30, light: [0, 0, 0], glow: [0, 0, 0], halo: [0, 0, 0], mid: [0.04, 0.06, 0.13], low: [0.11, 0.115, 0.19], sky: [0.19, 0.22, 0.32] },
  NIGHT,
  { ...NIGHT, lasts: 1, bearing: 200, height: 30, light: [0, 0, 0], glow: [0, 0, 0], halo: [0, 0, 0], mid: [0.05, 0.065, 0.13], low: [0.16, 0.13, 0.18], sky: [0.21, 0.23, 0.33], night: 0.9 },
  {
    ...NIGHT, lasts: 35, bearing: 96, height: 4.5, light: [0, 0, 0], glow: [0, 0, 0], halo: [0, 0, 0], mid: [0.05, 0.065, 0.13], low: [0.16, 0.13, 0.18],
    sky: [0.21, 0.23, 0.33], night: 0.9,
  },
  {
    ...MORNING, lasts: 70, bearing: 99, height: 8, light: [3, 1.5, 0.72], high: [0.07, 0.13, 0.34], mid: [0.26, 0.3, 0.5], low: [0.78, 0.56, 0.5],
    glow: [1.1, 0.5, 0.24], cloudLit: [1.2, 0.72, 0.56], cloudDark: [0.32, 0.3, 0.42], mist: [0.48, 0.46, 0.54], mistLit: [1.05, 0.66, 0.46], sky: [0.66, 0.64, 0.74], night: 0.15,
  },
];

/** When the day is made to stand still. */
export const MOMENTS = { morning: 0, sunset: 350, night: 540 } as const;
export type Moment = keyof typeof MOMENTS;

const COLOURS = {
  light: sunUniforms.uSunColor, high: sunUniforms.uSkyHigh, mid: sunUniforms.uSkyMid, low: sunUniforms.uSkyLow, glow: sunUniforms.uSkyGlow, halo: sunUniforms.uSkyHalo,
  cloudLit: sunUniforms.uCloudLit, cloudDark: sunUniforms.uCloudDark, mist: sunUniforms.uMistCool, mistLit: sunUniforms.uMistLit, sky: sunUniforms.uSkyShare,
} as const;
const DAY_LENGTH = DAY.reduce((sum, h) => sum + h.lasts, 0);

/** Moves the sun and mixes the sky's colours. Everything in the world takes its light from these. */
export class Daytime {
  /** Seconds into the day. */
  private at = 0;
  /** Where the sun is now. SUN_DIR follows it in small steps, each time the shadows are drawn. */
  readonly way = SUN_DIR.clone();

  constructor() {
    this.set(0);
  }

  set(at: number): void {
    this.at = ((at % DAY_LENGTH) + DAY_LENGTH) % DAY_LENGTH;
    let i = 0;
    let t = this.at;
    while (t >= DAY[i].lasts) t -= DAY[i++].lasts;
    const [a, b] = [DAY[i], DAY[(i + 1) % DAY.length]];
    const k = t / a.lasts;
    for (const key of Object.keys(COLOURS) as Array<keyof typeof COLOURS>) {
      const [p, q] = [a[key], b[key]];
      COLOURS[key].value.set(p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k, p[2] + (q[2] - p[2]) * k);
    }
    sunUniforms.uNight.value = a.night + (b.night - a.night) * k;
    const bearing = THREE.MathUtils.degToRad(a.bearing + (b.bearing - a.bearing) * k);
    const height = THREE.MathUtils.degToRad(a.height + (b.height - a.height) * k);
    this.way.set(Math.sin(bearing) * Math.cos(height), Math.sin(height), -Math.cos(bearing) * Math.cos(height));
  }

  now(): number {
    return this.at;
  }

  advance(dt: number): void {
    this.set(this.at + dt);
  }

  /** What a clock would say: the day begins at half past seven. */
  clock(): string {
    // Hours on the clock at each of the moments above
    const hours = [7.5, 12, 15.75, 17, 17.6, 18, 18.02, 18.5, 28.4, 28.42, 29.2, 31.5];
    let i = 0;
    let t = this.at;
    while (t >= DAY[i].lasts) t -= DAY[i++].lasts;
    const h = hours[i] + ((hours[i + 1] - hours[i]) * t) / DAY[i].lasts;
    const five = Math.floor((h % 24) * 12) * 5;
    return `${String(Math.floor(five / 60)).padStart(2, '0')}:${String(five % 60).padStart(2, '0')}`;
  }
}
