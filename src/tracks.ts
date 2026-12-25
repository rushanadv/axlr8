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
  /** Text on the lamp-post banners. */
  banner: string;
  /** Share of street trees that are palms, 0..1, where the street name does not decide it. */
  palms: number;
}

/** In the order they are shown. The first is the one you get without choosing. */
export const TRACKS: readonly TrackInfo[] = [
  {
    id: 'hakone',
    name: 'Hakone',
    country: 'Japan',
    file: 'hakone.json',
    km: 5.2,
    blurb: 'A mountain lap: hairpins, a tunnel and a long climb from the lake.',
    about: 'Down through the forest from the hot springs to Lake Ashi, then all the way back up. Hairpins, a tunnel, and Mt Fuji over the far ridge.',
    banner: 'HAKONE',
    palms: 0,
  },
  {
    id: 'marina-bay',
    name: 'Marina Bay',
    country: 'Singapore',
    file: 'city.json',
    km: 3.7,
    blurb: 'Two bridges and long waterfront straights.',
    about: 'Cross the Esplanade Bridge, run past the towers on Collyer Quay, then swing round Marina Bay Sands and back over the water.',
    banner: 'MARINA BAY',
    palms: 0,
  },
  {
    id: 'orchard',
    name: 'Orchard Road',
    country: 'Singapore',
    file: 'orchard.json',
    km: 3.6,
    blurb: 'Flat out between the malls, tight on the way back.',
    about: 'Flat out down the shopping street under the rain trees. Penang Road and Somerset Road bring you back through the bends.',
    banner: 'ORCHARD ROAD',
    palms: 0,
  },
];

export function trackById(id: string | null): TrackInfo {
  return TRACKS.find((t) => t.id === id) ?? TRACKS[0];
}

/** Marina Bay keeps the key it had before there was a choice of tracks. */
export function bestLapKey(trackId: string): string {
  return trackId === 'marina-bay' ? 'axlr8_best_lap_ms_v4' : `axlr8_best_lap_ms_v4_${trackId}`;
}
export function bestSplitsKey(trackId: string): string {
  return trackId === 'marina-bay' ? 'axlr8_best_splits_v4' : `axlr8_best_splits_v4_${trackId}`;
}
