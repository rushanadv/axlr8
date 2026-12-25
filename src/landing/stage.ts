import { TRACKS, bestLapKey } from '../tracks';
import { CIRCUITS, lapTime, svg, type Circuit } from './data';
import { Model, type ModelData, type Place } from './model';

/** Scrolling this many screens drives one whole lap. */
const SCREENS = 3.6;

/** The scale model: scrolling drives the car round the lap, and it rolls on by itself at the speed of a real one. */
export class Stage {
  private readonly section = document.querySelector<HTMLElement>('#lap')!;
  private readonly canvas = document.querySelector<HTMLCanvasElement>('#model')!;
  private readonly sign = document.querySelector<HTMLElement>('#street')!;
  private readonly speedEl = document.querySelector<HTMLElement>('#lap-speed')!;
  private readonly clockEl = document.querySelector<HTMLElement>('#lap-clock')!;
  private readonly heightEl = document.querySelector<HTMLElement>('#lap-height')!;
  private readonly dots = new Map<string, SVGCircleElement>();
  private readonly tray = document.querySelector<HTMLElement>('#tray')!;
  private model: Model | null = null;
  private readonly files = new Map<string, Promise<ModelData>>();
  private route: number[] = [];
  private shown = '';
  private wanted = '';
  private rise = 0;
  /** Seconds rolled by itself, on top of what scrolling has driven. */
  private rolled = 0;
  private time = -1;
  private heading = { tx: 0, tz: 1, y: 0 };
  private seen = false;
  private near = false;
  private raf = 0;
  private last = 0;
  private clock = 0;

  constructor(private track: string, private moving: boolean, private readonly still: () => boolean, onPick: (id: string) => void) {
    this.section.style.setProperty('--screens', String(SCREENS));
    this.buildTray(onPick);
    try {
      this.model = new Model(this.canvas, innerWidth < 760);
    } catch (e) {
      console.info('[axlr8] no scale model:', e);
      this.section.classList.add('no-model');
    }
    this.canvas.addEventListener('webglcontextlost', () => {
      this.model = null;
      this.section.classList.add('no-model');
    });
    new IntersectionObserver(([e]) => {
      this.near = this.near || e.isIntersecting;
      if (this.near) this.fetch();
    }, { rootMargin: '900px' }).observe(this.section);
    new IntersectionObserver(([e]) => {
      this.seen = e.isIntersecting;
      this.wake();
    }).observe(this.section);
    new ResizeObserver(() => this.wake()).observe(this.canvas);
    document.addEventListener('visibilitychange', () => this.wake());
    addEventListener('scroll', () => this.wake(), { passive: true });
    this.choose(track);
  }

  choose(track: string): void {
    this.track = track;
    this.section.dataset.track = track;
    for (const el of this.tray.querySelectorAll('input')) el.checked = el.value === track;
    this.canvas.setAttribute('aria-label', `A scale model of the streets around the ${TRACKS.find((t) => t.id === track)!.name} lap, with a car driving round it`);
    if (this.near) this.fetch();
    this.wake();
  }

  setCar(id: string): void {
    this.model?.setPaint(id);
    this.wake();
  }

  setMoving(on: boolean): void {
    this.moving = on;
    this.wake();
  }

  private fetch(): void {
    if (!this.model || this.wanted === this.track) return;
    const id = this.track;
    this.wanted = id;
    if (!this.files.has(id)) {
      this.files.set(id, fetch(`./landing/${id}.json`).then((r) => {
        if (!r.ok) throw new Error(`${r.status}`);
        return r.json() as Promise<ModelData>;
      }));
    }
    this.files.get(id)!.then(
      () => this.wake(),
      () => {
        this.files.delete(id);
        this.wanted = '';
        this.section.classList.add('no-model');
      },
    );
  }

  /** The three laps side by side at one scale, so that their sizes can be compared. */
  private buildTray(onPick: (id: string) => void): void {
    for (const t of TRACKS) {
      const c = CIRCUITS[t.id];
      const xs = c.points.filter((_, i) => i % 2 === 0);
      const zs = c.points.filter((_, i) => i % 2 === 1);
      const pad = 70;
      const [x, z] = [Math.min(...xs) - pad, Math.min(...zs) - pad];
      const [w, h] = [Math.max(...xs) - x + pad, Math.max(...zs) - z + pad];
      const label = document.createElement('label');
      label.className = 'plan';
      label.style.setProperty('--w', String(w));
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'plan';
      input.value = t.id;
      input.addEventListener('change', () => onPick(t.id));
      const map = svg('svg', { viewBox: `${x} ${z} ${w} ${h}`, 'aria-hidden': 'true' });
      svg('path', { d: `M${xs.map((v, i) => `${v} ${zs[i]}`).join('L')}Z` }, map);
      this.dots.set(t.id, svg('circle', { r: 58 }, map));
      const name = document.createElement('b');
      name.textContent = t.name;
      const facts = document.createElement('span');
      facts.textContent = `${(c.metres / 1000).toFixed(1)} km`;
      const best = readBest(t.id);
      const time = document.createElement('span');
      time.textContent = best ? `Your best ${lapTime(best)}` : `Computer’s lap ${lapTime(c.laps.gt)}`;
      label.append(input, map, name, facts, time);
      this.tray.append(label);
    }
  }

  private wake(): void {
    if (this.raf || !this.seen || document.hidden) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  private readonly frame = (now: number): void => {
    this.raf = 0;
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const c = CIRCUITS[this.track];
    const total = c.laps.gt;

    // Swap models only while the old one is folded flat
    const ready = this.shown === this.track;
    const still = this.still();
    this.rise = still ? (ready ? 1 : 0) : Math.max(0, Math.min(1, this.rise + (ready ? dt / 1.1 : -dt / 0.35)));
    if (!ready && this.rise === 0 && this.wanted === this.track) {
      const id = this.track;
      void this.files.get(id)?.then((d) => {
        if (this.track !== id || this.shown === id || !this.model) return;
        this.model.load(d);
        this.route = d.route;
        this.shown = id;
        this.time = -1;
        this.section.classList.add('ready');
        this.wake();
      }, () => undefined);
    }

    const box = this.section.getBoundingClientRect();
    const travel = box.height - innerHeight;
    const scrolled = travel > 10 ? Math.max(0, Math.min(1, -box.top / travel)) : 0;
    if (this.moving) {
      this.rolled += dt;
      this.clock += dt;
    }
    // Opens on a stretch with something to see on both sides
    const goal = (OPENING[this.track] ?? 0) * total + scrolled * total + this.rolled;
    this.time = this.time < 0 || still ? goal : this.time + (goal - this.time) * (1 - Math.exp(-dt * 5));
    const t = this.time % total;
    const at = locate(c, t);
    this.report(c, at, t, total);

    const settling = Math.abs(goal - this.time) > 0.01 || this.rise < 1;
    if (this.model && this.shown === this.track) {
      const car = this.place(at.u * 2);
      const ahead = this.place(at.u * 2 + 5);
      const k = this.heading.y === 0 || still ? 1 : 1 - Math.exp(-dt * 2.6);
      const h = this.heading;
      h.tx += (car.tx + ahead.tx - h.tx * 2) * 0.5 * k;
      h.tz += (car.tz + ahead.tz - h.tz * 2) * 0.5 * k;
      const l = Math.hypot(h.tx, h.tz) || 1;
      h.tx /= l;
      h.tz /= l;
      h.y += (car.y - h.y) * k;
      const wide = this.canvas.clientWidth / this.canvas.clientHeight;
      this.model.render(car, h, at.u * 16, this.clock, 1 - (1 - this.rise) ** 3, wide > 1.2 ? [0.16, 0.02] : [0, 0.04]);
    }
    if (this.moving || settling) this.wake();
  };

  /** Where the car is, `i` samples of 8 m along the lap. */
  private place(i: number): Place {
    const r = this.route;
    const n = r.length / 4;
    const at = (k: number, j: number) => r[(((k % n) + n) % n) * 4 + j] / 2;
    const a = Math.floor(i);
    const f = i - a;
    const mix = (j: number) => {
      // Catmull-Rom through four samples keeps bends round
      const [p, q, s, t] = [at(a - 1, j), at(a, j), at(a + 1, j), at(a + 2, j)];
      return q + 0.5 * f * (s - p + f * (2 * p - 5 * q + 4 * s - t + f * (3 * (q - s) + t - p)));
    };
    const turn = (k: number) => [at(k + 1, 0) - at(k - 1, 0), at(k + 1, 1) - at(k - 1, 1)];
    const [u, v] = [turn(a), turn(a + 1)];
    const [tx, tz] = [u[0] * (1 - f) + v[0] * f, u[1] * (1 - f) + v[1] * f];
    const l = Math.hypot(tx, tz) || 1;
    return { x: mix(0), z: mix(1), y: mix(2) + 1.1, tx: tx / l, tz: tz / l };
  }

  private report(c: Circuit, at: { u: number; speed: number }, t: number, total: number): void {
    const i = Math.min(c.times.length - 1, Math.floor(at.u));
    let street = this.sign.textContent ?? '';
    for (const s of c.streets) if (Math.abs(s.at - at.u) <= s.length / 32 + 0.5) street = s.name;
    if (street !== this.sign.textContent) {
      this.sign.textContent = street;
      if (!this.still()) this.sign.animate([{ clipPath: 'inset(0 100% 0 0)', translate: '-14px 0' }, { clipPath: 'inset(0 0 0 0)', translate: '0 0' }], { duration: 380, easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)' });
    }
    this.speedEl.textContent = String(Math.round(at.speed * 3.6));
    this.clockEl.textContent = `${lapTime(t)} of ${lapTime(total)}`;
    this.heightEl.hidden = !c.heights;
    if (c.heights) this.heightEl.textContent = `${c.heights[i] + 726} m above the sea`;
    for (const [id, dot] of this.dots) {
      if (id !== this.track) continue;
      const n = c.times.length;
      const [a, b, f] = [i, (i + 1) % n, at.u - i];
      dot.setAttribute('cx', String(c.points[a * 2] * (1 - f) + c.points[b * 2] * f));
      dot.setAttribute('cy', String(c.points[a * 2 + 1] * (1 - f) + c.points[b * 2 + 1] * f));
    }
  }
}

/** Share of the lap already driven when the section comes into view. */
const OPENING: Record<string, number> = { 'marina-bay': 0.1, orchard: 0.12, hakone: 0.3 };

function readBest(id: string): number {
  try {
    return Number(localStorage.getItem(bestLapKey(id))) / 1000;
  } catch {
    return 0;
  }
}

/** Which 16 m sample the car has reached after `t` seconds, and how fast it goes there. */
function locate(c: Circuit, t: number): { u: number; speed: number } {
  const { times } = c;
  const n = times.length;
  const total = c.laps.gt;
  const when = (i: number) => (i < 0 ? times[i + n] - total : i < n ? times[i] : times[i - n] + total);
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  const f = Math.max(0, Math.min(1, (t - when(lo)) / Math.max(0.01, when(lo + 1) - when(lo))));
  const step = c.metres / n;
  // The lap starts from rest, so nothing before the line counts
  const from = Math.max(0, lo - 1);
  const speed = ((lo + 3 - from) * step) / Math.max(0.1, when(lo + 3) - when(from));
  return { u: lo + f, speed };
}
