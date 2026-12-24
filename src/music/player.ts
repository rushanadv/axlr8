import type { GameMode } from '../types';
import { isShortLink, parseSpotifyLink, toUri, toUrl, type SpotifyItem } from './link';

/** Spotify's embedded player, as documented at developer.spotify.com/documentation/embeds. */
interface Controller {
  loadUri(uri: string): void;
  play(): void;
  togglePlay(): void;
  destroy(): void;
  addListener(event: string, fn: (e: { data?: { isPaused?: boolean } }) => void): void;
}
interface IframeApi {
  createController(el: HTMLElement, options: { uri: string; width: string; height: number }, done: (c: Controller) => void): void;
}
declare global {
  interface Window {
    onSpotifyIframeApiReady?: (api: IframeApi) => void;
  }
}

interface Pick {
  uri: string;
  title: string;
}

const SUGGESTED: readonly Pick[] = [
  { uri: 'spotify:playlist:37i9dQZF1DXdLEN7aqioXM', title: 'Retrowave // Outrun' },
  { uri: 'spotify:playlist:37i9dQZF1DWWY64wDtewQt', title: 'phonk' },
  { uri: 'spotify:playlist:37i9dQZF1DX6J5NfMJS675', title: 'Techno Bunker' },
  { uri: 'spotify:playlist:37i9dQZF1DX4dyzvuaRJ0n', title: 'mint' },
  { uri: 'spotify:playlist:37i9dQZF1DX8a1tdzq5tbM', title: 'Dance Classics' },
  { uri: 'spotify:playlist:37i9dQZF1DWWMOmoXKqHTD', title: 'Songs to Sing in the Car' },
];
const RECENT_KEY = 'axlr8.music';

function readRecent(): Pick[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    if (!Array.isArray(list)) return [];
    return list.filter((p): p is Pick => typeof p?.uri === 'string' && typeof p?.title === 'string' && parseSpotifyLink(p.uri) !== null).slice(0, 4);
  } catch {
    return [];
  }
}

async function oembed(item: SpotifyItem): Promise<Response> {
  return fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(toUrl(item))}`, { credentials: 'omit', signal: AbortSignal.timeout(6000) });
}

/** The title Spotify gives a link, or null when there is nothing there. */
async function lookUp(item: SpotifyItem): Promise<string | null> {
  const fallback = `Spotify ${item.kind}`;
  try {
    const res = await oembed(item);
    if (res.status === 404 || res.status === 400) return null;
    return res.ok ? (((await res.json()) as { title?: string }).title ?? fallback) : fallback;
  } catch {
    // A page may not read Spotify's "not found" answer: it looks just like being offline.
    // If a playlist that certainly exists can be read, the link was the problem.
    const known = parseSpotifyLink(SUGGESTED[0].uri)!;
    return oembed(known).then((r) => (r.ok ? null : fallback), () => fallback);
  }
}

/** Music from Spotify: a dialog to choose it and a small player that stays on screen. Nothing is requested from Spotify until something is chosen. */
export class MusicPlayer {
  private readonly dialog = document.createElement('dialog');
  private readonly input = document.createElement('input');
  private readonly error = document.createElement('p');
  private readonly recentWrap = document.createElement('div');
  private readonly dock = document.createElement('section');
  private readonly frame = document.createElement('div');
  private readonly message = document.createElement('p');
  private api: Promise<IframeApi> | null = null;
  private controller: Controller | null = null;
  private mode: GameMode = 'title';
  private request = 0;

  constructor(root: HTMLElement, private readonly onPlaying: (playing: boolean) => void) {
    this.buildDialog();
    this.dock.className = 'music-dock is-title';
    this.dock.hidden = true;
    this.dock.setAttribute('aria-label', 'Music');
    this.frame.className = 'music-frame';
    this.message.className = 'music-message';
    this.message.hidden = true;
    const bar = document.createElement('div');
    bar.className = 'music-bar';
    bar.append(this.button('Change music', () => this.open()), this.button('Remove', () => this.remove()));
    this.dock.append(this.frame, this.message, bar);
    root.append(this.dock, this.dialog);

    // Clicking the player moves the keyboard into Spotify's frame, which would leave the car without a driver
    window.addEventListener('blur', () => {
      setTimeout(() => {
        if (this.driving() && document.activeElement instanceof HTMLIFrameElement) this.takeBackKeys();
      }, 250);
    });
  }

  open(): void {
    this.showError('');
    this.renderRecent();
    this.dialog.showModal();
    this.input.select();
  }

  /** Plays or pauses, or opens the chooser when there is no music yet. */
  toggle(): void {
    if (this.controller) this.controller.togglePlay();
    else if (!this.driving()) this.open();
  }

  setMode(mode: GameMode): void {
    this.mode = mode;
    this.dock.classList.toggle('is-driving', this.driving());
    this.dock.classList.toggle('is-title', mode === 'title');
    if (this.driving() && document.activeElement instanceof HTMLIFrameElement) this.takeBackKeys();
  }

  setVisible(visible: boolean): void {
    this.dock.classList.toggle('is-hidden', !visible);
  }

  private driving(): boolean {
    return this.mode === 'racing' || this.mode === 'countdown';
  }

  private takeBackKeys(): void {
    (document.activeElement as HTMLElement | null)?.blur();
    window.focus();
  }

  private button(text: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.addEventListener('click', onClick);
    return b;
  }

  private buildDialog(): void {
    const d = this.dialog;
    d.className = 'music-dialog';
    d.setAttribute('aria-labelledby', 'music-title');
    // The game listens for keys on the window; what is typed here is not for the car
    for (const type of ['keydown', 'keyup'] as const) d.addEventListener(type, (e) => e.stopPropagation());
    d.addEventListener('click', (e) => {
      if (e.target === d) d.close();
    });

    const title = document.createElement('h2');
    title.id = 'music-title';
    title.textContent = 'Choose music';

    const form = document.createElement('form');
    form.noValidate = true;
    const label = document.createElement('label');
    label.htmlFor = 'music-link';
    label.textContent = 'Paste a Spotify link';
    this.input.id = 'music-link';
    this.input.type = 'url';
    this.input.autocomplete = 'off';
    this.input.spellcheck = false;
    this.input.placeholder = 'https://open.spotify.com/track/…';
    this.input.setAttribute('aria-describedby', 'music-error');
    this.error.id = 'music-error';
    this.error.className = 'music-error';
    this.error.setAttribute('role', 'alert');
    const play = document.createElement('button');
    play.type = 'submit';
    play.className = 'music-play';
    play.textContent = 'Play';
    const row = document.createElement('div');
    row.className = 'music-row';
    row.append(this.input, play);
    form.append(label, row, this.error);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.playLink(this.input.value, play);
    });

    const suggested = document.createElement('div');
    suggested.className = 'music-list';
    const heading = document.createElement('h3');
    heading.textContent = 'Or pick a Spotify playlist';
    suggested.append(heading, ...SUGGESTED.map((p) => this.pickButton(p)));
    this.recentWrap.className = 'music-list';

    const note = document.createElement('p');
    note.className = 'music-note';
    note.textContent = 'Signed in to Spotify in this browser, you hear whole songs. If not, Spotify plays short previews.';
    const close = this.button('Close', () => d.close());
    close.className = 'music-close';
    d.append(title, form, this.recentWrap, suggested, note, close);
  }

  private pickButton(p: Pick): HTMLButtonElement {
    return this.button(p.title, () => {
      const item = parseSpotifyLink(p.uri);
      if (item) this.start(item, p.title);
    });
  }

  private renderRecent(): void {
    const recent = readRecent();
    this.recentWrap.hidden = recent.length === 0;
    const heading = document.createElement('h3');
    heading.textContent = 'Your links';
    this.recentWrap.replaceChildren(heading, ...recent.map((p) => this.pickButton(p)));
  }

  private showError(text: string): void {
    this.error.textContent = text;
    this.input.setAttribute('aria-invalid', String(text !== ''));
  }

  private async playLink(text: string, submit: HTMLButtonElement): Promise<void> {
    if (!text.trim()) return this.showError('Paste a link first. In Spotify, choose Share, then Copy link.');
    if (isShortLink(text)) return this.showError('This is a short link. Open it in a browser, then paste the full address from there.');
    const item = parseSpotifyLink(text);
    if (!item) return this.showError('That is not a Spotify song, album, playlist, artist or podcast link.');
    submit.disabled = true;
    const title = await lookUp(item);
    submit.disabled = false;
    if (title === null) return this.showError('Spotify has nothing at that link. It may be private or removed.');
    if (!this.dialog.open) return;
    try {
      const uri = toUri(item);
      localStorage.setItem(RECENT_KEY, JSON.stringify([{ uri, title }, ...readRecent().filter((p) => p.uri !== uri)].slice(0, 4)));
    } catch {
      // Storage is off: the link still plays
    }
    this.input.value = '';
    this.start(item, title);
  }

  private start(item: SpotifyItem, title: string): void {
    this.dialog.close();
    this.dock.hidden = false;
    this.dock.setAttribute('aria-label', `Music: ${title}`);
    const uri = toUri(item);
    if (this.controller) {
      this.controller.loadUri(uri);
      this.controller.play();
      return;
    }
    const request = ++this.request;
    this.say('Loading Spotify');
    this.loadApi().then(
      (api) => {
        if (request !== this.request) return;
        const slot = document.createElement('div');
        this.frame.replaceChildren(slot);
        api.createController(slot, { uri, width: '100%', height: 80 }, (c) => {
          if (request !== this.request) return c.destroy();
          this.controller = c;
          this.say('');
          c.addListener('ready', () => c.play());
          c.addListener('playback_update', (e) => this.onPlaying(e.data?.isPaused === false));
        });
      },
      () => {
        if (request === this.request) this.say('Spotify did not load. Check your connection or ad blocker, then choose again.');
      },
    );
  }

  private say(text: string): void {
    this.message.textContent = text;
    this.message.hidden = text === '';
  }

  private remove(): void {
    this.request++;
    this.controller?.destroy();
    this.controller = null;
    this.frame.replaceChildren();
    this.dock.hidden = true;
    this.onPlaying(false);
  }

  private loadApi(): Promise<IframeApi> {
    this.api ??= new Promise<IframeApi>((resolve, reject) => {
      const script = document.createElement('script');
      const fail = () => {
        this.api = null;
        script.remove();
        reject(new Error('Spotify player unavailable'));
      };
      const timer = setTimeout(fail, 12000);
      window.onSpotifyIframeApiReady = (api) => {
        clearTimeout(timer);
        resolve(api);
      };
      script.src = 'https://open.spotify.com/embed/iframe-api/v1';
      script.async = true;
      script.onerror = () => {
        clearTimeout(timer);
        fail();
      };
      document.head.append(script);
    });
    return this.api;
  }
}
