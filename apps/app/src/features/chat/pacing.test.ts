import { describe, expect, test } from "vitest";

import type { ThreadItem } from "@/core/chat/thread";

import { BEAT_MS, leftScreen, MAX_BEATS, newPacer, pace } from "./pacing";

const T0 = 1_800_000_000_000;

const beat = (key: string, text = key, thread?: string): ThreadItem => ({
  kind: "sylo",
  key,
  text,
  isStreaming: false,
  ...(thread === undefined ? null : { thread }),
});
const writing = (key: string): ThreadItem => ({ kind: "sylo", key, text: "Wor", isStreaming: true });
const ofRun = (runId: string, item: ThreadItem): ThreadItem => ({ ...item, runId }) as ThreadItem;
const ofTurn = (turn: string, item: ThreadItem): ThreadItem => ({ ...item, turn }) as ThreadItem;
const person = (key: string, thread?: string): ThreadItem => ({
  kind: "person",
  key,
  text: "hi",
  status: "sent",
  ...(thread === undefined ? null : { thread }),
});
const keys = (items: readonly ThreadItem[]) => items.flatMap((it) => (it.kind === "gap" ? [] : [it.key]));

describe("pace", () => {
  test("shows what a sync brings at once, however many, and holds nothing", () => {
    const pacer = newPacer();
    const out = pace(pacer, [beat("a"), beat("b"), beat("c")], false, T0);
    expect(keys(out.items)).toEqual(["a", "b", "c"]);
    expect(out.heldThreads.size).toBe(0);
    expect(out.recheckAt).toBeUndefined();
    expect(out.released).toEqual([]);
  });

  test("shows the first live message at once and the ones right behind it a beat apart, the dots standing meanwhile", () => {
    const pacer = newPacer();
    pace(pacer, [], true, T0);
    const all = [beat("a"), beat("b"), beat("c")];
    const first = pace(pacer, all, true, T0 + 10);
    expect(keys(first.items)).toEqual(["a"]);
    expect(first.heldThreads.has(null)).toBe(true);
    expect(first.recheckAt).toBe(T0 + 10 + BEAT_MS);

    expect(keys(pace(pacer, all, true, T0 + 10 + BEAT_MS - 1).items)).toEqual(["a"]);
    const second = pace(pacer, all, true, T0 + 10 + BEAT_MS);
    expect(keys(second.items)).toEqual(["a", "b"]);
    expect(keys(second.released)).toEqual(["b"]);
    expect(second.heldThreads.has(null)).toBe(true);
    expect(second.recheckAt).toBe(T0 + 10 + 2 * BEAT_MS);

    const third = pace(pacer, all, true, T0 + 10 + 2 * BEAT_MS);
    expect(keys(third.items)).toEqual(["a", "b", "c"]);
    expect(keys(third.released)).toEqual(["c"]);
    expect(third.heldThreads.size).toBe(0);
    expect(third.recheckAt).toBeUndefined();
  });

  test("shows a message that comes a beat or more after the last at once", () => {
    const pacer = newPacer();
    pace(pacer, [], true, T0);
    pace(pacer, [beat("a")], true, T0 + 5);
    const out = pace(pacer, [beat("a"), beat("b")], true, T0 + 5 + BEAT_MS);
    expect(keys(out.items)).toEqual(["a", "b"]);
    expect(out.heldThreads.size).toBe(0);
  });

  test("holds a message that comes within a beat of the last, and one still being held holds the ones behind it in order", () => {
    const pacer = newPacer();
    pace(pacer, [], true, T0);
    pace(pacer, [beat("a")], true, T0);
    const out = pace(pacer, [beat("a"), beat("b")], true, T0 + 100);
    expect(keys(out.items)).toEqual(["a"]);
    const later = pace(pacer, [beat("a"), beat("b"), beat("c")], true, T0 + 200);
    expect(keys(later.items)).toEqual(["a"]);
    expect(later.recheckAt).toBe(T0 + BEAT_MS);
  });

  test("never makes the person's own message wait, and shows what was held before it", () => {
    const pacer = newPacer();
    pace(pacer, [], true, T0);
    pace(pacer, [beat("a"), beat("b"), beat("c")], true, T0);
    const out = pace(pacer, [beat("a"), beat("b"), beat("c"), person("p")], true, T0 + 100);
    expect(keys(out.items)).toEqual(["a", "b", "c", "p"]);
    expect(out.heldThreads.size).toBe(0);
    expect(keys(out.released)).toEqual(["b", "c"]);
    // and the next of your Sylo's after it starts afresh
    const reply = pace(pacer, [beat("a"), beat("b"), beat("c"), person("p"), beat("r")], true, T0 + 150);
    expect(keys(reply.items)).toEqual(["a", "b", "c", "p", "r"]);
  });

  test("leaves a streaming reply alone, and a whole message after it shows at once", () => {
    const pacer = newPacer();
    pace(pacer, [], true, T0);
    const out = pace(pacer, [writing("s")], true, T0);
    expect(keys(out.items)).toEqual(["s"]);
    expect(out.heldThreads.size).toBe(0);
    expect(keys(pace(pacer, [beat("s"), beat("t")], true, T0 + 50).items)).toEqual(["s", "t"]);
  });

  test("never hides a reply that streams, even with a whole message held right before it", () => {
    const pacer = newPacer();
    pace(pacer, [], true, T0);
    pace(pacer, [beat("a"), beat("b")], true, T0);
    // "b" is held; "s" begins to stream behind it and shows as it is written, then "b" slots in above it when its beat is up
    const out = pace(pacer, [beat("a"), beat("b"), writing("s")], true, T0 + 10);
    expect(keys(out.items)).toEqual(["a", "s"]);
    const grown = pace(pacer, [beat("a"), beat("b"), { kind: "sylo", key: "s", text: "Words so far", isStreaming: true }], true, T0 + 20);
    expect(keys(grown.items)).toEqual(["a", "s"]);
    const later = pace(pacer, [beat("a"), beat("b"), writing("s")], true, T0 + BEAT_MS);
    expect(keys(later.items)).toEqual(["a", "b", "s"]);
    expect(keys(later.released)).toEqual(["b"]);
  });

  test("never hides again what was shown: a reply that streamed stays when it lands whole behind a held message", () => {
    const pacer = newPacer();
    pace(pacer, [], true, T0);
    pace(pacer, [beat("a"), beat("b"), writing("s")], true, T0);
    expect(keys(pace(pacer, [beat("a"), beat("b"), writing("s")], true, T0 + 1).items)).toEqual(["a", "s"]);
    // "s" commits whole while "b" is still held before it: it was on screen, so it stays
    const landed = pace(pacer, [beat("a"), beat("b"), beat("s")], true, T0 + 2);
    expect(keys(landed.items)).toEqual(["a", "s"]);
    expect(keys(pace(pacer, [beat("a"), beat("b"), beat("s")], true, T0 + BEAT_MS).items)).toEqual(["a", "b", "s"]);
  });

  test("a stream is no beat: a whole message right after a reply that streamed shows at once", () => {
    const pacer = newPacer();
    pace(pacer, [], true, T0);
    pace(pacer, [writing("s")], true, T0);
    expect(keys(pace(pacer, [beat("s"), beat("t")], true, T0 + 10).items)).toEqual(["s", "t"]);
  });

  test("a burst in one thread never holds another thread's messages", () => {
    const pacer = newPacer();
    pace(pacer, [], true, T0);
    const burst = [beat("a"), beat("b"), beat("c")];
    expect(keys(pace(pacer, burst, true, T0 + 1).items)).toEqual(["a"]);
    // a side thread's first message, and its streaming reply, show at once while the main burst is still held
    const side = [...burst, beat("x", "x", "side"), { ...writing("y"), thread: "side" } as ThreadItem];
    const out = pace(pacer, side, true, T0 + 2);
    expect(keys(out.items)).toEqual(["a", "x", "y"]);
    expect([...out.heldThreads]).toEqual([null]);
    // and the side thread's own second message waits its own beat, while the main burst carries on regardless
    const more = pace(pacer, [...side, beat("z", "z", "side")], true, T0 + 3);
    expect(keys(more.items)).toEqual(["a", "x", "y"]);
    expect([...more.heldThreads].sort()).toEqual([null, "side"].sort());
  });

  test("keeps the order of the whole messages of a thread behind a held one, but not a streaming one", () => {
    const pacer = newPacer();
    pace(pacer, [], true, T0);
    const items = [beat("a"), beat("b"), writing("s"), beat("c")];
    expect(keys(pace(pacer, items, true, T0).items)).toEqual(["a", "s"]);
  });

  test("a person writing in one thread frees only that thread's held messages", () => {
    const pacer = newPacer();
    pace(pacer, [], true, T0);
    const held = [beat("a"), beat("b"), beat("m", "m", "side"), beat("n", "n", "side")];
    expect(keys(pace(pacer, held, true, T0).items)).toEqual(["a", "m"]);
    const out = pace(pacer, [...held, person("p", "side")], true, T0 + 10);
    expect(keys(out.items)).toEqual(["a", "m", "n", "p"]);
    expect([...out.heldThreads]).toEqual([null]);
  });

  test("no message waits more than three beats from its arrival, however long the burst", () => {
    const pacer = newPacer();
    pace(pacer, [], true, T0);
    const all = Array.from({ length: 8 }, (_, i) => beat(`m${i}`));
    pace(pacer, all, true, T0);
    expect(keys(pace(pacer, all, true, T0 + 3 * BEAT_MS - 1).items)).toEqual(["m0", "m1", "m2"]);
    const out = pace(pacer, all, true, T0 + MAX_BEATS * BEAT_MS);
    expect(keys(out.items)).toEqual(all.map((it) => keys([it])[0]));
    expect(out.heldThreads.size).toBe(0);
    // later arrivals in the same burst are bounded by their own arrival, and the order holds
    const pacer2 = newPacer();
    pace(pacer2, [], true, T0);
    const first = [beat("a"), beat("b"), beat("c"), beat("d"), beat("e")];
    pace(pacer2, first, true, T0);
    const second = [...first, beat("f"), beat("g")];
    const t = T0 + 2 * BEAT_MS;
    expect(keys(pace(pacer2, second, true, t).items)).toEqual(["a", "b", "c"]);
    expect(keys(pace(pacer2, second, true, t + MAX_BEATS * BEAT_MS).items)).toEqual(second.map((it) => keys([it])[0]));
  });

  test("tells which thread is holding, so the dots stand only in that one", () => {
    const pacer = newPacer();
    pace(pacer, [], true, T0);
    const out = pace(pacer, [beat("a", "a", "side"), beat("b", "b", "side")], true, T0);
    expect([...out.heldThreads]).toEqual(["side"]);
  });

  test("judges a message once, on the snapshot it first showed in: a sync's later is not made live", () => {
    const pacer = newPacer();
    pace(pacer, [beat("a")], false, T0);
    expect(keys(pace(pacer, [beat("a"), beat("b")], false, T0 + 1).items)).toEqual(["a", "b"]);
    expect(keys(pace(pacer, [beat("a"), beat("b"), beat("c")], true, T0 + 2).items)).toEqual(["a", "b", "c"]);
  });

  test("keeps the same array when nothing is held, so the snapshot stays the one it was", () => {
    const pacer = newPacer();
    const items = [beat("a")];
    expect(pace(pacer, items, false, T0).items).toBe(items);
  });

  describe("a reply that is still being written", () => {
    test("is not held: the paragraphs a stall let pile up land whole and together, and all show at once", () => {
      const pacer = newPacer();
      pace(pacer, [], true, T0);
      // the first words were seen streaming, then the edge stalled
      pace(pacer, [ofTurn("t1", writing("a"))], true, T0 + 10);
      const lump = [ofTurn("t1", beat("a")), ofTurn("t1", beat("b")), ofTurn("t1", beat("c")), ofTurn("t1", beat("d"))];
      const out = pace(pacer, lump, true, T0 + 3000);
      expect(keys(out.items)).toEqual(["a", "b", "c", "d"]);
      expect(out.heldThreads.size).toBe(0);
      expect(out.recheckAt).toBeUndefined();
      expect(out.released).toEqual([]);
    });

    test("is not held when the turn is seen writing in the same snapshot", () => {
      const pacer = newPacer();
      pace(pacer, [], true, T0);
      const out = pace(pacer, [ofTurn("t1", beat("a")), ofTurn("t1", beat("b")), ofTurn("t1", writing("c"))], true, T0 + 5);
      expect(keys(out.items)).toEqual(["a", "b", "c"]);
      expect(out.heldThreads.size).toBe(0);
    });

    test("does not start a beat of its own, so a delivery right after it still shows at once", () => {
      const pacer = newPacer();
      pace(pacer, [], true, T0);
      pace(pacer, [ofTurn("t1", writing("a"))], true, T0 + 10);
      pace(pacer, [ofTurn("t1", beat("a")), ofTurn("t1", beat("b"))], true, T0 + 20);
      const out = pace(pacer, [ofTurn("t1", beat("a")), ofTurn("t1", beat("b")), beat("x")], true, T0 + 30);
      expect(keys(out.items)).toEqual(["a", "b", "x"]);
    });

    test("is a matter of the turn: whole messages of another turn, or of none, keep their beat", () => {
      const pacer = newPacer();
      pace(pacer, [], true, T0);
      pace(pacer, [ofTurn("t1", writing("a"))], true, T0 + 10);
      const items = [ofTurn("t1", beat("a")), ofTurn("t2", beat("b")), ofTurn("t2", beat("c")), beat("d")];
      const out = pace(pacer, items, true, T0 + 20);
      expect(keys(out.items)).toEqual(["a", "b"]);
      expect(out.heldThreads.has(null)).toBe(true);
    });

    test("a background task's answer landing whole, paragraph after paragraph, shows at once: no beat for a run's messages", () => {
      const pacer = newPacer();
      pace(pacer, [], true, T0);
      const items = ["a", "b", "c", "d", "e"].map((k) => ofRun("run1", beat(k)));
      const out = pace(pacer, items, true, T0 + 10);
      expect(keys(out.items)).toEqual(["a", "b", "c", "d", "e"]);
      expect(out.heldThreads.size).toBe(0);
      expect(out.recheckAt).toBeUndefined();
    });

    test("a run's answer starts no beat for the delivery after it, and does not exempt a plain delivery beside it", () => {
      const pacer = newPacer();
      pace(pacer, [], true, T0);
      const run = ["a", "b"].map((k) => ofRun("run1", beat(k)));
      const out = pace(pacer, [...run, beat("x"), beat("y")], true, T0 + 10);
      expect(keys(out.items)).toEqual(["a", "b", "x"]);
      expect(out.heldThreads.has(null)).toBe(true);
    });

    test("a run that was seen writing is remembered by its run, apart from a turn of the same name", () => {
      const pacer = newPacer();
      pace(pacer, [], true, T0);
      pace(pacer, [ofRun("r1", writing("a"))], true, T0 + 10);
      expect(pacer.streamed.has("\u0000r1")).toBe(true);
    });

    test("is a matter of the thread: the same turn name in another thread is another reply", () => {
      const pacer = newPacer();
      pace(pacer, [], true, T0);
      pace(pacer, [ofTurn("t1", writing("a"))], true, T0 + 10);
      const items = [ofTurn("t1", beat("a")), ofTurn("t1", beat("s1", "s1", "side")), ofTurn("t1", beat("s2", "s2", "side"))];
      const out = pace(pacer, items, true, T0 + 20);
      expect(keys(out.items)).toEqual(["a", "s1"]);
      expect([...out.heldThreads]).toEqual(["side"]);
    });

    test("a message of a turn that was never seen writing is a delivery, as before (the guided start's opening)", () => {
      const pacer = newPacer();
      pace(pacer, [], true, T0);
      const items = [ofTurn("open", beat("a")), ofTurn("open", beat("b")), ofTurn("open", beat("c"))];
      expect(keys(pace(pacer, items, true, T0 + 10).items)).toEqual(["a"]);
    });

    test("forgets the oldest turns past its cap, never growing without end", () => {
      const pacer = newPacer();
      pace(pacer, [], true, T0);
      for (let i = 0; i < 500; i++) pace(pacer, [ofTurn(`t${i}`, writing(`w${i}`))], true, T0 + i);
      expect(pacer.streamed.size).toBeLessThanOrEqual(200);
      expect(pacer.streamed.has("\u0000t499")).toBe(true);
    });
  });
});

describe("pace: a message that came by catching up is history, however the draws fall", () => {
  const thirty = (from = 0) => Array.from({ length: 30 }, (_, i) => beat(`m${from + i}`));

  test("shows at once 27 messages first seen in the draw where the sync just ended (a reconnect's replay and its end land in one frame)", () => {
    const pacer = newPacer();
    pace(pacer, thirty(0).slice(0, 3), true, T0); // caught up, drawn
    pace(pacer, thirty(0).slice(0, 3), false, T0 + 100); // the connection dropped
    const out = pace(pacer, thirty(0), true, T0 + 3000); // replay and synced in one frame
    expect(out.items.length).toBe(30);
    expect(out.heldThreads.size).toBe(0);
    expect(out.recheckAt).toBeUndefined();
  });

  test("shows at once what the first draw of a chat that is already caught up brings", () => {
    const pacer = newPacer();
    const out = pace(pacer, thirty(), true, T0);
    expect(out.items.length).toBe(30);
    expect(out.recheckAt).toBeUndefined();
  });

  test("shows at once the messages that arrived while the app was out of sight, first drawn when it is back", () => {
    const pacer = newPacer();
    pace(pacer, [], true, T0);
    leftScreen(pacer);
    const out = pace(pacer, thirty(), true, T0 + 60_000);
    expect(out.items.length).toBe(30);
    expect(out.recheckAt).toBeUndefined();
    // and it is live again straight after
    const next = pace(pacer, [...thirty(), beat("x"), beat("y")], true, T0 + 60_010);
    expect(keys(next.items).slice(-2)).toEqual(["m29", "x"]);
    expect(next.heldThreads.size).toBe(1);
  });

  test("shows at once what is drawn while the app is not in front", () => {
    const pacer = newPacer();
    pace(pacer, [], true, T0);
    const out = pace(pacer, thirty(), true, T0 + 10, false);
    expect(out.items.length).toBe(30);
    // the first draw in front brings no live arrival either
    const back = pace(pacer, [...thirty(), beat("x"), beat("y")], true, T0 + 20);
    expect(keys(back.items).length).toBe(32);
  });

  test("still paces a live burst while connected and in front", () => {
    const pacer = newPacer();
    pace(pacer, [], true, T0);
    pace(pacer, [], true, T0 + 50);
    const out = pace(pacer, thirty(), true, T0 + 100);
    expect(keys(out.items)).toEqual(["m0"]);
    expect(out.recheckAt).toBe(T0 + 100 + BEAT_MS);
  });
});
