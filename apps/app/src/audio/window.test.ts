import { describe, expect, it } from "vitest";

import { fakeSource, fakeStore, MIB, settle, song } from "./test-kit";
import { PHONE_LIMITS, PlayWindow, selectWindow, WEB_LIMITS, WINDOW_MAX_MS } from "./window";

describe("selecting the window", () => {
  it("holds the current song and the next ones to 12 songs", () => {
    const all = Array.from({ length: 30 }, (_, i) => song(i + 1));
    const held = selectWindow(all[0], all.slice(1), PHONE_LIMITS);
    expect(held).toHaveLength(12);
    expect(held[0]?.id).toBe("t1");
  });

  it("stops at 60 minutes of play", () => {
    const all = Array.from({ length: 30 }, (_, i) => song(i + 1, { durationMs: 20 * 60_000 }));
    const held = selectWindow(all[0], all.slice(1), PHONE_LIMITS);
    expect(held.reduce((sum, track) => sum + track.durationMs, 0)).toBeGreaterThanOrEqual(WINDOW_MAX_MS);
    expect(held).toHaveLength(3);
  });

  it("stays within 150 MiB on a phone and 64 MiB on the web, but always holds the current song", () => {
    const big = Array.from({ length: 10 }, (_, i) => song(i + 1, { sizeBytes: 10 * MIB }));
    expect(selectWindow(big[0], big.slice(1), PHONE_LIMITS)).toHaveLength(10);
    expect(selectWindow(big[0], big.slice(1), WEB_LIMITS)).toHaveLength(6);
    const huge = song(1, { sizeBytes: 200 * MIB });
    expect(selectWindow(huge, [song(2)], PHONE_LIMITS)).toEqual([huge]);
  });

  it("follows repeat: a song that comes round again is held once", () => {
    const a = song(1);
    expect(selectWindow(a, [song(2), a, song(2)], PHONE_LIMITS).map((track) => track.id)).toEqual(["t1", "t2"]);
  });
});

describe("the play-ahead window", () => {
  const setup = (count = 5, limits = PHONE_LIMITS) => {
    const songs = Array.from({ length: count }, (_, i) => song(i + 1));
    const source = fakeSource(songs);
    const store = fakeStore();
    const window = new PlayWindow(source, store, limits);
    return { songs, source, store, window };
  };

  it("fetches one song at a time, the current one first, then the next ones in order", async () => {
    const { songs, source, window } = setup();
    window.update(songs[0], songs.slice(1));
    await settle();
    await settle();
    expect(source.asked).toEqual(["t1", "t2", "t3", "t4", "t5"]);
    expect(source.peak).toBe(1);
  });

  it("deletes a copy as it leaves the window and fetches again for a previous song", async () => {
    const { songs, source, store, window } = setup(15);
    window.update(songs[0], songs.slice(1));
    for (let i = 0; i < 30; i += 1) {
      await settle();
    }
    expect(store.files.size).toBe(12);
    window.update(songs[3], songs.slice(4));
    expect([...store.files.values()]).not.toContain("t1");
    expect([...store.files.values()]).not.toContain("t3");
    expect([...store.files.values()]).toContain("t4");
    for (let i = 0; i < 30; i += 1) {
      await settle();
    }
    source.asked.length = 0;
    window.update(songs[0], songs.slice(1));
    for (let i = 0; i < 30; i += 1) {
      await settle();
    }
    expect(source.asked[0]).toBe("t1");
  });

  it("refuses bytes that do not match the record's size and digest", async () => {
    const good = song(1);
    const bad = { ...good, sha256: "0".repeat(64) };
    const source = fakeSource([good]);
    const store = fakeStore();
    const window = new PlayWindow(source, store, PHONE_LIMITS);
    window.update(bad, []);
    await expect(window.ready(bad)).rejects.toThrow("check_failed");
    expect(store.files.size).toBe(0);
    const short = { ...good, sizeBytes: good.sizeBytes + 1 };
    window.update(short, []);
    await expect(window.ready(short)).rejects.toThrow("check_failed");
  });

  it("says it is filling until everything wanted is held, which is what keeps the connection", async () => {
    const { songs, window } = setup(3);
    expect(window.filling()).toBe(false);
    window.update(songs[0], songs.slice(1));
    expect(window.filling()).toBe(true);
    for (let i = 0; i < 10; i += 1) {
      await settle();
    }
    expect(window.filling()).toBe(false);
  });

  it("deletes a copy that arrives after its song left the window", async () => {
    const { songs, source, store, window } = setup(3);
    let release = () => {};
    source.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    window.update(songs[0], []);
    const waiting = window.ready(songs[0] as (typeof songs)[number]);
    window.update(songs[1], []);
    release();
    await expect(waiting).rejects.toThrow("left_window");
    for (let i = 0; i < 10; i += 1) {
      await settle();
    }
    expect([...store.files.values()].sort()).toEqual(["t2"]);
  });

  it("drops everything when the queue is cleared, and sweeps what an earlier launch left", async () => {
    const { songs, store, window } = setup(3);
    window.update(songs[0], songs.slice(1));
    for (let i = 0; i < 10; i += 1) {
      await settle();
    }
    expect(store.files.size).toBe(3);
    window.drop();
    expect(store.files.size).toBe(0);
    store.put(songs[0] as (typeof songs)[number], new Uint8Array());
    window.sweep();
    expect(store.files.size).toBe(0);
  });
});
