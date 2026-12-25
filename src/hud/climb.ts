import type { CarState, CityData, RoutePoint } from '../types';

/** Height of Lake Ashi above the sea, which is the lap's own zero (m). */
const LAKE = 726;
const W = 196;
const H = 74;
const LEFT = 10;
const RIGHT = W - 10;
const TOP = 32;
const FOOT = H - 9;

/** The lap's climbs from the start line to the finish, with the car on them. Mountain tracks only. */
export class Climb {
  readonly element = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D;
  private readonly ratio = Math.min(2, window.devicePixelRatio || 1);
  private readonly route: RoutePoint[];
  private readonly outline: Path2D;
  private readonly area: Path2D;
  private readonly covered: Array<[number, number]> = [];
  private readonly low: number;
  private readonly high: number;
  private grade = 0;

  constructor(private readonly data: CityData) {
    this.element.className = 'hud-climb';
    this.element.setAttribute('aria-hidden', 'true');
    this.element.width = W * this.ratio;
    this.element.height = H * this.ratio;
    this.ctx = this.element.getContext('2d')!;
    this.route = data.route;
    const ys = this.route.map((p) => p.y ?? 0);
    this.low = Math.min(...ys);
    this.high = Math.max(...ys);
    this.outline = new Path2D();
    this.route.forEach((p, i) => (i ? this.outline.lineTo(this.x(p.s), this.y(p.y!)) : this.outline.moveTo(this.x(p.s), this.y(p.y!))));
    this.outline.lineTo(RIGHT, this.y(ys[0]));
    this.area = new Path2D(this.outline);
    this.area.lineTo(RIGHT, FOOT);
    this.area.lineTo(LEFT, FOOT);
    this.area.closePath();
    for (const o of data.mountain?.structures ?? []) if (o.kind !== 'bridge') this.covered.push([this.x(o.from), this.x(o.to)]);
  }

  update(car: CarState): void {
    const c = this.ctx;
    c.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    c.clearRect(0, 0, W, H);
    c.fillStyle = 'rgba(12, 14, 16, 0.66)';
    c.beginPath();
    c.roundRect(0, 0, W, H, 8);
    c.fill();

    const x = this.x(car.along);
    c.fillStyle = 'rgba(255, 255, 255, 0.14)';
    c.fill(this.area);
    c.save();
    c.beginPath();
    c.rect(0, 0, x, H);
    c.clip();
    c.fillStyle = 'rgba(255, 255, 255, 0.3)';
    c.fill(this.area);
    c.restore();
    c.lineWidth = 1.6;
    c.lineJoin = 'round';
    c.strokeStyle = '#ffffff';
    c.stroke(this.outline);
    // Tunnel and rock shed, as bars along the foot
    c.fillStyle = 'rgba(255, 255, 255, 0.75)';
    for (const [a, b] of this.covered) c.fillRect(a, FOOT - 2.5, b - a, 2.5);

    const y = this.y(car.y);
    c.fillStyle = '#ffb020';
    c.strokeStyle = 'rgba(12, 14, 16, 0.9)';
    c.lineWidth = 2;
    c.beginPath();
    c.arc(x, y, 4.4, 0, Math.PI * 2);
    c.fill();
    c.stroke();

    // Slope the way the car faces, steadied so the figure can be read
    this.grade += (-(car.slopeX * Math.sin(car.yaw) + car.slopeZ * Math.cos(car.yaw)) - this.grade) * 0.06;
    const percent = Math.round(this.grade * 100);
    c.textBaseline = 'alphabetic';
    c.textAlign = 'left';
    c.fillStyle = '#ffffff';
    c.font = '700 14px Oxanium, sans-serif';
    c.fillText(`${Math.round(LAKE + car.y)} m`, LEFT, 20);
    c.textAlign = 'right';
    c.font = '600 12px Oxanium, sans-serif';
    c.fillStyle = 'rgba(255, 255, 255, 0.8)';
    c.fillText(percent === 0 ? 'Level' : `${Math.abs(percent)}% ${percent > 0 ? 'up' : 'down'}`, RIGHT, 20);
  }

  private x(s: number): number {
    return LEFT + (Math.max(0, Math.min(1, s / this.data.routeLength)) * (RIGHT - LEFT));
  }

  private y(h: number): number {
    return FOOT - 4 - ((h - this.low) / Math.max(1, this.high - this.low)) * (FOOT - 4 - TOP);
  }
}
