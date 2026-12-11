import { describe, expect, test } from "vitest";
import { StateLedger, statesAfter, withAddedWords } from "./state-ledger.ts";
import type { CheckpointStore, Committed } from "./store.ts";

function checkpoints(): CheckpointStore {
  const held = new Map<string, Uint8Array>();
  return {
    put: async (key, bytes) => {
      held.set(key, bytes);
    },
    get: async (key) => held.get(key),
    delete: async (key) => {
      held.delete(key);
    },
  };
}

const person = (seq: number): Committed =>
  ({ seq, from: "person", messageId: `m${seq}`, clientMessageId: `c${seq}`, text: `words ${seq}`, at: seq * 1000 }) as Committed;

describe("the state blocks a thread's turns were sent", () => {
  test("keeps the first block of a turn, the newest sixty, and only those of the epoch it is writing in", async () => {
    const ledger = new StateLedger(checkpoints());
    await ledger.keep(undefined, { turn: "a", after: 1, text: "first", epoch: "0" });
    await ledger.keep(undefined, { turn: "a", after: 1, text: "again", epoch: "0" });
    expect((await ledger.read(undefined)).map((entry) => entry.text)).toEqual(["first"]);
    // A write under another epoch leaves the older blocks behind: they are never replayed.
    await ledger.keep(undefined, { turn: "b", after: 2, text: "second", epoch: "1" });
    expect((await ledger.read(undefined)).map((entry) => entry.turn)).toEqual(["b"]);
    for (let at = 0; at < 80; at += 1) {
      await ledger.keep("side", { turn: `t${at}`, after: at, text: `block ${at}` });
    }
    const kept = await ledger.read("side");
    expect(kept).toHaveLength(60);
    expect(kept.at(-1)?.turn).toBe("t79");
    expect(await ledger.read("other")).toEqual([]);
  });

  test("read whole since a summary (lab), keeps every entry after its end and none at or before it, within the bytes a row holds with room to spare", async () => {
    const ledger = new StateLedger(checkpoints());
    for (let at = 1; at <= 100; at += 1) {
      await ledger.keep(undefined, { turn: `t${at}`, after: at, text: `block ${at}` }, 0);
    }
    expect(await ledger.read(undefined)).toHaveLength(100);
    // A summary up to message 40: the entries at or before it are never read again.
    await ledger.keep(undefined, { turn: "t101", after: 101, text: "block 101" }, 40);
    const after = await ledger.read(undefined);
    expect(after.map((entry) => entry.after)).toEqual(Array.from({ length: 61 }, (_, at) => at + 41));
    // Blocks too big for a row together: the oldest go, the newest is always kept.
    const big = new StateLedger(checkpoints());
    for (let at = 1; at <= 5; at += 1) {
      await big.keep(undefined, { turn: `t${at}`, after: at, text: `${at} ${"x".repeat(300_000)}` }, 0);
    }
    expect((await big.read(undefined)).map((entry) => entry.turn)).toEqual(["t3", "t4", "t5"]);
  });

  test("places a block after the message it followed, and nothing for a message that is out of view", () => {
    const placed = statesAfter(
      [
        { turn: "a", after: 2, text: "block a", extra: "recalled a" },
        { turn: "b", after: 9, text: "block b" },
      ],
      [person(1), person(2)],
    );
    expect([...placed.after.keys()]).toEqual([2]);
    expect(placed.after.get(2)).toMatchObject({ role: "user", content: "block a" });
    expect(placed.extra.get(2)).toBe("recalled a");
  });

  test("keeps an entry that holds added words and no block, and says a replay is outside only for an entry in view that carries the mark", async () => {
    const ledger = new StateLedger(checkpoints());
    await ledger.keep(undefined, { turn: "a", after: 1, extra: "recalled a", quote: { notes: [[3, 10]], outside: true } });
    const [entry] = await ledger.read(undefined);
    expect(entry).toMatchObject({ turn: "a", extra: "recalled a", quote: { notes: [[3, 10]], outside: true } });
    expect(statesAfter([entry as never], [person(1)])).toMatchObject({ outside: true });
    // An entry for a message out of view replays nothing, and so carries nothing.
    expect(statesAfter([entry as never], [person(2)])).toMatchObject({ outside: false });
    expect(statesAfter([{ turn: "b", after: 1, text: "block" }], [person(1)])).toMatchObject({ outside: false });
  });

  test("forgets a thread's record, in line with a write that is still going", async () => {
    const store = checkpoints();
    const ledger = new StateLedger(store);
    const writing = ledger.keep("side", { turn: "a", after: 1, text: "block" });
    const forgetting = ledger.forget("side");
    await Promise.all([writing, forgetting]);
    expect(await store.get("state/side")).toBeUndefined();
    expect(await ledger.read("side")).toEqual([]);
  });

  test("puts added words at the end of a message's text, whether it is words alone or words with pictures", () => {
    expect(withAddedWords({ role: "user", content: "hello", timestamp: 1 }, "Connected apps: Gmail.")).toMatchObject({
      content: "hello\n\nConnected apps: Gmail.",
    });
    const withPicture = withAddedWords(
      {
        role: "user",
        content: [
          { type: "image", data: "AAAA", mimeType: "image/png" },
          { type: "text", text: "look" },
        ],
        timestamp: 1,
      },
      "Connected apps: Gmail.",
    );
    expect(withPicture).toMatchObject({ content: [{ type: "image" }, { type: "text", text: "look\n\nConnected apps: Gmail." }] });
    expect(withAddedWords({ role: "assistant", content: [], timestamp: 1 } as never, "x")).toMatchObject({ role: "assistant" });
  });
});

describe("the state of the person's Hub apps a turn was told", () => {
  const entry = { turn: "a", after: 1, extra: "Lately: nothing.", hub: 'Hub apps: "Meeting notes" (meeting-notes, added).' };

  test("is put back after the rest of what was added while it is the state now", () => {
    const replay = statesAfter([entry], [person(1)], entry.hub);
    expect(replay.extra.get(1)).toBe(`Lately: nothing.\n\n${entry.hub}`);
  });

  test("is left out when the person's apps stand differently now, and when there is no state now, the rest still replayed", () => {
    expect(statesAfter([entry], [person(1)], 'Hub apps: "Meeting notes" (meeting-notes, removed).').extra.get(1)).toBe("Lately: nothing.");
    expect(statesAfter([entry], [person(1)], undefined).extra.get(1)).toBe("Lately: nothing.");
    expect(statesAfter([{ turn: "b", after: 1, hub: entry.hub }], [person(1)], undefined).extra.has(1)).toBe(false);
  });

  test("is kept with the turn and read back", async () => {
    const ledger = new StateLedger(checkpoints());
    await ledger.keep(undefined, { turn: "a", after: 1, hub: entry.hub });
    expect((await ledger.read(undefined)).map((each) => each.hub)).toEqual([entry.hub]);
  });
});

describe("the general memory kept with a turn", () => {
  const marker = (full: boolean, strips = false) => ({ full, ...(strips ? { strips: true as const } : {}), items: {} });
  const entries = [
    { turn: "a", after: 1, memory: { text: "FULL ONE", marker: marker(true) } },
    { turn: "b", after: 2, extra: "recalled", memory: { text: "as above, unchanged", marker: marker(false) } },
    { turn: "c", after: 3, memory: { text: "FULL TWO", marker: marker(true, true) } },
  ];
  const kept = [1, 2, 3].map((seq) => person(seq));

  test("is put first among what is added, as it was sent", () => {
    expect(statesAfter(entries.slice(0, 2), kept).extra.get(2)).toBe("as above, unchanged\n\nrecalled");
  });

  test("leaves every copy before a full copy that followed a forget out of the replay, and the stored entries alone", () => {
    const replay = statesAfter(entries, kept);
    expect(replay.extra.has(1)).toBe(false);
    expect(replay.extra.get(2)).toBe("recalled");
    expect(replay.extra.get(3)).toBe("FULL TWO");
    expect(entries.at(0)?.memory.text).toBe("FULL ONE");
  });

  test("strips every older copy for the turn that is about to send such a copy itself", () => {
    const replay = statesAfter(entries.slice(0, 2), kept, undefined, true);
    expect(replay.extra.has(1)).toBe(false);
    expect(replay.extra.get(2)).toBe("recalled");
  });

  test("is kept by a ledger entry that holds nothing else", async () => {
    const ledger = new StateLedger(checkpoints());
    await ledger.keep(undefined, { turn: "x", after: 1, memory: { text: "FULL", marker: marker(true) } });
    expect((await ledger.read(undefined))[0]?.memory?.text).toBe("FULL");
  });
});
