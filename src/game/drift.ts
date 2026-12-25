import type { CarState } from '../types';

const KEY = 'axlr8.drift';
const LINK = 1.3; // seconds you may drive straight and still carry the same drift on

export interface DriftView {
  /** Points in the drift being held, before it is banked. */
  points: number;
  times: number;
  total: number;
  /** Set for a moment after a drift ends. */
  note: 'banked' | 'lost' | null;
}

/** Points for sliding: more for angle and speed, multiplied the longer it is kept up, and lost by hitting something. */
export class DriftScore {
  private points = 0;
  private held = 0;
  private rest = 0;
  private total = 0;
  private note: DriftView['note'] = null;
  private noteFor = 0;
  private last = 0;
  private best: number;

  constructor(private readonly track: string) {
    this.best = 0;
    try {
      const all = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
      const n = all?.[track];
      if (typeof n === 'number' && n > 0 && Number.isFinite(n)) this.best = n;
    } catch {
      // Start from nothing
    }
  }

  reset(): void {
    this.points = this.held = this.rest = this.total = this.noteFor = this.last = 0;
    this.note = null;
  }

  update(car: CarState, hit: number, dt: number): void {
    this.noteFor -= dt;
    if (this.noteFor <= 0) this.note = null;
    if (hit > 0.15 && this.points > 0) {
      this.end('lost');
      return;
    }
    if (car.drifting && car.speedKmh > 35) {
      this.held += dt;
      this.rest = 0;
      this.points += Math.min(1, Math.abs(car.slipAngle)) * car.speedKmh * dt * 6;
    } else if (this.points > 0) {
      this.rest += dt;
      if (this.rest > LINK) this.end('banked');
    }
  }

  private end(how: 'banked' | 'lost'): void {
    const worth = Math.round(this.points * this.times());
    // A twitch is not a drift
    if (worth >= 60) {
      if (how === 'banked') this.total += worth;
      this.last = worth;
      this.note = how;
      this.noteFor = 1.4;
    }
    this.points = this.held = this.rest = 0;
  }

  private times(): number {
    return Math.min(5, 1 + Math.floor(this.held / 1.4));
  }

  view(): DriftView {
    if (this.note && this.points < 10) return { points: this.last, times: 1, total: this.total, note: this.note };
    return { points: Math.round(this.points), times: this.times(), total: this.total, note: null };
  }

  /** Banks what is left and says how the lap went. */
  finish(): { total: number; best: number; isBest: boolean } {
    if (this.points > 0) this.end('banked');
    const isBest = this.total > this.best;
    if (isBest) {
      this.best = this.total;
      try {
        const all = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
        localStorage.setItem(KEY, JSON.stringify({ ...all, [this.track]: this.best }));
      } catch {
        // Not remembered next time
      }
    }
    return { total: this.total, best: this.best, isBest };
  }
}
