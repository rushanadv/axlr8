import type { GameMode, LapResult } from '../types';

import { bestLapKey, bestSplitsKey } from '../tracks';

const INTRO_SEEN_SESSION_KEY = 'axlr8_intro_seen';

export const INTRO_DURATION_MS = 2000;
export const COUNTDOWN_STEP_MS = 1000;
export const COUNTDOWN_TOTAL_MS = COUNTDOWN_STEP_MS * 3;

export interface FlowCallbacks {
  onModeChange?: (mode: GameMode, prev: GameMode) => void;
  /** Called with 3, 2, 1 during countdown and 0 right as 'GO' starts racing. */
  onCountdownStep?: (step: number) => void;
  onIntroProgress?: (progress: number) => void;
  onLapComplete?: (result: LapResult) => void;
}

export interface FlowSnapshot {
  mode: GameMode;
  introProgress: number;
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

function readStorage(storage: 'local' | 'session', key: string): string | null {
  try {
    const store = storage === 'local' ? window.localStorage : window.sessionStorage;
    return store.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(storage: 'local' | 'session', key: string, value: string): void {
  try {
    const store = storage === 'local' ? window.localStorage : window.sessionStorage;
    store.setItem(key, value);
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

function parseBestLap(trackId: string): number | null {
  const raw = readStorage('local', bestLapKey(trackId));
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseBestSplits(trackId: string): number[] | null {
  const raw = readStorage('local', bestSplitsKey(trackId));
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
  private mode: GameMode = 'title';
  private pausedFrom: 'countdown' | 'racing' = 'racing';
  private introElapsedMs = 0;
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

  /** Should be called once at startup after UI/scene are wired. */
  startInitial(): GameMode {
    const forceIntro = new URLSearchParams(window.location.search).get('intro') === '1';
    const seenIntro = readStorage('session', INTRO_SEEN_SESSION_KEY) === '1';

    if (forceIntro || !seenIntro) {
      writeStorage('session', INTRO_SEEN_SESSION_KEY, '1');
      this.introElapsedMs = 0;
      this.setMode('intro');
      this.callbacks.onIntroProgress?.(0);
    } else {
      this.setMode('title');
    }
    return this.mode;
  }

  replayIntro(): void {
    this.introElapsedMs = 0;
    this.goFlashMs = 0;
    this.setMode('intro');
    this.callbacks.onIntroProgress?.(0);
  }

  skipIntro(): void {
    if (this.mode !== 'intro') return;
    this.introElapsedMs = INTRO_DURATION_MS;
    this.callbacks.onIntroProgress?.(1);
    this.setMode('title');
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

  pause(): void {
    if (this.mode !== 'racing' && this.mode !== 'countdown') return;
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
    } else if (this.mode === 'racing' || this.mode === 'countdown') {
      this.pause();
    }
  }

  returnToTitle(): void {
    this.resetRunMetrics();
    this.setMode('title');
  }

  /** Advance timers by dtMs (milliseconds). */
  update(dtMs: number, speedKmh = 0): void {
    const dt = Math.max(0, Math.min(dtMs, 100));

    if (this.mode === 'intro') {
      this.introElapsedMs += dt;
      const progress = Math.min(1, this.introElapsedMs / INTRO_DURATION_MS);
      this.callbacks.onIntroProgress?.(progress);
      if (progress >= 1) {
        this.setMode('title');
      }
      return;
    }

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
      writeStorage('local', bestLapKey(this.trackId), String(lapTimeMs));
      writeStorage('local', bestSplitsKey(this.trackId), JSON.stringify(this.bestSplitsMs));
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
      introProgress: Math.min(1, this.introElapsedMs / INTRO_DURATION_MS),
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
