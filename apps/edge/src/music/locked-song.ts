// What Music keeps of a song, as it goes into Locked with the song's file: its track and its places in the playlists, as bytes that are sealed under the item's own key
// (`files/locked/lock-desk.ts`), so nothing of the song is left under a key your Sylo holds, and all of it is back when the file comes out.
import { LOCKED_SONG_NEAR, type LockedSong, lockedSongSchema } from "@sylo/protocol/client/music";

type SongPlace = LockedSong["places"][number];

export function encodeLockedSong(song: LockedSong): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(lockedSongSchema.parse(song)));
}

/** The song the bytes hold, or undefined when they are not one. */
export function decodeLockedSong(bytes: Uint8Array): LockedSong | undefined {
  try {
    const parsed = lockedSongSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Every place `song` has among the `tracks` of the playlist `list`. */
export function placesIn(list: string, tracks: readonly string[], song: string): SongPlace[] {
  return tracks.flatMap((each, at) =>
    each === song
      ? [{ list, at, before: tracks.slice(Math.max(0, at - LOCKED_SONG_NEAR), at).reverse(), after: tracks.slice(at + 1, at + 1 + LOCKED_SONG_NEAR) }]
      : [],
  );
}

/** `tracks` with `song` back at `place`: behind the nearest song that was before it and still is there, else ahead of the nearest that was after it, else as far in as it was. */
export function putBack(tracks: readonly string[], song: string, place: SongPlace): string[] {
  const behind = place.before.find((each) => tracks.includes(each));
  const ahead = place.after.find((each) => tracks.includes(each));
  let at = Math.min(place.at, tracks.length);
  if (behind !== undefined) {
    at = tracks.lastIndexOf(behind) + 1;
  } else if (ahead !== undefined) {
    at = tracks.indexOf(ahead);
  }
  return tracks.toSpliced(at, 0, song);
}
