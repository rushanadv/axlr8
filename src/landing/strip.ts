import { CARS, FIGURES } from './data';

/** The cars from above, nose to the right: body, glass and roof. */
const SHAPES: Record<string, readonly [string, string, string]> = {
  gt: ['M4 9Q5 3 14 2.5L36 4 70 3Q88 5 91 20Q88 35 70 37L36 36 14 37.5Q5 37 4 31Z', 'M22 9Q38 6 50 8Q58 14 58 20Q58 26 50 32Q38 34 22 31Q18 20 22 9Z', 'M28 11Q40 9 45 12V28Q40 31 28 29Z'],
  wedge: ['M3 4L30 2.5 60 4 86 8 91 13V27L86 32 60 36 30 37.5 3 36Z', 'M26 8L46 7 61 11V29L46 33 26 32Z', 'M30 11H44V29H30Z'],
  apex: ['M6 5L26 2 40 5 62 2.5 80 4Q90 9 91 20Q90 31 80 36L62 37.5 40 35 26 38 6 35Z', 'M16 11L34 8 50 9V31L34 32 16 29Z', 'M26 11H42V29H26Z'],
  strada: ['M4 7Q12 2.5 28 3L54 5 76 4Q90 8 92 20Q90 32 76 36L54 35 28 37Q12 37.5 4 33Z', 'M20 10Q38 7 56 9Q63 14 63 20Q63 26 56 31Q38 33 20 30Q16 20 20 10Z', 'M28 12Q42 10 49 12V28Q42 30 28 28Z'],
  rally: ['M5 4L30 3 60 3 85 5 89 10V30L85 35 60 37 30 37 5 36Z', 'M20 7H58V33H20Z', 'M25 10H48V30H25Z'],
};

/** Every car over a standing 400 m, side by side, in real time. */
export function buildStrip(root: HTMLElement, button: HTMLButtonElement, still: () => boolean): void {
  const lanes = CARS.map((c) => {
    const lane = document.createElement('div');
    lane.className = 'lane';
    lane.innerHTML = `
      <svg class="racer racer-${c.id}" viewBox="0 0 92 40" aria-hidden="true">
        <rect x="12" y="0" width="17" height="40" rx="4" fill="#0c0d0e"/><rect x="63" y="0" width="16" height="40" rx="4" fill="#0c0d0e"/>
        <path class="paint" d="${SHAPES[c.id][0]}"/>
        <path d="${SHAPES[c.id][1]}" fill="#14181a"/>
        <path d="${SHAPES[c.id][2]}" class="paint"/>
        ${c.id !== 'gt' && c.id !== 'strada' ? `<path d="M1 3H7V37H1Z" fill="${c.id === 'apex' ? '#075436' : c.id === 'rally' ? '#dce2e8' : '#0c0d0e'}"/>` : ''}
        <path d="M84 8L89 13M84 32L89 27" stroke="#fff" stroke-width="3" stroke-linecap="round"/>
      </svg>
      <p><b>${c.name}</b><span></span></p>`;
    root.append(lane);
    return { f: FIGURES[c.id], car: lane.querySelector<SVGElement>('svg')!, out: lane.querySelector('span')! };
  });
  const longest = Math.max(...lanes.map((l) => l.f.to400));

  let raf = 0;
  const show = (t: number) => {
    for (const { f, car, out } of lanes) {
      const s = Math.min(t, f.to400);
      const i = Math.min(f.run.length - 2, Math.floor(s * 10));
      const metres = s >= f.to400 ? 400 : f.run[i] + (f.run[i + 1] - f.run[i]) * (s * 10 - i);
      car.style.setProperty('--run', String(metres / 400));
      const text = t >= f.to400 ? `${f.to400.toFixed(1)} s, ${f.v400} km/h` : t === 0 ? 'Standing start' : `${Math.round(metres)} m`;
      if (out.textContent !== text) out.textContent = text;
    }
  };
  const run = () => {
    cancelAnimationFrame(raf);
    button.textContent = 'Run it again';
    if (still()) {
      show(longest);
      return;
    }
    const start = performance.now() + 500;
    const frame = (now: number) => {
      const t = Math.max(0, (now - start) / 1000);
      show(t);
      if (t < longest) raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
  };
  show(still() ? longest : 0);
  button.addEventListener('click', run);
  const watch = new IntersectionObserver(([e]) => {
    if (!e.isIntersecting) return;
    watch.disconnect();
    run();
  }, { threshold: 0.8 });
  watch.observe(root);
}
