import { CAR_SPECS } from '../car/specs';
import { formatLapTime } from '../game/flow';
import type { DriveView } from '../game/endless';
import { LIGHTS, type Options } from '../options';
import circuits from '../landing/circuits.json';
import type { TrackInfo } from '../tracks';
import { LapRelief, type ReliefSign } from './relief';
import './menu.css';

export interface MenuCallbacks {
  onClose: () => void;
  onRestart: () => void;
  onEndless: () => void;
  onResetCar: () => void;
  onQuit: () => void;
  onSelectCar: (id: string) => void;
  onToggleHud: () => void;
  onToggleMute: () => void;
  onToggleMusic: () => void;
  onOptions: (change: Partial<Options>) => void;
}

export interface MenuFacts {
  /** Null when the menu was opened outside a lap. */
  lap: { street: string; timeMs: number; checkpoint: number; total: number; along: number; drive: DriveView | null } | null;
  bestMs: number | null;
}

type Action = 'close' | 'reset';
export type MenuView = 'music' | 'cars' | 'keys' | 'options';

const VIEWS: ReadonlyArray<readonly [MenuView, string]> = [['music', 'Music'], ['cars', 'Cars'], ['keys', 'Keys'], ['options', 'Options']];

/** What the roads are called on the signs beside them. */
const SIGNED: Record<string, string> = {
  'Route 21': '県道21号',
  'Route 710': '県道710号',
  'Route 707': '県道707号',
  'Route 714': '県道714号',
  'Route 137': '国道137号',
  'Mt Tenjo pass': '天上山峠',
  'Arakura tunnel': '新倉トンネル',
};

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

interface Lap {
  metres: number;
  points: number[];
  heights: number[];
  streets: Array<{ name: string; at: number; length: number }>;
}

/** Metres above the sea at the height the game counts from. */
const SEA_LEVEL = 832.7;

/** Arrows as they are painted on direction signs. */
const ARROWS = {
  ahead: 'M12 2l8 9h-5v11H9V11H4z',
  back: 'M3 9l8-7v4.5h3.5a7 7 0 010 14H8v-5h6a2.2 2.2 0 000-4.5h-3V16z',
  left: 'M2 12l9-8v5h11v6H11v5z',
  off: 'M21 3v11l-3.7-3.7L7 20.5 3.5 17 13.7 6.7 10 3z',
  view: 'M12 5C6 5 2 12 2 12s4 7 10 7 10-7 10-7-4-7-10-7zm0 11a4 4 0 110-8 4 4 0 010 8z',
};

/** The pause screen, which is also the options screen when opened in the car park. The car stands in the middle, the lap lies below it as a model. */
export class PauseMenu {
  readonly element = el('div', 'menu');
  /** What lights up when a key is pressed, by key code. */
  private readonly keys = new Map<string, HTMLElement>();
  private readonly state = el('p', 'menu-state');
  private readonly heading = el('h2');
  private readonly signed = el('span', 'menu-signed');
  private readonly facts = el('p', 'menu-facts');
  private readonly lap: Lap;
  private readonly relief: LapRelief;
  private readonly tabs = new Map<MenuView, HTMLButtonElement>();
  private readonly pages = new Map<MenuView, HTMLElement>();
  private readonly carNote = el('p', 'menu-note', 'Changing car starts the lap again.');
  private shown: MenuFacts = { lap: null, bestMs: null };
  private readonly closeBtn = this.way('Resume', 'ahead', 'Esc', () => this.act('close'), 'menu-resume');
  private readonly lapOnly: HTMLButtonElement[];
  private readonly restartBtn: HTMLButtonElement;
  private readonly resetBtn: HTMLButtonElement;
  private readonly endlessBtn: HTMLButtonElement;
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
    this.lap = (circuits.tracks as Record<string, Lap>)[track.id];
    this.relief = new LapRelief(this.lap.points, this.lap.heights, this.signs(), (at) => this.describe(at));

    const go = el('div', 'menu-go');
    const restart = this.way('Restart lap', 'back', 'T', () => callbacks.onRestart());
    const reset = this.way('Last checkpoint', 'left', 'R', () => this.act('reset'));
    const quit = this.way('Back to the garage', 'off', '', () => callbacks.onQuit());
    const endless = this.way('Endless drive', 'ahead', '', () => callbacks.onEndless());
    this.lapOnly = [restart, reset, quit];
    this.restartBtn = restart;
    this.resetBtn = reset;
    this.endlessBtn = endless;
    const all = el('a', 'menu-all', 'About the lap and the cars');
    all.href = `./index.html#${track.id}`;
    go.append(this.closeBtn, restart, endless, reset, quit);

    const head = el('div', 'menu-head');
    const place = el('div', 'menu-place');
    place.append(this.heading, this.signed);
    head.append(this.state, place, this.facts);

    // Options
    const options = el('div', 'menu-options');
    const garage = el('div', 'menu-cars');
    for (const c of CAR_SPECS) {
      const b = this.button('', 'menu-car', () => callbacks.onSelectCar(c.id));
      const m = circuits.cars[c.id];
      const numbers = el('span', 'menu-car-figures');
      for (const [value, unit] of [[m.to100.toFixed(1), 's to 100'], [String(m.top), 'km/h']] as const) {
        const f = el('span', '', unit);
        f.prepend(el('b', '', value), ' ');
        numbers.append(f);
      }
      b.append(el('strong', '', c.name), numbers, el('span', 'menu-car-about', c.blurb));
      this.cars.set(c.id, b);
      garage.append(b);
    }
    garage.append(this.carNote);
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
      this.transmissionOption,
      this.option('Car sound', vol, 'M'),
      this.option('Graphics', this.segment('quality', [['high', 'High'], ['low', 'Low']], (v) => callbacks.onOptions({ quality: v as Options['quality'] })), 'Q'),
      this.option('Time of day', this.segment('light', LIGHTS, (v) => callbacks.onOptions({ light: v as Options['light'] })), 'L'),
      this.option('Speed', this.segment('units', [['kmh', 'km/h'], ['mph', 'mph']], (v) => callbacks.onOptions({ units: v as Options['units'] }))),
      this.option('Shake and blur', this.motionBtn),
      this.option('Driving display', this.hudBtn, 'H'),
    );
    if (document.fullscreenEnabled) {
      options.append(this.option('Full screen', this.fullBtn));
      document.addEventListener('fullscreenchange', () => this.setSwitch(this.fullBtn, document.fullscreenElement !== null));
    }
    this.setSwitch(this.fullBtn, false);

    this.keyboardEl = this.buildKeyboard();
    const keys = el('div', 'menu-keys');
    keys.append(this.keyboardEl);

    const side = el('div', 'menu-side');
    const tabs = el('div', 'menu-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', 'Music, cars, keys and options');
    const stack = el('div', 'menu-pages');
    for (const [id, name] of VIEWS) {
      const tab = this.button(name, '', () => this.view(id));
      tab.id = `menu-tab-${id}`;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', `menu-page-${id}`);
      this.tabs.set(id, tab);
      tabs.append(tab);
      const page = el('section', `menu-page menu-page-${id}`);
      page.id = `menu-page-${id}`;
      page.setAttribute('role', 'tabpanel');
      page.setAttribute('aria-labelledby', tab.id);
      page.append({ music, cars: garage, keys, options }[id]);
      this.pages.set(id, page);
      stack.append(page);
    }
    tabs.addEventListener('keydown', (e) => {
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      const at = VIEWS.findIndex(([id]) => this.tabs.get(id) === document.activeElement);
      const next = VIEWS[(at + step + VIEWS.length) % VIEWS.length][0];
      this.view(next);
      this.tabs.get(next)!.focus();
    });
    go.addEventListener('keydown', (e) => {
      const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (!step) return;
      const list = [...go.querySelectorAll<HTMLButtonElement>('.way:not([hidden])')];
      list[(list.indexOf(document.activeElement as HTMLButtonElement) + step + list.length) % list.length].focus();
    });
    side.append(tabs, stack);
    go.append(all);
    root.append(head, go, side, this.relief.element);
    this.view('music');

    window.addEventListener('keydown', (e) => this.light(e.code, true));
    window.addEventListener('keyup', (e) => this.light(e.code, false));
    window.addEventListener('blur', () => this.keys.forEach((k) => k.classList.remove('is-down')));
  }

  view(id: MenuView): void {
    for (const [key, tab] of this.tabs) {
      const on = key === id;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      const page = this.pages.get(key)!;
      page.classList.toggle('is-on', on);
      page.inert = !on;
    }
  }

  private height(at: number): number {
    const { heights } = this.lap;
    return heights[Math.floor(at * heights.length) % heights.length];
  }

  /** The names that stand on the model: the start, the top of the pass, and the lowest and longest parts. */
  private signs(): ReliefSign[] {
    const { heights, streets, metres } = this.lap;
    const at = (i: number) => i / heights.length;
    const [top, foot] = [heights.indexOf(Math.max(...heights)), heights.indexOf(Math.min(...heights))];
    const signs: ReliefSign[] = [{ at: 0.004, name: 'Start', detail: `${(metres / 1000).toFixed(1)} km lap` }];
    signs.push({ at: at(top), name: 'Mt Tenjo pass', detail: `${Math.round(heights[top] + SEA_LEVEL)} m` });
    signs.push({ at: at(foot), name: 'Fujiyoshida', detail: `${Math.round(heights[foot] + SEA_LEVEL)} m` });
    const tunnel = streets.find((s) => s.name === 'Arakura tunnel');
    if (tunnel) signs.push({ at: at(tunnel.at), name: 'Arakura tunnel', detail: `${(tunnel.length / 1000).toFixed(1)} km` });
    return signs;
  }

  private street(at: number): string {
    const i = at * this.lap.heights.length;
    // Each name is given with the middle of its stretch
    const half = this.lap.heights.length / this.lap.metres / 2;
    const on = this.lap.streets.find((s) => Math.abs(i - s.at) <= s.length * half + 2);
    return (on ?? this.lap.streets.reduce((a, b) => (Math.abs(b.at - i) < Math.abs(a.at - i) ? b : a))).name;
  }

  /** Says where the car is, or what lies under the pointer on the model. */
  private describe(at: number | null): void {
    const { lap, bestMs } = this.shown;
    const facts: string[] = [];
    let name = 'Options';
    if (at !== null) {
      name = this.street(at);
      facts.push(`${Math.round(this.height(at) + SEA_LEVEL)} m above the sea`, `${((at * this.lap.metres) / 1000).toFixed(1)} km from the start`);
    } else if (lap) {
      const here = lap.along / this.lap.metres;
      name = lap.street;
      facts.push(`${Math.round(this.height(here) + SEA_LEVEL)} m above the sea`, lap.drive ? `${(lap.drive.metres / 1000).toFixed(1)} km driven` : `Checkpoint ${lap.checkpoint} of ${lap.total}`);
      if (lap.drive) facts.push(`Longest drive ${(lap.drive.longest / 1000).toFixed(1)} km`);
      else if (bestMs !== null) facts.push(`Best lap ${formatLapTime(bestMs)}`);
    } else if (bestMs !== null) facts.push(`Best lap ${formatLapTime(bestMs)}`);
    this.heading.textContent = name;
    this.signed.textContent = SIGNED[name] ?? '';
    this.facts.replaceChildren(...facts.map((f) => el('span', '', f)));
    this.element.classList.toggle('is-looking', at !== null);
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

  show(facts: MenuFacts, view?: MenuView): void {
    const { lap } = facts;
    this.shown = facts;
    if (view) this.view(view);
    this.state.replaceChildren(lap ? 'Paused at ' : 'Before you drive');
    if (lap) this.state.append(el('b', '', lap.drive?.clock ?? formatLapTime(lap.timeMs)));
    const timed = lap !== null && lap.drive === null;
    this.carNote.hidden = !timed;
    this.closeBtn.querySelector('span')!.textContent = lap ? 'Resume' : 'Done';
    for (const b of this.lapOnly) b.hidden = !lap;
    this.endlessBtn.hidden = !timed;
    this.restartBtn.querySelector('span')!.textContent = timed ? 'Restart lap' : 'Timed lap';
    this.resetBtn.querySelector('span')!.textContent = timed ? 'Last checkpoint' : 'Back on the road';
    const locked = timed;
    this.transmissionOption.classList.toggle('is-locked', locked);
    this.transmissionOption.title = locked ? 'Finish or quit the lap to change transmission' : '';
    for (const [id, b] of this.choices) {
      if (id.startsWith('transmission-')) b.disabled = locked;
    }
    this.describe(null);
    this.relief.start(lap ? lap.along / this.lap.metres : null);
    this.open = true;
    this.element.inert = false;
    this.element.scrollTop = 0;
    this.element.classList.add('is-open');
    this.element.focus({ preventScroll: true });
  }

  hide(): void {
    if (!this.open) return;
    this.open = false;
    this.relief.stop();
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
    for (const [name, value] of [['quality', o.quality], ['units', o.units], ['transmission', o.transmission], ['light', o.light]] as const) {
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
