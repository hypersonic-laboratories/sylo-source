/**
 * Dev only (the sample-data build): `?seed=music-covers` on the Music library is two songs of one album with a cover of their own and one song without. Apart from
 * `dev-seed.ts`, which the app registry loads: the Library's thumbnails load the registry themselves. It never runs in a shipped build.
 */
import { useEffect } from "react";
import { MOCK } from "@/api/config";
import { fileThumbs } from "@/features/library/thumb/thumbs";
import { useMusic } from "./data/store";

const COVER = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 8 8"><path fill="#14213d" d="M0 0h8v8H0z"/><circle cx="4" cy="4" r="2.6" fill="#fca311"/><path fill="#e5e5e5" d="M0 5h8v1H0z"/></svg>',
)}`;

function song(n: number, title: string, album?: string) {
  const id = `f${String(n).padStart(21, "0")}`;
  const art = { of: `cover${n}`, r: 1, kind: "image", size: 1 } as const;
  if (album !== undefined) fileThumbs.note({ id }, art.of, art.r, { t: "image", uri: COVER });
  const facts = { source: "upload", favourite: n === 1, addedAt: n, plays: 0, durationMs: 187_000, size: 1, media: "audio/mpeg" } as const;
  return { id, file: id, title, artist: "Ana Low", ...(album === undefined ? {} : { album, art }), ...facts };
}

export function useMusicCoversSeed(seed: string | undefined): void {
  useEffect(() => {
    if (!__DEV__ || !MOCK || seed !== "music-covers") return;
    const songs = [song(1, "Harbour lights", "Dusk"), song(2, "Low tide", "Dusk"), song(3, "No picture")];
    useMusic.setState({ status: "ready", why: undefined, jobs: {}, tracks: Object.fromEntries(songs.map((each) => [each.id, each])) });
  }, [seed]);
}
