import { TRACKS, type TrackInfo } from '../tracks';
import { CARS, CIRCUITS, FIGURES, lapTime } from './data';
import { Stage } from './stage';
import { buildStrip } from './strip';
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
  // Wide screens get the 1440p film where the browser can play it, and everyone else a lighter one
  const wide = matchMedia('(min-width: 861px)').matches;
  for (const [file, type] of [
    ...(wide ? [['-1440.mp4', 'video/mp4; codecs="av01.0.12M.08"']] : []),
    [wide ? '.mp4' : '-720.mp4', 'video/mp4'],
  ]) {
    const source = document.createElement('source');
    source.src = `./landing/${track.id}${file}`;
    source.type = type;
    next.append(source);
  }
  next.addEventListener('playing', () => next.classList.add('on'), { once: true });
  next.preload = 'none';
  footage.append(next);
  video = next;
  old?.remove();
  // The still picture comes first: on a slow line the film would hold it up
  void poster.decode().catch(() => undefined).then(() => {
    if (video === next) playIfSeen();
  });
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
    a.querySelector('span')!.textContent = `Race ${track.name}`;
  }
  $<HTMLAnchorElement>('#to-garage').href = `./play.html?track=${track.id}&car=${car}&garage`;
}

function selectTrack(next: TrackInfo, remember = true): void {
  const changed = next !== track;
  track = next;
  $('#about').textContent = track.about;
  $<HTMLInputElement>(`#sign-${track.id}`).checked = true;
  if (remember) history.replaceState(null, '', `#${track.id}`);
  refreshLinks();
  stage.choose(track.id);
  places.show(track);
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
  km.textContent = `${t.country}, ${t.km.toFixed(1)} km`;
  panel.append(name, km);
  label.append(input, panel);
  $('#signs').append(label);
}
addEventListener('hashchange', () => {
  const t = TRACKS.find((x) => `#${x.id}` === location.hash);
  if (t) selectTrack(t, false);
});
const places = new Places();
const stage = new Stage(track.id, moving, () => reduce.matches, (id) => selectTrack(TRACKS.find((t) => t.id === id)!));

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
  stage.setCar(id);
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
const buttons = document.querySelectorAll<HTMLButtonElement>('.motion');
function setMoving(on: boolean): void {
  moving = on;
  for (const b of buttons) b.textContent = on ? 'Pause motion' : 'Play motion';
  if (on && !video) showFootage();
  playIfSeen();
  stage.setMoving(on);
}
for (const b of buttons) b.addEventListener('click', () => setMoving(!moving));
reduce.addEventListener('change', () => setMoving(!reduce.matches));

selectCar(car);
selectTrack(track, false);
setMoving(moving);
if (!saveData) readyGame(() => track.file);
