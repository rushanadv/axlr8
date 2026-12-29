import { isPhone } from '../device';

/**
 * Fetches the game while the visitor reads, so that "Race" opens on a road and not on a wait. It starts when the page
 * has gone quiet, or at once when a hand moves toward the button. `mapFile` is the map of the lap.
 */
export function readyGame(mapFile: string): void {
  if (isPhone()) return; // it would not be played there
  const asked = new Set<string>();
  const ask = (href: string, rel: 'modulepreload' | 'prefetch'): void => {
    if (asked.has(href)) return;
    asked.add(href);
    const link = document.createElement('link');
    link.rel = rel;
    link.href = href;
    if (rel === 'prefetch') link.as = 'fetch';
    link.crossOrigin = 'anonymous';
    document.head.append(link);
  };
  let page: Promise<void> | null = null;
  const code = () => (page ??= fetch('./play.html')
    .then((r) => r.text())
    .then((html) => {
      // The built page lists its own scripts, whose names change with every release
      const doc = new DOMParser().parseFromString(html, 'text/html');
      for (const el of doc.querySelectorAll('script[type=module][src], link[rel=modulepreload]')) {
        ask(new URL((el.getAttribute('src') ?? el.getAttribute('href'))!, location.href).href, 'modulepreload');
      }
    })
    .catch(() => undefined));
  const all = () => {
    void code();
    ask(`./${mapFile}`, 'prefetch');
  };
  for (const a of document.querySelectorAll('[data-go]')) for (const on of ['pointerenter', 'focus', 'touchstart']) a.addEventListener(on, all, { passive: true });
  addEventListener('load', () => setTimeout(() => void code(), 3500));
}
