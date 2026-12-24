/** The places you can race. Shared by the landing page and the game. */
export interface TrackInfo {
  id: string;
  name: string;
  /** Map data file in public/. */
  file: string;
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

export const TRACKS: readonly TrackInfo[] = [
  {
    id: 'marina-bay',
    name: 'Marina Bay',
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
    file: 'orchard.json',
    km: 3.6,
    blurb: 'Flat out between the malls, tight on the way back.',
    about: 'Flat out down the shopping street under the rain trees. Penang Road and Somerset Road bring you back through the bends.',
    banner: 'ORCHARD ROAD',
    palms: 0,
  },
  {
    id: 'chinatown',
    name: 'Chinatown',
    file: 'chinatown.json',
    km: 2.8,
    blurb: 'The narrowest lap, between rows of shophouses.',
    about: 'The narrowest lap. Shophouses crowd South Bridge Road and Neil Road, then Eu Tong Sen Street opens up for one long pull.',
    banner: 'CHINATOWN',
    palms: 0.15,
  },
  {
    id: 'toa-payoh',
    name: 'Toa Payoh',
    file: 'toa-payoh.json',
    km: 3.8,
    blurb: 'Fast sweeping bends past the housing blocks.',
    about: 'Singapore as most people live it. Lorong 6 is one long bend that you can hold almost flat, with housing blocks on both sides.',
    banner: 'TOA PAYOH',
    palms: 0.05,
  },
];

export function trackById(id: string | null): TrackInfo {
  return TRACKS.find((t) => t.id === id) ?? TRACKS[0];
}

/** Marina Bay keeps the key it had before there was a choice of tracks. */
export function bestLapKey(trackId: string): string {
  return trackId === 'marina-bay' ? 'axlr8_best_lap_ms_v3' : `axlr8_best_lap_ms_v3_${trackId}`;
}
export function bestSplitsKey(trackId: string): string {
  return trackId === 'marina-bay' ? 'axlr8_best_splits_v3' : `axlr8_best_splits_v3_${trackId}`;
}
