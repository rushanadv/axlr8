import { CAR_SPECS } from '../car/specs';
import type { CarInput, CarState, CheckpointDef, CityData, GameMode, LapResult, QualityTier } from '../types';
import { formatDelta, formatLapTime, type FlowSnapshot } from '../game/flow';
import type { DriftView } from '../game/drift';
import type { Medal } from '../game/medals';
import { PauseMenu, type MenuView } from './menu';
import type { NowPlaying } from '../music/player';
import type { Options } from '../options';
import { Climb } from './climb';
import { Minimap } from './minimap';
import { Dial } from './dial';
import type { TrackInfo } from '../tracks';
import { TouchControls } from './touch';
import circuits from '../landing/circuits.json';
import './hud.css';

export interface HudCallbacks {
  onToggleMusic: () => void;
  onOptions: (change: Partial<Options>) => void;
  /** The pause and options screen opened or closed. */
  onMenu: (open: boolean) => void;
  onSelectCar: (id: string) => void;
  onResume: () => void;
  onRestart: () => void;
  /** Back to the car park. */
  onQuit: () => void;
  onPause: () => void;
  onResetCar: () => void;
  onToggleQuality: () => void;
  onToggleMute: () => void;
  onShiftUp: () => void;
  onShiftDown: () => void;
  onShare: () => Promise<'copied' | 'shared' | 'failed'>;
}

/** What a player is going for on this track, in this car. */
export interface Goal {
  medal: Medal | null;
  next: { medal: Medal; ms: number } | null;
  /** A friend's time, from the link they sent. */
  challenge: number | null;
}

export interface LapExtras extends Goal {
  isNewMedal: boolean;
  drift: { total: number; best: number; isBest: boolean };
}

function medalDisc(medal: Medal | null): HTMLSpanElement {
  const disc = document.createElement('span');
  disc.className = `medal medal-${medal ?? 'none'}`;
  disc.setAttribute('aria-hidden', 'true');
  return disc;
}

export class HudController {
  private readonly root: HTMLElement;
  private readonly cityData: CityData;
  private readonly callbacks: HudCallbacks;
  private readonly minimap: Minimap;
  private readonly climb: Climb | null;
  private readonly touch: TouchControls;

  private readonly countdownEl: HTMLDivElement;
  private readonly countdownNumEl: HTMLDivElement;
  private readonly racingEl: HTMLDivElement;
  private readonly timerEl: HTMLDivElement;
  private readonly cpEl: HTMLSpanElement;
  private readonly cpTotalEl: HTMLSpanElement;
  private readonly bestLineEl: HTMLDivElement;
  private readonly deltaToastEl: HTMLDivElement;
  private readonly streetEl: HTMLDivElement;
  private readonly driftBadgeEl: HTMLDivElement;
  private readonly dial: Dial;
  private readonly hintsEl: HTMLDivElement;

  readonly menu: PauseMenu;
  private readonly musicEl = document.createElement('div');
  private units: Options['units'] = 'kmh';
  private bestMs: number | null = null;
  private shownCheckpoint = 1;
  private lastFlow: FlowSnapshot | null = null;
  private lastCar: CarState | null = null;
  private readonly resultsEl: HTMLDivElement;
  private readonly resultsTimeEl: HTMLDivElement;
  private readonly resultsBestBadgeEl: HTMLSpanElement;
  private readonly resultsBestTimeEl: HTMLSpanElement;
  private readonly resultsTopSpeedEl: HTMLSpanElement;
  private readonly resultsSplitsEl: HTMLDivElement;

  private readonly cardEl = document.createElement('div');
  private readonly goalEl = document.createElement('div');
  private readonly gapEl = document.createElement('span');
  private readonly resultsMedalEl = document.createElement('div');
  private readonly resultsDriftEl = document.createElement('span');
  private readonly shareBtn: HTMLButtonElement;
  private shownDrift = '';

  private readonly muteButtons: HTMLButtonElement[] = [];
  private readonly qualityButtons: HTMLButtonElement[] = [];

  private mode: GameMode = 'lot';
  private pausedInLot = false;
  private hudVisible = true;
  private driving = false;
  private readonly promptEl = document.createElement('div');
  private readonly fadeEl = document.createElement('div');
  private toastTimeout: number | null = null;
  private lastCountdownShown: number | null = null;
  private driveHintDismissed = false;
  private drivenMs = 0;
  private lastNowSec: number | null = null;

  constructor(root: HTMLElement, cityData: CityData, private readonly track: TrackInfo, music: HTMLElement, callbacks: HudCallbacks) {
    this.root = root;
    this.cityData = cityData;
    this.callbacks = callbacks;

    this.minimap = new Minimap(cityData);
    this.climb = cityData.mountain ? new Climb(cityData) : null;
    this.touch = new TouchControls({
      onShiftUp: () => this.callbacks.onShiftUp(),
      onShiftDown: () => this.callbacks.onShiftDown(),
    });
    if (this.touch.isTouchCapable()) {
      this.root.classList.add('hud-root-touch');
    }

    // 1. Countdown
    this.countdownEl = document.createElement('div');
    this.countdownEl.className = 'hud-countdown';
    this.countdownEl.hidden = true;
    this.countdownNumEl = document.createElement('div');
    this.countdownNumEl.className = 'countdown-num';
    this.countdownEl.append(this.countdownNumEl);

    // 2. Racing HUD
    this.racingEl = document.createElement('div');
    this.racingEl.className = 'hud-racing';
    this.racingEl.hidden = true;

    // Top-left timing cluster
    const tl = document.createElement('div');
    tl.className = 'hud-tl';
    const timingPlate = document.createElement('div');
    timingPlate.className = 'hud-timing-plate';

    this.timerEl = document.createElement('div');
    this.timerEl.className = 'hud-timer';
    this.timerEl.textContent = '00:00.000';

    const cpWrap = document.createElement('div');
    cpWrap.className = 'hud-cp';
    this.cpEl = document.createElement('span');
    this.cpEl.textContent = '01';
    this.cpTotalEl = document.createElement('span');
    this.cpTotalEl.className = 'hud-cp-total';
    this.cpTotalEl.textContent = ` / ${String(Math.max(1, cityData.checkpoints.length)).padStart(2, '0')}`;
    cpWrap.append(this.cpEl, this.cpTotalEl);

    this.gapEl.className = 'hud-gap';
    this.gapEl.hidden = true;
    timingPlate.append(this.timerEl, this.gapEl, cpWrap);

    this.bestLineEl = document.createElement('div');
    this.bestLineEl.className = 'hud-best-line';
    this.bestLineEl.hidden = true;

    this.deltaToastEl = document.createElement('div');
    this.deltaToastEl.className = 'hud-delta-toast';
    this.deltaToastEl.setAttribute('aria-live', 'polite');

    this.musicEl.className = 'hud-music';
    this.musicEl.hidden = true;
    tl.append(timingPlate, this.bestLineEl, this.musicEl, this.deltaToastEl);

    // Top-center street label
    const tc = document.createElement('div');
    tc.className = 'hud-tc';
    this.streetEl = document.createElement('div');
    this.streetEl.className = 'hud-street';
    this.streetEl.textContent = cityData.route[0].street;
    tc.append(this.streetEl);

    // Top-right compact controls
    const tr = document.createElement('div');
    tr.className = 'hud-tr';
    const muteBtn = this.makeCompactButton('M', 'SND', () => this.callbacks.onToggleMute(), 'Mute audio');
    const hudBtn = this.makeCompactButton('H', 'HUD', () => this.toggleHudVisible(), 'Hide HUD');
    const resetBtn = this.makeCompactButton('R', 'RST', () => this.callbacks.onResetCar(), 'Reset car');
    const pauseBtn = this.makeCompactButton('ESC', 'PAUSE', () => this.callbacks.onPause(), 'Pause game');
    const qualBtn = this.makeCompactButton('Q', 'HIGH', () => this.callbacks.onToggleQuality(), 'Toggle graphics quality');
    this.muteButtons.push(muteBtn);
    this.qualityButtons.push(qualBtn);
    tr.append(muteBtn, hudBtn, resetBtn, pauseBtn, qualBtn);

    // Bottom-right speed cluster
    const br = document.createElement('div');
    br.className = 'hud-br';

    this.driftBadgeEl = document.createElement('div');
    this.driftBadgeEl.className = 'hud-drift-badge';
    this.driftBadgeEl.textContent = 'DRIFT';

    this.dial = new Dial();
    br.append(this.driftBadgeEl, this.dial.element);

    // Subtle keycap hints (auto-fades after 6 s or once player accelerates)
    this.hintsEl = document.createElement('div');
    this.hintsEl.className = 'hud-hints';
    this.hintsEl.innerHTML =
      '<span><kbd>WASD</kbd>Drive</span>' +
      '<span><kbd>SPACE</kbd>Drift</span>' +
      '<span><kbd>R</kbd>Reset</span>' +
      '<span><kbd>T</kbd>Restart lap</span>';

    this.racingEl.append(tl, tc, tr, this.minimap.element, br, this.hintsEl);
    if (this.climb) this.racingEl.append(this.climb.element);

    this.promptEl.className = 'hud-prompt';
    this.promptEl.setAttribute('role', 'status');
    this.promptEl.hidden = true;
    this.fadeEl.className = 'hud-fade';
    this.fadeEl.hidden = true;
    this.cardEl.className = 'hud-card';
    this.cardEl.setAttribute('role', 'status');
    this.goalEl.className = 'hud-goal';
    this.root.append(this.fadeEl, this.cardEl, this.promptEl);

    // 3. Pause and options screen
    this.menu = new PauseMenu(track, music, {
      onClose: () => this.closeMenu(),
      onRestart: () => this.callbacks.onRestart(),
      onResetCar: () => this.callbacks.onResetCar(),
      onQuit: () => this.callbacks.onQuit(),
      onSelectCar: (id) => this.callbacks.onSelectCar(id),
      onToggleHud: () => this.toggleHudVisible(),
      onToggleMute: () => this.callbacks.onToggleMute(),
      onToggleMusic: () => this.callbacks.onToggleMusic(),
      onOptions: (change) => this.callbacks.onOptions(change),
    });
    this.menu.setHud(true);

    // 4. Results modal
    this.resultsEl = document.createElement('div');
    this.resultsEl.className = 'hud-modal';
    this.resultsEl.hidden = true;
    const resPanel = document.createElement('div');
    resPanel.className = 'modal-panel';

    const resHeadRow = document.createElement('div');
    resHeadRow.className = 'modal-head-row';
    const resTitle = document.createElement('div');
    resTitle.className = 'modal-title';
    resTitle.textContent = 'Lap Complete';
    this.resultsBestBadgeEl = document.createElement('span');
    this.resultsBestBadgeEl.className = 'badge-best';
    this.resultsBestBadgeEl.textContent = 'NEW BEST';
    this.resultsBestBadgeEl.hidden = true;
    resHeadRow.append(resTitle, this.resultsBestBadgeEl);

    this.resultsTimeEl = document.createElement('div');
    this.resultsTimeEl.className = 'results-time';
    this.resultsTimeEl.textContent = '00:00.000';

    const resStats = document.createElement('div');
    resStats.className = 'results-stats';
    const bestCell = document.createElement('div');
    bestCell.className = 'stat-cell';
    bestCell.innerHTML = '<span class="stat-label">BEST LAP</span>';
    this.resultsBestTimeEl = document.createElement('span');
    this.resultsBestTimeEl.className = 'stat-value';
    bestCell.append(this.resultsBestTimeEl);

    const speedCell = document.createElement('div');
    speedCell.className = 'stat-cell';
    speedCell.innerHTML = '<span class="stat-label">TOP SPEED</span>';
    this.resultsTopSpeedEl = document.createElement('span');
    this.resultsTopSpeedEl.className = 'stat-value';
    speedCell.append(this.resultsTopSpeedEl);
    const driftCell = document.createElement('div');
    driftCell.className = 'stat-cell';
    driftCell.innerHTML = '<span class="stat-label">DRIFT</span>';
    this.resultsDriftEl.className = 'stat-value';
    driftCell.append(this.resultsDriftEl);
    resStats.append(bestCell, speedCell, driftCell);
    this.resultsMedalEl.className = 'results-medal';

    this.resultsSplitsEl = document.createElement('div');
    this.resultsSplitsEl.className = 'results-splits';

    const resActions = document.createElement('div');
    resActions.className = 'modal-actions-grid';
    const againBtn = document.createElement('button');
    againBtn.type = 'button';
    againBtn.className = 'hud-btn hud-btn-primary hud-btn-full';
    againBtn.textContent = 'Race again';
    againBtn.addEventListener('click', () => this.callbacks.onRestart());
    const garageBtn = this.makeActionButton('Back to the garage', () => this.callbacks.onQuit());
    this.shareBtn = this.makeActionButton('Challenge a friend', () => {
      this.shareBtn.blur(); // so that Enter goes back to racing
      void this.callbacks.onShare().then((how) => {
        this.shareBtn.textContent = how === 'copied' ? 'Link copied' : how === 'failed' ? 'Could not copy the link' : 'Challenge a friend';
      });
    });
    resActions.append(againBtn, this.shareBtn, garageBtn);

    resPanel.append(resHeadRow, this.resultsTimeEl, this.resultsMedalEl, resStats, this.resultsSplitsEl, resActions);
    this.resultsEl.append(resPanel);

    // Mount all overlays into #ui-root (note #osm-credit sits outside #ui-root)
    this.root.append(
      this.racingEl,
      this.touch.element,
      this.countdownEl,
      this.menu.element,
      this.resultsEl,
    );
  }

  private makeCompactButton(
    keyText: string,
    labelText: string,
    onClick: () => void,
    ariaLabel: string,
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hud-btn hud-btn-compact';
    btn.setAttribute('aria-label', ariaLabel);
    const keySpan = document.createElement('span');
    keySpan.className = 'hud-key';
    keySpan.textContent = keyText;
    const labelSpan = document.createElement('span');
    labelSpan.className = 'hud-btn-label';
    labelSpan.textContent = labelText;
    btn.append(keySpan, labelSpan);
    btn.addEventListener('click', onClick);
    return btn;
  }

  private makeActionButton(label: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hud-btn';
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    return btn;
  }

  setMode(mode: GameMode, bestLapMs?: number | null): void {
    if (mode === 'paused' && this.mode !== 'paused') this.pausedInLot = this.mode === 'lot';
    this.mode = mode;
    this.cardEl.hidden = mode !== 'lot';
    if (mode === 'paused') this.openMenu();
    else if (this.menu.isOpen()) this.hideMenu();
    this.resultsEl.hidden = mode !== 'results';

    const showRacingHud = mode === 'countdown' || mode === 'racing' || (mode === 'lot' && this.driving);
    this.promptEl.hidden = mode !== 'lot';
    this.racingEl.hidden = !showRacingHud || !this.hudVisible;

    if (showRacingHud && this.hudVisible) {
      this.touch.show();
    } else {
      this.touch.hide();
    }

    if (mode !== 'countdown' && mode !== 'racing') {
      this.countdownEl.hidden = true;
      this.lastCountdownShown = null;
    }

    if (mode === 'countdown') {
      this.driveHintDismissed = false;
      this.drivenMs = 0;
      this.lastNowSec = null;
      this.timerEl.textContent = '00:00.000';
      this.deltaToastEl.classList.remove('is-visible');
    }

    if (bestLapMs !== undefined) {
      this.updateBestLapLabel(bestLapMs);
    }
  }

  /** In the car park the instruments come on with the engine. */
  setDriving(on: boolean): void {
    this.driving = on;
    this.promptEl.classList.toggle('is-driving', on);
    if (this.mode === 'lot') this.setMode('lot');
  }

  /** What can be done right now in the car park, and with which key. */
  setPrompt(rows: Array<[key: string, what: string]>): void {
    this.promptEl.replaceChildren(...rows.map(([key, what]) => {
      const row = document.createElement('span');
      if (key) {
        const cap = document.createElement('kbd');
        cap.textContent = key;
        row.append(cap);
      }
      row.append(what);
      return row;
    }));
    this.promptEl.classList.toggle('is-visible', rows.length > 0);
  }

  setFade(dark: number): void {
    this.fadeEl.hidden = dark <= 0.002;
    this.fadeEl.style.opacity = String(dark);
  }

  /** Clears everything away while the cars are looked at up close. */
  setGarage(open: boolean): void {
    this.cardEl.hidden = this.promptEl.hidden = open || this.mode !== 'lot';
  }

  /** The car in front of you in the car park. */
  setCard(id: string | null): void {
    const car = CAR_SPECS.find((c) => c.id === id);
    this.cardEl.classList.toggle('is-visible', car !== undefined);
    if (!car) return;
    const name = document.createElement('h2');
    name.textContent = car.name;
    const about = document.createElement('p');
    about.textContent = car.blurb;
    const m = circuits.cars[car.id];
    const top = this.units === 'mph' ? `${this.speed(m.top)} mph` : `${m.top} km/h`;
    const figures = document.createElement('dl');
    for (const [what, value] of [['0 to 100 km/h', `${m.to100.toFixed(1)} s`], ['Top speed', top]]) {
      const cell = document.createElement('div');
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = what;
      dd.textContent = value;
      cell.append(dt, dd);
      figures.append(cell);
    }
    this.cardEl.replaceChildren(name, about, figures, this.goalEl);
  }

  /** Pauses first when a lap is running, so that there is one way in. */
  openMenu(view?: MenuView): void {
    if (this.menu.isOpen()) return;
    const f = this.lastFlow;
    const paused = this.mode === 'paused' && !this.pausedInLot;
    this.resultsEl.hidden = true;
    this.menu.show({
      lap: paused ? { street: this.lastCar?.streetName ?? this.cityData.route[0].street, timeMs: f?.lapTimeMs ?? 0, checkpoint: this.shownCheckpoint, total: this.cityData.checkpoints.length, along: this.shownCheckpoint <= 1 && (this.lastCar?.along ?? 0) > this.cityData.routeLength * 0.97 ? 0 : (this.lastCar?.along ?? 0) } : null,
      bestMs: this.bestMs,
    }, view);
    this.callbacks.onMenu(true);
  }

  /** Back to where it was opened from. */
  closeMenu(): void {
    if (!this.menu.isOpen()) return;
    this.hideMenu();
    this.resultsEl.hidden = this.mode !== 'results';
    if (this.mode === 'paused') this.callbacks.onResume();
  }

  private hideMenu(): void {
    this.menu.hide();
    this.callbacks.onMenu(false);
  }

  setMusic(now: NowPlaying | null): void {
    this.musicEl.hidden = now === null;
    if (!now) return;
    this.musicEl.innerHTML = now.playing
      ? '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 1l9 5-9 5z" fill="currentColor"/></svg>'
      : '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 1h3v10H2zM7 1h3v10H7z" fill="currentColor"/></svg>';
    const text = document.createElement('span');
    text.textContent = now.title;
    this.musicEl.append(text);
  }

  setOptions(o: Options, motion: boolean): void {
    this.units = o.units;
    const manual = o.transmission === 'manual';
    this.dial.setUnits(o.units);
    this.dial.setManual(manual);
    this.touch.setManual(manual);
    this.hintsEl.innerHTML =
      '<span><kbd>WASD</kbd>Drive</span>' +
      '<span><kbd>SPACE</kbd>Drift</span>' +
      (manual ? '<span><kbd>O</kbd><kbd>K</kbd>Shift</span>' : '') +
      '<span><kbd>R</kbd>Reset</span>' +
      '<span><kbd>T</kbd>Restart lap</span>';
    this.menu.setOptions(o, motion);
  }

  private speed(kmh: number): number {
    return Math.round(this.units === 'mph' ? kmh * 0.621371 : kmh);
  }

  updateBestLapLabel(bestLapMs: number | null): void {
    this.bestMs = bestLapMs;
    if (bestLapMs !== null) {
      const formatted = formatLapTime(bestLapMs);
      this.bestLineEl.textContent = `BEST ${formatted}`;
      this.bestLineEl.hidden = false;
    } else {
      this.bestLineEl.hidden = true;
    }
  }

  setCountdown(step: number, goActive = false): void {
    if (step > 0) {
      this.countdownEl.hidden = false;
      this.countdownNumEl.classList.remove('is-go');
      if (this.lastCountdownShown !== step) {
        this.lastCountdownShown = step;
        this.countdownNumEl.textContent = String(step);
        this.retriggerPulse();
      }
      return;
    }

    if (goActive) {
      this.countdownEl.hidden = false;
      this.countdownNumEl.classList.add('is-go');
      if (this.lastCountdownShown !== 0) {
        this.lastCountdownShown = 0;
        this.countdownNumEl.textContent = 'GO';
        this.retriggerPulse();
      }
    } else {
      this.countdownEl.hidden = true;
      this.lastCountdownShown = null;
    }
  }

  private retriggerPulse(): void {
    this.countdownNumEl.classList.remove('is-pulse');
    // Trigger reflow once per countdown beat to replay pulse cleanly
    void this.countdownNumEl.offsetWidth;
    this.countdownNumEl.classList.add('is-pulse');
  }

  updateRacing(
    car: CarState,
    flow: FlowSnapshot,
    checkpoints: CheckpointDef[],
    nextIndex: number,
    nowSec: number,
  ): void {
    if (this.touch.isTouchCapable()) {
      this.root.classList.add('hud-root-touch');
    }
    this.lastFlow = flow;
    this.lastCar = car;
    this.shownCheckpoint = nextIndex === 0 ? checkpoints.length : nextIndex;

    // Countdown / GO flash visibility
    if (flow.mode === 'countdown') {
      this.setCountdown(flow.countdownStep, false);
    } else if (flow.mode === 'racing' && flow.goFlashMs > 0) {
      this.setCountdown(0, true);
    } else {
      this.countdownEl.hidden = true;
    }

    if (!this.hudVisible) return;

    this.timerEl.textContent = formatLapTime(flow.lapTimeMs);
    this.updateBestLapLabel(flow.bestLapMs);

    const total = Math.max(1, checkpoints.length);
    const displayNum = nextIndex === 0 ? total : Math.min(total, nextIndex);
    this.cpEl.textContent = String(displayNum).padStart(2, '0');
    this.cpTotalEl.textContent = ` / ${String(total).padStart(2, '0')}`;

    if (car.streetName) {
      this.streetEl.textContent = car.streetName;
    }

    // Speed over the ground, gear and revs
    this.dial.update({ kmh: car.speedKmh, rev: car.rpm, gear: car.gear });

    // Key hints fade out after 6 s or once player drives comfortably
    const dtMs = this.lastNowSec !== null ? Math.max(0, Math.min(200, (nowSec - this.lastNowSec) * 1000)) : 16;
    this.lastNowSec = nowSec;
    if (flow.mode === 'racing') {
      if (car.speedKmh > 26) {
        this.drivenMs += dtMs;
        if (this.drivenMs > 1200) this.driveHintDismissed = true;
      }
      const showHints = !this.driveHintDismissed && flow.lapTimeMs < 6000;
      this.hintsEl.classList.toggle('is-visible', showHints);
    } else {
      this.hintsEl.classList.remove('is-visible');
    }

    // Update Canvas2D rotating minimap
    this.minimap.update(car, checkpoints, nextIndex, nowSec);
    this.climb?.update(car);
  }

  setGoal(goal: Goal): void {
    const text = document.createElement('span');
    text.textContent = goal.challenge !== null
      ? `Beat ${formatLapTime(goal.challenge)}, the time you were sent`
      : goal.next
        ? `Lap in ${formatLapTime(goal.next.ms)} for ${goal.next.medal}`
        : 'Gold won in this car. Now beat yourself.';
    this.goalEl.replaceChildren(medalDisc(goal.medal), text);
  }

  /** The drift being held, and how far behind or ahead of the ghost the car is. */
  updateChase(drift: DriftView, gapMs: number | null): void {
    this.gapEl.hidden = gapMs === null;
    if (gapMs !== null) {
      this.gapEl.textContent = `${gapMs <= 0 ? '-' : '+'}${(Math.abs(gapMs) / 1000).toFixed(1)}`;
      this.gapEl.classList.toggle('is-slower', gapMs > 0);
    }
    const on = drift.note !== null || drift.points >= 10;
    const points = drift.points.toLocaleString('en-US');
    const text = !on ? '' : drift.note === 'lost' ? `${points} lost` : drift.note === 'banked' ? `+${points}` : `${points}${drift.times > 1 ? `  x${drift.times}` : ''}`;
    if (text !== this.shownDrift) {
      if (on) this.driftBadgeEl.textContent = text;
      this.shownDrift = text;
    }
    this.driftBadgeEl.classList.toggle('is-active', on);
    this.driftBadgeEl.classList.toggle('is-lost', drift.note === 'lost');
  }

  showSplitToast(deltaMs: number | null, splitMs: number): void {
    if (this.toastTimeout !== null) {
      window.clearTimeout(this.toastTimeout);
      this.toastTimeout = null;
    }

    this.deltaToastEl.classList.remove('is-slower', 'is-neutral');
    if (deltaMs === null) {
      this.deltaToastEl.textContent = formatLapTime(splitMs);
      this.deltaToastEl.classList.add('is-neutral');
    } else {
      this.deltaToastEl.textContent = formatDelta(deltaMs);
      if (deltaMs > 0) this.deltaToastEl.classList.add('is-slower');
    }

    this.deltaToastEl.classList.add('is-visible');
    this.toastTimeout = window.setTimeout(() => {
      this.deltaToastEl.classList.remove('is-visible');
      this.toastTimeout = null;
    }, 2200);
  }

  showResults(result: LapResult, prevBestSplitsMs: number[] | null, extra: LapExtras): void {
    const line = document.createElement('p');
    const won = extra.medal ? `${extra.medal[0].toUpperCase()}${extra.medal.slice(1)}` : '';
    const parts: string[] = [];
    if (extra.challenge !== null) {
      const by = (Math.abs(result.lapTimeMs - extra.challenge) / 1000).toFixed(2);
      parts.push(result.lapTimeMs < extra.challenge ? `You beat the time you were sent by ${by} s.` : `${by} s off the time you were sent.`);
    }
    if (won) parts.push(extra.isNewMedal ? `${won} won.` : `${won} pace.`);
    if (extra.next) parts.push(`${((result.lapTimeMs - extra.next.ms) / 1000).toFixed(2)} s off ${extra.next.medal}.`);
    line.textContent = parts.join(' ');
    this.resultsMedalEl.replaceChildren(medalDisc(extra.medal), line);
    this.resultsMedalEl.classList.toggle('is-new', extra.isNewMedal);
    this.resultsDriftEl.textContent = `${extra.drift.total.toLocaleString('en-US')}${extra.drift.isBest ? ' (best)' : ''}`;
    this.shareBtn.textContent = 'Challenge a friend';

    this.resultsTimeEl.textContent = formatLapTime(result.lapTimeMs);
    this.resultsBestBadgeEl.hidden = !result.isNewBest;
    this.resultsBestTimeEl.textContent = result.bestTimeMs !== null ? formatLapTime(result.bestTimeMs) : '--:--.---';
    this.resultsTopSpeedEl.textContent = `${this.speed(result.topSpeedKmh)} ${this.units === 'mph' ? 'MPH' : 'KM/H'}`;

    this.resultsSplitsEl.innerHTML = '';
    const total = result.splitsMs.length;
    for (let i = 0; i < total; i++) {
      const splitMs = result.splitsMs[i];
      const isFinish = i === total - 1;
      const row = document.createElement('div');
      row.className = isFinish ? 'split-row is-finish' : 'split-row';

      const name = document.createElement('span');
      name.className = 'split-name';
      name.textContent = isFinish ? 'FIN' : `CP ${String(i + 1).padStart(2, '0')}`;

      const time = document.createElement('span');
      time.className = 'split-time';
      time.textContent = formatLapTime(splitMs);

      const delta = document.createElement('span');
      delta.className = 'split-delta';
      const ref = prevBestSplitsMs && i < prevBestSplitsMs.length ? prevBestSplitsMs[i] : null;
      if (ref !== null) {
        const diff = splitMs - ref;
        delta.textContent = formatDelta(diff);
        if (diff > 0) delta.classList.add('is-slower');
      } else {
        delta.textContent = '—';
        delta.classList.add('is-empty');
      }

      row.append(name, time, delta);
      this.resultsSplitsEl.append(row);
    }
  }

  setCar(id: string): void {
    const spec = CAR_SPECS.find((c) => c.id === id);
    if (spec) {
      this.dial.setCar(spec);
    }
    this.menu.setCar(id);
  }

  setMuted(muted: boolean): void {
    this.menu.setMuted(muted);
    for (const btn of this.muteButtons) {
      btn.classList.toggle('is-off', muted);
      const label = btn.querySelector('.hud-btn-label');
      if (label) {
        label.textContent = btn.closest('.hud-tr') ? (muted ? 'OFF' : 'SND') : (muted ? 'OFF' : 'ON');
      }
      btn.setAttribute('aria-pressed', String(muted));
    }
  }

  setQuality(quality: QualityTier): void {
    const text = quality.toUpperCase();
    for (const btn of this.qualityButtons) {
      const label = btn.querySelector('.hud-btn-label');
      if (label) label.textContent = text;
      btn.classList.toggle('is-off', quality === 'low');
    }
  }

  setHudVisible(visible: boolean): void {
    this.menu.setHud(visible);
    this.hudVisible = visible;
    const showRacingHud = this.mode === 'countdown' || this.mode === 'racing' || (this.mode === 'lot' && this.driving);
    this.racingEl.hidden = !showRacingHud || !this.hudVisible;
    if (showRacingHud && this.hudVisible) {
      this.touch.show();
    } else {
      this.touch.hide();
    }
  }

  toggleHudVisible(): boolean {
    this.setHudVisible(!this.hudVisible);
    return this.hudVisible;
  }

  isHudVisible(): boolean {
    return this.hudVisible;
  }

  getTouchInput(): CarInput | null {
    return this.touch.isActive() ? this.touch.getInput() : null;
  }

  dispose(): void {
    if (this.toastTimeout !== null) {
      window.clearTimeout(this.toastTimeout);
      this.toastTimeout = null;
    }
    this.minimap.dispose();
    this.dial.dispose();
    this.touch.dispose();
    this.cardEl.remove();
    this.countdownEl.remove();
    this.racingEl.remove();
    this.menu.element.remove();
    this.resultsEl.remove();
  }
}
