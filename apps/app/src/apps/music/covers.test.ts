import type { MusicTrack } from "@sylo/protocol/client/music";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/features/library/thumb/thumbs", () => ({ fileThumbs: { peek: () => undefined, want: () => () => undefined, subscribe: () => () => undefined } }));

import { createStoredThumbs } from "@/features/library/thumb/stored-thumbs";
import { createCovers } from "./covers";

const F = (c: string) => `f${c.repeat(21)}`;
const art = (of: string) => ({ of, r: 1, kind: "image", size: 3 }) as const;

/** The real store of thumbnails over a fake connection: what was asked of it, and a library the test changes. */
function rig() {
  const asked: string[][] = [];
  const songs = new Map<string, Pick<MusicTrack, "id" | "art">>();
  const timers: (() => void)[] = [];
  let changed = () => {};
  const thumbs = createStoredThumbs({
    get: async (items) => {
      asked.push(items.map((item) => `${item.kind}:${item.id}`));
      return items.map(() => ({ of: "x", r: 1, mime: "image/webp" as const, data: "AAAA" }));
    },
    now: () => 0,
    after: (run) => timers.push(run),
    clear: () => {},
  });
  const covers = createCovers({
    thumbs,
    song: (id) => songs.get(id),
    onSongs: (listener) => {
      changed = listener;
      return () => {};
    },
  });
  const drain = async () => {
    while (timers.length > 0) {
      timers.shift()?.();
      await new Promise((done) => setTimeout(done, 0));
    }
  };
  return { asked, songs, covers, drain, put: (id: string, of?: string) => (songs.set(id, of === undefined ? { id } : { id, art: art(of) }), changed()) };
}

describe("the player's covers", () => {
  it("reads the covers of the songs ahead in one batch, by their files, and none for a song that has none", async () => {
    const r = rig();
    r.put(F("a"), "one");
    r.put(F("b"));
    r.put(F("c"), "three");
    let told = 0;
    r.covers.subscribe(() => (told += 1));
    r.covers.want([F("a"), F("b"), F("c")]);
    await r.drain();
    expect(r.asked).toEqual([[`file:${F("a")}`, `file:${F("c")}`]]);
    expect(told).toBeGreaterThan(0);
    expect(r.covers.of(F("a"))).toBe("data:image/webp;base64,AAAA");
    expect(r.covers.of(F("b"))).toBeUndefined();
    r.covers.want([F("a"), F("c")]);
    await r.drain();
    expect(r.asked).toHaveLength(1);
  });

  it("asks for a cover the track names only after the song was queued", async () => {
    const r = rig();
    r.put(F("a"));
    r.covers.want([F("a")]);
    await r.drain();
    expect(r.asked).toEqual([]);
    r.put(F("a"), "one");
    await r.drain();
    expect(r.covers.of(F("a"))).toBeDefined();
  });
});
