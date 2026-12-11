/**
 * Dev only (the sample-data build): `?seed=music-limit-<limit>` on the Music library fills the store with one failed take that a limit refused, so the real
 * path (MakingRow, takeRefusal, refusalWords) says each limit's words; `?seed=music-no_keys` is a library that could not open for lack of keys. On Settings'
 * Apps, `?seed=music-remote` has the Add row say what a browser's companion says. It never runs in a shipped build (`__DEV__` and the sample data are both off there).
 */
import { type MusicLimit, musicLimits } from "@sylo/protocol/client/music";
import { useEffect } from "react";
import { MOCK } from "@/api/config";
import { useMusic } from "./data/store";

const LIMIT = "music-limit-";

/** The limit a seed names, or undefined for any other seed and for every seed when the build is not the sample-data build. */
export function seededLimit(seed: string | undefined): MusicLimit | undefined {
  if (!__DEV__ || !MOCK || seed === undefined || !seed.startsWith(LIMIT)) return undefined;
  return musicLimits.find((limit) => limit === seed.slice(LIMIT.length));
}

/** Whether Settings' Apps should show the Add row as a browser's companion would see it. */
export const seededRemote = (seed: string | undefined): boolean => __DEV__ && MOCK && seed === "music-remote";

export function useMusicDevSeed(seed: string | undefined): void {
  useEffect(() => {
    if (!__DEV__ || !MOCK) return;
    const limit = seededLimit(seed);
    if (limit !== undefined) {
      const failed = { take: 1, state: "failed", code: "limit_reached", limit } as const;
      useMusic.setState({
        status: "ready",
        why: undefined,
        jobs: { seed: { id: "seed", state: "failed", startedAt: Date.now(), lengthMs: 0, takes: [failed] } },
      });
    } else if (seed === "music-no_keys") {
      useMusic.setState({ status: "failed", why: "no_keys", jobs: {} });
    }
  }, [seed]);
}
