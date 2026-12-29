import { CAR_SPECS } from '../car/specs';
import { formatLapTime } from '../game/flow';
import type { Options } from '../options';
import circuits from '../landing/circuits.json';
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
  lap: { street: string; timeMs: number; checkpoint: number; total: number; x: number; z: number; yaw: number } | null;
  bestMs: number | null;
}

type Action = 'close' | 'reset';

/** The driving keys, laid out as they sit on the keyboard. Everything else has its key shown beside its option. */
const DRIVING: ReadonlyArray<{ code: string; cap: string; does: string; at: string; manualOnly?: boolean }> = [
  { code: 'KeyW', cap: 'W', does: 'Go', at: 'w' },
  { code: 'KeyA', cap: 'A', does: 'Left', at: 'a' },
  { code: 'KeyS', cap: 'S', does: 'Brake', at: 's' },
  { code: 'KeyD', cap: 'D', does: 'Right', at: 'd' },
  { code: 'ArrowUp', cap: '↑', does: 'Go', at: 'u' },
  { code: 'ArrowLeft', cap: '←', does: 'Left', at: 'l' },
  { code: 'ArrowDown', cap: '↓', does: 'Brake', at: 'n' },
  { code: 'ArrowRight', cap: '→', does: 'Right', at: 'r' },
  { code: 'Space', cap: 'Space', does: 'Handbrake, to slide the back', at: 'space' },
  { code: 'KeyO', cap: 'O', does: 'Gear +', at: 'shup', manualOnly: true },
  { code: 'KeyK', cap: 'K', does: 'Gear −', at: 'shdn', manualOnly: true },
];

const TOUCH: ReadonlyArray<readonly [string, string]> = [
  ['< and >', 'Steer. Slide your thumb between them.'],
  ['GAS', 'Accelerate'],
  ['BRK', 'Brake, then reverse'],
  ['DRIFT', 'Handbrake, to slide the back'],
  ['+ and −', 'Shift up or down (manual transmission)'],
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

const NS = 'http://www.w3.org/2000/svg';
function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, parent?: Element): SVGElementTagNameMap[K] {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  parent?.append(e);
  return e;
}

/** The lap as it would be drawn on a road sign: one thick white line. */
function drawLap(id: string, pad: number): SVGSVGElement {
  const p = (circuits.tracks as Record<string, { points: number[] }>)[id].points;
  const xs = p.filter((_, i) => i % 2 === 0);
  const zs = p.filter((_, i) => i % 2 === 1);
  const [x, z] = [Math.min(...xs) - pad, Math.min(...zs) - pad];
  const map = svg('svg', { viewBox: `${x} ${z} ${Math.max(...xs) - x + pad} ${Math.max(...zs) - z + pad}`, 'aria-hidden': 'true' });
  svg('path', { d: `M${xs.map((v, i) => `${v} ${zs[i]}`).join('L')}Z`, class: 'lap-road', pathLength: 1 }, map);
  return map;
}

/** Arrows as they are painted on direction signs. */
const ARROWS = {
  ahead: 'M12 2l8 9h-5v11H9V11H4z',
  back: 'M3 9l8-7v4.5h3.5a7 7 0 010 14H8v-5h6a2.2 2.2 0 000-4.5h-3V16z',
  left: 'M2 12l9-8v5h11v6H11v5z',
  off: 'M21 3v11l-3.7-3.7L7 20.5 3.5 17 13.7 6.7 10 3z',
  view: 'M12 5C6 5 2 12 2 12s4 7 10 7 10-7 10-7-4-7-10-7zm0 11a4 4 0 110-8 4 4 0 010 8z',
};

/** The pause screen, which is also the options screen when opened from the title. A direction sign carries the lap and where to go next; the rest stands beside the car. */
export class PauseMenu {
  readonly element = el('div', 'menu');
  /** What lights up when a key is pressed, by key code. */
  private readonly keys = new Map<string, HTMLElement>();
  private readonly heading = el('h2', '', 'Paused');
  private readonly facts = el('p', 'menu-facts');
  private readonly closeBtn = this.way('Resume', 'ahead', 'Esc', () => this.act('close'), 'menu-resume');
  private readonly you: SVGGElement;
  private readonly lapOnly: HTMLButtonElement[];
  private readonly introBtn: HTMLButtonElement;
  private readonly cars = new Map<string, HTMLButtonElement>();
  private readonly choices = new Map<string, HTMLButtonElement>();
  private readonly transmissionOption: HTMLElement;
  private readonly keyboardEl: HTMLElement;
  private readonly manualKeys: HTMLElement[] = [];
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
      const a = el('a');
      a.href = `./play.html?track=${t.id}`;
      a.append(drawLap(t.id, 90), el('span', '', t.name));
      if (t.id === track.id) a.setAttribute('aria-current', 'page');
      tracks.append(a);
    }

    const map = drawLap(track.id, 130);
    map.classList.add('menu-map');
    this.you = svg('g', { class: 'you' }, map);
    svg('circle', { r: 60, class: 'you-ring' }, this.you);
    svg('path', { d: 'M0-92L62 70 0 34-62 70z', class: 'you-arrow' }, this.you);

    const go = el('div', 'menu-go');
    const restart = this.way('Restart lap', 'back', 'T', () => callbacks.onRestart());
    const reset = this.way('Last checkpoint', 'left', 'R', () => this.act('reset'));
    this.introBtn = this.way('Watch the map intro', 'view', '', () => callbacks.onReplayIntro());
    const quit = this.way('Quit to title', 'off', '', () => callbacks.onTitle());
    this.lapOnly = [restart, reset, quit];
    const all = el('a', 'menu-all', 'Compare tracks and cars');
    all.href = `./index.html#${track.id}`;
    go.append(this.closeBtn, restart, reset, quit, this.introBtn);

    const board = el('div', 'menu-sign');
    const head = el('div', 'menu-head');
    head.append(this.heading, this.facts);
    board.append(head, map, go, tracks, all);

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
    this.transmissionOption = this.option(
      'Transmission',
      this.segment('transmission', [['auto', 'Auto'], ['manual', 'Manual']], (v) => callbacks.onOptions({ transmission: v as Options['transmission'] })),
    );
    options.append(
      this.option('Car', carRow),
      this.transmissionOption,
      this.option('Car sound', vol, 'M'),
      this.option('Graphics', this.segment('quality', [['high', 'High'], ['low', 'Low']], (v) => callbacks.onOptions({ quality: v as Options['quality'] })), 'Q'),
      this.option('Speed', this.segment('units', [['kmh', 'km/h'], ['mph', 'mph']], (v) => callbacks.onOptions({ units: v as Options['units'] }))),
      this.option('Shake and blur', this.motionBtn),
      this.option('Driving display', this.hudBtn, 'H'),
    );
    if (document.fullscreenEnabled) {
      options.append(this.option('Full screen', this.fullBtn));
      document.addEventListener('fullscreenchange', () => this.setSwitch(this.fullBtn, document.fullscreenElement !== null));
    }
    this.setSwitch(this.fullBtn, false);

    const side = el('div', 'menu-side');
    side.append(music, options);
    this.keyboardEl = this.buildKeyboard();
    root.append(board, this.keyboardEl, this.buildTouch(), side);

    window.addEventListener('keydown', (e) => this.light(e.code, true));
    window.addEventListener('keyup', (e) => this.light(e.code, false));
    window.addEventListener('blur', () => this.keys.forEach((k) => k.classList.remove('is-down')));
  }

  private act(action: Action): void {
    const c = this.callbacks;
    if (action === 'close') c.onClose();
    else c.onResetCar();
  }

  private button(text: string, className: string, onClick: () => void): HTMLButtonElement {
    const b = el('button', className, text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  /** A destination on the sign: arrow, name and, where there is one, its key. */
  private way(text: string, arrow: keyof typeof ARROWS, key: string, onClick: () => void, className = ''): HTMLButtonElement {
    const b = this.button('', `way ${className}`.trim(), onClick);
    const icon = svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    svg('path', { d: ARROWS[arrow], 'fill-rule': 'evenodd' }, icon);
    b.append(icon, el('span', '', text));
    if (key) b.append(this.cap(key));
    return b;
  }

  private cap(key: string): HTMLElement {
    const k = el('kbd', '', key);
    k.setAttribute('aria-hidden', 'true');
    this.keys.set(key === 'Esc' ? 'Escape' : `Key${key}`, k);
    return k;
  }

  private option(label: string, control: HTMLElement, key = ''): HTMLElement {
    const wrap = el('div', 'option');
    const name = el('span', 'option-name', label);
    name.id = `option-${label.toLowerCase().replaceAll(' ', '-')}`;
    if (control instanceof HTMLButtonElement) control.setAttribute('aria-labelledby', name.id);
    else {
      control.setAttribute('role', 'group');
      control.setAttribute('aria-labelledby', name.id);
      if (control.contains(this.soundBtn)) this.soundBtn.setAttribute('aria-labelledby', name.id);
    }
    if (key) name.append(this.cap(key));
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
    board.setAttribute('aria-label', 'Driving keys');
    for (const k of DRIVING) {
      const key = el('div', 'key');
      key.style.gridArea = k.at;
      key.append(el('b', '', k.cap), el('span', '', k.does));
      if (k.manualOnly) {
        key.hidden = true;
        this.manualKeys.push(key);
      }
      this.keys.set(k.code, key);
      board.append(key);
    }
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
    this.closeBtn.querySelector('span')!.textContent = lap ? 'Resume' : 'Done';
    for (const b of this.lapOnly) b.hidden = !lap;
    this.introBtn.hidden = lap !== null; // it would throw the lap away
    const locked = lap !== null;
    this.transmissionOption.classList.toggle('is-locked', locked);
    this.transmissionOption.title = locked ? 'Finish or quit the lap to change transmission' : '';
    for (const [id, b] of this.choices) {
      if (id.startsWith('transmission-')) b.disabled = locked;
    }
    this.you.style.display = lap ? '' : 'none';
    if (lap) this.you.setAttribute('transform', `translate(${lap.x} ${lap.z}) rotate(${(-lap.yaw * 180) / Math.PI})`);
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
    for (const [name, value] of [['quality', o.quality], ['units', o.units], ['transmission', o.transmission]] as const) {
      for (const [id, b] of this.choices) if (id.startsWith(`${name}-`)) b.setAttribute('aria-pressed', String(id === `${name}-${value}`));
    }
    const manual = o.transmission === 'manual';
    this.keyboardEl.classList.toggle('is-manual', manual);
    for (const k of this.manualKeys) k.hidden = !manual;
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
