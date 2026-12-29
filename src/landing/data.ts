import circuits from './circuits.json';

/** Measured by driving the game's own physics: see scripts/lap-data.ts. */
export interface Circuit {
  metres: number;
  laps: Record<string, number>;
  /** x, z every 16 m, and when the Meridian GT passes each. */
  points: number[];
  times: number[];
  heights?: number[];
  streets: Array<{ name: string; at: number; length: number }>;
}
export interface CarFigures {
  to100: number;
  to200: number;
  top: number;
  to400: number;
  v400: number;
  /** Metres covered at every tenth of a second from a standing start. */
  run: number[];
}

export const CIRCUITS = circuits.tracks as unknown as Record<string, Circuit>;
export const FIGURES = circuits.cars as unknown as Record<string, CarFigures>;

export const CARS = [
  { id: 'gt', name: 'Meridian GT', about: 'Turbo flat-six, all-wheel drive. Planted and quick.' },
  { id: 'wedge', name: 'Wedge 88', about: 'V8, rear-wheel drive. Loose and loud.' },
  { id: 'apex', name: 'Apex GT90', about: 'Race car, rear-wheel drive. Huge grip, and it bites if you are clumsy.' },
  { id: 'strada', name: 'Strada V12', about: 'Mid-engine V12, rear-wheel drive. High-revving and relentless.' },
  { id: 'rally', name: 'Corsa RS', about: 'Turbo inline-five, all-wheel drive. Short gears, huge punch.' },
];

export const lapTime = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;

const NS = 'http://www.w3.org/2000/svg';
export function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, parent?: Element): SVGElementTagNameMap[K] {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  parent?.append(el);
  return el;
}
