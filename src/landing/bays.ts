import { CARS, CIRCUITS, FIGURES, lapTime } from './data';

/** The colour that a car lends to its button. */
const PAINT: Record<string, readonly [string, string]> = {
  razor: ['#f5b11c', '#1b1c1d'],
  vandal: ['#2f4fd8', '#fff'],
  kestrel: ['#b3182a', '#fff'],
  apex: ['#0c8052', '#fff'],
  gt: ['#d9281e', '#fff'],
  wedge: ['#fff', '#1b1c1d'],
};

/**
 * The deck of the car park, one bay to a screen. While you scroll, the lights over one car go out and strike over the
 * next. On phones, and where motion is not wanted, the bays simply follow one another.
 */
export function buildBays(track: string, deck: HTMLElement, list: HTMLElement): void {
  const section = deck.parentElement!;
  // Bay 201 is at the far end of the deck, where the last car stands
  const cars = [...CARS].reverse().map((c, i) => ({ ...c, bay: 201 + i }));
  section.style.setProperty('--bays', String(cars.length));

  const bays = cars.map((c, i) => {
    const f = FIGURES[c.id];
    const bay = document.createElement('article');
    bay.className = 'bay';
    bay.id = `bay-${c.bay}`;
    bay.setAttribute('aria-labelledby', `name-${c.id}`);
    bay.style.setProperty('--paint', PAINT[c.id][0]);
    bay.style.setProperty('--on-paint', PAINT[c.id][1]);
    bay.innerHTML = `
      <div class="scene">
        <img src="./landing/bay-${c.id}.webp" alt="" width="2000" height="1125" loading="lazy" />
        <h3 id="name-${c.id}"><span>${c.name}</span></h3>
        <img class="cut" src="./landing/${c.id}.webp" alt="${c.name}, seen from the front corner" width="2000" height="1125" loading="lazy" />
      </div>
      <div class="card">
        <p>${c.about}</p>
        <dl>
          <div><dt>0 to 100 km/h</dt><dd>${f.to100.toFixed(1)} s</dd></div>
          <div><dt>Top speed</dt><dd>${f.top} km/h</dd></div>
          <div><dt>400 m from standing</dt><dd>${f.to400.toFixed(1)} s</dd></div>
          <div><dt>Lap, computer driver</dt><dd>${lapTime(CIRCUITS[track].laps[c.id])}</dd></div>
        </dl>
        <a class="go" href="./play.html?car=${c.id}"><span>Drive the ${c.name}</span></a>
      </div>`;
    deck.append(bay);

    const link = document.createElement('a');
    link.href = `#bay-${c.bay}`;
    link.innerHTML = `<b>${c.bay}</b><span>${c.name}</span>`;
    link.addEventListener('click', (e) => {
      if (!sticky.matches) return;
      e.preventDefault();
      scrollTo({ top: section.offsetTop + i * innerHeight + 1, behavior: 'smooth' });
    });
    list.append(link);
    return { bay, link, name: bay.querySelector('h3')! };
  });

  // Each name is as wide as the screen, whatever its length
  const fit = () => {
    for (const { name } of bays) {
      const word = name.firstElementChild as HTMLElement;
      if (/[gjpqy]/.test(word.textContent!)) name.style.setProperty('--lift', '5.5%'); // its tail shows over the roof
      name.style.setProperty('--ems', String(word.offsetWidth / parseFloat(getComputedStyle(word).fontSize)));
    }
  };
  fit();
  void document.fonts.ready.then(fit);

  const sticky = matchMedia('(min-width: 861px) and (min-height: 561px) and (prefers-reduced-motion: no-preference)');
  let at = -1;
  let since = -1e4;
  const light = (i: number) => {
    if (i === at) return;
    at = i;
    const quick = performance.now() - since < 1000;
    since = performance.now();
    bays.forEach(({ bay, link }, k) => {
      bay.classList.toggle('on', k === i);
      bay.classList.toggle('quick', quick);
      if (k === i) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    });
    // The neighbour is ready before its lights come on
    for (const img of bays[i + 1]?.bay.querySelectorAll('img') ?? []) img.loading = 'eager';
  };

  let asked = false;
  const follow = () => {
    asked = false;
    if (!sticky.matches) return;
    const box = section.getBoundingClientRect();
    if (box.top > innerHeight || box.bottom < 0) return;
    const f = Math.min(bays.length - 0.001, Math.max(0, -box.top / innerHeight + 0.35));
    const i = Math.floor(f);
    if (box.top < innerHeight * 0.55) light(i);
    bays[i].bay.style.setProperty('--along', (f - i - 0.5).toFixed(4));
  };
  const ask = () => {
    if (asked) return;
    asked = true;
    requestAnimationFrame(follow);
  };
  addEventListener('scroll', ask, { passive: true });
  addEventListener('resize', ask);
  follow();

  const seen = new IntersectionObserver((entries) => {
    if (sticky.matches) return;
    for (const e of entries) if (e.isIntersecting) e.target.classList.add('on');
  }, { rootMargin: '-30% 0px' });
  for (const { bay } of bays) seen.observe(bay);
}
