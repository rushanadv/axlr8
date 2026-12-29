/** A stretch of the lap that is worth a name on the model. */
export interface ReliefSign {
  /** 0 at the start line, 1 back at it. */
  at: number;
  name: string;
  detail: string;
}

interface Dot {
  x: number;
  y: number;
  foot: number;
  depth: number;
}

const POINTS = 560;
/** How much taller than life the hills are drawn: a lap of 22 km climbs only 250 m. */
const TALLER = 7.5;
const TILT = 0.4;

const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** The lap as a model cut from sheet metal: the road is its upper edge, at its true height, and the hills hang below it. */
export class LapRelief {
  readonly element = document.createElement('div');
  private readonly canvas = document.createElement('canvas');
  private readonly ctx = this.canvas.getContext('2d')!;
  private readonly plan: Float32Array;
  private readonly dots: Dot[] = [];
  private readonly order: number[] = [];
  private readonly labels: Array<{ i: number; el: HTMLElement; width: number }> = [];
  private readonly base: number;
  private readonly span: number;
  private readonly breadth: number;
  private readonly light: Float32Array;
  private readonly deep: number;
  private width = 1;
  private height = 1;
  private raf = 0;
  private began = 0;
  private you = -1;
  private picked = -1;
  private pointer: { x: number; y: number } | null = null;
  private turn = 0;
  private readonly still = window.matchMedia('(prefers-reduced-motion: reduce)');

  /** `onPick` hears which part of the lap the pointer is on, or null when it has left. */
  constructor(points: readonly number[], heights: readonly number[], signs: readonly ReliefSign[], private readonly onPick: (at: number | null) => void) {
    this.element.className = 'relief';
    this.element.setAttribute('aria-hidden', 'true');
    this.element.append(this.canvas);
    const count = heights.length;
    let [mx, mz] = [0, 0];
    for (let i = 0; i < count; i++) [mx, mz] = [mx + points[i * 2] / count, mz + points[i * 2 + 1] / count];
    // The long side of the lap lies across the screen
    let [xx, zz, xz] = [0, 0, 0];
    for (let i = 0; i < count; i++) {
      const [x, z] = [points[i * 2] - mx, points[i * 2 + 1] - mz];
      [xx, zz, xz] = [xx + x * x, zz + z * z, xz + x * z];
    }
    const lie = 0.5 * Math.atan2(2 * xz, xx - zz);
    const [c, s] = [Math.cos(-lie), Math.sin(-lie)];
    const low = Math.min(...heights);
    this.plan = new Float32Array(POINTS * 3);
    let reach = 0;
    for (let k = 0; k < POINTS; k++) {
      const i = Math.floor((k / POINTS) * count);
      const [x, z] = [points[i * 2] - mx, points[i * 2 + 1] - mz];
      const [px, pz] = [x * c - z * s, x * s + z * c];
      this.plan.set([px, heights[i] - low, pz], k * 3);
      reach = Math.max(reach, Math.hypot(px, pz * 0.7));
      this.dots.push({ x: 0, y: 0, foot: 0, depth: 0 });
      this.order.push(k);
    }
    this.span = reach * 2;
    this.deep = Math.max(...heights) - low;
    this.base = 26;
    const across = Array.from({ length: POINTS }, (_, k) => this.plan[k * 3 + 2]);
    this.breadth = Math.max(...across) - Math.min(...across);
    // Lit from the left: each face takes its light from the way the road runs there
    this.light = Float32Array.from({ length: POINTS }, (_, k) => {
      const [a, b] = [((k - 4 + POINTS) % POINTS) * 3, ((k + 5) % POINTS) * 3];
      const [dx, dz] = [this.plan[b] - this.plan[a], this.plan[b + 2] - this.plan[a + 2]];
      return 0.56 + 0.44 * Math.abs((dx * 0.35 + dz * 0.94) / (Math.hypot(dx, dz) || 1));
    });
    for (const sign of signs) {
      const el = document.createElement('div');
      el.className = 'relief-sign';
      const name = document.createElement('b');
      name.textContent = sign.name;
      const detail = document.createElement('span');
      detail.textContent = sign.detail;
      el.append(name, detail);
      this.element.append(el);
      this.labels.push({ i: Math.round(sign.at * POINTS) % POINTS, el, width: 0 });
    }

    const move = (e: PointerEvent) => {
      const r = this.canvas.getBoundingClientRect();
      this.pointer = { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    this.canvas.addEventListener('pointermove', move);
    this.canvas.addEventListener('pointerdown', move);
    this.canvas.addEventListener('pointerleave', () => {
      this.pointer = null;
      this.pick(-1);
    });
    new ResizeObserver(() => this.resize()).observe(this.element);
  }

  /** `at` is how far round the lap the car is, or null when there is no lap. */
  start(at: number | null): void {
    this.you = at === null ? -1 : clamp(at, 0, 0.9999) * POINTS;
    this.pick(-1);
    this.began = performance.now();
    this.resize();
    cancelAnimationFrame(this.raf);
    const frame = (now: number) => {
      this.draw(now);
      this.raf = requestAnimationFrame(frame);
    };
    this.raf = requestAnimationFrame(frame);
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
    this.pointer = null;
  }

  private pick(i: number): void {
    if (i === this.picked) return;
    this.picked = i;
    this.onPick(i < 0 ? null : i / POINTS);
  }

  private resize(): void {
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    this.width = Math.max(1, this.element.clientWidth);
    this.height = Math.max(1, this.element.clientHeight);
    this.canvas.width = Math.round(this.width * ratio);
    this.canvas.height = Math.round(this.height * ratio);
    this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    for (const l of this.labels) l.width = l.el.offsetWidth;
  }

  private place(rise: number): void {
    const { plan, dots, width, height } = this;
    const [c, s] = [Math.cos(this.turn), Math.sin(this.turn)];
    const [flat, tall] = [Math.sin(TILT), Math.cos(TILT) * TALLER];
    const eye = this.span * 1.7;
    const zoom = Math.min((width * 0.9) / this.span, (height * 0.74) / (this.breadth * flat + (this.deep + this.base) * tall));
    const middle = height * 0.93 - (this.breadth / 2) * flat * zoom * 1.12;
    for (let k = 0; k < POINTS; k++) {
      const [x, y, z] = [plan[k * 3], plan[k * 3 + 1], plan[k * 3 + 2]];
      const [rx, rz] = [x * c - z * s, x * s + z * c];
      const near = (eye / (eye - rz)) * zoom;
      const d = dots[k];
      d.x = width / 2 + rx * near;
      d.foot = middle + rz * flat * near;
      d.y = d.foot - (this.base + y * rise) * tall * near * Math.min(1, rise * 2);
      d.depth = rz;
    }
    this.order.sort((a, b) => dots[a].depth - dots[b].depth);
  }

  private draw(now: number): void {
    const { ctx, dots, width, height } = this;
    const t = (now - this.began) / 1000;
    const calm = this.still.matches;
    const drawn = calm ? 1 : smooth(clamp((t - 0.12) / 1.15, 0, 1));
    const rise = calm ? 1 : 1 - (1 - clamp((t - 0.2) / 1.3, 0, 1)) ** 4;
    // It sways slowly, and leans after the pointer
    const want = (calm ? 0 : Math.sin(t * 0.22) * 0.1) + (this.pointer ? (this.pointer.x / width - 0.5) * 0.24 : 0);
    this.turn += (want - this.turn) * (calm ? 1 : 0.05);
    this.place(rise);
    ctx.clearRect(0, 0, width, height);

    if (this.pointer && drawn === 1) {
      let [best, least] = [-1, 90 * 90];
      for (let k = 0; k < POINTS; k++) {
        const dy = this.pointer.y > dots[k].y && this.pointer.y < dots[k].foot ? 0 : Math.min(Math.abs(this.pointer.y - dots[k].y), Math.abs(this.pointer.y - dots[k].foot));
        const d = (dots[k].x - this.pointer.x) ** 2 + dy * dy * 0.6 - dots[k].depth * 0.02;
        if (d < least) [best, least] = [k, d];
      }
      this.pick(best);
    }

    // A soft shadow on the ground it stands on
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.3)';
    ctx.lineWidth = 9;
    ctx.beginPath();
    for (let k = 0; k <= POINTS * drawn; k++) ctx.lineTo(dots[k % POINTS].x, dots[k % POINTS].foot + 5);
    ctx.stroke();

    const shown = POINTS * drawn;
    for (const k of this.order) {
      if (k >= shown) continue;
      const n = (k + 1) % POINTS;
      const [a, b] = [dots[k], dots[n]];
      const far = clamp(0.5 + a.depth / this.span, 0, 1);
      const v = this.light[k] * (0.62 + 0.38 * far);
      const done = this.you >= 0 && k < this.you;
      ctx.fillStyle = done ? `rgb(${245 * v} ${176 * v} ${8 * v})` : `rgb(${10 * v} ${136 * v} ${84 * v})`;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineTo(b.x, b.foot);
      ctx.lineTo(a.x, a.foot);
      ctx.closePath();
      ctx.fill();
      // Closes the hairline between one face and the next
      ctx.strokeStyle = ctx.fillStyle;
      ctx.lineWidth = 0.8;
      ctx.stroke();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.6 + far * 2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    const after = calm ? 1 : smooth(clamp((t - 1.1) / 0.5, 0, 1));
    const taken: Array<[number, number, number]> = [];
    if (this.you >= 0) {
      const d = dots[Math.floor(this.you)];
      this.pin(d, 34 * after, '#f5b800', 7);
      taken.push([d.x - 12, d.x + 12, d.y - 34]);
    }
    for (const { i, el, width: w } of this.labels) {
      if (!w) continue; // small screens leave the names out
      const d = dots[i];
      const x = clamp(d.x, w / 2 + 4, width - w / 2 - 4);
      let top = d.y - 26;
      for (const [from, to, y] of taken) if (x + w / 2 > from && x - w / 2 < to && Math.abs(y - top) < 40) top = y - 42;
      taken.push([x - w / 2, x + w / 2, top]);
      el.style.transform = `translate(${x - w / 2}px, ${top}px) translateY(-100%)`;
      el.style.opacity = String(after * (this.picked < 0 ? 1 : 0.35));
      ctx.globalAlpha = after * (this.picked < 0 ? 1 : 0.35);
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(d.x, d.y);
      ctx.lineTo(d.x, top);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    if (this.picked >= 0) this.pin(dots[this.picked], 46, '#fff', 6);
  }

  private pin(d: Dot, tall: number, colour: string, r: number): void {
    const { ctx } = this;
    ctx.strokeStyle = colour;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(d.x, d.y);
    ctx.lineTo(d.x, d.y - tall);
    ctx.stroke();
    ctx.fillStyle = colour;
    ctx.strokeStyle = 'rgba(18, 23, 26, 0.9)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(d.x, d.y - tall, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
}
