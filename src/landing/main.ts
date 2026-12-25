import { TRACKS, type TrackInfo } from '../tracks';
import { CARS, CIRCUITS, FIGURES, lapTime } from './data';
import { buildStrip } from './strip';
import { Passage, roll } from './passage';
import { Places } from './places';
import { readyGame } from './readyGame';

const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

let track: TrackInfo = TRACKS.find((t) => `#${t.id}` === location.hash) ?? TRACKS[0];
let car = 'gt';

const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const saveData = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true;
let moving = !reduce.matches && !saveData;

// ---- Hero footage -------------------------------------------------------------------------------
const footage = $('#footage');
const poster = $<HTMLImageElement>('#footage img');
let video: HTMLVideoElement | null = null;

const passage = new Passage(footage);

/** The other places' pictures, fetched early so that choosing one is instant. */
const stills = new Map<string, HTMLImageElement>();
function still(id: string): HTMLImageElement {
  let img = stills.get(id);
  if (!img) {
    img = new Image();
    img.src = `./landing/${id}.jpg`;
    stills.set(id, img);
  }
  return img;
}

function showFootage(travel = false): void {
  const id = track.id;
  const old = video;
  const next = moving ? makeFilm(id) : null;
  video = next;
  const picture = still(id);
  const ready = picture.decode().catch(() => undefined);
  // The still picture comes first: on a slow line the film would hold it up
  const film = () => {
    if (!next || video !== next) return;
    footage.insertBefore(next, poster.nextSibling);
    playIfSeen();
  };
  const settle = () => {
    if (track.id !== id) return;
    poster.src = picture.src;
    for (const v of footage.querySelectorAll('video')) if (v !== next) v.remove();
    film();
  };
  if (travel && heroSeen && !reduce.matches) passage.run(id, old?.classList.contains('on') ? old : poster, picture, ready, settle);
  else void ready.then(settle);
}

function makeFilm(id: string): HTMLVideoElement {
  const next = document.createElement('video');
  next.muted = true;
  next.loop = true;
  next.playsInline = true;
  // Wide screens get the 1440p film where the browser can play it, and everyone else a lighter one
  const wide = matchMedia('(min-width: 861px)').matches;
  for (const [file, type] of [
    ...(wide ? [['-1440.mp4', 'video/mp4; codecs="av01.0.12M.08"']] : []),
    [wide ? '.mp4' : '-720.mp4', 'video/mp4'],
  ]) {
    const source = document.createElement('source');
    source.src = `./landing/${id}${file}`;
    source.type = type;
    next.append(source);
  }
  next.addEventListener('playing', () => next.classList.add('on'), { once: true });
  next.preload = 'none';
  return next;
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

// ---- Choosing a track and a car -----------------------------------------------------------------
function refreshLinks(): void {
  for (const a of document.querySelectorAll<HTMLAnchorElement>('[data-go]')) {
    a.href = `./play.html?track=${track.id}&car=${car}`;
    roll(a.querySelector('span')!, `Race ${track.name}`, reduce.matches);
  }
  $<HTMLAnchorElement>('#to-garage').href = `./play.html?track=${track.id}&car=${car}&garage`;
}

function selectTrack(next: TrackInfo, remember = true): void {
  const changed = next !== track;
  track = next;
  roll($('#about'), track.about, reduce.matches || !changed);
  $('#signs').style.setProperty('--at', String(TRACKS.indexOf(track)));
  $<HTMLInputElement>(`#sign-${track.id}`).checked = true;
  if (remember) history.replaceState(null, '', `#${track.id}`);
  refreshLinks();
  places.show(track);
  if (changed) showFootage(true);
  else if (!video) showFootage();
}

// A sign that has been chosen swings back as if tapped
const NUDGE = [0, -20, 9, -4, 0].map((a) => ({ transform: `perspective(700px) rotateX(${a}deg)` }));

for (const t of TRACKS) {
  const label = document.createElement('label');
  label.className = 'sign';
  const input = document.createElement('input');
  input.type = 'radio';
  input.name = 'track';
  input.id = `sign-${t.id}`;
  input.addEventListener('change', () => {
    selectTrack(t);
    if (!reduce.matches) panel.animate(NUDGE, { duration: 900, easing: 'ease-out' });
  });
  label.addEventListener('pointerenter', () => still(t.id), { once: true });
  const panel = document.createElement('span');
  const name = document.createElement('b');
  name.textContent = t.name;
  const km = document.createElement('small');
  km.textContent = `${t.country}, ${t.km.toFixed(1)} km`;
  panel.append(name, km);
  label.append(input, panel);
  $('#signs').append(label);
}
const pointer = document.createElement('i');
pointer.className = 'pointer';
pointer.setAttribute('aria-hidden', 'true');
$('#signs').append(pointer);

addEventListener('hashchange', () => {
  const t = TRACKS.find((x) => `#${x.id}` === location.hash);
  if (t) selectTrack(t, false);
});
const places = new Places();

for (const c of CARS) {
  const f = FIGURES[c.id];
  const label = document.createElement('label');
  label.className = 'car';
  label.innerHTML = `
    <input type="radio" name="car" value="${c.id}" ${c.id === car ? 'checked' : ''} aria-label="${c.name}" />
    <span class="photo"><img src="./landing/car-${c.id}.jpg" alt="${c.name} on the Bayfront bridge" width="1200" height="675" loading="lazy" /></span>
    <span class="plate">${c.name}<i></i></span>
    <span>${c.about}</span>
    <dl class="figures">
      <div><dt>0 to 100 km/h</dt><dd>${f.to100.toFixed(1)} s</dd></div>
      <div><dt>0 to 200 km/h</dt><dd>${f.to200.toFixed(1)} s</dd></div>
      <div><dt>Top speed</dt><dd>${f.top} km/h</dd></div>
      <div><dt>Marina Bay lap</dt><dd>${lapTime(CIRCUITS['marina-bay'].laps[c.id])}</dd></div>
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
buildStrip($('#strip'), $<HTMLButtonElement>('#run'), () => reduce.matches);

// ---- The keys light up when pressed, so that you can find them before you need them -------------
const caps = new Map([...document.querySelectorAll<HTMLElement>('[data-key]')].map((k) => [k.dataset.key!, k]));
const press = (e: KeyboardEvent) => caps.get(e.code)?.classList.toggle('is-down', e.type === 'keydown');
addEventListener('keydown', press);
addEventListener('keyup', press);
addEventListener('blur', () => caps.forEach((k) => k.classList.remove('is-down')));

// ---- Motion -------------------------------------------------------------------------------------
const motion = $<HTMLButtonElement>('.motion');
function setMoving(on: boolean): void {
  moving = on;
  motion.textContent = on ? 'Pause motion' : 'Play motion';
  if (on && !video) showFootage();
  playIfSeen();
}
motion.addEventListener('click', () => setMoving(!moving));
reduce.addEventListener('change', () => setMoving(!reduce.matches));

selectCar(car);
selectTrack(track, false);
setMoving(moving);
if (!saveData) {
  readyGame(() => track.file);
  addEventListener('load', () => setTimeout(() => TRACKS.forEach((t) => still(t.id)), 1200));
}
