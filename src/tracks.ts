/** The places you can race. Shared by the landing page and the game. */
export interface TrackInfo {
  id: string;
  name: string;
  /** Map data file in public/. */
  file: string;
  country: string;
  /** Lap length in km, as built from the map. */
  km: number;
  /** One line on what the lap is like. */
  blurb: string;
  /** Longer description for the landing page. */
  about: string;
}

/** The first is the one you get without choosing. */
export const TRACKS: readonly TrackInfo[] = [
  {
    id: 'fuji',
    name: 'Lake Kawaguchi',
    country: 'Japan',
    file: 'fuji.json',
    km: 22.4,
    blurb: 'All the way round the lake at the foot of Mt Fuji.',
    about: 'One 22 km lap at the foot of Mt Fuji: the lake shore, hairpins up to a pass, and the town below it.',
  },
];

export function trackById(id: string | null): TrackInfo {
  return TRACKS.find((t) => t.id === id) ?? TRACKS[0];
}

export const bestLapKey = (trackId: string): string => `axlr8_best_lap_ms_v4_${trackId}`;
export const bestSplitsKey = (trackId: string): string => `axlr8_best_splits_v4_${trackId}`;
