/** What the player has set, remembered between visits. */
export interface Options {
  /** Car sound, 0..1. */
  volume: number;
  units: 'kmh' | 'mph';
  /** Camera shake, motion blur and the pause screen's camera move. Null follows the device's reduced-motion setting. */
  motion: boolean | null;
  quality: 'high' | 'low';
  transmission: 'auto' | 'manual';
  /** Time of day: it passes while driving, or stands still. */
  light: 'moving' | 'morning' | 'sunset' | 'night';
}

/** In the order the button on the driving screen goes through them, with what they are called. */
export const LIGHTS: ReadonlyArray<readonly [Options['light'], string]> = [['moving', 'Passing'], ['morning', 'Morning'], ['sunset', 'Sunset'], ['night', 'Night']];

export function nextLight(now: Options['light']): Options['light'] {
  return LIGHTS[(LIGHTS.findIndex(([id]) => id === now) + 1) % LIGHTS.length][0];
}

const KEY = 'axlr8.options';
const DEFAULTS: Options = { volume: 0.8, units: 'kmh', motion: null, quality: 'high', transmission: 'auto', light: 'moving' };

export function loadOptions(): Options {
  try {
    // The gearbox goes under a new name: what was stored as `transmission` was often a manual box nobody could switch back
    const o = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Options & { gearbox: string }>;
    return {
      volume: typeof o.volume === 'number' && o.volume >= 0 && o.volume <= 1 ? o.volume : DEFAULTS.volume,
      units: o.units === 'mph' ? 'mph' : 'kmh',
      motion: typeof o.motion === 'boolean' ? o.motion : null,
      quality: o.quality === 'low' ? 'low' : 'high',
      transmission: o.gearbox === 'manual' ? 'manual' : 'auto',
      light: o.light === 'morning' || o.light === 'sunset' || o.light === 'night' ? o.light : 'moving',
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveOptions(o: Options): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...o, transmission: undefined, gearbox: o.transmission }));
  } catch {
    // Not remembered next time; the choice still applies now
  }
}
