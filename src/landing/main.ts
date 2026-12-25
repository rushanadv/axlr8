import circuits from './circuits.json';
import { TRACKS, bestLapKey, type TrackInfo } from '../tracks';

interface Circuit {
  metres: number;
  laps: Record<string, number>;
  points: number[];
  times: number[];
  streets: Array<{ name: string; at: number; length: number }>;
}
const DATA = circuits as unknown as { cars: Record<string, { to100: number; to200: number; top: number }>; tracks: Record<string, Circuit> };

const CARS = [
  { id: 'gt', name: 'Meridian GT', about: 'Turbo flat-six, all-wheel drive. Planted and quick.' },
  { id: 'wedge', name: 'Wedge 88', about: 'V8, rear-wheel drive. Loose and loud.' },
];

const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const lap = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
const store = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
};

let track: TrackInfo = TRACKS.find((t) => `#${t.id}` === location.hash) ?? TRACKS[0];
let car = 'gt';

// ---- Hero ---------------------------------------------------------------------------------------
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const saveData = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true;
let moving = !reduce.matches && !saveData;

const footage = $('#footage');
const poster = $<HTMLImageElement>('#footage img');
let video: HTMLVideoElement | null = null;

function showFootage(): void {
  poster.src = `./landing/${track.id}.jpg`;
  const old = video;
  video = null;
  if (!moving) {
    old?.remove();
    return;
  }
  const next = document.createElement('video');
  next.muted = true;
  next.loop = true;
  next.playsInline = true;
  next.src = `./landing/${track.id}.mp4`;
  next.addEventListener('playing', () => next.classList.add('on'), { once: true });
  footage.append(next);
  video = next;
  old?.remove();
  playIfSeen();
}

let heroSeen = true;
function playIfSeen(): void {
  if (!video) return;
  if (moving && heroSeen && !document.hidden) void video.play().catch(() => undefined);
  else video.pause();
}
new IntersectionObserver(([e]) => {
  heroSeen = e.isIntersecting;
  playIfSeen();
}).observe($('.hero'));
document.addEventListener('visibilitychange', playIfSeen);

function refreshLinks(): void {
  const label = `Race ${track.name}`;
  for (const a of [$<HTMLAnchorElement>('#go'), $<HTMLAnchorElement>('#go-again')]) {
    a.href = `./play.html?track=${track.id}&car=${car}`;
    a.textContent = label;
  }
  $<HTMLAnchorElement>('#to-garage').href = `./play.html?track=${track.id}&car=${car}&garage`;
  for (const a of document.querySelectorAll<HTMLAnchorElement>('.circuit a')) a.href = `./play.html?track=${a.dataset.track}&car=${car}`;
}

function selectTrack(next: TrackInfo, remember = true): void {
  const changed = next !== track;
  track = next;
  $('#about').textContent = track.about;
  const radio = $<HTMLInputElement>(`#sign-${track.id}`);
  radio.checked = true;
  if (remember) history.replaceState(null, '', `#${track.id}`);
  refreshLinks();
  if (changed || !video) showFootage();
}

for (const t of TRACKS) {
  const label = document.createElement('label');
  label.className = 'sign';
  const input = document.createElement('input');
  input.type = 'radio';
  input.name = 'track';
  input.id = `sign-${t.id}`;
  input.addEventListener('change', () => selectTrack(t));
  const panel = document.createElement('span');
  const name = document.createElement('b');
  name.textContent = t.name;
  const km = document.createElement('small');
  km.textContent = `${t.km.toFixed(1)} km`;
  panel.append(name, km);
  label.append(input, panel);
  $('#signs').append(label);
}
addEventListener('hashchange', () => {
  const t = TRACKS.find((x) => `#${x.id}` === location.hash);
  if (t) selectTrack(t, false);
});

// ---- Circuits -----------------------------------------------------------------------------------
const NS = 'http://www.w3.org/2000/svg';
function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, parent?: Element): SVGElementTagNameMap[K] {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  parent?.append(el);
  return el;
}

interface Runner {
  data: Circuit;
  dot: SVGGElement;
  clock: HTMLElement;
}
const runners: Runner[] = [];
interface Label {
  el: SVGTextElement;
  svg: SVGSVGElement;
  width: number;
  /** Middle of the text's near edge, the way it runs, and the way out from the road. */
  x: number;
  z: number;
  dx: number;
  dz: number;
  ox: number;
  oz: number;
  points: number[];
}
const labels: Label[] = [];
const sheet = $('#sheet');

for (const t of TRACKS) {
  const data = DATA.tracks[t.id];
  const p = data.points;
  const n = p.length / 2;
  const xs = p.filter((_, i) => i % 2 === 0);
  const zs = p.filter((_, i) => i % 2 === 1);
  const pad = 30;
  const x0 = Math.min(...xs) - pad;
  const z0 = Math.min(...zs) - pad;
  const w = Math.max(...xs) - x0 + pad;
  const h = Math.max(...zs) - z0 + pad;

  const fig = document.createElement('article');
  fig.className = 'circuit';
  fig.style.setProperty('--w', String(w));
  fig.style.setProperty('--h', String(h));
  const map = svg('svg', { viewBox: `${x0} ${z0} ${w} ${h}`, role: 'img', 'aria-label': `Outline of the ${t.name} circuit` }, fig);
  const d = `M${xs.map((x, i) => `${x} ${zs[i]}`).join('L')}Z`;
  svg('path', { d, class: 'road' }, map);
  svg('path', { d, class: 'line' }, map);
  const nx = -(zs[1] - zs[0]);
  const nz = xs[1] - xs[0];
  const nl = Math.hypot(nx, nz) || 1;
  svg('path', { d: `M${xs[0] - (nx / nl) * 34} ${zs[0] - (nz / nl) * 34}L${xs[0] + (nx / nl) * 34} ${zs[0] + (nz / nl) * 34}`, class: 'start' }, map);

  // Street names sit beside the middle of each street, on the outside of the loop
  const cx = xs.reduce((a, b) => a + b, 0) / n;
  const cz = zs.reduce((a, b) => a + b, 0) / n;
  const named = new Set<string>();
  for (const s of [...data.streets].sort((a, b) => b.length - a.length)) {
    if (named.has(s.name) || s.length < 200) continue;
    named.add(s.name);
    const i = Math.min(n - 1, s.at);
    const a = (i + n - 4) % n;
    const b = (i + 4) % n;
    let angle = Math.atan2(zs[b] - zs[a], xs[b] - xs[a]);
    let ox = -Math.sin(angle);
    let oz = Math.cos(angle);
    if ((xs[i] - cx) * ox + (zs[i] - cz) * oz < 0) {
      ox = -ox;
      oz = -oz;
    }
    // Use the inside where another part of the lap runs close by
    const room = (side: number) => {
      let least = Infinity;
      for (let k = -4; k <= 4; k++) {
        const x = xs[i] + ox * side * 70 + Math.cos(angle) * k * 22;
        const z = zs[i] + oz * side * 70 + Math.sin(angle) * k * 22;
        for (let j = 0; j < n; j++) least = Math.min(least, Math.hypot(xs[j] - x, zs[j] - z));
      }
      return least;
    };
    if (room(1) < 45 && room(-1) > room(1)) {
      ox = -ox;
      oz = -oz;
    }
    if (angle > Math.PI / 2) angle -= Math.PI;
    if (angle < -Math.PI / 2) angle += Math.PI;
    const below = ox * -Math.sin(angle) + oz * Math.cos(angle) > 0;
    const text = svg('text', {
      class: 'street',
      'text-anchor': 'middle',
      'dominant-baseline': below ? 'hanging' : 'auto',
      transform: `translate(${xs[i] + ox * 42} ${zs[i] + oz * 42}) rotate(${(angle * 180) / Math.PI})`,
    }, map);
    text.textContent = s.name;
    labels.push({ el: text, svg: map, width: w, x: xs[i] + ox * 42, z: zs[i] + oz * 42, dx: Math.cos(angle), dz: Math.sin(angle), ox, oz, points: p });
  }
  const dot = svg('g', {}, map);
  svg('rect', { x: -34, y: -17, width: 68, height: 34, rx: 13, class: 'racer' }, dot);

  const title = document.createElement('h3');
  title.textContent = t.name;
  const facts = document.createElement('p');
  facts.className = 'facts';
  const length = document.createElement('span');
  length.textContent = `${(data.metres / 1000).toFixed(1)} km`;
  const clock = document.createElement('span');
  facts.append(length, clock);
  const best = Number(store.get(bestLapKey(t.id)));
  if (best > 0) {
    const mine = document.createElement('span');
    mine.textContent = `Your best ${lap(best / 1000)}`;
    facts.append(mine);
  }
  const link = document.createElement('a');
  link.dataset.track = t.id;
  link.textContent = `Race ${t.name}`;
  fig.append(title, facts, link);
  sheet.append(fig);
  runners.push({ data, dot, clock });
}
const scale = document.createElement('p');
scale.className = 'scale';
scale.textContent = '500 m';
sheet.append(scale);

/** Street names keep one readable size however large the map is drawn, and hide where they cannot fit. */
function sizeLabels(): void {
  const placed: Array<{ svg: SVGSVGElement; spots: number[][]; size: number }> = [];
  for (const l of labels) {
    const px = l.svg.clientWidth / l.width;
    if (!px) continue;
    l.el.style.setProperty('--px', String(px));
    const half = ((l.el.textContent ?? '').length * 3.7) / px;
    const size = 14 / px;
    // Points along the middle of the lettering must clear the road and every name already placed
    const spots = Array.from({ length: 13 }, (_, k) => {
      const a = ((k - 6) / 6) * half;
      return [l.x + l.dx * a + (l.ox * size) / 2, l.z + l.dz * a + (l.oz * size) / 2];
    });
    let clear = true;
    for (const [x, z] of spots) {
      for (let j = 0; clear && j < l.points.length; j += 2) clear = Math.hypot(l.points[j] - x, l.points[j + 1] - z) > 25 + size * 0.45;
      for (const o of placed) if (clear && o.svg === l.svg) clear = o.spots.every((s) => Math.hypot(s[0] - x, s[1] - z) > size * 1.3);
    }
    l.el.style.display = clear ? '' : 'none';
    if (clear) placed.push({ svg: l.svg, spots, size });
  }
}
new ResizeObserver(sizeLabels).observe(sheet);

function place(r: Runner, seconds: number): void {
  const total = r.data.laps.gt;
  const t = seconds % total;
  const { times, points } = r.data;
  const n = times.length;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  const next = (lo + 1) % n;
  const end = next === 0 ? total : times[next];
  const f = Math.min(1, (t - times[lo]) / Math.max(0.01, end - times[lo]));
  const ax = points[lo * 2];
  const az = points[lo * 2 + 1];
  const bx = points[next * 2];
  const bz = points[next * 2 + 1];
  r.dot.setAttribute('transform', `translate(${ax + (bx - ax) * f} ${az + (bz - az) * f}) rotate(${(Math.atan2(bz - az, bx - ax) * 180) / Math.PI})`);
  r.clock.textContent = moving ? `${lap(t)} of ${lap(total)}` : `Lap ${lap(total)}`;
}

let raceClock = 0;
let lastFrame = 0;
let sheetSeen = false;
let raf = 0;
function tick(now: number): void {
  raceClock += Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  for (const r of runners) place(r, raceClock);
  raf = moving && sheetSeen ? requestAnimationFrame(tick) : 0;
}
function runSheet(): void {
  if (moving && sheetSeen && !raf) {
    lastFrame = performance.now();
    raf = requestAnimationFrame(tick);
  }
  if (!moving) for (const r of runners) place(r, raceClock);
}
new IntersectionObserver(([e]) => {
  sheetSeen = e.isIntersecting;
  runSheet();
}).observe(sheet);

// ---- Cars ---------------------------------------------------------------------------------------
for (const c of CARS) {
  const f = DATA.cars[c.id];
  const label = document.createElement('label');
  label.className = 'car';
  label.innerHTML = `
    <input type="radio" name="car" value="${c.id}" ${c.id === car ? 'checked' : ''} aria-label="${c.name}" />
    <img src="./landing/car-${c.id}.jpg" alt="${c.name} on the Bayfront bridge" width="1200" height="675" loading="lazy" />
    <span class="plate">${c.name}<i></i></span>
    <span>${c.about}</span>
    <dl class="figures">
      <dt>0 to 100 km/h</dt><dd>${f.to100.toFixed(1)} s</dd>
      <dt>Top speed</dt><dd>${f.top} km/h</dd>
      <dt>Marina Bay lap</dt><dd>${lap(DATA.tracks['marina-bay'].laps[c.id])}</dd>
    </dl>`;
  label.querySelector('input')!.addEventListener('change', () => selectCar(c.id));
  $('#garage').append(label);
}
function selectCar(id: string): void {
  car = id;
  for (const el of document.querySelectorAll('.car')) {
    const on = el.querySelector('input')!.value === id;
    el.querySelector('i')!.textContent = on ? 'Selected' : 'Choose';
  }
  refreshLinks();
}

// ---- Motion -------------------------------------------------------------------------------------
const buttons = document.querySelectorAll<HTMLButtonElement>('.motion');
function setMoving(on: boolean): void {
  moving = on;
  for (const b of buttons) b.textContent = on ? 'Pause motion' : 'Play motion';
  if (on && !video) showFootage();
  playIfSeen();
  runSheet();
}
for (const b of buttons) b.addEventListener('click', () => setMoving(!moving));
reduce.addEventListener('change', () => setMoving(!reduce.matches));

selectCar(car);
selectTrack(track, false);
for (const r of runners) place(r, 0);
setMoving(moving);
