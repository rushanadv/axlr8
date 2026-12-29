import { CIRCUITS, svg } from './data';

/** Places along the lap, by distance from the start (km). */
const PLACES = [
  { id: 'lake', carLeft: false, at: 0.5, name: 'The lake road', about: 'Fast and flat, with Mt Fuji ahead on the left.', alt: 'A yellow car on a wide road under autumn trees' },
  { id: 'town', carLeft: true, at: 10.1, name: 'Straight at Fuji', about: 'The road runs through town with the mountain at the end of it.', alt: 'A yellow car driving toward Mt Fuji between houses' },
  { id: 'climb', carLeft: false, at: 11.6, name: 'The climb', about: 'Hairpins between the trees, 130 m up in two kilometres.', alt: 'A yellow car on a bend that climbs through red and green trees' },
  { id: 'valley', carLeft: true, at: 14.3, name: 'Down the far side', about: 'A long drop into the mist. Look for the pagoda in the trees.', alt: 'A yellow car going downhill into a misty valley with a pagoda' },
  { id: 'gate', carLeft: true, at: 15.3, name: 'The big gate', about: 'You drive through it, flat out if you dare.', alt: 'A yellow car near a red gate that stands across the road' },
  { id: 'tunnel', carLeft: false, at: 17.1, name: 'The long tunnel', about: '2.5 km under the mountain. Open the throttle and listen.', alt: 'A yellow car in a long lit tunnel' },
] as const;

const WIDE = 1400;
const HIGH = 150;
/** What the height table counts from, above the sea (m). */
const DATUM = 833;

/** The lap as its real height profile. Choosing a place on it drives there and wipes to the view. */
export function buildLap(track: string, views: HTMLElement, hills: HTMLElement, where: HTMLElement, still: () => boolean): void {
  const { heights = [], metres } = CIRCUITS[track];
  const km = metres / 1000;
  const low = Math.min(...heights);
  const high = Math.max(...heights);
  const height = (t: number) => {
    const f = t * (heights.length - 1);
    const i = Math.min(heights.length - 2, Math.floor(f));
    return heights[i] + (heights[i + 1] - heights[i]) * (f - i);
  };
  const y = (t: number) => HIGH - 8 - ((height(t) - low) / (high - low)) * (HIGH - 24);

  const chart = svg('svg', { viewBox: `0 0 ${WIDE} ${HIGH}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, hills);
  const line = Array.from({ length: WIDE / 4 + 1 }, (_, i) => `${i * 4} ${y((i * 4) / WIDE).toFixed(1)}`).join('L');
  svg('path', { class: 'ground', d: `M0 ${HIGH}L${line}L${WIDE} ${HIGH}Z` }, chart);
  svg('path', { class: 'road', d: `M${line}` }, chart);
  const car = document.createElement('i');
  hills.append(car);

  const stand = (t: number) => {
    car.style.left = `${t * 100}%`;
    car.style.top = `${(y(t) / HIGH) * 100}%`;
  };

  let front = 1;
  let now = -1;
  let raf = 0;
  const go = (n: number) => {
    if (n === now) return;
    const from = now < 0 ? 0 : PLACES[now].at / km;
    const to = PLACES[n].at / km;
    const back = n < now;
    now = n;
    const p = PLACES[n];
    where.classList.toggle('right', p.carLeft); // beside the car, not over it
    where.innerHTML = `<b>${p.name}</b>${p.about} <span>${p.at.toFixed(1)} km from the start, ${Math.round(height(to) + DATUM)} m up</span>`;
    pins.forEach((pin, i) => pin.setAttribute('aria-pressed', String(i === n)));
    pictures.forEach((img, i) => img.setAttribute('aria-hidden', String(i !== n)));
    pictures[n].loading = 'eager';
    pictures[n].style.zIndex = String(front++);
    pictures[n].classList.remove('from-left', 'from-right');
    void pictures[n].offsetWidth; // so that the wipe runs again
    if (front > 2) pictures[n].classList.add(back ? 'from-left' : 'from-right');
    cancelAnimationFrame(raf);
    if (still()) {
      stand(to);
      return;
    }
    const start = performance.now();
    const frame = (time: number) => {
      const k = Math.min(1, (time - start) / 900);
      stand(from + (to - from) * (k < 0.5 ? 4 * k ** 3 : 1 - (2 - 2 * k) ** 3 / 2));
      if (k < 1) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
  };

  const pictures = PLACES.map((p) => {
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.width = 1600;
    img.height = 900;
    img.src = `./landing/lap-${p.id}.webp`;
    img.alt = p.alt;
    views.append(img);
    return img;
  });
  const pins = PLACES.map((p, i) => {
    const pin = document.createElement('button');
    pin.type = 'button';
    pin.style.left = `${(p.at / km) * 100}%`;
    pin.style.setProperty('--y', `${(y(p.at / km) / HIGH) * 100}%`);
    pin.innerHTML = `<span>${p.name}</span>`;
    pin.addEventListener('click', () => go(i));
    hills.append(pin);
    return pin;
  });
  // The whole profile answers, not only the six points on it
  hills.addEventListener('click', (e) => {
    if ((e.target as Element).closest('button')) return;
    const box = hills.getBoundingClientRect();
    const at = ((e.clientX - box.left) / box.width) * km;
    go(PLACES.reduce((best, p, i) => (Math.abs(p.at - at) < Math.abs(PLACES[best].at - at) ? i : best), 0));
  });
  go(1);
  // By the time the first picture is on the screen, the others are on their way
  new IntersectionObserver(([e], self) => {
    if (!e.isIntersecting) return;
    self.disconnect();
    for (const img of pictures) img.loading = 'eager';
  }).observe(views);
}
