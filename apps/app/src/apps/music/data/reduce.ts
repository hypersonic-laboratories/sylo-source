/** What each Music frame does to what a screen holds. Pure: the store applies it, the tests read it. */
import type { MusicJobFrame, MusicTrack, Playlist } from "@sylo/protocol/client/music";
import type { MusicServerFrame } from "@sylo/protocol/client/session";

export type Job = Pick<MusicJobFrame, "id" | "state" | "startedAt" | "lengthMs" | "takes"> & { readonly ask?: string };

export interface Library {
  readonly tracks: Readonly<Record<string, MusicTrack>>;
  readonly playlists: Readonly<Record<string, Playlist>>;
  readonly jobs: Readonly<Record<string, Job>>;
  /** The library's version as the last page said it; a page of an older one is stale and is read again. */
  readonly version: number;
}

export const EMPTY: Library = { tracks: {}, playlists: {}, jobs: {}, version: 0 };

const without = <T>(record: Readonly<Record<string, T>>, keys: readonly string[]): Record<string, T> => {
  const next = { ...record };
  for (const key of keys) delete next[key];
  return next;
};

/** `first` is whether the page is the first of a read: it replaces what was held, where a later page adds to it. */
export function reduceFrame(held: Library, frame: MusicServerFrame, first = false): Library {
  switch (frame.type) {
    case "music_page": {
      const tracks = first ? {} : { ...held.tracks };
      for (const track of frame.tracks) tracks[track.id] = track;
      const playlists = frame.playlists === undefined ? held.playlists : Object.fromEntries(frame.playlists.map((list) => [list.id, list]));
      return { ...held, tracks, playlists, version: frame.version };
    }
    case "music_track":
      return { ...held, tracks: { ...held.tracks, [frame.track.id]: frame.track } };
    case "music_gone": {
      // a playlist keeps the id of a song that is gone until the desk writes it again: the screens skip what is not in the library
      return { ...held, tracks: without(held.tracks, frame.tracks) };
    }
    case "playlist":
      return { ...held, playlists: { ...held.playlists, [frame.playlist.id]: frame.playlist } };
    case "playlist_gone":
      return { ...held, playlists: without(held.playlists, [frame.id]) };
    case "music_job": {
      const { type: _, ...job } = frame;
      return { ...held, jobs: { ...held.jobs, [frame.id]: job } };
    }
    case "music_result":
      return held;
  }
}

/** The songs a job's takes made, once ready, in take order. */
export const takeTracks = (job: Job): string[] => job.takes.flatMap((take) => (take.state === "ready" && take.track !== undefined ? [take.track] : []));
