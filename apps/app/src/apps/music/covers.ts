/**
 * The songs' own covers on this device. Your Sylo keeps the picture a song's file held as that file's thumbnail and the track names it (`art`), so a cover is
 * read as the Library's thumbnails are: in batches, held in memory and in the sealed cache.
 *
 *   const uri = useCover(song);   // the cover's address, or undefined: none, or not here yet
 *   covers                        // the player's: the covers of the songs ahead, by id (`@/audio/session`)
 */
import type { MusicTrack } from "@sylo/protocol/client/music";
import { useEffect, useState, useSyncExternalStore } from "react";

import type { SongCovers } from "@/audio/types";
import type { ThumbOwner } from "@/features/library/thumb/stored-thumbs";
import { fileThumbs } from "@/features/library/thumb/thumbs";
import { useMusic } from "./data/store";

type Song = Pick<MusicTrack, "id" | "art">;

const ownerOf = (song: Song): ThumbOwner => ({ id: song.id, remote: { kind: "file", id: song.id }, ...(song.art === undefined ? {} : { thumb: song.art }) });
const keyOf = (song: Song | undefined): string => (song?.art === undefined ? "" : `${song.id}|${song.art.of}|${song.art.r}`);

export interface CoverDeps {
  readonly thumbs: Pick<typeof fileThumbs, "peek" | "want" | "subscribe">;
  readonly song: (id: string) => Song | undefined;
  /** Hears the library change: a song's cover is named a moment after the song is added. */
  readonly onSongs: (listener: () => void) => () => void;
}

const uriOf = (thumbs: CoverDeps["thumbs"], song: Song | undefined): string | undefined => {
  const thumb = song?.art === undefined ? undefined : thumbs.peek(ownerOf(song));
  return thumb?.t === "image" ? thumb.uri : undefined;
};

export function createCovers({ thumbs, song, onSongs }: CoverDeps): SongCovers {
  let ids: readonly string[] = [];
  const asked = new Map<string, () => void>();
  const ask = (): void => {
    const keys = new Map(ids.map((id) => [keyOf(song(id)), id]));
    for (const [key, letGo] of asked) {
      if (!keys.has(key)) {
        asked.delete(key);
        letGo();
      }
    }
    for (const [key, id] of keys) {
      const each = song(id);
      if (key !== "" && each !== undefined && !asked.has(key) && uriOf(thumbs, each) === undefined) {
        // noted before it is asked: a cover the sealed cache holds is told at once, from inside `want`
        asked.set(key, () => undefined);
        asked.set(key, thumbs.want(ownerOf(each)));
      }
    }
  };
  onSongs(ask);
  return {
    of: (id) => uriOf(thumbs, song(id)),
    want(next) {
      ids = next;
      ask();
    },
    subscribe: thumbs.subscribe,
  };
}

/** The player's covers. */
export const covers: SongCovers = createCovers({
  thumbs: fileThumbs,
  song: (id) => useMusic.getState().tracks[id],
  onSongs: (listener) => useMusic.subscribe((state, before) => (state.tracks === before.tracks ? undefined : listener())),
});

/** A song's own cover. Once drawn it stays with the row that draws it, so a long list never asks again for what the shared memory let go. */
export function useCover(song: Song | undefined): string | undefined {
  const key = keyOf(song);
  const [drawn, setDrawn] = useState<{ readonly key: string; readonly uri: string } | undefined>(undefined);
  const now = useSyncExternalStore(
    fileThumbs.subscribe,
    () => uriOf(fileThumbs, song),
    () => undefined,
  );
  if (now !== undefined && (drawn?.key !== key || drawn.uri !== now)) {
    setDrawn({ key, uri: now });
  }
  const uri = now ?? (drawn?.key === key ? drawn.uri : undefined);
  const needed = key !== "" && uri === undefined;
  useEffect(() => {
    if (!needed || song === undefined) return;
    return fileThumbs.want(ownerOf(song));
    // the song as its key names it: another heart or play count asks for nothing again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needed, key]);
  return uri;
}
