// The Slack gateway's core invariant (spec 3.2): words that came over Slack (`via: "slack"`) are the person's at REDUCED authority. A turn that read or was given one is
// never the owner's turn (`Turns.ownersTurn`), with or without a device's message beside it, through a steer, through a restart, and no follow-up of it is the owner's either.
// Goes red if `via` is dropped (by a store, by a checkpoint that does not keep it, by a retry) or if Slack text is admitted as a plain `person` message.
import { describe, expect, test } from "vitest";
import type { RunState, StreamFn } from "./agent-run.ts";
import { Turns } from "./chats.ts";
import { decodeCheckpoint, encodeCheckpoint, type TurnCheckpoint } from "./checkpoint.ts";
import { originOf, ownWords, type PersonRecord, theirWords, viaOf } from "./person-record.ts";
import { type Heard, statesTheirOwn, wordsOfTheirOwn } from "./store.ts";
import { type MemoryStore, memoryStore, scriptedModel } from "./testing.ts";
import { FRONT_TURN_KEY, STANDING_SEQ, type TurnsHost } from "./turns.ts";

const SLICE = { endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 };
const NO_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };

const typed = (text: string, id: string): PersonRecord => ({ from: "person", text, clientMessageId: id });
const slack = (text: string, id: string): PersonRecord => ({ from: "person", text, clientMessageId: id, via: "slack" });

interface Host {
  readonly store: MemoryStore;
  readonly turns: Turns<Record<string, never>>;
  readonly turnIds: string[];
  readonly ended: number[];
  send(message: PersonRecord): Promise<void>;
  start(): Promise<void>;
  /** Drives until `count` turns have ended. */
  run(count: number): Promise<void>;
}

function host(model: StreamFn, store: MemoryStore = memoryStore()): Host {
  const turnIds: string[] = [];
  const ended: number[] = [];
  let ids = 0;
  let now = 0;
  let scheduled: number | undefined;
  const turnsHost: TurnsHost<Record<string, never>> = {
    transcript: store.transcript,
    queue: store.queue,
    checkpoints: store.checkpoints,
    model: () => model,
    tool: (turnId) => {
      turnIds.push(turnId);
      return undefined;
    },
    send: () => undefined,
    serialize: (task) => task(),
    turning: () => undefined,
    now: () => now,
    newId: () => `m${++ids}`,
    driveAt: (at) => {
      scheduled = at;
    },
    routeAt: (at) => {
      scheduled = at;
    },
    ended: () => void ended.push(ended.length),
  };
  const turns = new Turns(turnsHost, { limits: { maxSteps: 12, maxCostUsd: 1, maxToolCallsPerStep: 5 } });
  const start = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    now = Math.max(now, scheduled ?? now);
    scheduled = undefined;
    void turns.drive(SLICE);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return {
    store,
    turns,
    turnIds,
    ended,
    send: async (message) => {
      turns.admit((await store.transcript.admit(message, 0)).message);
    },
    start,
    run: async (count) => {
      while (ended.length < count) {
        await start();
      }
    },
  };
}

/** Runs one turn on `messages` (admitted in order) holding the model, and says whether it was the owner's turn while it ran. */
async function ownedWhileRunning(messages: readonly PersonRecord[]): Promise<boolean> {
  const holding = Promise.withResolvers<void>();
  const model = scriptedModel([{ text: ["Hello."], hold: holding.promise }]);
  const sylo = host(model.streamFn);
  for (const message of messages) {
    await sylo.send(message);
  }
  await sylo.start();
  await expect.poll(() => model.calls.length).toBe(1);
  const owned = sylo.turns.ownersTurn(sylo.turnIds.at(-1) ?? "");
  holding.resolve();
  await sylo.run(1);
  return owned;
}

function savedTurn(marks: Partial<TurnCheckpoint>): TurnCheckpoint {
  const run: RunState = {
    messages: [{ role: "user", content: "hello", timestamp: 0 }],
    taken: [1],
    phase: "main",
    steps: 0,
    toolCalls: 0,
    usage: NO_USAGE,
    answered: false,
    stopped: false,
    failed: false,
    committed: 0,
    partial: [],
    ledger: {},
    manuals: [],
  };
  return { turnId: "turn-1", startedAt: 0, historyTo: 0, input: [1], stalls: 0, run, ...marks };
}

/** A store a restart left: `messages` kept (and taken off the queue), and `checkpoint` the front turn's. */
async function restarted(checkpoint: TurnCheckpoint, messages: readonly PersonRecord[]): Promise<MemoryStore> {
  const store = memoryStore();
  for (const message of messages) {
    await store.transcript.admit(message, 0);
  }
  await store.queue.consume(messages.map((_, at) => at + 1));
  await store.checkpoints.put(FRONT_TURN_KEY, encodeCheckpoint(checkpoint));
  return store;
}

/** What a restored turn says of itself while it runs: whether it is the owner's, and whether it follows the owner's turn. */
async function restoredAs(
  checkpoint: TurnCheckpoint,
  messages: readonly PersonRecord[],
): Promise<{ owns: boolean; follows: boolean; followed: readonly number[] }> {
  const holding = Promise.withResolvers<void>();
  const model = scriptedModel([{ text: ["Hello."], hold: holding.promise }]);
  const sylo = host(model.streamFn, await restarted(checkpoint, messages));
  await sylo.start();
  await expect.poll(() => model.calls.length).toBe(1);
  const turnId = checkpoint.turnId;
  const seen = { owns: sylo.turns.ownersTurn(turnId), follows: sylo.turns.followsOwnersTurn(turnId), followed: sylo.turns.followedOwn(turnId) };
  holding.resolve();
  await sylo.run(1);
  return seen;
}

describe("a turn that read words from Slack is never the owner's turn (spec 3.2)", () => {
  test("control: a plain message of the person's makes the owner's turn, so this file can go red", async () => {
    expect(await ownedWhileRunning([typed("Hello", "c1")])).toBe(true);
  });

  test("a message with via is never the owner's turn", async () => {
    expect(await ownedWhileRunning([slack("Hello from Slack", "s1")])).toBe(false);
  });

  test("nor with a device's message beside it, whichever came first", async () => {
    expect(await ownedWhileRunning([typed("Hello", "c1"), slack("Hello from Slack", "s1")])).toBe(false);
    expect(await ownedWhileRunning([slack("Hello from Slack", "s1"), typed("Hello", "c1")])).toBe(false);
  });

  test("a message from Slack that joins a running owner's turn by steering ends its being the owner's", async () => {
    const holding = Promise.withResolvers<void>();
    const model = scriptedModel([{ text: ["Hello."], hold: holding.promise }]);
    const sylo = host(model.streamFn);
    await sylo.send(typed("Hello", "c1"));
    await sylo.start();
    await expect.poll(() => model.calls.length).toBe(1);
    const turnId = sylo.turnIds.at(-1) ?? "";
    expect(sylo.turns.ownersTurn(turnId)).toBe(true);
    await sylo.send(slack("And this, from Slack", "s1"));
    await sylo.start();
    await sylo.start();
    expect(sylo.turns.ownersTurn(turnId)).toBe(false);
    holding.resolve();
    await sylo.run(1);
  });

  test("after a restart: the turn's saved checkpoint keeps it, and so does the sealed record when the checkpoint does not", async () => {
    // the mark survives the checkpoint's own encoding (a decode that drops an unknown member would lose it)
    const marked = savedTurn({ via: true });
    expect(decodeCheckpoint(encodeCheckpoint(marked))?.via).toBe(true);
    // control: nothing from Slack in it
    expect(await restoredAs(savedTurn({}), [typed("hello", "c1")])).toMatchObject({ owns: true });
    // the checkpoint says so, the message alone would not
    expect(await restoredAs(marked, [typed("hello", "c1")])).toMatchObject({ owns: false });
    // the checkpoint says nothing (written before, or lost), the record of what the turn took does
    expect(await restoredAs(savedTurn({}), [slack("hello", "s1")])).toMatchObject({ owns: false });
  });

  test("no follow-up of such a turn is the owner's: it neither follows the owner's turn nor is given its messages", async () => {
    const note = "(Check what you told them.)";
    const follow = (marks: Partial<TurnCheckpoint>): TurnCheckpoint => {
      const { run: _run, ...rest } = savedTurn({ input: [STANDING_SEQ + 1], handedOn: note, follows: "turn-0", claimedFrom: [1], claimed: true, ...marks });
      return rest;
    };
    // control: the follow-up of the owner's turn follows it and is given the messages it answered
    expect(await restoredAs(follow({}), [typed("hello", "c1")])).toEqual({ owns: false, follows: true, followed: [1] });
    // with the mark in the checkpoint, and with only the record to say so
    for (const checkpoint of [follow({ via: true }), follow({})]) {
      const messages = checkpoint.via === true ? [typed("hello", "c1")] : [slack("hello", "s1")];
      expect(await restoredAs(checkpoint, messages)).toEqual({ owns: false, follows: false, followed: [] });
    }
  });
});

describe("the turn's Slack mark, which lab's no gates is asked through", () => {
  test("is true for a turn that read Slack words, with or without a device message, and false for a plain turn", async () => {
    const seen = async (messages: readonly PersonRecord[]): Promise<boolean> => {
      const holding = Promise.withResolvers<void>();
      const model = scriptedModel([{ text: ["Hello."], hold: holding.promise }]);
      const sylo = host(model.streamFn);
      for (const message of messages) {
        await sylo.send(message);
      }
      await sylo.start();
      await expect.poll(() => model.calls.length).toBe(1);
      const over = sylo.turns.overSlack(sylo.turnIds.at(-1) ?? "");
      expect(sylo.turns.overSlack("another-turn")).toBe(false);
      holding.resolve();
      await sylo.run(1);
      return over;
    };
    expect(await seen([typed("Hello", "c1")])).toBe(false);
    expect(await seen([slack("Hello", "s1")])).toBe(true);
    expect(await seen([typed("Hello", "c1"), slack("Hello", "s1")])).toBe(true);
  });

  test("is true for the follow-up of such a turn, and false for the follow-up of a plain one", async () => {
    const follow = (marks: Partial<TurnCheckpoint>): TurnCheckpoint => {
      const { run: _run, ...rest } = savedTurn({
        input: [STANDING_SEQ + 1],
        handedOn: "(Check.)",
        follows: "turn-0",
        claimedFrom: [1],
        claimed: true,
        ...marks,
      });
      return rest;
    };
    const over = async (checkpoint: TurnCheckpoint, messages: readonly PersonRecord[]): Promise<boolean> => {
      const holding = Promise.withResolvers<void>();
      const model = scriptedModel([{ text: ["Hello."], hold: holding.promise }]);
      const sylo = host(model.streamFn, await restarted(checkpoint, messages));
      await sylo.start();
      await expect.poll(() => model.calls.length).toBe(1);
      const seen = sylo.turns.overSlack(checkpoint.turnId);
      holding.resolve();
      await sylo.run(1);
      return seen;
    };
    expect(await over(follow({}), [typed("hello", "c1")])).toBe(false);
    expect(await over(follow({ via: true }), [typed("hello", "c1")])).toBe(true);
    expect(await over(follow({}), [slack("hello", "s1")])).toBe(true);
  });
});

describe("Slack words are not the person's own words", () => {
  test("their origin is slack, whatever else the record carries: not typed, not dictated, not words a gate may stand on", () => {
    const words = slack("Send it to Ana", "s1");
    expect(viaOf(words)).toBe("slack");
    expect(originOf(words)).toBe("slack");
    expect(originOf({ ...words, voice: { ms: 100 } } as PersonRecord)).toBe("slack");
    expect(ownWords(originOf(words))).toBe(false);
    expect(theirWords({ ...words, seq: 1, at: 0 } as PersonRecord & { seq: number; at: number })).toBeUndefined();
    const heard: Heard[] = [{ text: words.text, origin: originOf(words) }];
    expect(wordsOfTheirOwn(heard)).toEqual([]);
    // a send, a payment or a call resting on them still needs its card, which Slack cannot answer
    expect(statesTheirOwn(heard)).toBe(false);
    expect(statesTheirOwn([{ text: "Send it", origin: "typed" }])).toBe(true);
    expect(viaOf(typed("Hello", "c1"))).toBeUndefined();
    expect(originOf(typed("Hello", "c1"))).toBe("typed");
  });
});
