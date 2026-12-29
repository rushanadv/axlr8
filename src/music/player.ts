import { MOODS, songAfter, songByUri } from './drive';
import { isShortLink, parseSpotifyLink, toUri, toUrl, type SpotifyItem } from './link';

interface Playback {
  isPaused?: boolean;
  isBuffering?: boolean;
  duration?: number;
  position?: number;
  playingURI?: string;
}
/** Spotify's embedded player, as documented at developer.spotify.com/documentation/embeds. */
interface Controller {
  loadUri(uri: string): void;
  play(): void;
  pause(): void;
  resume(): void;
  restart(): void;
  destroy(): void;
  addListener(event: string, fn: (e: { data?: Playback }) => void): void;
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

/** What is playing, for the small label on the driving display. Null when no music has been chosen. */
export interface NowPlaying {
  /** What was chosen: a song, or the playlist or album it comes from. */
  uri: string;
  title: string;
  playing: boolean;
}

/** A playlist of Spotify's own, which is always there. */
const KNOWN = 'spotify:playlist:37i9dQZF1DXdLEN7aqioXM';
const RECENT_KEY = 'axlr8.music';
const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l12.5-7.5z" fill="currentColor"/></svg>';
const PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4.5h4.2v15H6zM13.8 4.5H18v15h-4.2z" fill="currentColor"/></svg>';

function readRecent(): Pick[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    if (!Array.isArray(list)) return [];
    return list.filter((p): p is Pick => typeof p?.uri === 'string' && typeof p?.title === 'string' && parseSpotifyLink(p.uri) !== null).slice(0, 3);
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
    const known = parseSpotifyLink(KNOWN)!;
    return oembed(known).then((r) => (r.ok ? null : fallback), () => fallback);
  }
}

/** Short links hide the real address. Spotify gives it away in the player address it would embed. */
async function openShortLink(link: string): Promise<{ item: SpotifyItem; title: string } | null> {
  try {
    const url = /^https?:/i.test(link) ? link : `https://${link}`;
    const res = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`, { credentials: 'omit', signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const found = (await res.json()) as { title?: string; iframe_url?: string };
    const item = parseSpotifyLink(found.iframe_url ?? '');
    return item && { item, title: found.title ?? `Spotify ${item.kind}` };
  } catch {
    return null;
  }
}

/**
 * Music from Spotify, as one panel that stays where it is on the pause screen. Spotify's own player sits inside it,
 * but it can cover itself with an advert, so the game has its own play button, song name and progress line.
 * Nothing is requested from Spotify until something is chosen.
 */
export class MusicPlayer {
  readonly element = document.createElement('section');
  private readonly now = document.createElement('div');
  private readonly toggleBtn = document.createElement('button');
  private readonly songEl = document.createElement('p');
  private readonly noteEl = document.createElement('p');
  private readonly bar = document.createElement('i');
  private readonly frame = document.createElement('div');
  private readonly input = document.createElement('input');
  private readonly error = document.createElement('p');
  private readonly picks = document.createElement('div');
  private readonly titles = new Map<string, string>();
  private api: Promise<IframeApi> | null = null;
  private controller: Controller | null = null;
  private chosen: Pick | null = null;
  private song = '';
  private songUri = '';
  private playing = false;
  private ended = false;
  /** Goes up with every choice, so answers about an earlier one are ignored. */
  private request = 0;
  private stallTimer = 0;
  private endTimer = 0;
  private tabbing = false;
  /** Whether the player has the chosen song in it, and whether it should wait before it starts. */
  private loaded = false;
  private waiting = false;

  /** `small` leaves out the link box and the list of songs, for a page that has its own. */
  constructor(private readonly onChange: (now: NowPlaying | null) => void, private readonly small = false) {
    this.build();
    // Clicking Spotify's frame takes the keyboard with it: no more Escape, and no driving. Hand it straight back,
    // unless the player got there on purpose with the Tab key.
    window.addEventListener('keydown', (e) => (this.tabbing = e.key === 'Tab'), true);
    window.addEventListener('pointerdown', () => (this.tabbing = false), true);
    window.addEventListener('blur', () => {
      if (this.tabbing) return;
      setTimeout(() => {
        const at = document.activeElement;
        if (!(at instanceof HTMLIFrameElement)) return;
        at.blur();
        window.focus();
      }, 250);
    });
  }

  /** Plays or pauses. False when there is no music to play yet. */
  toggle(): boolean {
    if (this.waiting) {
      this.release();
      return true;
    }
    if (!this.controller) return this.chosen !== null;
    if (this.playing) this.controller.pause();
    else if (this.ended) this.controller.restart();
    else this.controller.resume();
    return true;
  }

  /** Gets a song ready without a sound; release() starts it. */
  cue(pick: Pick): void {
    this.waiting = true;
    this.load(pick);
  }

  release(): void {
    if (!this.waiting) return;
    this.waiting = false;
    this.render('Loading');
    this.watchForStall(this.request);
    if (this.loaded) this.controller?.play();
  }

  /** Plays something new, or the same thing from the start. */
  start(pick: Pick): void {
    this.waiting = false;
    this.load(pick);
  }

  focusInput(): void {
    this.input.focus();
  }

  private button(text: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.addEventListener('click', onClick);
    return b;
  }

  private build(): void {
    const el = this.element;
    el.className = 'music';
    el.setAttribute('aria-labelledby', 'music-title');
    const title = document.createElement('h3');
    title.id = 'music-title';
    title.textContent = 'Music';

    this.now.className = 'music-now';
    this.now.hidden = true;
    this.toggleBtn.type = 'button';
    this.toggleBtn.className = 'music-toggle';
    this.toggleBtn.addEventListener('click', () => this.toggle());
    const text = document.createElement('div');
    this.songEl.className = 'music-song';
    this.noteEl.className = 'music-note';
    this.noteEl.setAttribute('role', 'status');
    text.append(this.songEl, this.noteEl);
    const line = document.createElement('div');
    line.className = 'music-line';
    line.append(this.bar);
    const off = this.button('Turn off', () => this.remove());
    off.className = 'music-off';
    this.now.append(this.toggleBtn, text, off, line);
    this.frame.className = 'music-frame';
    this.frame.hidden = true;
    if (this.small) {
      el.append(this.now, this.frame);
      return;
    }

    const form = document.createElement('form');
    form.noValidate = true;
    const label = document.createElement('label');
    label.htmlFor = 'music-link';
    label.textContent = 'Paste any Spotify link';
    this.input.id = 'music-link';
    this.input.type = 'url';
    this.input.autocomplete = 'off';
    this.input.spellcheck = false;
    this.input.placeholder = 'Paste any Spotify link';
    this.input.setAttribute('aria-describedby', 'music-error');
    // What is typed here is not for the car. Escape still closes the pause screen.
    for (const type of ['keydown', 'keyup'] as const) {
      this.input.addEventListener(type, (e) => {
        if (e.key !== 'Escape') e.stopPropagation();
      });
    }
    this.error.id = 'music-error';
    this.error.className = 'music-error';
    this.error.setAttribute('role', 'alert');
    const play = document.createElement('button');
    play.type = 'submit';
    play.textContent = 'Play';
    const row = document.createElement('div');
    row.className = 'music-row';
    row.append(this.input, play);
    form.append(label, row, this.error);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.playLink(this.input.value, play);
    });

    this.picks.className = 'music-picks';
    this.renderPicks();
    const hint = document.createElement('p');
    hint.className = 'music-hint';
    hint.textContent = 'The car gets quieter while a song plays. Sign in to Spotify in this browser for whole songs; otherwise you hear previews.';
    el.append(title, this.now, this.frame, form, this.picks, hint);
  }

  private renderPicks(): void {
    const own = readRecent().map((p) => ({ ...p, artist: '' }));
    this.picks.replaceChildren(
      ...[...MOODS, ...(own.length ? [{ id: 'own', name: 'Your links', songs: own }] : [])].map((mood) => {
        const group = document.createElement('div');
        const name = document.createElement('h4');
        name.textContent = mood.name;
        group.append(
          name,
          ...mood.songs.map((p) => {
            const b = this.button(p.title, () => this.start(p));
            b.setAttribute('aria-pressed', String(p.uri === this.chosen?.uri));
            b.title = p.artist ? `${p.title}, ${p.artist}` : p.title;
            return b;
          }),
        );
        return group;
      }),
    );
  }

  private showError(text: string): void {
    this.error.textContent = text;
    this.input.setAttribute('aria-invalid', String(text !== ''));
  }

  private async playLink(text: string, submit: HTMLButtonElement): Promise<void> {
    this.showError('');
    const link = text.trim();
    if (!link) return this.showError('Paste a link first. In Spotify, choose Share, then Copy link.');
    const short = isShortLink(link);
    let item = parseSpotifyLink(link);
    if (!item && !short) return this.showError('That is not a Spotify song, album, playlist, artist or podcast link.');
    submit.disabled = true;
    const request = ++this.request;
    const opened = short ? await openShortLink(link) : null;
    item = opened?.item ?? item;
    const title = opened?.title ?? (item ? await lookUp(item) : null);
    submit.disabled = false;
    if (request !== this.request) return; // something else was picked meanwhile
    if (!item) return this.showError('That short link would not open. Open it in a browser, then paste the full address from there.');
    if (title === null) return this.showError('Spotify has nothing at that link. It may be private or removed.');
    const uri = toUri(item);
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify([{ uri, title }, ...readRecent().filter((p) => p.uri !== uri)].slice(0, 3)));
    } catch {
      // Storage is off: the link still plays
    }
    this.input.value = '';
    this.start({ uri, title });
  }

  private load(pick: Pick): void {
    this.showError('');
    if (this.controller && this.chosen?.uri === pick.uri) {
      // Spotify ignores a link that is already loaded
      this.controller.restart();
      return;
    }
    const request = ++this.request;
    clearTimeout(this.endTimer);
    this.chosen = pick;
    this.song = '';
    this.songUri = '';
    this.ended = false;
    this.playing = false;
    this.loaded = false;
    this.now.hidden = false;
    this.frame.hidden = false;
    this.bar.style.scale = '0 1';
    if (!this.small) this.renderPicks();
    this.render(this.waiting ? 'Starts when you do' : 'Loading');
    if (!this.waiting) this.watchForStall(request);
    if (this.controller) {
      this.controller.loadUri(pick.uri); // 'ready' starts it
      return;
    }
    this.loadApi().then(
      (api) => {
        if (request !== this.request) return;
        const slot = document.createElement('div');
        this.frame.replaceChildren(slot);
        api.createController(slot, { uri: pick.uri, width: '100%', height: 80 }, (c) => {
          if (this.chosen === null || this.controller) return c.destroy();
          this.controller = c;
          c.addListener('playback_update', (e) => this.onPlayback(e.data ?? {}));
          // Every link loads a new page into the frame, and only a finished one can be told to play
          c.addListener('ready', () => {
            this.loaded = true;
            if (!this.waiting) c.play();
          });
          c.addListener('error', () => {
            clearTimeout(this.stallTimer);
            this.playing = false;
            this.render('Spotify could not play that link');
          });
          if (request !== this.request) c.loadUri(this.chosen.uri);
        });
      },
      () => {
        if (request !== this.request) return;
        this.remove();
        this.showError('Spotify did not load. Check your connection or ad blocker, then try again.');
      },
    );
  }

  /** Some browsers refuse to start sound by themselves; then Spotify's own button has to be pressed once. */
  private watchForStall(request: number): void {
    clearTimeout(this.stallTimer);
    this.stallTimer = window.setTimeout(() => {
      if (request === this.request && !this.playing) this.render('Press play in the Spotify player');
    }, 9000);
  }

  private onPlayback(p: Playback): void {
    if (!this.chosen || this.waiting) return;
    const duration = p.duration ?? 0;
    const position = p.position ?? 0;
    const playing = p.isPaused === false && p.isBuffering !== true;
    clearTimeout(this.endTimer);
    if (duration > 0 && position >= duration - 20) {
      // At the end of a song Spotify still says "not paused", then falls silent. A playlist soon reports its next song.
      this.endTimer = window.setTimeout(() => {
        const next = songAfter(this.chosen!.uri);
        if (next) return this.start(next);
        this.ended = true;
        this.playing = false;
        this.render('Finished');
      }, 1500);
    } else {
      this.ended = false;
    }
    this.bar.style.scale = `${duration > 0 ? Math.min(1, position / duration) : 0} 1`;
    if (p.playingURI && p.playingURI !== this.songUri) {
      this.songUri = p.playingURI;
      void this.nameSong(p.playingURI);
    }
    // A short wait for data mid-song is not a pause
    if (p.isBuffering && p.isPaused === false) return;
    if (playing) clearTimeout(this.stallTimer);
    if (playing !== this.playing || this.noteEl.textContent !== this.note(playing)) {
      this.playing = playing;
      this.render();
    }
  }

  private async nameSong(uri: string): Promise<void> {
    const item = parseSpotifyLink(uri);
    if (!item) return;
    let title = songByUri(uri)?.title ?? this.titles.get(uri);
    if (!title) {
      try {
        const res = await oembed(item);
        title = res.ok ? ((await res.json()) as { title?: string }).title : undefined;
      } catch {
        // The name of the playlist will do
      }
      if (title) this.titles.set(uri, title);
    }
    if (uri !== this.songUri) return;
    this.song = title ?? '';
    this.render();
  }

  private note(playing: boolean): string {
    const from = this.song && this.chosen && this.song !== this.chosen.title ? this.chosen.title : '';
    if (!playing) return 'Paused';
    const ours = songByUri(this.songUri || this.chosen?.uri || '');
    if (ours) return ours.artist;
    return from ? `From ${from}` : 'Playing';
  }

  private render(note?: string): void {
    const title = this.song || this.chosen?.title || '';
    this.songEl.textContent = title;
    this.songEl.title = title;
    this.noteEl.textContent = note ?? this.note(this.playing);
    this.toggleBtn.innerHTML = this.playing ? PAUSE : PLAY;
    this.toggleBtn.setAttribute('aria-label', this.playing ? 'Pause music' : 'Play music');
    this.element.classList.add('has-music');
    this.onChange(this.chosen ? { uri: this.chosen.uri, title, playing: this.playing } : null);
  }

  private remove(): void {
    this.request++;
    this.waiting = false;
    this.loaded = false;
    clearTimeout(this.endTimer);
    clearTimeout(this.stallTimer);
    this.controller?.destroy();
    this.controller = null;
    this.chosen = null;
    this.playing = false;
    this.frame.replaceChildren();
    this.frame.hidden = true;
    this.now.hidden = true;
    this.element.classList.remove('has-music');
    if (!this.small) this.renderPicks();
    this.onChange(null);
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
