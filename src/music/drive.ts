/** Ten songs for the road: five to cruise to and five to chase a lap with. */
export interface Song {
  uri: string;
  title: string;
  artist: string;
}
export interface Mood {
  id: 'slow' | 'fast';
  name: string;
  songs: readonly Song[];
}

const song = (id: string, title: string, artist: string): Song => ({ uri: `spotify:track:${id}`, title, artist });

export const MOODS: readonly Mood[] = [
  {
    id: 'fast',
    name: 'Flat out',
    songs: [
      song('5iJfzXKvQXlYOBtEQhEmpA', 'Tokyo Drift', 'Teriyaki Boyz'),
      song('6CRtIYDga4VKW5sV5rfAL3', 'Deja Vu', 'Dave Rodgers'),
      song('0O2TWg4CWlfHdfjQF1Azbh', 'Gas Gas Gas', 'Manuel'),
      song('2ksyzVfU0WJoBpu8otr4pz', 'Metamorphosis', 'Interworld'),
      song('6qyS9qBy0mEk3qYaH8mPss', 'Murder in My Mind', 'Kordhell'),
    ],
  },
  {
    id: 'slow',
    name: 'Slow drive',
    songs: [
      song('2BHj31ufdEqVK5CkYDp9mA', 'Stay With Me', 'Miki Matsubara'),
      song('7rU6Iebxzlvqy5t857bKFq', 'Plastic Love', 'Mariya Takeuchi'),
      song('0U0ldCRmgCqhVvD6ksG63j', 'Nightcall', 'Kavinsky'),
      song('1TuopWDIuDi1553081zvuU', 'Resonance', 'Home'),
      song('2LKOHdMsL0K9KwcPRlJK2v', 'After Dark', 'Mr.Kitty'),
    ],
  },
];

export const songByUri = (uri: string | null): Song | null => MOODS.flatMap((m) => m.songs).find((s) => s.uri === uri) ?? null;

/** What plays when a song is over: the next one in the same mood, round and round. Null for anything else. */
export function songAfter(uri: string): Song | null {
  for (const { songs } of MOODS) {
    const i = songs.findIndex((s) => s.uri === uri);
    if (i >= 0) return songs[(i + 1) % songs.length];
  }
  return null;
}

/** The song chosen on the main page, remembered until this tab is closed so that the race can go on with it. */
const KEY = 'axlr8.song';
export function rememberSong(uri: string | null): void {
  try {
    if (uri) sessionStorage.setItem(KEY, uri);
    else sessionStorage.removeItem(KEY);
  } catch {
    // Storage is off: the race starts without a song
  }
}
export function rememberedSong(): Song | null {
  try {
    return songByUri(sessionStorage.getItem(KEY));
  } catch {
    return null;
  }
}
