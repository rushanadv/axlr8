import type { GameMode, LapResult } from '../types';

import { bestLapKey, bestSplitsKey } from '../tracks';

export const COUNTDOWN_STEP_MS = 1000;
export const COUNTDOWN_TOTAL_MS = COUNTDOWN_STEP_MS * 3;

export interface FlowCallbacks {
  onModeChange?: (mode: GameMode, prev: GameMode) => void;
  /** Called with 3, 2, 1 during countdown and 0 right as 'GO' starts racing. */
  onCountdownStep?: (step: number) => void;
  onLapComplete?: (result: LapResult) => void;
}

export interface FlowSnapshot {
  mode: GameMode;
  countdownStep: number; // 3, 2, 1, or 0 for GO flash
  goFlashMs: number;
  lapTimeMs: number;
  splitsMs: number[];
  topSpeedKmh: number;
  bestLapMs: number | null;
  bestSplitsMs: number[] | null;
  splitDeltaMs: number | null;
  lastResult: LapResult | null;
}

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

function parseBestLap(trackId: string): number | null {
  const raw = readStorage(bestLapKey(trackId));
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseBestSplits(trackId: string): number[] | null {
  const raw = readStorage(bestSplitsKey(trackId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)) {
      return parsed;
    }
  } catch {
    // Corrupt value ignored safely.
  }
  return null;
}

export class GameFlow {
  private mode: GameMode = 'lot';
  private pausedFrom: 'lot' | 'countdown' | 'racing' = 'racing';
  private countdownElapsedMs = 0;
  private lastCountdownStep = -1;
  private goFlashMs = 0;
  private lapTimeMs = 0;
  private splitsMs: number[] = [];
  private topSpeedKmh = 0;
  private splitDeltaMs: number | null = null;
  private bestLapMs: number | null = null;
  private bestSplitsMs: number[] | null = null;
  private lastResult: LapResult | null = null;
  private readonly callbacks: FlowCallbacks;

  constructor(private readonly trackId: string, callbacks: FlowCallbacks = {}) {
    this.callbacks = callbacks;
    this.bestLapMs = parseBestLap(trackId);
    this.bestSplitsMs = parseBestSplits(trackId);
  }

  /** `quick` counts one beat instead of three, for going straight back out. */
  startRace(quick = false): void {
    this.resetRunMetrics();
    const from = quick ? 1 : 3;
    this.countdownElapsedMs = COUNTDOWN_TOTAL_MS - from * COUNTDOWN_STEP_MS;
    this.lastCountdownStep = from;
    this.setMode('countdown');
    this.callbacks.onCountdownStep?.(from);
  }

  /** In the car park, before the lap. */
  enterLot(): void {
    this.resetRunMetrics();
    this.setMode('lot');
  }

  /** The clock starts as the car rolls over the line. A drive without a finish has no GO. */
  startRolling(go = true): void {
    this.resetRunMetrics();
    if (go) this.goFlashMs = 750;
    this.setMode('racing');
    if (go) this.callbacks.onCountdownStep?.(0);
  }

  pause(): void {
    if (this.mode !== 'racing' && this.mode !== 'countdown' && this.mode !== 'lot') return;
    this.pausedFrom = this.mode;
    this.setMode('paused');
  }

  resume(): void {
    if (this.mode !== 'paused') return;
    this.setMode(this.pausedFrom);
  }

  togglePause(): void {
    if (this.mode === 'paused') {
      this.resume();
    } else {
      this.pause();
    }
  }

  /** Advance timers by dtMs (milliseconds). */
  update(dtMs: number, speedKmh = 0): void {
    const dt = Math.max(0, Math.min(dtMs, 100));

    if (this.mode === 'countdown') {
      this.countdownElapsedMs += dt;
      if (this.countdownElapsedMs >= COUNTDOWN_TOTAL_MS) {
        this.lastCountdownStep = 0;
        this.goFlashMs = 750;
        this.setMode('racing');
        this.callbacks.onCountdownStep?.(0);
      } else {
        const remaining = COUNTDOWN_TOTAL_MS - this.countdownElapsedMs;
        const step = Math.ceil(remaining / COUNTDOWN_STEP_MS);
        if (step !== this.lastCountdownStep && step >= 1 && step <= 3) {
          this.lastCountdownStep = step;
          this.callbacks.onCountdownStep?.(step);
        }
      }
      return;
    }

    if (this.mode === 'racing') {
      this.lapTimeMs += dt;
      if (speedKmh > this.topSpeedKmh) {
        this.topSpeedKmh = speedKmh;
      }
      if (this.goFlashMs > 0) {
        this.goFlashMs = Math.max(0, this.goFlashMs - dt);
      }
    }
  }

  /**
   * Call when the car crosses a checkpoint or finish line.
   * Returns delta in ms against stored best split (negative = ahead/faster) or null.
   */
  recordCheckpoint(isFinish: boolean): { splitMs: number; deltaMs: number | null; result: LapResult | null } {
    const splitMs = Math.round(this.lapTimeMs);
    const splitPos = this.splitsMs.length;
    this.splitsMs.push(splitMs);

    const bestAtPos = this.bestSplitsMs && splitPos < this.bestSplitsMs.length
      ? this.bestSplitsMs[splitPos]
      : null;
    const deltaMs = bestAtPos !== null ? splitMs - bestAtPos : null;
    this.splitDeltaMs = deltaMs;

    if (!isFinish) {
      return { splitMs, deltaMs, result: null };
    }

    const lapTimeMs = Math.round(this.lapTimeMs);
    const isNewBest = this.bestLapMs === null || lapTimeMs < this.bestLapMs;

    if (isNewBest) {
      this.bestLapMs = lapTimeMs;
      this.bestSplitsMs = this.splitsMs.slice();
      writeStorage(bestLapKey(this.trackId), String(lapTimeMs));
      writeStorage(bestSplitsKey(this.trackId), JSON.stringify(this.bestSplitsMs));
    }

    const result: LapResult = {
      lapTimeMs,
      bestTimeMs: this.bestLapMs,
      isNewBest,
      splitsMs: this.splitsMs.slice(),
      topSpeedKmh: Math.round(this.topSpeedKmh),
    };
    this.lastResult = result;
    this.goFlashMs = 0;
    this.setMode('results');
    this.callbacks.onLapComplete?.(result);

    return { splitMs, deltaMs, result };
  }

  getMode(): GameMode {
    return this.mode;
  }

  getBestLapMs(): number | null {
    return this.bestLapMs;
  }

  getBestSplits(): number[] | null {
    return this.bestSplitsMs ? this.bestSplitsMs.slice() : null;
  }

  getSnapshot(): FlowSnapshot {
    return {
      mode: this.mode,
      countdownStep: this.lastCountdownStep,
      goFlashMs: this.goFlashMs,
      lapTimeMs: this.lapTimeMs,
      splitsMs: this.splitsMs.slice(),
      topSpeedKmh: this.topSpeedKmh,
      bestLapMs: this.bestLapMs,
      bestSplitsMs: this.bestSplitsMs ? this.bestSplitsMs.slice() : null,
      splitDeltaMs: this.splitDeltaMs,
      lastResult: this.lastResult,
    };
  }

  private resetRunMetrics(): void {
    this.lapTimeMs = 0;
    this.splitsMs = [];
    this.topSpeedKmh = 0;
    this.splitDeltaMs = null;
    this.goFlashMs = 0;
    this.lastCountdownStep = -1;
    this.countdownElapsedMs = 0;
  }

  private setMode(next: GameMode): void {
    if (next === this.mode) return;
    const prev = this.mode;
    this.mode = next;
    this.callbacks.onModeChange?.(next, prev);
  }
}

export function formatLapTime(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const mins = Math.floor(safe / 60000);
  const secs = Math.floor((safe % 60000) / 1000);
  const millis = safe % 1000;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

export function formatDelta(deltaMs: number): string {
  const sign = deltaMs <= 0 ? '-' : '+';
  return `${sign}${(Math.abs(deltaMs) / 1000).toFixed(2)}s`;
}
