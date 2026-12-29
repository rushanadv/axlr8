import { MOODS, rememberSong, type Song } from '../music/drive';
import { MusicPlayer } from '../music/player';

/** The song list on the overhead sign, and the player that opens in the corner once one is chosen. */
export function buildRadio(sign: HTMLElement, corner: HTMLElement): void {
  const rows = new Map<string, HTMLButtonElement>();
  const player = new MusicPlayer((now) => {
    corner.hidden = now === null;
    rememberSong(now?.uri ?? null);
    for (const [uri, row] of rows) {
      const on = uri === now?.uri;
      row.setAttribute('aria-pressed', String(on));
      row.classList.toggle('playing', on && now!.playing);
    }
  }, true);
  corner.append(player.element);

  const pick = (s: Song) => {
    if (rows.get(s.uri)!.getAttribute('aria-pressed') === 'true') player.toggle();
    else player.start(s);
  };
  for (const mood of MOODS) {
    // On a phone only one of the two lists fits, and its name is the switch
    const tab = document.createElement('input');
    tab.type = 'radio';
    tab.name = 'mood';
    tab.id = `mood-${mood.id}`;
    tab.checked = mood.id === 'fast';
    const name = document.createElement('label');
    name.htmlFor = tab.id;
    name.textContent = mood.name;
    const list = document.createElement('ol');
    list.setAttribute('aria-label', mood.name);
    for (const s of mood.songs) {
      const row = document.createElement('button');
      row.type = 'button';
      row.innerHTML = `<i aria-hidden="true"></i><b>${s.title}</b> <span>${s.artist}</span>`;
      row.setAttribute('aria-pressed', 'false');
      row.addEventListener('click', () => pick(s));
      rows.set(s.uri, row);
      const li = document.createElement('li');
      li.append(row);
      list.append(li);
    }
    const group = document.createElement('div');
    group.className = 'mood';
    group.append(tab, name, list);
    sign.append(group);
  }
}
