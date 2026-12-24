import { CAR_SPECS } from '../car/specs';
import type { CarInput, CarState, CheckpointDef, CityData, GameMode, LapResult, QualityTier } from '../types';
import { formatDelta, formatLapTime, type FlowSnapshot } from '../game/flow';
import { drawIntroMapOverlay, Minimap } from './minimap';
import { TouchControls } from './touch';
import './hud.css';

export interface HudCallbacks {
  onRace: () => void;
  onSelectCar: (id: string) => void;
  onResume: () => void;
  onRestart: () => void;
  onTitle: () => void;
  onPause: () => void;
  onResetCar: () => void;
  onToggleQuality: () => void;
  onToggleMute: () => void;
  onReplayIntro: () => void;
  onSkipIntro: () => void;
  onToggleHud?: () => void;
}

export class HudController {
  private readonly root: HTMLElement;
  private readonly cityData: CityData;
  private readonly callbacks: HudCallbacks;
  private readonly minimap: Minimap;
  private readonly touch: TouchControls;

  private readonly introCanvas: HTMLCanvasElement;
  private readonly titleEl: HTMLDivElement;
  private readonly titleBestEl: HTMLDivElement;
  private readonly countdownEl: HTMLDivElement;
  private readonly countdownNumEl: HTMLDivElement;
  private readonly racingEl: HTMLDivElement;
  private readonly timerEl: HTMLDivElement;
  private readonly cpEl: HTMLSpanElement;
  private readonly cpTotalEl: HTMLSpanElement;
  private readonly bestLineEl: HTMLDivElement;
  private readonly deltaToastEl: HTMLDivElement;
  private readonly streetEl: HTMLDivElement;
  private readonly speedEl: HTMLSpanElement;
  private readonly gearEl: HTMLSpanElement;
  private readonly driftBadgeEl: HTMLDivElement;
  private readonly boostFillEl: HTMLDivElement;
  private readonly boostMetaEl: HTMLDivElement;
  private readonly hintsEl: HTMLDivElement;

  private readonly pauseEl: HTMLDivElement;
  private readonly resultsEl: HTMLDivElement;
  private readonly resultsTimeEl: HTMLDivElement;
  private readonly resultsBestBadgeEl: HTMLSpanElement;
  private readonly resultsBestTimeEl: HTMLSpanElement;
  private readonly resultsTopSpeedEl: HTMLSpanElement;
  private readonly resultsSplitsEl: HTMLDivElement;

  private readonly muteButtons: HTMLButtonElement[] = [];
  private readonly qualityButtons: HTMLButtonElement[] = [];

  private mode: GameMode = 'title';
  private hudVisible = true;
  private readonly carButtons = new Map<string, HTMLButtonElement>();
  private toastTimeout: number | null = null;
  private lastCountdownShown: number | null = null;
  private driveHintDismissed = false;
  private drivenMs = 0;
  private lastNowSec: number | null = null;

  constructor(root: HTMLElement, cityData: CityData, callbacks: HudCallbacks) {
    this.root = root;
    this.cityData = cityData;
    this.callbacks = callbacks;

    this.minimap = new Minimap(cityData);
    this.touch = new TouchControls();
    if (this.touch.isTouchCapable()) {
      this.root.classList.add('hud-root-touch');
    }

    // 1. Intro cartographic map canvas
    this.introCanvas = document.createElement('canvas');
    this.introCanvas.className = 'hud-intro-canvas';
    this.introCanvas.hidden = true;
    this.introCanvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.callbacks.onSkipIntro();
    });

    // 2. Title Screen
    this.titleEl = document.createElement('div');
    this.titleEl.className = 'hud-title';
    this.titleEl.hidden = true;

    const titleTop = document.createElement('div');
    titleTop.className = 'title-top';

    const titleQualBtn = this.makeCompactButton('QUALITY', 'HIGH', () => this.callbacks.onToggleQuality(), 'Toggle graphics quality');
    const titleMuteBtn = this.makeCompactButton('SOUND', 'ON', () => this.callbacks.onToggleMute(), 'Toggle audio mute');
    const titleIntroBtn = this.makeCompactButton('INTRO', 'MAP', () => this.callbacks.onReplayIntro(), 'Replay map intro');
    this.qualityButtons.push(titleQualBtn);
    this.muteButtons.push(titleMuteBtn);
    titleTop.append(titleQualBtn, titleMuteBtn, titleIntroBtn);

    const titleCenter = document.createElement('div');
    titleCenter.className = 'title-center';

    const wordmark = document.createElement('h1');
    wordmark.className = 'title-wordmark';
    wordmark.textContent = 'axlr8';

    const subtitle = document.createElement('p');
    subtitle.className = 'title-subtitle';
    subtitle.textContent = `Marina Bay \u00b7 ${(cityData.routeLength / 1000).toFixed(1)} km`;

    const actions = document.createElement('div');
    actions.className = 'title-actions';

    const raceBtn = document.createElement('button');
    raceBtn.type = 'button';
    raceBtn.className = 'hud-btn hud-btn-primary';
    raceBtn.textContent = 'Race';
    raceBtn.setAttribute('aria-label', 'Start race');
    raceBtn.addEventListener('click', () => this.callbacks.onRace());

    this.titleBestEl = document.createElement('div');
    this.titleBestEl.className = 'title-best';
    this.titleBestEl.hidden = true;

    const picker = document.createElement('div');
    picker.className = 'title-cars';
    picker.setAttribute('role', 'group');
    picker.setAttribute('aria-label', 'Choose your car');
    for (const spec of CAR_SPECS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'title-car';
      const name = document.createElement('span');
      name.className = 'title-car-name';
      name.textContent = spec.name;
      const blurb = document.createElement('span');
      blurb.className = 'title-car-blurb';
      blurb.textContent = spec.blurb;
      btn.append(name, blurb);
      btn.addEventListener('click', (e) => {
        this.callbacks.onSelectCar(spec.id);
        if (e.detail > 0) btn.blur(); // after a mouse or touch pick, Enter starts the race
      });
      this.carButtons.set(spec.id, btn);
      picker.append(btn);
    }

    actions.append(raceBtn, this.titleBestEl);
    titleCenter.append(wordmark, subtitle);

    const titleBottom = document.createElement('div');
    titleBottom.className = 'title-bottom';
    titleBottom.append(picker, actions);
    this.titleEl.append(titleTop, titleCenter, titleBottom);

    // 3. Countdown
    this.countdownEl = document.createElement('div');
    this.countdownEl.className = 'hud-countdown';
    this.countdownEl.hidden = true;
    this.countdownNumEl = document.createElement('div');
    this.countdownNumEl.className = 'countdown-num';
    this.countdownEl.append(this.countdownNumEl);

    // 4. Racing HUD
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

    timingPlate.append(this.timerEl, cpWrap);

    this.bestLineEl = document.createElement('div');
    this.bestLineEl.className = 'hud-best-line';
    this.bestLineEl.hidden = true;

    this.deltaToastEl = document.createElement('div');
    this.deltaToastEl.className = 'hud-delta-toast';
    this.deltaToastEl.setAttribute('aria-live', 'polite');

    tl.append(timingPlate, this.bestLineEl, this.deltaToastEl);

    // Top-center street label
    const tc = document.createElement('div');
    tc.className = 'hud-tc';
    this.streetEl = document.createElement('div');
    this.streetEl.className = 'hud-street';
    this.streetEl.textContent = 'Esplanade Drive';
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

    const speedRow = document.createElement('div');
    speedRow.className = 'hud-speed-row';
    this.gearEl = document.createElement('span');
    this.gearEl.className = 'hud-gear';
    this.gearEl.textContent = '1';

    const speedBlock = document.createElement('div');
    speedBlock.className = 'hud-speed-block';
    this.speedEl = document.createElement('span');
    this.speedEl.className = 'hud-speed-num';
    this.speedEl.textContent = '0';
    const unit = document.createElement('span');
    unit.className = 'hud-speed-unit';
    unit.textContent = 'KM/H';
    speedBlock.append(this.speedEl, unit);
    speedRow.append(this.gearEl, speedBlock);

    const boostWrap = document.createElement('div');
    boostWrap.className = 'hud-boost-wrap';
    this.boostMetaEl = document.createElement('div');
    this.boostMetaEl.className = 'hud-boost-meta';
    this.boostMetaEl.innerHTML = '<span>BOOST</span><span class="hud-boost-pct">0%</span>';
    const boostTrack = document.createElement('div');
    boostTrack.className = 'hud-boost-track';
    this.boostFillEl = document.createElement('div');
    this.boostFillEl.className = 'hud-boost-fill';
    boostTrack.append(this.boostFillEl);
    boostWrap.append(this.boostMetaEl, boostTrack);

    br.append(this.driftBadgeEl, speedRow, boostWrap);

    // Subtle keycap hints (auto-fades after 6 s or once player accelerates)
    this.hintsEl = document.createElement('div');
    this.hintsEl.className = 'hud-hints';
    this.hintsEl.innerHTML =
      '<span><kbd>WASD</kbd>Drive</span>' +
      '<span><kbd>SPACE</kbd>Drift</span>' +
      '<span><kbd>SHIFT</kbd>Boost</span>' +
      '<span><kbd>R</kbd>Reset</span>';

    this.racingEl.append(tl, tc, tr, this.minimap.element, br, this.hintsEl);

    // 5. Pause modal
    this.pauseEl = document.createElement('div');
    this.pauseEl.className = 'hud-modal';
    this.pauseEl.hidden = true;
    const pausePanel = document.createElement('div');
    pausePanel.className = 'modal-panel';

    const pauseHead = document.createElement('div');
    pauseHead.className = 'modal-title';
    pauseHead.textContent = 'Paused';

    const pauseActions = document.createElement('div');
    pauseActions.className = 'modal-actions-grid';

    const resumeBtn = document.createElement('button');
    resumeBtn.type = 'button';
    resumeBtn.className = 'hud-btn hud-btn-primary hud-btn-full';
    resumeBtn.textContent = 'Resume';
    resumeBtn.addEventListener('click', () => this.callbacks.onResume());

    const restartBtn = this.makeActionButton('Restart', () => this.callbacks.onRestart());
    const pauseQualBtn = this.makeCompactButton('QUALITY', 'HIGH', () => this.callbacks.onToggleQuality(), 'Toggle graphics quality');
    const pauseMuteBtn = this.makeCompactButton('SOUND', 'ON', () => this.callbacks.onToggleMute(), 'Toggle audio mute');
    const pauseTitleBtn = this.makeActionButton('Title', () => this.callbacks.onTitle());
    this.qualityButtons.push(pauseQualBtn);
    this.muteButtons.push(pauseMuteBtn);

    pauseActions.append(resumeBtn, restartBtn, pauseTitleBtn, pauseQualBtn, pauseMuteBtn);

    const pauseKeys = document.createElement('div');
    pauseKeys.className = 'pause-keys';
    pauseKeys.innerHTML =
      '<span><strong>WASD</strong>Drive</span>' +
      '<span><strong>SPACE</strong>Drift</span>' +
      '<span><strong>SHIFT</strong>Boost</span>' +
      '<span><strong>R</strong>Reset</span>' +
      '<span><strong>M</strong>Mute</span>' +
      '<span><strong>H</strong>HUD</span>';

    pausePanel.append(pauseHead, pauseActions, pauseKeys);
    this.pauseEl.append(pausePanel);

    // 6. Results modal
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
    resStats.append(bestCell, speedCell);

    this.resultsSplitsEl = document.createElement('div');
    this.resultsSplitsEl.className = 'results-splits';

    const resActions = document.createElement('div');
    resActions.className = 'modal-actions-grid';
    const againBtn = document.createElement('button');
    againBtn.type = 'button';
    againBtn.className = 'hud-btn hud-btn-primary hud-btn-full';
    againBtn.textContent = 'Race again';
    againBtn.addEventListener('click', () => this.callbacks.onRestart());
    const resTitleBtn = this.makeActionButton('Title', () => this.callbacks.onTitle());
    resTitleBtn.classList.add('hud-btn-full');
    resActions.append(againBtn, resTitleBtn);

    resPanel.append(resHeadRow, this.resultsTimeEl, resStats, this.resultsSplitsEl, resActions);
    this.resultsEl.append(resPanel);

    // Mount all overlays into #ui-root (note #osm-credit sits outside #ui-root)
    this.root.append(
      this.titleEl,
      this.racingEl,
      this.touch.element,
      this.countdownEl,
      this.pauseEl,
      this.resultsEl,
      this.introCanvas,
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
    this.mode = mode;
    this.introCanvas.hidden = mode !== 'intro';
    this.titleEl.hidden = mode !== 'title';
    this.pauseEl.hidden = mode !== 'paused';
    this.resultsEl.hidden = mode !== 'results';

    const showRacingHud = mode === 'countdown' || mode === 'racing';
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

  updateBestLapLabel(bestLapMs: number | null): void {
    if (bestLapMs !== null) {
      const formatted = formatLapTime(bestLapMs);
      this.titleBestEl.textContent = `BEST ${formatted}`;
      this.titleBestEl.hidden = false;
      this.bestLineEl.textContent = `BEST ${formatted}`;
      this.bestLineEl.hidden = false;
    } else {
      this.titleBestEl.hidden = true;
      this.bestLineEl.hidden = true;
    }
  }

  setIntroProgress(progress: number): void {
    this.introCanvas.hidden = false;
    drawIntroMapOverlay(this.introCanvas, this.cityData, progress);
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

    // Speed + gear + drift + boost
    const kmh = Math.max(0, Math.round(car.speedKmh));
    this.speedEl.textContent = String(kmh);

    const gearText = car.gear < 0 ? 'R' : String(Math.max(1, car.gear));
    this.gearEl.textContent = gearText;
    this.gearEl.classList.toggle('is-rev', car.gear < 0);

    this.driftBadgeEl.classList.toggle('is-active', car.drifting && car.speedKmh > 18);

    const boostPct = Math.max(0, Math.min(100, Math.round(car.boost)));
    this.boostFillEl.style.width = `${boostPct}%`;
    this.boostFillEl.classList.toggle('is-full', boostPct >= 99);
    this.boostFillEl.classList.toggle('is-active', car.boosting);
    this.boostMetaEl.classList.toggle('is-full', boostPct >= 99 || car.boosting);
    const pctEl = this.boostMetaEl.querySelector('.hud-boost-pct');
    if (pctEl) pctEl.textContent = `${boostPct}%`;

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

  showResults(result: LapResult, prevBestSplitsMs: number[] | null): void {
    this.resultsTimeEl.textContent = formatLapTime(result.lapTimeMs);
    this.resultsBestBadgeEl.hidden = !result.isNewBest;
    this.resultsBestTimeEl.textContent = result.bestTimeMs !== null ? formatLapTime(result.bestTimeMs) : '--:--.---';
    this.resultsTopSpeedEl.textContent = `${Math.round(result.topSpeedKmh)} KM/H`;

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
    for (const [key, btn] of this.carButtons) btn.setAttribute('aria-pressed', String(key === id));
  }

  setMuted(muted: boolean): void {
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
    this.hudVisible = visible;
    const showRacingHud = this.mode === 'countdown' || this.mode === 'racing';
    this.racingEl.hidden = !showRacingHud || !this.hudVisible;
    if (showRacingHud && this.hudVisible) {
      this.touch.show();
    } else {
      this.touch.hide();
    }
    this.callbacks.onToggleHud?.();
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
    this.touch.dispose();
    this.introCanvas.remove();
    this.titleEl.remove();
    this.countdownEl.remove();
    this.racingEl.remove();
    this.pauseEl.remove();
    this.resultsEl.remove();
  }
}
