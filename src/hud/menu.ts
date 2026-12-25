import { CAR_SPECS } from '../car/specs';
import { formatLapTime } from '../game/flow';
import type { Options } from '../options';
import { TRACKS, type TrackInfo } from '../tracks';
import './menu.css';

export interface MenuCallbacks {
  onClose: () => void;
  onRestart: () => void;
  onResetCar: () => void;
  onTitle: () => void;
  onReplayIntro: () => void;
  onSelectCar: (id: string) => void;
  onToggleHud: () => void;
  onToggleMute: () => void;
  onToggleMusic: () => void;
  onOptions: (change: Partial<Options>) => void;
}

export interface MenuFacts {
  /** Null when the menu was opened outside a lap. */
  lap: { street: string; timeMs: number; checkpoint: number; total: number } | null;
  bestMs: number | null;
}

type Action = 'close' | 'reset' | 'mute' | 'music' | 'hud' | 'quality';

interface Key {
  code?: string;
  cap?: string;
  does?: string;
  /** Width in ordinary keys. */
  w?: number;
  action?: Action;
}

const blank = (n: number): Key[] => Array.from({ length: n }, () => ({}));
const ROWS: Key[][] = [
  [{ code: 'Escape', cap: 'Esc', does: 'Resume', action: 'close' }, ...blank(12), { w: 2 }],
  [
    { w: 1.5 },
    { code: 'KeyQ', cap: 'Q', does: 'Graphics', action: 'quality' },
    { code: 'KeyW', cap: 'W', does: 'Accelerate' },
    {},
    { code: 'KeyR', cap: 'R', does: 'Reset car', action: 'reset' },
    ...blank(5),
    { code: 'KeyP', cap: 'P', does: 'Music', action: 'music' },
    ...blank(2),
    { w: 1.5 },
  ],
  [
    { w: 1.75 },
    { code: 'KeyA', cap: 'A', does: 'Left' },
    { code: 'KeyS', cap: 'S', does: 'Brake' },
    { code: 'KeyD', cap: 'D', does: 'Right' },
    ...blank(2),
    { code: 'KeyH', cap: 'H', does: 'Display', action: 'hud' },
    ...blank(5),
    { code: 'Enter', cap: 'Enter', does: 'Start or resume', w: 2.25, action: 'close' },
  ],
  [
    { w: 2.25 },
    ...blank(6),
    { code: 'KeyM', cap: 'M', does: 'Car sound', action: 'mute' },
    ...blank(2),
    { w: 1.75 },
    { code: 'ArrowUp', cap: '↑', does: 'Accelerate' },
    {},
  ],
  [
    { w: 1.25 },
    { w: 1.25 },
    { w: 1.25 },
    { code: 'Space', cap: 'Space', does: 'Handbrake, to slide the back', w: 6.25 },
    ...blank(2),
    { code: 'ArrowLeft', cap: '←', does: 'Left' },
    { code: 'ArrowDown', cap: '↓', does: 'Brake' },
    { code: 'ArrowRight', cap: '→', does: 'Right' },
  ],
];

const TOUCH: ReadonlyArray<readonly [string, string]> = [
  ['< and >', 'Steer. Slide your thumb between them.'],
  ['GAS', 'Accelerate'],
  ['BRK', 'Brake, then reverse'],
  ['DRIFT', 'Handbrake, to slide the back'],
  ['R', 'Reset car to the last checkpoint'],
  ['M', 'Car sound on or off'],
  ['ESC', 'Pause'],
];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
}

/** The pause screen, which is also the options screen when opened from the title. Everything is on one page, around the car. */
export class PauseMenu {
  readonly element = el('div', 'menu');
  private readonly heading = el('h2', '', 'Paused');
  private readonly facts = el('p', 'menu-facts');
  private readonly closeBtn = this.button('Resume', 'menu-resume', () => this.act('close'));
  private readonly lapOnly: HTMLButtonElement[];
  private readonly introBtn: HTMLButtonElement;
  private readonly keys = new Map<string, HTMLElement>();
  private readonly cars = new Map<string, HTMLButtonElement>();
  private readonly choices = new Map<string, HTMLButtonElement>();
  private readonly volume = el('input');
  private readonly volumeText = el('output');
  private readonly soundBtn: HTMLButtonElement;
  private readonly motionBtn: HTMLButtonElement;
  private readonly hudBtn: HTMLButtonElement;
  private readonly fullBtn: HTMLButtonElement;
  private open = false;

  constructor(track: TrackInfo, music: HTMLElement, private readonly callbacks: MenuCallbacks) {
    const root = this.element;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-labelledby', 'menu-title');
    root.tabIndex = -1;
    root.inert = true;
    this.heading.id = 'menu-title';

    const tracks = el('nav', 'menu-tracks');
    tracks.setAttribute('aria-label', 'Tracks');
    for (const t of TRACKS) {
      const a = el('a', '', t.name);
      a.href = `./play.html?track=${t.id}`;
      if (t.id === track.id) a.setAttribute('aria-current', 'page');
      tracks.append(a);
    }

    const go = el('div', 'menu-go');
    const restart = this.button('Restart lap', '', () => callbacks.onRestart());
    const reset = this.button('Back to last checkpoint', '', () => this.act('reset'));
    this.introBtn = this.button('Watch the map intro', '', () => callbacks.onReplayIntro());
    const quit = this.button('Quit to title', '', () => callbacks.onTitle());
    const all = el('a', '', 'All tracks and cars');
    all.href = `./index.html#${track.id}`;
    this.lapOnly = [restart, reset, quit];
    go.append(this.heading, this.facts, this.closeBtn, restart, reset, quit, this.introBtn, all);

    // Options
    const options = el('section', 'menu-options');
    options.setAttribute('aria-label', 'Options');
    const carRow = el('div', 'seg');
    for (const c of CAR_SPECS) {
      const b = this.button(c.name, '', () => callbacks.onSelectCar(c.id));
      this.cars.set(c.id, b);
      carRow.append(b);
    }
    this.soundBtn = this.switchButton(() => callbacks.onToggleMute());
    this.volume.type = 'range';
    this.volume.min = '0';
    this.volume.max = '100';
    this.volume.setAttribute('aria-label', 'Car volume');
    this.volume.addEventListener('input', () => {
      this.showVolume(Number(this.volume.value) / 100);
      callbacks.onOptions({ volume: Number(this.volume.value) / 100 });
    });
    // Arrow keys belong to the slider while it is in use
    this.volume.addEventListener('keydown', (e) => {
      if (e.key.startsWith('Arrow')) e.stopPropagation();
    });
    const vol = el('div', 'menu-volume');
    vol.append(this.soundBtn, this.volume, this.volumeText);
    this.motionBtn = this.switchButton((on) => callbacks.onOptions({ motion: on }));
    this.hudBtn = this.switchButton(() => callbacks.onToggleHud());
    this.fullBtn = this.switchButton(() => void this.toggleFullscreen());
    options.append(
      this.option('Car', carRow),
      this.option('Car sound', vol),
      this.option('Graphics', this.segment('quality', [['high', 'High'], ['low', 'Low']], (v) => callbacks.onOptions({ quality: v as Options['quality'] }))),
      this.option('Speed', this.segment('units', [['kmh', 'km/h'], ['mph', 'mph']], (v) => callbacks.onOptions({ units: v as Options['units'] }))),
      this.option('Shake and blur', this.motionBtn),
      this.option('Driving display', this.hudBtn),
    );
    if (document.fullscreenEnabled) {
      options.append(this.option('Full screen', this.fullBtn));
      document.addEventListener('fullscreenchange', () => this.setSwitch(this.fullBtn, document.fullscreenElement !== null));
    }
    this.setSwitch(this.fullBtn, false);

    root.append(go, tracks, music, options, this.buildKeyboard(), this.buildTouch());

    window.addEventListener('keydown', (e) => this.light(e.code, true));
    window.addEventListener('keyup', (e) => this.light(e.code, false));
    window.addEventListener('blur', () => this.keys.forEach((k) => k.classList.remove('is-down')));
  }

  private act(action: Action): void {
    const c = this.callbacks;
    if (action === 'close') c.onClose();
    else if (action === 'reset') c.onResetCar();
    else if (action === 'mute') c.onToggleMute();
    else if (action === 'music') c.onToggleMusic();
    else if (action === 'hud') c.onToggleHud();
    else c.onOptions({ quality: this.choices.get('quality-high')?.getAttribute('aria-pressed') === 'true' ? 'low' : 'high' });
  }

  private button(text: string, className: string, onClick: () => void): HTMLButtonElement {
    const b = el('button', className, text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  private option(label: string, control: HTMLElement): HTMLElement {
    const wrap = el('div', 'option');
    const name = el('span', 'option-name', label);
    name.id = `option-${label.toLowerCase().replaceAll(' ', '-')}`;
    if (control instanceof HTMLButtonElement) control.setAttribute('aria-labelledby', name.id);
    else {
      control.setAttribute('role', 'group');
      control.setAttribute('aria-labelledby', name.id);
      if (control.contains(this.soundBtn)) this.soundBtn.setAttribute('aria-labelledby', name.id);
    }
    wrap.append(name, control);
    return wrap;
  }

  private segment(name: string, values: ReadonlyArray<readonly [string, string]>, onPick: (value: string) => void): HTMLElement {
    const row = el('div', 'seg');
    for (const [value, text] of values) {
      const b = this.button(text, '', () => onPick(value));
      this.choices.set(`${name}-${value}`, b);
      row.append(b);
    }
    return row;
  }

  private switchButton(onFlip: (on: boolean) => void): HTMLButtonElement {
    const b = el('button', 'switch');
    b.type = 'button';
    b.setAttribute('role', 'switch');
    b.append(el('span', 'switch-text'));
    b.addEventListener('click', () => onFlip(b.getAttribute('aria-checked') !== 'true'));
    return b;
  }

  private setSwitch(b: HTMLButtonElement, on: boolean): void {
    b.setAttribute('aria-checked', String(on));
    b.firstElementChild!.textContent = on ? 'On' : 'Off';
  }

  private buildKeyboard(): HTMLElement {
    const board = el('section', 'keyboard');
    board.setAttribute('aria-label', 'Keyboard controls');
    ROWS.forEach((row, n) => {
      const line = el('div', 'key-row');
      line.style.setProperty('--n', String(n));
      for (const k of row) {
        const drive = k.does !== undefined && !k.action;
        const key = k.action ? this.button('', 'key', () => this.act(k.action!)) : el('div', 'key');
        key.style.setProperty('--w', String((k.w ?? 1) * 4));
        if (k.does) {
          key.classList.add(drive ? 'key-drive' : 'key-act');
          key.append(el('b', '', k.cap), el('span', '', k.does));
          this.keys.set(k.code!, key);
        } else {
          key.setAttribute('aria-hidden', 'true');
        }
        line.append(key);
      }
      board.append(line);
    });
    return board;
  }

  private buildTouch(): HTMLElement {
    const list = el('dl', 'menu-touch');
    list.setAttribute('aria-label', 'Touch controls');
    for (const [pad, does] of TOUCH) {
      const row = el('div');
      row.append(el('dt', '', pad), el('dd', '', does));
      list.append(row);
    }
    return list;
  }

  private light(code: string, down: boolean): void {
    if (this.open || !down) this.keys.get(code)?.classList.toggle('is-down', down);
  }

  private async toggleFullscreen(): Promise<void> {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else {
        await document.documentElement.requestFullscreen();
        // Lets Escape open the pause screen; holding it still leaves full screen
        await (navigator as Navigator & { keyboard?: { lock?: (codes: string[]) => Promise<void> } }).keyboard?.lock?.(['Escape']);
      }
    } catch {
      // The browser said no; the switch keeps showing what is true
    }
  }

  show(facts: MenuFacts): void {
    const { lap, bestMs } = facts;
    this.heading.textContent = lap ? 'Paused' : 'Options';
    this.closeBtn.textContent = lap ? 'Resume' : 'Done';
    for (const b of this.lapOnly) b.hidden = !lap;
    this.introBtn.hidden = lap !== null; // it would throw the lap away
    const best = bestMs === null ? '' : `Best lap ${formatLapTime(bestMs)}`;
    this.facts.replaceChildren();
    if (lap) {
      this.facts.append(el('strong', '', formatLapTime(lap.timeMs)), el('span', '', lap.street), el('span', '', `Checkpoint ${lap.checkpoint} of ${lap.total}`));
    }
    if (best) this.facts.append(el('span', '', best));
    this.open = true;
    this.element.inert = false;
    this.element.scrollTop = 0;
    this.element.classList.add('is-open');
    this.element.focus({ preventScroll: true });
  }

  hide(): void {
    if (!this.open) return;
    this.open = false;
    this.element.classList.remove('is-open');
    this.element.inert = true;
    (document.activeElement as HTMLElement | null)?.blur();
    this.keys.forEach((k) => k.classList.remove('is-down'));
  }

  isOpen(): boolean {
    return this.open;
  }

  private showVolume(v: number): void {
    this.volume.value = String(Math.round(v * 100));
    this.volume.style.setProperty('--v', `${Math.round(v * 100)}%`);
    this.volumeText.textContent = `${Math.round(v * 100)}`;
  }

  setOptions(o: Options, motion: boolean): void {
    this.showVolume(o.volume);
    for (const [name, value] of [['quality', o.quality], ['units', o.units]] as const) {
      for (const [id, b] of this.choices) if (id.startsWith(`${name}-`)) b.setAttribute('aria-pressed', String(id === `${name}-${value}`));
    }
    this.setSwitch(this.motionBtn, motion);
  }

  setCar(id: string): void {
    for (const [key, b] of this.cars) b.setAttribute('aria-pressed', String(key === id));
  }

  setMuted(muted: boolean): void {
    this.setSwitch(this.soundBtn, !muted);
  }

  setHud(visible: boolean): void {
    this.setSwitch(this.hudBtn, visible);
  }
}
