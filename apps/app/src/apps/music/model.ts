/**
 * Music's pure side: the library as the screens group, sort and search it, and a song as the player takes it. The protocol's records come in as they are
 * (`MusicTrack`, `Playlist`); an artist and an album are not records, so they are found here from `albumArtist ?? artist` and `album` (the wire says so).
 */
import { t } from "@lingui/core/macro";
import type { MusicTrack, Playlist } from "@sylo/protocol/client/music";

import type { MusicTrack as PlayerTrack } from "@/audio/types";

/** The largest song a person adds here (the Drive's own cap): a bigger one is refused before it is sent. */
export const MAX_SONG_BYTES = 10 * 1024 * 1024;

/** What a song's tags leave out. These are shown, never saved. */
export const NO_ARTIST = "";

/** The key of the one group a song with no artist, and of the one a song with no album, sits in: a value no tag holds, so it is also safe in an address. */
export const UNKNOWN_KEY = "\u0001";

export type Album = {
  /** `artist` and `title` joined, the one thing two songs of an album share; `UNKNOWN_KEY` for the songs with no album. */
  readonly key: string;
  /** Empty for the songs with no album: the screens say "Unknown album". */
  readonly title: string;
  readonly artist: string;
  readonly year: number | undefined;
  readonly songs: readonly MusicTrack[];
  /** The newest `addedAt` of its songs: Recently added reads it. */
  readonly addedAt: number;
};

export type Artist = {
  /** The name, or `UNKNOWN_KEY` for the songs with no artist (its address). */
  readonly key: string;
  /** Empty for the songs with no artist: the screens say "Unknown artist". */
  readonly name: string;
  readonly songs: readonly MusicTrack[];
  readonly albums: readonly Album[];
};

/** The mini-player floats over the pages but not over Now Playing, which is the same song in full and has its queue at the foot. */
export const miniShown = (pathname: string, queued: boolean): boolean => queued && pathname.replace(/\/$/u, "") !== "/music/now";

/** How far above the screen's foot a phone's tab bar has its top: the figure the mini-player floats at. */
export const barRoom = (bottomInset: number, bar: number, side: number): number => bottomInset + bar + side + 12;

/** The foot of Now Playing's scroll: the bar's clearance on a phone, so the queue's last row stays above the bar; a wide window has no bar over it. */
export const foot = (bottomInset: number, wide: boolean, bar: number, side: number): number => (wide ? bottomInset + 32 : barRoom(bottomInset, bar, side));

/** Lower case with the marks taken off, so "Beyoncé" is found by "beyonce": the matcher `sylo music list --query` uses. */
export function plain(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** A made song has no artist of its own: it is `madeBy`'s, the name the person gave their Sylo. Everywhere else a song with none is `NO_ARTIST`. */
export const artistOf = (track: MusicTrack, madeBy = ""): string => track.albumArtist ?? track.artist ?? (track.source === "made" ? madeBy : NO_ARTIST);

/** The line under a song: its own artist, else its album's, else the maker's name for a made song, else `unknown`. Never empty. Groups keep `artistOf`, as the wire says. */
export const songArtist = (track: MusicTrack, madeBy: string, unknown: string): string =>
  track.artist ?? track.albumArtist ?? (track.source === "made" ? madeBy : unknown);

export const unknownArtist = (): string => t`Unknown artist`;
export const unknownAlbum = (): string => t`Unknown album`;

/** "Take 1" or "Take 2" for a made song while another held song came of the same job, so two takes of one title can be told apart; nothing once one is kept. */
export function takeLabel(track: MusicTrack, tracks: Iterable<MusicTrack>): string | undefined {
  const made = track.made;
  if (track.source !== "made" || made === undefined) return undefined;
  for (const other of tracks) if (other.id !== track.id && other.made?.job === made.job) return t`Take ${made.take}`;
  return undefined;
}

/** The line under a title: the take label, when there is one, before the artist. Every surface that draws a title and an artist says it this way. */
export const subline = (take: string | undefined, artist: string | undefined): string =>
  [take, artist].filter((part) => part !== undefined && part !== "").join(" · ");

/** Real groups by name, the group of what has none last. */
const unknownLast = (aUnknown: boolean, bUnknown: boolean): number => Number(aUnknown) - Number(bUnknown);

const byTrack = (a: MusicTrack, b: MusicTrack): number =>
  (a.discNo ?? 1) - (b.discNo ?? 1) || (a.trackNo ?? Number.MAX_SAFE_INTEGER) - (b.trackNo ?? Number.MAX_SAFE_INTEGER) || a.title.localeCompare(b.title);

export const byTitle = (a: MusicTrack, b: MusicTrack): number => a.title.localeCompare(b.title) || (a.id < b.id ? -1 : 1);

/** The albums, by artist then title; the songs with no album are the last, "Unknown album". */
export function groupAlbums(tracks: readonly MusicTrack[], madeBy = ""): Album[] {
  const groups = new Map<string, MusicTrack[]>();
  for (const track of tracks) {
    const key = track.album === undefined ? UNKNOWN_KEY : `${artistOf(track, madeBy)}\u0000${track.album}`;
    const list = groups.get(key);
    if (list) list.push(track);
    else groups.set(key, [track]);
  }
  return [...groups]
    .map(([key, songs]): Album => {
      const sorted = [...songs].sort(byTrack);
      const first = sorted[0] as MusicTrack;
      return {
        key,
        title: first.album ?? "",
        artist: key === UNKNOWN_KEY ? NO_ARTIST : artistOf(first, madeBy),
        year: sorted.find((song) => song.year !== undefined)?.year,
        songs: sorted,
        addedAt: Math.max(...sorted.map((song) => song.addedAt)),
      };
    })
    .sort((a, b) => unknownLast(a.key === UNKNOWN_KEY, b.key === UNKNOWN_KEY) || a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title));
}

/** The artists, by name; the songs with no artist are the last, "Unknown artist". */
export function groupArtists(tracks: readonly MusicTrack[], madeBy = ""): Artist[] {
  const groups = new Map<string, MusicTrack[]>();
  for (const track of tracks) {
    const name = artistOf(track, madeBy);
    const list = groups.get(name);
    if (list) list.push(track);
    else groups.set(name, [track]);
  }
  return [...groups]
    .map(
      ([name, songs]): Artist => ({
        key: name === NO_ARTIST ? UNKNOWN_KEY : name,
        name,
        songs: [...songs].sort(byTitle),
        albums: groupAlbums(songs, madeBy).filter((album) => album.key !== UNKNOWN_KEY),
      }),
    )
    .sort((a, b) => unknownLast(a.name === NO_ARTIST, b.name === NO_ARTIST) || a.name.localeCompare(b.name));
}

/** Songs whose title, artist or album holds `query` (case and accents ignored); an empty query is every song. */
export function searchSongs(tracks: readonly MusicTrack[], query: string): MusicTrack[] {
  const words = plain(query).split(/\s+/u).filter(Boolean);
  if (words.length === 0) return [...tracks];
  return tracks.filter((track) => {
    const hay = plain(`${track.title} ${track.artist ?? ""} ${track.albumArtist ?? ""} ${track.album ?? ""}`);
    return words.every((word) => hay.includes(word));
  });
}

export const recentlyAdded = (tracks: readonly MusicTrack[], count: number): MusicTrack[] =>
  [...tracks].sort((a, b) => b.addedAt - a.addedAt || (a.id < b.id ? -1 : 1)).slice(0, count);

export const favouriteSongs = (tracks: readonly MusicTrack[]): MusicTrack[] => tracks.filter((track) => track.favourite).sort(byTitle);

export const madeSongs = (tracks: readonly MusicTrack[]): MusicTrack[] =>
  tracks.filter((track) => track.source === "made").sort((a, b) => b.addedAt - a.addedAt || (a.id < b.id ? -1 : 1));

/** A playlist's songs in its own order; a song no longer in the library is skipped. */
export function playlistSongs(playlist: Playlist, byId: ReadonlyMap<string, MusicTrack> | Readonly<Record<string, MusicTrack>>): MusicTrack[] {
  const get = (id: string) => (byId instanceof Map ? byId.get(id) : (byId as Readonly<Record<string, MusicTrack>>)[id]);
  return playlist.tracks.map(get).filter((track): track is MusicTrack => track !== undefined);
}

/** `3:07`, or `1:02:03` past an hour; nothing for a length not known. */
export function clock(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return "";
  const total = Math.floor(ms / 1000);
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const two = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** The tail of a base64url digest as the player holds it: lower-case hex. */
export function hexOfBase64url(text: string): string | undefined {
  const std = text.replace(/-/g, "+").replace(/_/g, "/");
  try {
    const raw = atob(std + "=".repeat((4 - (std.length % 4)) % 4));
    return Array.from(raw, (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  } catch {
    return undefined;
  }
}

/** A song as the player takes it; `unknown` is the words for a song with no artist, `madeBy` the name of a made song's artist (D11). Undefined while its file's digest is not known (the player checks the bytes against it). */
export function toPlayerTrack(track: MusicTrack, sha256Base64url: string | undefined, unknown: string, madeBy: string): PlayerTrack | undefined {
  const sha256 = sha256Base64url === undefined ? undefined : hexOfBase64url(sha256Base64url);
  if (sha256 === undefined) return undefined;
  return {
    id: track.id,
    title: track.title,
    artist: songArtist(track, madeBy, unknown),
    albumTitle: track.album,
    // a real cover only: the engine draws the tile when there is none
    artworkUrl: undefined,
    durationMs: track.durationMs ?? 0,
    sizeBytes: track.size,
    sha256,
  };
}
