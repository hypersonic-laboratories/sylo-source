// The library's pure part: the matcher shared with `sylo music list`, cursor paging and the caps. No storage and no keys here, so the desk and the commands read the same rules.
import { foldForSearch } from "@sylo/cli/note-search";
import { MUSIC_PAGE_BYTES, MUSIC_PAGE_TRACKS, type MusicTrack } from "@sylo/protocol/client/music";

/** The most matches a search or a filtered list answers: one page. */
export const MAX_MATCHES = MUSIC_PAGE_TRACKS;

export interface ListFilter {
  readonly query?: string | undefined;
  readonly artist?: string | undefined;
  readonly album?: string | undefined;
  /** The ids of the playlist asked for, in its order. */
  readonly playlist?: readonly string[] | undefined;
  readonly favourites?: boolean | undefined;
}

type Searchable = Pick<MusicTrack, "title" | "artist" | "album" | "albumArtist" | "favourite" | "id">;

/** Whether every word of `query` is in the title, the artist or the album, case- and accent-insensitively. */
export function matchesQuery(track: Searchable, query: string): boolean {
  const hay = foldForSearch(`${track.title} ${track.artist ?? ""} ${track.album ?? ""}`);
  return foldForSearch(query)
    .split(/\s+/u)
    .filter((word) => word !== "")
    .every((word) => hay.includes(word));
}

/** A device groups a track under `albumArtist ?? artist`: the filter asks the same. */
export function artistOf(track: Pick<MusicTrack, "artist" | "albumArtist">): string | undefined {
  return track.albumArtist ?? track.artist;
}

export function filtered(tracks: readonly MusicTrack[], filter: ListFilter): MusicTrack[] {
  const order = filter.playlist === undefined ? undefined : new Map(filter.playlist.map((id, index) => [id, index] as const));
  const kept = tracks.filter(
    (track) =>
      (filter.query === undefined || matchesQuery(track, filter.query)) &&
      (filter.artist === undefined || foldForSearch(artistOf(track) ?? "") === foldForSearch(filter.artist)) &&
      (filter.album === undefined || foldForSearch(track.album ?? "") === foldForSearch(filter.album)) &&
      (filter.favourites !== true || track.favourite) &&
      (order === undefined || order.has(track.id)),
  );
  return order === undefined ? kept : kept.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

/** Whether a filter narrows the list: a narrowed one answers one page of matches and no cursor. */
export function isNarrow(filter: ListFilter): boolean {
  return filter.query !== undefined || filter.artist !== undefined || filter.album !== undefined || filter.playlist !== undefined || filter.favourites === true;
}

const CURSOR = /^([0-9]{1,16}):(f[A-Za-z0-9_-]{21})$/u;

/** The library's order: oldest added first, the id breaking a tie, so a cursor names a place and stays valid as tracks come and go. */
function compare(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

export function inOrder(tracks: Iterable<MusicTrack>): MusicTrack[] {
  return [...tracks].sort((a, b) => a.addedAt - b.addedAt || compare(a.id, b.id));
}

export function cursorOf(track: Pick<MusicTrack, "addedAt" | "id">): string {
  return `${track.addedAt}:${track.id}`;
}

/** One page after `cursor`: at most 200 tracks or 120,000 bytes of them, whichever comes first (at least one). `cursor` is set while tracks remain. */
export function pageOf(ordered: readonly MusicTrack[], cursor: string | undefined): { readonly tracks: MusicTrack[]; readonly cursor?: string } {
  const at = cursor === undefined ? undefined : CURSOR.exec(cursor);
  const from =
    at === null || at === undefined
      ? 0
      : ordered.findIndex((track) => track.addedAt > Number(at[1]) || (track.addedAt === Number(at[1]) && track.id > String(at[2])));
  if (from < 0) {
    return { tracks: [] };
  }
  const tracks: MusicTrack[] = [];
  let bytes = 0;
  for (let index = from; index < ordered.length && tracks.length < MUSIC_PAGE_TRACKS; index++) {
    const track = ordered[index];
    if (track === undefined) {
      break;
    }
    const size = new TextEncoder().encode(JSON.stringify(track)).length;
    if (tracks.length > 0 && bytes + size > MUSIC_PAGE_BYTES) {
      break;
    }
    bytes += size;
    tracks.push(track);
  }
  const last = tracks.at(-1);
  return from + tracks.length < ordered.length && last !== undefined ? { tracks, cursor: cursorOf(last) } : { tracks };
}
