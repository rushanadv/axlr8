import type { CarSpec } from '../car/specs';

/** Drawn at this size and scaled to whatever room the layout gives it. */
const SIZE = 240;
const START = Math.PI * 0.8;
const SWEEP = Math.PI * 1.4;
const RIM = 112;
/** Rev band: inner and outer edge. */
const REV_IN = 60;
const REV_OUT = 68;
const AMBER = '#ffb020';
const RED = '#ff5a45';

const SCALES = {
  kmh: { factor: 1, max: 300, step: 10, label: 50, unit: 'km/h' },
  mph: { factor: 0.621371, max: 180, step: 5, label: 30, unit: 'mph' },
} as const;

export interface DialReading {
  kmh: number;
  /** 0..1 of the redline. */
  rev: number;
  /** -1 is reverse. */
  gear: number;
}

/** Speedometer: a needle over a speed scale, with the revs on a band inside it and the gears below. */
export class Dial {
  readonly element = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D;
  private readonly face = document.createElement('canvas');
  private readonly watch: ResizeObserver;
  private units: keyof typeof SCALES = 'kmh';
  private manual = false;
  private redline = 8000;
  private full = 9000;
  private gears = 6;
  private rev = 0;
  private kmh = 0;
  private last: DialReading = { kmh: 0, rev: 0, gear: 1 };
  /** Canvas pixels per design unit. */
  private k = 1;
  private small = false;

  constructor() {
    this.element.className = 'hud-dial';
    this.element.setAttribute('aria-hidden', 'true');
    this.ctx = this.element.getContext('2d')!;
    this.fit(SIZE);
    this.watch = new ResizeObserver(() => this.fit(this.element.clientWidth));
    this.watch.observe(this.element);
    // The lettering is printed once, so it has to wait for its typeface
    void document.fonts.ready.then(() => this.print());
  }

  setCar(spec: CarSpec): void {
    this.redline = spec.redline;
    this.full = Math.ceil((spec.redline + 400) / 1000) * 1000;
    this.gears = spec.gears.length;
    this.print();
  }

  setUnits(units: keyof typeof SCALES): void {
    this.units = units;
    this.print();
  }

  setManual(manual: boolean): void {
    if (this.manual === manual) return;
    this.manual = manual;
    this.print();
    this.update(this.last);
  }

  update(now: DialReading): void {
    this.last = now;
    // Needles have a little weight
    this.rev += (now.rev * this.redline - this.rev) * 0.45;
    this.kmh += (now.kmh - this.kmh) * 0.5;
    const c = this.ctx;
    const scale = SCALES[this.units];
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.element.width, this.element.height);
    c.drawImage(this.face, 0, 0);
    this.centre(c);

    // Revs, filling the band
    const hot = this.rev > this.redline - 500;
    c.lineWidth = REV_OUT - REV_IN;
    c.strokeStyle = hot ? RED : '#f2f4f5';
    c.beginPath();
    c.arc(0, 0, (REV_IN + REV_OUT) / 2, START, this.revAngle(this.rev));
    c.stroke();

    // Speed: the arc behind the needle, then the needle
    const a = this.speedAngle(Math.max(0, this.kmh) * scale.factor);
    c.lineWidth = 4;
    c.strokeStyle = AMBER;
    c.beginPath();
    c.arc(0, 0, RIM - 5, START, a);
    c.stroke();
    c.save();
    c.rotate(a);
    c.shadowColor = 'rgba(0, 0, 0, 0.6)';
    c.shadowBlur = 5 * this.k;
    c.fillStyle = AMBER;
    c.beginPath();
    c.moveTo(REV_OUT + 3, -2.7);
    c.lineTo(RIM - 3, -1.1);
    c.lineTo(RIM - 3, 1.1);
    c.lineTo(REV_OUT + 3, 2.7);
    c.fill();
    c.restore();

    c.textAlign = 'center';
    c.textBaseline = 'alphabetic';
    c.fillStyle = '#ffffff';
    c.font = `700 ${this.small ? 56 : 50}px Oxanium, sans-serif`;
    c.fillText(String(Math.round(Math.max(0, now.kmh) * scale.factor)), 0, this.small ? 14 : 11);
    this.drawGears(c, now.gear, hot);
  }

  dispose(): void {
    this.watch.disconnect();
  }

  private drawGears(c: CanvasRenderingContext2D, gear: number, hot: boolean): void {
    const y = 88;
    const on = gear < 0 ? 0 : Math.max(1, gear);
    if (this.small) {
      c.font = '700 40px Oxanium, sans-serif';
      c.fillStyle = hot || on === 0 ? RED : AMBER;
      c.fillText(on === 0 ? 'R' : String(on), 0, y + 10);
      return;
    }
    const gap = 17;
    const left = (-gap * this.gears) / 2;
    for (let g = 0; g <= this.gears; g++) {
      const now = g === on;
      c.font = now ? '700 25px Oxanium, sans-serif' : '600 13px Oxanium, sans-serif';
      c.fillStyle = now ? (hot || g === 0 ? RED : AMBER) : 'rgba(255, 255, 255, 0.5)';
      c.fillText(g === 0 ? 'R' : String(g), left + g * gap, y + (now ? 3 : 0));
    }
  }

  private fit(width: number): void {
    if (width < 1) return;
    const px = Math.round(width * Math.min(2, window.devicePixelRatio || 1));
    this.k = px / SIZE;
    this.small = width < 175;
    if (this.element.width !== px || this.face.width !== px) for (const c of [this.element, this.face]) c.width = c.height = px;
    this.print();
    // Changing its size wipes a canvas
    this.update(this.last);
  }

  /** Everything that stays put: the plate, both scales and the unit. */
  private print(): void {
    const g = this.face.getContext('2d')!;
    const scale = SCALES[this.units];
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, this.face.width, this.face.height);
    this.centre(g);

    const plate = g.createRadialGradient(0, 0, 20, 0, 0, RIM);
    plate.addColorStop(0, 'rgba(12, 14, 16, 0.84)');
    plate.addColorStop(1, 'rgba(12, 14, 16, 0.62)');
    g.fillStyle = plate;
    g.beginPath();
    g.arc(0, 0, RIM, 0, Math.PI * 2);
    g.fill();

    g.lineWidth = 4;
    g.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    g.beginPath();
    g.arc(0, 0, RIM - 5, START, START + SWEEP);
    g.stroke();

    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = '#ffffff';
    g.font = `600 ${this.small ? 17 : 13}px Oxanium, sans-serif`;
    for (let v = 0; v <= scale.max; v += scale.step) {
      const major = v % scale.label === 0;
      if (this.small && !major) continue;
      const a = this.speedAngle(v);
      const out = RIM - 9;
      const len = major ? 9 : 5;
      g.strokeStyle = major ? '#ffffff' : 'rgba(255, 255, 255, 0.55)';
      g.lineWidth = major ? 2.2 : 1.1;
      g.beginPath();
      g.moveTo(Math.cos(a) * out, Math.sin(a) * out);
      g.lineTo(Math.cos(a) * (out - len), Math.sin(a) * (out - len));
      g.stroke();
      // Small dials keep every other number
      if (major && (!this.small || (v / scale.label) % 2 === 0)) g.fillText(String(v), Math.cos(a) * (RIM - 30), Math.sin(a) * (RIM - 29));
    }

    // Rev band, notched at every thousand
    g.lineWidth = REV_OUT - REV_IN;
    for (const [from, to, colour] of [
      [0, this.redline - 500, 'rgba(255, 255, 255, 0.17)'],
      [this.redline - 500, this.full, 'rgba(255, 90, 69, 0.5)'],
    ] as const) {
      g.strokeStyle = colour;
      g.beginPath();
      g.arc(0, 0, (REV_IN + REV_OUT) / 2, this.revAngle(from), this.revAngle(to));
      g.stroke();
    }
    g.fillStyle = 'rgba(255, 255, 255, 0.76)';
    g.strokeStyle = 'rgba(255, 255, 255, 0.5)';
    g.lineWidth = 1.2;
    for (let rpm = 0; rpm <= this.full; rpm += 1000) {
      const a = this.revAngle(rpm);
      g.beginPath();
      g.moveTo(Math.cos(a) * (REV_IN - 3), Math.sin(a) * (REV_IN - 3));
      g.lineTo(Math.cos(a) * REV_OUT, Math.sin(a) * REV_OUT);
      g.stroke();
    }

    g.fillStyle = 'rgba(255, 255, 255, 0.8)';
    g.font = `600 ${this.small ? 18 : 13}px Oxanium, sans-serif`;
    g.fillText(scale.unit, 0, this.small ? 32 : 27);
    if (this.manual) {
      g.fillStyle = AMBER;
      g.font = `700 ${this.small ? 13 : 11}px Oxanium, sans-serif`;
      g.fillText('MANUAL', 0, this.small ? 52 : 47);
    }
  }

  private centre(c: CanvasRenderingContext2D): void {
    c.setTransform(this.k, 0, 0, this.k, (SIZE / 2) * this.k, (SIZE / 2) * this.k);
  }

  private speedAngle(v: number): number {
    const { max } = SCALES[this.units];
    return START + (Math.min(v, max) / max) * SWEEP;
  }

  private revAngle(rpm: number): number {
    return START + (Math.max(0, Math.min(rpm, this.full)) / this.full) * SWEEP;
  }
}
