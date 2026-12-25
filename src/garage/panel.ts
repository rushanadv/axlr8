import { cars as MEASURED } from '../landing/circuits.json';
import { CAR_SPECS, type CarSpec } from '../car/specs';
import type { Options } from '../options';
import './garage.css';

export type Look = 'studio' | 'smoke' | 'pressure';
export type Angle = 'front' | 'side' | 'back' | 'top';

export interface PanelCallbacks {
  onCar: (id: string) => void;
  onLook: (look: Look) => void;
  onAngle: (angle: Angle) => void;
  onWind: (kmh: number) => void;
  onDrive: () => void;
  onLeave: () => void;
}

const LOOKS: ReadonlyArray<readonly [Look, string]> = [['studio', 'Car'], ['smoke', 'Airflow'], ['pressure', 'Pressure']];
const ANGLES: ReadonlyArray<readonly [Angle, string]> = [['front', 'Front'], ['side', 'Side'], ['back', 'Back'], ['top', 'Top']];
const KEY_TEXT = {
  smoke: ['Slowed down', 'Sped up', 'Smoke follows the air around this car’s own shape.'],
  pressure: ['Air pulls away', 'Air pushes', 'How hard the air presses on each part of the body.'],
} as const;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
}

/** Everything written around the car in the garage. */
export class GaragePanel {
  readonly element = el('section', 'garage');
  private readonly name = el('h2');
  private readonly about = el('p', 'garage-about');
  private readonly figures = el('dl', 'garage-figures');
  private readonly air = el('div', 'garage-air');
  private readonly wind = el('input');
  private readonly windText = el('output');
  private readonly down = el('dd');
  private readonly drag = el('dd');
  private readonly keyEl = el('div', 'garage-key');
  private readonly note = el('p', 'garage-note');
  private readonly pressed = new Map<string, HTMLButtonElement>();
  private spec: CarSpec = CAR_SPECS[0];
  private units: Options['units'] = 'kmh';
  private kmh = 160;

  constructor(private readonly callbacks: PanelCallbacks) {
    const root = this.element;
    root.hidden = true;
    root.setAttribute('aria-label', 'Garage');
    this.name.tabIndex = -1;

    const leave = this.button('Leave garage', 'garage-leave', () => callbacks.onLeave());
    const cars = this.group('Car', 'garage-cars', CAR_SPECS.map((c) => [`car-${c.id}`, c.name, () => callbacks.onCar(c.id)]));
    const info = el('div', 'garage-info');
    const drive = this.button('Drive this car', 'garage-drive', () => callbacks.onDrive());
    info.append(this.name, this.about, this.figures);

    this.wind.type = 'range';
    this.wind.min = '60';
    this.wind.max = '270';
    this.wind.step = '10';
    this.wind.value = String(this.kmh);
    this.wind.id = 'garage-wind';
    this.wind.addEventListener('input', () => {
      this.kmh = Number(this.wind.value);
      this.showWind();
      callbacks.onWind(this.kmh);
    });
    // Arrow keys belong to the slider while it is in use
    this.wind.addEventListener('keydown', (e) => {
      if (e.key.startsWith('Arrow')) e.stopPropagation();
    });
    const label = el('label', '', 'Wind speed');
    label.htmlFor = this.wind.id;
    const speed = el('div', 'garage-wind');
    speed.append(label, this.windText, this.wind);
    const forces = el('dl', 'garage-figures');
    for (const [name, value] of [['Downforce', this.down], ['Air resistance', this.drag]] as const) {
      const pair = el('div');
      pair.append(value, el('dt', '', name));
      forces.append(pair);
    }
    this.air.append(this.note, this.keyEl, speed, forces);

    const looks = this.group('Show', 'garage-looks', LOOKS.map(([id, text]) => [`look-${id}`, text, () => callbacks.onLook(id)]));
    const angles = this.group('View from', 'garage-angles', ANGLES.map(([id, text]) => [`angle-${id}`, text, () => callbacks.onAngle(id)]));
    const bar = el('div', 'garage-bar');
    bar.append(looks, angles, drive);
    root.append(leave, cars, info, this.air, bar);
    this.showWind();
  }

  private button(text: string, className: string, onClick: () => void): HTMLButtonElement {
    const b = el('button', className, text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  private group(label: string, className: string, items: ReadonlyArray<readonly [string, string, () => void]>): HTMLElement {
    const row = el('div', className);
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', label);
    for (const [id, text, act] of items) {
      const b = this.button(text, '', act);
      this.pressed.set(id, b);
      row.append(b);
    }
    return row;
  }

  private press(kind: string, id: string | null): void {
    for (const [key, b] of this.pressed) if (key.startsWith(`${kind}-`)) b.setAttribute('aria-pressed', String(key === `${kind}-${id}`));
  }

  private speed(kmh: number): string {
    return this.units === 'mph' ? `${Math.round(kmh * 0.621371)} mph` : `${kmh} km/h`;
  }

  setCar(id: string): void {
    this.spec = CAR_SPECS.find((c) => c.id === id) ?? CAR_SPECS[0];
    this.name.textContent = this.spec.name;
    this.about.textContent = this.spec.blurb;
    this.press('car', id);
    this.showFigures();
    this.showWind();
  }

  private showFigures(): void {
    const f = MEASURED[this.spec.id];
    this.figures.replaceChildren();
    for (const [value, name] of [
      [`${f.to100.toFixed(1)} s`, `0 to ${this.speed(100)}`],
      [`${f.to200.toFixed(1)} s`, `0 to ${this.speed(200)}`],
      [this.speed(f.top), 'Top speed'],
    ]) {
      const pair = el('div');
      pair.append(el('dd', '', value), el('dt', '', name));
      this.figures.append(pair);
    }
  }

  /** The forces are the ones the game drives with, not a result of the airflow drawing. */
  private showWind(): void {
    const v = this.kmh / 3.6;
    this.windText.textContent = this.speed(this.kmh);
    this.wind.setAttribute('aria-valuetext', this.speed(this.kmh));
    this.wind.style.setProperty('--v', `${((this.kmh - 60) / 210) * 100}%`);
    this.down.textContent = `${Math.round(this.spec.aero * v * v * 100)}% of its weight`;
    this.drag.textContent = `${Math.round(((this.spec.drag * v * v) / 9.81) * 100)}% of its weight`;
  }

  setLook(look: Look): void {
    this.press('look', look);
    this.element.dataset.look = look;
    if (look === 'studio') return;
    const [low, high, note] = KEY_TEXT[look];
    this.note.textContent = note;
    this.keyEl.replaceChildren(el('i'), el('span', '', low), el('span', '', high));
  }

  setAngle(angle: Angle | null): void {
    this.press('angle', angle);
  }

  setProblem(text: string): void {
    this.note.textContent = text;
  }

  setUnits(units: Options['units']): void {
    if (this.units === units) return;
    this.units = units;
    this.showFigures();
    this.showWind();
  }

  show(): void {
    this.element.hidden = false;
    this.name.focus({ preventScroll: true });
  }

  hide(): void {
    this.element.hidden = true;
  }
}
