import { CIRCUITS } from './data';

const DRAW = 640;
const OPEN = 820;
const ROAD = 15; // width of the drawn road, in px

type Picture = HTMLImageElement | HTMLVideoElement | HTMLCanvasElement;

const inOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);
const clamp = (t: number) => Math.min(1, Math.max(0, t));

/** The lap, fitted into the picture. Tall laps are turned on their side where the picture is wide. */
function layLap(id: string, w: number, h: number): { path: Path2D; length: number; at: Array<[number, number]>; reach: number } {
  const raw = CIRCUITS[id].points;
  let pts: Array<[number, number]> = [];
  for (let i = 0; i < raw.length; i += 2) pts.push([raw[i], raw[i + 1]]);
  const span = () => [0, 1].map((c) => {
    const all = pts.map((p) => p[c]);
    return [Math.min(...all), Math.max(...all)];
  });
  let [x, y] = span();
  if ((x[1] - x[0] > y[1] - y[0]) !== w > h) {
    pts = pts.map(([a, b]) => [b, -a]);
    [x, y] = span();
  }
  const wide = w > 860;
  const k = Math.min((w * (wide ? 0.5 : 0.8)) / (x[1] - x[0]), (h * 0.62) / (y[1] - y[0]));
  const cx = w * (wide ? 0.7 : 0.5);
  const cy = h * 0.56;
  const at = pts.map(([a, b]): [number, number] => [cx + (a - (x[0] + x[1]) / 2) * k, cy + (b - (y[0] + y[1]) / 2) * k]);
  const path = new Path2D();
  let length = 0;
  at.forEach(([a, b], i) => {
    if (i) path.lineTo(a, b);
    else path.moveTo(a, b);
    const n = at[(i + 1) % at.length];
    length += Math.hypot(n[0] - a, n[1] - b);
  });
  path.closePath();
  // How wide the road must grow before it covers every corner
  const reach = Math.max(...[[0, 0], [w, 0], [0, h], [w, h]].map(([a, b]) => Math.min(...at.map((p) => Math.hypot(p[0] - a, p[1] - b)))));
  return { path, length, at, reach };
}

/**
 * From one place to the next: the new lap is drawn over the old picture as a road, and the road then
 * widens until it is all there is to see. The picture of the new place is inside it.
 */
export class Passage {
  private canvas: HTMLCanvasElement | null = null;
  private frame = 0;
  /** The picture the current lap is being drawn over, how far it has dimmed, and whether the new place is mostly in sight. */
  private under: Picture | null = null;
  private dimmed = 0;
  private opening = false;

  constructor(private readonly host: HTMLElement) {}

  /** `ready` settles when `to` can be drawn. `covered` runs once the old picture is out of sight. */
  run(id: string, from: Picture, to: HTMLImageElement, ready: Promise<unknown>, covered: () => void): void {
    const { width: w, height: h } = this.host.getBoundingClientRect();
    const scale = Math.min(devicePixelRatio, 1.5, 2560 / w);
    // Picked again half way: an unfinished lap is wiped, and an opening road stays as the picture to draw over
    let under = from;
    let dim = 0;
    if (this.canvas) {
      cancelAnimationFrame(this.frame);
      if (this.opening || !this.under) under = this.canvas;
      else {
        under = this.under;
        dim = this.dimmed;
      }
      this.canvas.getAnimations().forEach((a) => a.cancel());
      this.canvas.remove();
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    this.canvas = canvas;
    this.under = under;
    this.opening = false;
    const g = canvas.getContext('2d')!;
    const inside = document.createElement('canvas');
    inside.width = canvas.width;
    inside.height = canvas.height;
    const m = inside.getContext('2d')!;
    for (const c of [g, m]) {
      c.scale(scale, scale);
      c.lineJoin = 'round';
      c.lineCap = 'round';
    }

    const [px, py] = getComputedStyle(this.host.querySelector('img')!).objectPosition.split(' ').map((v) => parseFloat(v) / 100);
    const cover = (c: CanvasRenderingContext2D, p: Picture, zoom: number) => {
      const pw = p instanceof HTMLVideoElement ? p.videoWidth : p instanceof HTMLImageElement ? p.naturalWidth : p.width;
      const ph = p instanceof HTMLVideoElement ? p.videoHeight : p instanceof HTMLImageElement ? p.naturalHeight : p.height;
      if (!pw || !ph) return;
      const k = Math.max(w / pw, h / ph) * zoom;
      c.drawImage(p, (w - pw * k) * px, (h - ph * k) * py, pw * k, ph * k);
    };

    const lap = layLap(id, w, h);
    const line = (c: CanvasRenderingContext2D, width: number, colour: string) => {
      c.lineWidth = width;
      c.strokeStyle = colour;
      c.stroke(lap.path);
    };
    let start = 0;
    let opened = 0;
    let loaded = false;
    void ready.catch(() => undefined).then(() => (loaded = true));

    const step = (now: number) => {
      start ||= now;
      const drawn = inOut(clamp((now - start) / DRAW));
      if (drawn === 1 && loaded) opened ||= now;
      const open = opened ? clamp((now - opened) / OPEN) : 0;
      if (open === 1) {
        this.finish(canvas, () => cover(g, to, 1), covered);
        return;
      }
      const e = inOut(open);
      this.opening = open > 0.55;
      this.dimmed = Math.max(dim, drawn);
      cover(g, under, 1 + 0.03 * this.dimmed + 0.05 * e);
      g.fillStyle = `rgb(20 24 26 / ${0.42 * this.dimmed})`;
      g.fillRect(0, 0, w, h);

      // It grows by the same factor every moment, the way a road does as you come down to it
      const width = ROAD * ((lap.reach * 2.1) / ROAD) ** e;
      const edge = 3 + 7 * e;
      const dash = drawn < 1 ? [lap.length * drawn, lap.length * 2] : [];
      g.setLineDash(dash);
      line(g, width + edge * 2, '#fff');
      line(g, width, '#2b2d2f');
      if (open > 0) {
        m.globalCompositeOperation = 'copy';
        line(m, width, '#000');
        m.globalCompositeOperation = 'source-in';
        cover(m, to, 1.14 - 0.14 * e);
        g.globalAlpha = clamp(open * 5);
        g.drawImage(inside, 0, 0, w, h);
        g.globalAlpha = 1;
      }
      const paint = 1 - clamp(open * 4);
      if (paint > 0) {
        g.globalAlpha = paint;
        // Centre line, and an arrow at the front of the lap
        g.save();
        g.lineCap = 'butt';
        g.beginPath();
        const upTo = drawn * lap.at.length;
        for (let i = 0; i < upTo; i++) g.lineTo(...lap.at[i]);
        g.setLineDash([9, 8]);
        g.lineWidth = 2;
        g.strokeStyle = '#f5b800';
        g.stroke();
        g.restore();
        const i = Math.min(lap.at.length - 1, Math.floor(upTo));
        const [ax, ay] = lap.at[i];
        const [bx, by] = lap.at[(i + 2) % lap.at.length];
        g.save();
        g.translate(ax, ay);
        g.rotate(Math.atan2(by - ay, bx - ax));
        g.fillStyle = '#f5b800';
        g.beginPath();
        g.moveTo(22, 0);
        g.lineTo(-10, -15);
        g.lineTo(-4, 0);
        g.lineTo(-10, 15);
        g.fill();
        g.restore();
        g.globalAlpha = 1;
      }
      this.frame = requestAnimationFrame(step);
    };
    step(performance.now());
    this.host.append(canvas);
  }

  /** The canvas gives way to the film, which has had time to start underneath. */
  private finish(canvas: HTMLCanvasElement, last: () => void, covered: () => void): void {
    last();
    covered();
    canvas.animate({ opacity: [1, 0] }, { duration: 450, easing: 'linear', fill: 'forwards' }).finished.then(
      () => {
        canvas.remove();
        if (this.canvas !== canvas) return;
        this.canvas = null;
        this.under = null;
      },
      () => undefined,
    );
  }
}

/** New words push the old ones up and out, like the drum of a changing road sign. */
export function roll(el: HTMLElement, text: string, still: boolean): void {
  if (el.dataset.text === text) return;
  const before = el.getBoundingClientRect();
  const old = document.createElement('span');
  old.textContent = el.dataset.text ?? el.textContent;
  el.dataset.text = text;
  const next = document.createElement('span');
  next.textContent = text;
  el.replaceChildren(next);
  if (still || !before.width) return;
  old.setAttribute('aria-hidden', 'true');
  old.className = 'was';
  el.classList.add('roll');
  const after = el.getBoundingClientRect();
  old.style.width = `${before.width}px`;
  el.append(old);
  const how = { duration: 620, easing: 'cubic-bezier(0.7, 0, 0.2, 1)', fill: 'backwards' } as const;
  next.animate({ transform: ['translateY(110%)', 'none'] }, how);
  if (Math.abs(after.width - before.width) > 1) el.animate({ width: [`${before.width}px`, `${after.width}px`] }, how);
  void old.animate({ transform: ['none', 'translateY(-110%)'] }, how).finished.then(() => old.remove(), () => undefined);
}
