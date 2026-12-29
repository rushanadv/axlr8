import { TRACKS } from '../tracks';
import { buildBays } from './bays';
import { buildLap } from './lap';
import { buildRadio } from './radio';
import { readyGame } from './readyGame';

const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

const track = TRACKS[0];
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const saveData = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true;
let moving = !reduce.matches && !saveData;

// ---- Hero footage -------------------------------------------------------------------------------
let video: HTMLVideoElement | null = null;

function makeFilm(): HTMLVideoElement {
  const film = document.createElement('video');
  film.muted = true;
  film.loop = true;
  film.playsInline = true;
  film.preload = 'none';
  // Wide screens get the 1440p film where the browser can play it, and everyone else a lighter one
  const wide = matchMedia('(min-width: 861px)').matches;
  for (const [file, type] of [
    ...(wide ? [['-1440.mp4', 'video/mp4; codecs="av01.0.12M.08"']] : []),
    [wide ? '.mp4' : '-720.mp4', 'video/mp4'],
  ]) {
    const source = document.createElement('source');
    source.src = `./landing/garage${file}`;
    source.type = type;
    film.append(source);
  }
  film.addEventListener('playing', () => film.classList.add('on'), { once: true });
  $('#opening img').after(film);
  return film;
}

let heroSeen = true;
function playIfSeen(): void {
  if (moving && heroSeen && !document.hidden) {
    video ??= makeFilm();
    void video.play().catch(() => undefined);
  } else video?.pause();
}
new IntersectionObserver(([e]) => {
  heroSeen = e.isIntersecting;
  playIfSeen();
}).observe($('.hero'));
document.addEventListener('visibilitychange', playIfSeen);

const motion = $<HTMLButtonElement>('.motion');
function setMoving(on: boolean): void {
  moving = on;
  motion.textContent = on ? 'Pause motion' : 'Play motion';
  playIfSeen();
}
motion.addEventListener('click', () => setMoving(!moving));
reduce.addEventListener('change', () => setMoving(!reduce.matches));

// ---- The keys light up when pressed, so that you can find them before you need them -------------
const caps = new Map([...document.querySelectorAll<HTMLElement>('[data-key]')].map((k) => [k.dataset.key!, k]));
const press = (e: KeyboardEvent) => caps.get(e.code)?.classList.toggle('is-down', e.type === 'keydown');
addEventListener('keydown', press);
addEventListener('keyup', press);
addEventListener('blur', () => caps.forEach((k) => k.classList.remove('is-down')));

buildRadio($('#songs'), $('#radio'));
buildBays(track.id, $('#deck'), $('#bays'));
buildLap(track.id, $('#views'), $('#hills'), $('#where'), () => reduce.matches);

// ---- The lights are off on the way out, until somebody reaches for the button or it fills the screen ----
new IntersectionObserver(([e]) => $('#leave').classList.toggle('lit', e.isIntersecting && matchMedia('(hover: none)').matches), { threshold: 0.75 }).observe($('#leave'));

setMoving(moving);
if (!saveData) readyGame(track.file);
