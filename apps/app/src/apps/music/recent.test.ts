import type { MusicTrack } from "@sylo/protocol/client/music";
import { describe, expect, it } from "vitest";

import { RECENT_MAX, recent } from "./recent";

const songs = (count: number): MusicTrack[] =>
  Array.from({ length: count }, (_, at) => ({
    id: `f${String(at).padStart(21, "0")}`,
    file: `f${String(at).padStart(21, "0")}`,
    title: `Song ${at}`,
    source: "upload" as const,
    favourite: false,
    addedAt: at,
    plays: 0,
    size: 1000,
    media: "audio/mpeg",
  }));

describe("Recently added", () => {
  it("is every song of a library of 19, so the tile and the list both say 19", () => {
    expect(recent(songs(19))).toHaveLength(19);
  });

  it("is the newest 50 of 60, newest first", () => {
    const found = recent(songs(60));
    expect(found).toHaveLength(RECENT_MAX);
    expect(RECENT_MAX).toBe(50);
    expect(found[0]?.addedAt).toBe(59);
    expect(found.at(-1)?.addedAt).toBe(10);
  });
});
