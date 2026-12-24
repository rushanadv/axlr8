import type { CarSpec } from '../car/specs';

const SIZE = 210;
const START = Math.PI * 0.78;
const SWEEP = Math.PI * 1.3;
const R = 92;

/** Rev counter: a printed scale drawn once per car, and a needle drawn every frame. */
export class Tachometer {
  readonly element = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D;
  private readonly face = document.createElement('canvas');
  private readonly ratio = Math.min(2, window.devicePixelRatio || 1);
  private redline = 8000;
  private full = 9000;
  private shown = 0;

  constructor() {
    this.element.className = 'hud-tach';
    this.element.setAttribute('aria-hidden', 'true');
    for (const c of [this.element, this.face]) c.width = c.height = SIZE * this.ratio;
    this.ctx = this.element.getContext('2d')!;
  }

  setCar(spec: CarSpec): void {
    this.redline = spec.redline;
    this.full = Math.ceil((spec.redline + 400) / 1000) * 1000;
    const g = this.face.getContext('2d')!;
    g.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    g.clearRect(0, 0, SIZE, SIZE);
    g.translate(SIZE / 2, SIZE / 2);
    g.fillStyle = 'rgba(14, 16, 18, 0.72)';
    g.beginPath();
    g.arc(0, 0, R + 9, 0, Math.PI * 2);
    g.fill();
    g.lineWidth = 5;
    g.strokeStyle = 'rgba(224, 58, 42, 0.95)';
    g.beginPath();
    g.arc(0, 0, R - 1, this.angle(spec.redline - 500), this.angle(this.full));
    g.stroke();
    g.font = '600 13px Oxanium, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (let rpm = 0; rpm <= this.full; rpm += 250) {
      const a = this.angle(rpm);
      const major = rpm % 1000 === 0;
      const len = major ? 11 : rpm % 500 === 0 ? 7 : 4;
      g.strokeStyle = rpm >= spec.redline - 500 ? '#ff8a78' : 'rgba(255, 255, 255, 0.82)';
      g.lineWidth = major ? 2.2 : 1;
      g.beginPath();
      g.moveTo(Math.cos(a) * (R + 1), Math.sin(a) * (R + 1));
      g.lineTo(Math.cos(a) * (R + 1 - len), Math.sin(a) * (R + 1 - len));
      g.stroke();
      if (major) {
        g.fillStyle = rpm >= spec.redline - 500 ? '#ff8a78' : 'rgba(255, 255, 255, 0.86)';
        g.fillText(String(rpm / 1000), Math.cos(a) * (R - 21), Math.sin(a) * (R - 21));
      }
    }
  }

  update(rev: number): void {
    // Needles have a little weight
    this.shown += (rev * this.redline - this.shown) * 0.45;
    const c = this.ctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.element.width, this.element.height);
    c.drawImage(this.face, 0, 0);
    c.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    c.translate(SIZE / 2, SIZE / 2);
    c.rotate(this.angle(this.shown));
    c.fillStyle = '#f5a524';
    c.beginPath();
    c.moveTo(46, -2.6);
    c.lineTo(R - 3, -0.9);
    c.lineTo(R - 3, 0.9);
    c.lineTo(46, 2.6);
    c.fill();
  }

  private angle(rpm: number): number {
    return START + (Math.min(rpm, this.full) / this.full) * SWEEP;
  }
}
