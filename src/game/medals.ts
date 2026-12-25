import par from './parTimes.json';

export type Medal = 'gold' | 'silver' | 'bronze';

/** Gold is the computer driver's clean lap in the same car. The others leave room for mistakes. */
const SLACK: ReadonlyArray<readonly [Medal, number]> = [['gold', 1], ['silver', 1.07], ['bronze', 1.2]];
const KEY = 'axlr8.laps';

type Table = Record<string, Record<string, number>>;

export function medalTime(track: string, car: string, medal: Medal): number {
  const seconds = (par as Table)[track]?.[car] ?? 90;
  return Math.round(seconds * SLACK.find(([m]) => m === medal)![1] * 10) * 100;
}

export function medalFor(track: string, car: string, ms: number | null): Medal | null {
  if (ms === null) return null;
  return SLACK.find(([m]) => ms <= medalTime(track, car, m))?.[0] ?? null;
}

/** The medal to go for next, or null once gold is won. */
export function nextMedal(track: string, car: string, ms: number | null): { medal: Medal; ms: number } | null {
  const won = medalFor(track, car, ms);
  const next = won === null ? 'bronze' : won === 'bronze' ? 'silver' : won === 'silver' ? 'gold' : null;
  return next && { medal: next, ms: medalTime(track, car, next) };
}

function readLaps(): Table {
  try {
    const t = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown;
    return t && typeof t === 'object' && !Array.isArray(t) ? (t as Table) : {};
  } catch {
    return {};
  }
}

/** Best lap with one particular car: medals are won per car. */
export function carBest(track: string, car: string): number | null {
  const ms = readLaps()[track]?.[car];
  return typeof ms === 'number' && ms > 0 && Number.isFinite(ms) ? ms : null;
}

export function saveCarLap(track: string, car: string, ms: number): void {
  const best = carBest(track, car);
  if (best !== null && best <= ms) return;
  const laps = readLaps();
  laps[track] = { ...laps[track], [car]: ms };
  try {
    localStorage.setItem(KEY, JSON.stringify(laps));
  } catch {
    // Not remembered next time
  }
}

/** A friend's time from the address, e.g. ?beat=83210. Anything that is not a believable lap is ignored. */
export function challengeFrom(params: URLSearchParams): number | null {
  const raw = params.get('beat') ?? '';
  if (!/^\d{5,6}$/.test(raw)) return null;
  const ms = Number(raw);
  return ms >= 40_000 && ms <= 600_000 ? ms : null;
}

export function challengeLink(track: string, car: string, ms: number): string {
  const url = new URL('./play.html', location.href);
  url.search = new URLSearchParams({ track, car, beat: String(ms) }).toString();
  return url.href;
}
