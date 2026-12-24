export type SpotifyKind = 'track' | 'album' | 'playlist' | 'artist' | 'episode' | 'show';

export interface SpotifyItem {
  kind: SpotifyKind;
  id: string;
}

const KINDS = 'track|album|playlist|artist|episode|show';

/** Reads any Spotify address: a share link, an embed link or a spotify: URI. Null when it is something else. */
export function parseSpotifyLink(text: string): SpotifyItem | null {
  const t = text.trim();
  const m =
    t.match(new RegExp(`^spotify:(${KINDS}):([A-Za-z0-9]{22})$`)) ??
    t.match(new RegExp(`^(?:https?://)?open\\.spotify\\.com/(?:intl-[a-z-]+/)?(?:embed/)?(${KINDS})/([A-Za-z0-9]{22})(?:[/?#].*)?$`, 'i'));
  return m ? { kind: m[1].toLowerCase() as SpotifyKind, id: m[2] } : null;
}

/** Short links hide the real address, and only Spotify can open them. */
export function isShortLink(text: string): boolean {
  return /^(?:https?:\/\/)?(?:spotify\.link|spotify\.app\.link|spoti\.fi)\//i.test(text.trim());
}

export const toUri = (i: SpotifyItem) => `spotify:${i.kind}:${i.id}`;
export const toUrl = (i: SpotifyItem) => `https://open.spotify.com/${i.kind}/${i.id}`;
