import { describe, expect, it } from "vitest";

import { PlayQueue, RESTART_AFTER_MS } from "./queue";
import { song } from "./test-kit";

const tracks = [1, 2, 3, 4, 5].map((n) => song(n));
const ids = (list: readonly { id: string }[]): string[] => list.map((track) => track.id);
const seeded = (): (() => number) => {
  let seed = 7;
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
};

describe("the play queue", () => {
  it("plays now from a chosen song and lists them in order", () => {
    const queue = new PlayQueue();
    queue.playNow(tracks, 2);
    expect(queue.current()?.id).toBe("t3");
    expect(ids(queue.following(10))).toEqual(["t4", "t5"]);
  });

  it("puts play-next songs right after the current one, and added songs at the end", () => {
    const queue = new PlayQueue();
    queue.playNow(tracks.slice(0, 3));
    queue.addToQueue([song(9)]);
    queue.playNext([song(8)]);
    expect(ids(queue.list())).toEqual(["t1", "t8", "t2", "t3", "t9"]);
  });

  it("shuffles every other song, puts the current one first, and puts the list back when shuffle goes off", () => {
    const queue = new PlayQueue(seeded());
    queue.playNow(tracks, 1);
    queue.setShuffle(true);
    expect(queue.current()?.id).toBe("t2");
    expect(ids(queue.following(10)).sort()).toEqual(["t1", "t3", "t4", "t5"]);
    expect(ids(queue.following(10))).not.toEqual(["t3", "t4", "t5", "t1"]);
    queue.setShuffle(false);
    expect(queue.current()?.id).toBe("t2");
    expect(ids(queue.following(10))).toEqual(["t3", "t4", "t5"]);
  });

  it("shuffles every song exactly once (a permutation) whatever the random numbers", () => {
    for (const random of [() => 0, () => 0.999999, seeded()]) {
      const queue = new PlayQueue(random);
      queue.playNow(tracks);
      queue.setShuffle(true);
      expect(ids(queue.list()).sort()).toEqual(["t1", "t2", "t3", "t4", "t5"]);
    }
  });

  it("repeat off ends after the last song and leaves the position there", () => {
    const queue = new PlayQueue();
    queue.playNow(tracks.slice(0, 2));
    expect(queue.advance(true)?.id).toBe("t2");
    expect(queue.advance(true)).toBeUndefined();
    expect(queue.current()?.id).toBe("t2");
  });

  it("repeat all wraps, reshuffling when shuffled", () => {
    const queue = new PlayQueue(seeded());
    queue.playNow(tracks.slice(0, 3));
    queue.setRepeat("all");
    queue.advance(true);
    queue.advance(true);
    expect(queue.advance(true)?.id).toBe("t1");
    queue.setShuffle(true);
    queue.advance(false);
    queue.advance(false);
    const wrapped = queue.advance(false);
    expect(["t1", "t2", "t3"]).toContain(wrapped?.id);
    expect(ids(queue.list()).sort()).toEqual(["t1", "t2", "t3"]);
  });

  it("repeat one replays when a song ends, but a person's next moves on", () => {
    const queue = new PlayQueue();
    queue.playNow(tracks.slice(0, 3));
    queue.setRepeat("one");
    expect(queue.advance(true)?.id).toBe("t1");
    expect(queue.advance(false)?.id).toBe("t2");
  });

  it("previous restarts after 3 s and goes back before", () => {
    const queue = new PlayQueue();
    queue.playNow(tracks, 2);
    expect(queue.previous(RESTART_AFTER_MS + 1)).toMatchObject({ restart: true });
    expect(queue.current()?.id).toBe("t3");
    expect(queue.previous(RESTART_AFTER_MS).restart).toBe(false);
    expect(queue.current()?.id).toBe("t2");
    queue.previous(0);
    expect(queue.previous(0)).toMatchObject({ restart: true });
    expect(queue.current()?.id).toBe("t1");
  });

  it("previous at the first song wraps to the last with repeat all", () => {
    const queue = new PlayQueue();
    queue.playNow(tracks.slice(0, 3));
    queue.setRepeat("all");
    expect(queue.previous(0).track?.id).toBe("t3");
  });

  it("holds a song twice when it was queued twice", () => {
    const queue = new PlayQueue();
    queue.playNow([tracks[0] as (typeof tracks)[number]]);
    queue.addToQueue([tracks[0] as (typeof tracks)[number]]);
    expect(queue.size).toBe(2);
    expect(queue.advance(true)?.id).toBe("t1");
  });

  it("follows in play order, wrapping once for repeat all and not at all otherwise", () => {
    const queue = new PlayQueue();
    queue.playNow(tracks.slice(0, 3), 1);
    expect(ids(queue.following(5))).toEqual(["t3"]);
    queue.setRepeat("all");
    expect(ids(queue.following(5))).toEqual(["t3", "t1", "t2"]);
  });

  it("takes songs out wherever they are: the one that plays stays, or the next follows it, or nothing does", () => {
    const queue = new PlayQueue();
    const without = (...gone: string[]) => queue.remove((track) => gone.includes(track.id));
    queue.playNow(tracks, 2);
    expect(without("t1", "t4")).toBe("kept");
    expect(ids(queue.list())).toEqual(["t2", "t3", "t5"]);
    expect(queue.current()?.id).toBe("t3");
    expect(without("t3")).toBe("next");
    expect(queue.current()?.id).toBe("t5");
    expect(without("t5")).toBe("end");
    expect(queue.current()?.id).toBe("t2");
    expect(without("t2")).toBe("end");
    expect(queue.current()).toBeUndefined();
    expect(queue.size).toBe(0);
    queue.playNext([song(7)]);
    expect(queue.current()?.id).toBe("t7");
  });

  it("takes a song out of a shuffled queue without playing one twice or none, and out of one that repeats by going round", () => {
    const queue = new PlayQueue(seeded());
    queue.setShuffle(true);
    queue.playNow([...tracks, song(3)], 0);
    queue.remove((track) => track.id === "t3");
    expect(ids(queue.list()).sort()).toEqual(["t1", "t2", "t4", "t5"]);
    queue.setShuffle(false);
    expect(ids(queue.list())).toEqual(["t1", "t2", "t4", "t5"]);
    queue.playNow(tracks, 4);
    queue.setRepeat("all");
    expect(queue.remove((track) => track.id === "t5")).toBe("next");
    expect(queue.current()?.id).toBe("t1");
  });
});
