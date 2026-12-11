// The person's chats each run their own turn, and no chat waits on another (`chats.ts`). Real `Turns`, a scripted model per chat: a turn that hangs in one chat
// holds nothing of any other, a stop and a steer reach only their own chat, and what each chat keeps is filed under its own key.

import type { StreamFn } from "@earendil-works/pi-agent-core";
import { defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import { describe, expect, test } from "vitest";
import type { RunState } from "./agent-run.ts";
import { CHAT_KEYS, CHAT_TURNS_KEY, ChatIndex, Turns } from "./chats.ts";
import { encodeCheckpoint, type TurnCheckpoint } from "./checkpoint.ts";
import { DEFAULT_INBOX } from "./inbox.ts";
import type { Committed, PersonMessage } from "./store.ts";
import { InFlightCommands } from "./sylo-tool.ts";
import { type MemoryStore, memoryStore, scriptedModel } from "./testing.ts";
import * as turnsModule from "./turns.ts";
import { FRONT_TURN_KEY, type TurnReport, type TurnsHost } from "./turns.ts";

const QUIET_MS = DEFAULT_INBOX.quietMs;
const SLICE = { endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 };
const A = "side-a";
const B = "side-b";

const gate = (): PromiseWithResolvers<void> => Promise.withResolvers<void>();

/** A command that holds until its gate lets go: a tool call that sits. */
function waiting(held: PromiseWithResolvers<void>): CommandLine<object> {
  const wait = defineCommand(
    {
      namespace: "wait",
      action: "here",
      summary: "Wait here.",
      gate: "read",
      flags: [],
      output: { maxChars: 100 },
      examples: [{ command: "sylo wait here", description: "Wait." }],
    },
    async () => {
      await held.promise;
      return "done";
    },
  );
  return CommandLine.build([defineNamespace<object>({ name: "wait", summary: "Waiting." }, [wait])]);
}

interface Rig {
  readonly store: MemoryStore;
  readonly turns: Turns<object>;
  readonly reports: TurnReport[];
  /** The keys written to the checkpoint store, in order. */
  readonly puts: string[];
  readonly say: (text: string, thread?: string) => Promise<Committed<PersonMessage>>;
  /** Moves the clock past every open batch and drives, without waiting for the drive to end. */
  readonly go: () => void;
  readonly said: (thread?: string) => string[];
  readonly tick: (ms: number) => void;
}

interface Options {
  readonly model?: (thread: string | undefined) => StreamFn | undefined;
  readonly commandLine?: CommandLine<object>;
  readonly store?: MemoryStore;
  readonly host?: Partial<TurnsHost<object>>;
}

function rig(options: Options = {}): Rig {
  const store = options.store ?? memoryStore();
  const reports: TurnReport[] = [];
  const puts: string[] = [];
  let now = 0;
  let ids = 0;
  let clientIds = 0;
  const host: TurnsHost<object> = {
    transcript: store.transcript,
    queue: store.queue,
    checkpoints: {
      put: async (key, bytes) => {
        puts.push(key);
        await store.checkpoints.put(key, bytes);
      },
      get: (key) => store.checkpoints.get(key),
      delete: (key) => store.checkpoints.delete(key),
    },
    model: (thread) => options.model?.(thread),
    tool: () => ({ commandLine: options.commandLine ?? waiting(Promise.withResolvers<void>()), ctx: {} }),
    send: () => {},
    serialize: (task) => task(),
    turning: () => {},
    now: () => now,
    newId: () => `id-${++ids}`,
    driveAt: () => {},
    routeAt: () => {},
    starved: () => {},
    ended: (report) => {
      reports.push(report);
    },
    ...options.host,
  };
  const turns = new Turns(host);
  return {
    store,
    turns,
    reports,
    puts,
    say: async (text, thread) => {
      const stored = await store.transcript.admit(
        { from: "person", text, clientMessageId: `client-${++clientIds}`, ...(thread === undefined ? {} : { thread }) },
        now,
      );
      turns.admit(stored.message);
      return stored.message;
    },
    go: () => {
      now += QUIET_MS * 2;
      turns.drive(SLICE).catch(() => undefined);
    },
    said: (thread) => store.messages.flatMap((message) => (message.from === "sylo" && message.thread === thread ? [message.text] : [])),
    tick: (ms) => {
      now += ms;
    },
  };
}

/** A model that streams `text` and then never ends until its call is aborted: a turn that hangs. */
const hanging = (text = "Looking into it."): ReturnType<typeof scriptedModel> => scriptedModel([], { text: [text], stall: true });

function saved(overrides: Partial<TurnCheckpoint>, seq: number): TurnCheckpoint {
  const run: RunState = {
    messages: [{ role: "user", content: "hello", timestamp: 0 }],
    taken: [seq],
    phase: "main",
    steps: 0,
    toolCalls: 0,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 },
    answered: false,
    stopped: false,
    failed: false,
    committed: 0,
    partial: [],
    ledger: {},
    manuals: [],
  };
  return { turnId: `saved-${seq}`, startedAt: 0, historyTo: 0, input: [seq], stalls: 0, run, ...overrides };
}

describe("a chat answers while another chat's turn hangs", () => {
  test("a model stream that never ends in A holds nothing of B: B's message gets its reply and its turn ends", async () => {
    const hang = hanging();
    const fine = scriptedModel([{ text: ["Fifty-one."] }]);
    const sylo = rig({ model: (thread) => (thread === A ? hang.streamFn : fine.streamFn) });
    await sylo.say("research the whole web", A);
    sylo.go();
    await expect.poll(() => hang.calls.length).toBe(1);
    await sylo.say("what is 17 times 3", B);
    sylo.go();
    await expect.poll(() => sylo.said(B)).toEqual(["Fifty-one."]);
    await expect.poll(() => sylo.reports.length).toBe(1);
    // A is still in its turn: nothing of it ended, and nothing was said in it that no model wrote (its words so far are a stream, not yet a message).
    expect(sylo.said(A)).toEqual([]);
    expect(await sylo.turns.in(A).unfinished()).toMatchObject({ turn: true });
  });

  test("a tool call that never returns in A holds nothing of B", async () => {
    const held = gate();
    const stuck = scriptedModel([{ commands: ["sylo wait here"] }]);
    const fine = scriptedModel([{ text: ["Fifty-one."] }]);
    const sylo = rig({ model: (thread) => (thread === A ? stuck.streamFn : fine.streamFn), commandLine: waiting(held) });
    await sylo.say("wait for it", A);
    sylo.go();
    await expect.poll(() => stuck.calls.length).toBe(1);
    await sylo.say("what is 17 times 3", B);
    sylo.go();
    await expect.poll(() => sylo.said(B)).toEqual(["Fifty-one."]);
    held.resolve();
  });
});

describe("each chat's turn is its own", () => {
  test("a second message in A steers A's running turn, and one in B never reaches A's run", async () => {
    const held = gate();
    const modelA = scriptedModel([{ commands: ["sylo wait here"] }, { text: ["A done."] }]);
    const modelB = scriptedModel([{ text: ["B done."] }]);
    const sylo = rig({ model: (thread) => (thread === A ? modelA.streamFn : modelB.streamFn), commandLine: waiting(held) });
    await sylo.say("first for A", A);
    sylo.go();
    await expect.poll(() => modelA.calls.length).toBe(1);
    await sylo.say("second for A", A);
    await sylo.say("only for B", B);
    sylo.go();
    await expect.poll(() => sylo.said(B)).toEqual(["B done."]);
    held.resolve();
    await expect.poll(() => sylo.said(A)).toEqual(["A done."]);
    const read = (call: (typeof modelA.calls)[number] | undefined): string => JSON.stringify(call?.messages ?? []);
    expect(read(modelA.calls.at(-1))).toContain("second for A");
    expect(modelA.calls.map(read).join()).not.toContain("only for B");
    expect(modelB.calls.map(read).join()).not.toContain("for A");
  });
});

describe("a stop reaches the chat it names", () => {
  test("in(A).stop() ends A's turn and B's goes on; stop() ends both", async () => {
    const modelA = hanging();
    const modelB = hanging("Still going.");
    const sylo = rig({ model: (thread) => (thread === A ? modelA.streamFn : modelB.streamFn) });
    await sylo.say("a", A);
    await sylo.say("b", B);
    sylo.go();
    await expect.poll(() => modelA.calls.length + modelB.calls.length).toBe(2);
    sylo.turns.in(A).stop();
    await expect.poll(() => sylo.reports.map((report) => report.outcome)).toEqual(["stopped"]);
    expect(await sylo.turns.in(B).unfinished()).toMatchObject({ turn: true });
    sylo.turns.stop();
    await expect.poll(() => sylo.reports.length).toBe(2);
    expect(sylo.reports.map((report) => report.outcome)).toEqual(["stopped", "stopped"]);
  });

  test("a stop asked in words in B leaves A running", async () => {
    const modelA = hanging();
    const modelB = hanging("Working.");
    const sylo = rig({ model: (thread) => (thread === A ? modelA.streamFn : modelB.streamFn) });
    await sylo.say("a", A);
    await sylo.say("b", B);
    sylo.go();
    await expect.poll(() => modelA.calls.length + modelB.calls.length).toBe(2);
    await sylo.say("stop", B);
    await expect.poll(() => sylo.reports.map((report) => report.outcome)).toEqual(["stopped"]);
    expect(await sylo.turns.in(A).unfinished()).toMatchObject({ turn: true });
  });

  test("a saved turn waiting for a model is stopped in its own chat without asking for one", async () => {
    const store = memoryStore();
    await store.transcript.admit({ from: "person", text: "hello", clientMessageId: "c1", thread: A }, 0);
    await store.queue.consume([1]);
    await store.checkpoints.put(`${FRONT_TURN_KEY}:${A}`, encodeCheckpoint(saved({}, 1)));
    await store.checkpoints.put(CHAT_TURNS_KEY, new TextEncoder().encode(JSON.stringify([A])));
    const asked: (string | undefined)[] = [];
    const sylo = rig({
      store,
      model: (thread) => {
        asked.push(thread);
        return undefined;
      },
    });
    await sylo.turns.drive(SLICE);
    expect(await store.checkpoints.get(`${FRONT_TURN_KEY}:${A}`)).toBeDefined();
    sylo.turns.in(A).stop();
    await sylo.turns.drive(SLICE);
    await expect.poll(async () => await store.checkpoints.get(`${FRONT_TURN_KEY}:${A}`)).toBeUndefined();
    expect(sylo.reports[0]).toMatchObject({ outcome: "stopped" });
  });
});

describe("no chat is told it waits for another", () => {
  test("the line is gone, and no message of a chat that waits behind another says so", async () => {
    expect("WAITING_LINE" in turnsModule).toBe(false);
    expect("WAIT_LINE_MS" in turnsModule).toBe(false);
    const hang = hanging();
    const fine = scriptedModel([{ text: ["Fifty-one."] }]);
    const sylo = rig({ model: (thread) => (thread === A ? hang.streamFn : fine.streamFn) });
    await sylo.say("a", A);
    sylo.go();
    await expect.poll(() => hang.calls.length).toBe(1);
    await sylo.say("b", B);
    sylo.go();
    await expect.poll(() => sylo.said(B)).toEqual(["Fifty-one."]);
    sylo.tick(60_000);
    sylo.go();
    const every = sylo.store.messages.map((message) => (message.from === "sylo" ? message.text : ""));
    expect(every.some((text) => /another chat/i.test(text))).toBe(false);
  });
});

describe("each chat keeps its own turn under its own key", () => {
  test("with two chats running, the main chat's turn is under the bare key, a side chat's under its own, and the index lists the side chat", async () => {
    const hang = hanging();
    const sylo = rig({ model: () => hang.streamFn, host: { durable: async () => {} } });
    await sylo.say("main", undefined);
    await sylo.say("side", A);
    sylo.go();
    await expect.poll(() => hang.calls.length).toBe(2);
    await expect.poll(async () => (await sylo.store.checkpoints.get(FRONT_TURN_KEY)) !== undefined).toBe(true);
    await expect.poll(async () => (await sylo.store.checkpoints.get(`${FRONT_TURN_KEY}:${A}`)) !== undefined).toBe(true);
    const index = await sylo.store.checkpoints.get(CHAT_TURNS_KEY);
    expect(JSON.parse(new TextDecoder().decode(index))).toEqual([A]);
    // A key a chat keeps for itself never reaches the store bare from a side chat: every put of one of them is the main chat's or carries the thread.
    const bare = sylo.puts.filter((key) => CHAT_KEYS.includes(key));
    const own = sylo.puts.filter((key) => CHAT_KEYS.some((each) => key === `${each}:${A}`));
    expect(own.length).toBeGreaterThan(0);
    expect(bare.length).toBeGreaterThan(0);
    // The side chat alone writes nothing bare.
    const alone = rig({ model: () => hang.streamFn, host: { durable: async () => {} } });
    await alone.say("side", A);
    alone.go();
    await expect.poll(() => alone.puts.some((key) => key === `${FRONT_TURN_KEY}:${A}`)).toBe(true);
    expect(alone.puts.filter((key) => CHAT_KEYS.includes(key))).toEqual([]);
  });

  test("the index drops a side chat once its turn is over", async () => {
    const fine = scriptedModel([], { text: ["Done."] });
    const sylo = rig({ model: () => fine.streamFn });
    await sylo.say("side", A);
    sylo.go();
    await expect.poll(() => sylo.reports.length).toBe(1);
    await expect.poll(async () => await sylo.store.checkpoints.get(CHAT_TURNS_KEY)).toBeUndefined();
    expect(await sylo.store.checkpoints.get(`${FRONT_TURN_KEY}:${A}`)).toBeUndefined();
  });
});

describe("a turn saved before every chat had a key of its own is filed under its chat, once", () => {
  async function before(): Promise<MemoryStore> {
    const store = memoryStore();
    await store.transcript.admit({ from: "person", text: "one", clientMessageId: "c1", thread: A }, 0);
    await store.transcript.admit({ from: "person", text: "two", clientMessageId: "c2", thread: B }, 0);
    await store.transcript.admit({ from: "person", text: "three", clientMessageId: "c3" }, 0);
    await store.queue.consume([1, 2, 3]);
    // A side chat's turn under the bare key, and two turns the code before set aside.
    await store.checkpoints.put(FRONT_TURN_KEY, encodeCheckpoint(saved({ turnId: "in-front" }, 1)));
    const parked = [encodeCheckpoint(saved({ turnId: "parked-b" }, 2)), encodeCheckpoint(saved({ turnId: "parked-main" }, 3))];
    await store.checkpoints.put("front-turns-parked", new TextEncoder().encode(JSON.stringify(parked.map((bytes) => [...bytes]))));
    return store;
  }

  test("each is resumed in its own chat and the old keys are gone", async () => {
    const store = await before();
    const fine = scriptedModel([], { text: ["Back on it."] });
    const sylo = rig({ store, model: () => fine.streamFn });
    await sylo.turns.drive(SLICE);
    await expect.poll(() => sylo.reports.length).toBe(3);
    expect(sylo.said(A)).toEqual(["Back on it."]);
    expect(sylo.said(B)).toEqual(["Back on it."]);
    expect(sylo.said(undefined)).toEqual(["Back on it."]);
    expect(await store.checkpoints.get("front-turns-parked")).toBeUndefined();
    expect(await store.checkpoints.get(FRONT_TURN_KEY)).toBeUndefined();
    expect(await store.checkpoints.get(CHAT_TURNS_KEY)).toBeUndefined();
    // Run again from the end state: nothing is run twice.
    const calls = fine.calls.length;
    await rig({ store, model: () => fine.streamFn }).turns.drive(SLICE);
    expect(fine.calls).toHaveLength(calls);
  });

  test("run twice from a half-moved state gives the same result", async () => {
    const store = await before();
    // The first process filed the turn of A under A's key and died before it deleted the old one.
    const front = await store.checkpoints.get(FRONT_TURN_KEY);
    await store.checkpoints.put(`${FRONT_TURN_KEY}:${A}`, front ?? new Uint8Array());
    await store.checkpoints.put(CHAT_TURNS_KEY, new TextEncoder().encode(JSON.stringify([A])));
    const fine = scriptedModel([], { text: ["Back on it."] });
    const sylo = rig({ store, model: () => fine.streamFn });
    await sylo.turns.drive(SLICE);
    await expect.poll(() => sylo.reports.length).toBe(3);
    expect(sylo.said(A)).toEqual(["Back on it."]);
    expect(sylo.said(B)).toEqual(["Back on it."]);
    expect(sylo.said(undefined)).toEqual(["Back on it."]);
  });
});

describe("a restart", () => {
  test("carries on both chats' saved turns, each reply once, in its own chat", async () => {
    const store = memoryStore();
    await store.transcript.admit({ from: "person", text: "main", clientMessageId: "c1" }, 0);
    await store.transcript.admit({ from: "person", text: "side", clientMessageId: "c2", thread: A }, 0);
    await store.queue.consume([1, 2]);
    await store.checkpoints.put(FRONT_TURN_KEY, encodeCheckpoint(saved({ turnId: "main-turn" }, 1)));
    await store.checkpoints.put(`${FRONT_TURN_KEY}:${A}`, encodeCheckpoint(saved({ turnId: "side-turn" }, 2)));
    await store.checkpoints.put(CHAT_TURNS_KEY, new TextEncoder().encode(JSON.stringify([A])));
    const fine = scriptedModel([], { text: ["Carried on."] });
    const sylo = rig({ store, model: () => fine.streamFn });
    expect(await sylo.turns.unfinished()).toMatchObject({ turn: true });
    await sylo.turns.drive(SLICE);
    await expect.poll(() => sylo.reports.length).toBe(2);
    expect(sylo.said(undefined)).toEqual(["Carried on."]);
    expect(sylo.said(A)).toEqual(["Carried on."]);
    expect((await sylo.turns.unfinished()).turn).toBe(false);
  });
});

describe("what came since is read in the chat", () => {
  test("A's quick replies are put under its reply although B's reply committed while they were asked for, and A's own next message still cuts them", async () => {
    const asked = gate();
    const modelA = scriptedModel([{ text: ["Want a table?"] }]);
    const fine = scriptedModel([{ text: ["Fifty-one."] }]);
    const cuts: string[] = [];
    const sylo = rig({
      model: (thread) => (thread === A ? modelA.streamFn : fine.streamFn),
      host: {
        chips: async (_reply, cancel) => {
          cancel(() => cuts.push("cut"));
          await asked.promise;
          return [{ kind: "reply", label: "Yes please" }];
        },
      },
    });
    await sylo.say("dinner", A);
    sylo.go();
    await expect.poll(() => sylo.reports.length).toBe(1);
    await sylo.say("what is 17 times 3", B);
    sylo.go();
    await expect.poll(() => sylo.said(B)).toEqual(["Fifty-one."]);
    asked.resolve();
    await expect.poll(() => sylo.said(A).length).toBe(2);
    expect(cuts).toEqual([]);
  });

  test("a chat's own words after its reply cut its question, and another chat's do not", async () => {
    const modelA = scriptedModel([{ text: ["Want a table?"] }]);
    const cuts: string[] = [];
    const sylo = rig({
      model: () => modelA.streamFn,
      host: {
        chips: (_reply, cancel) => {
          cancel(() => cuts.push("cut"));
          return new Promise(() => {});
        },
      },
    });
    await sylo.say("dinner", A);
    sylo.go();
    await expect.poll(() => cuts.length + sylo.reports.length).toBeGreaterThan(0);
    await expect.poll(() => sylo.turns.checking).toBe(true);
    await sylo.say("elsewhere", B);
    expect(cuts).toEqual([]);
    await sylo.say("more", A);
    expect(cuts).toEqual(["cut"]);
  });
});

describe("replies of two chats committing together", () => {
  test("get distinct, increasing seqs", async () => {
    const modelA = scriptedModel([{ text: ["a1", "a2", "a3"] }]);
    const modelB = scriptedModel([{ text: ["b1", "b2", "b3"] }]);
    const sylo = rig({ model: (thread) => (thread === A ? modelA.streamFn : modelB.streamFn) });
    await sylo.say("a", A);
    await sylo.say("b", B);
    sylo.go();
    await expect.poll(() => sylo.reports.length).toBe(2);
    const seqs = sylo.store.messages.map((message) => message.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
    expect(sylo.said(A).length).toBeGreaterThan(0);
    expect(sylo.said(B).length).toBeGreaterThan(0);
  });
});

describe("a chat's stop withdraws only the commands its turns released", () => {
  test("in-flight commands are withdrawn by chat, and by all when no chat is named", () => {
    const held = new InFlightCommands();
    const make = (thread: string | undefined, key: string): AbortController => {
      const call = new AbortController();
      held.scoped(`turn-${key}`, { thread }).add(key, `sylo wait ${key}`, call);
      return call;
    };
    const a = make(A, "a");
    const b = make(B, "b");
    held.withdraw(new Error("stopped"), { thread: A });
    expect([a.signal.aborted, b.signal.aborted]).toEqual([true, false]);
    held.withdraw(new Error("stopped"));
    expect(b.signal.aborted).toBe(true);
  });
});

describe("the index of saved side-chat turns", () => {
  test("a failed write leaves it as it was, so the next add writes again; a malformed list reads as empty", async () => {
    const store = memoryStore();
    const down = new Set(["store"]);
    const checkpoints = {
      put: async (key: string, bytes: Uint8Array) => {
        if (down.has("store")) {
          throw new Error("store down");
        }
        await store.checkpoints.put(key, bytes);
      },
      get: (key: string) => store.checkpoints.get(key),
      delete: (key: string) => store.checkpoints.delete(key),
    };
    await store.checkpoints.put(CHAT_TURNS_KEY, new TextEncoder().encode("{not json"));
    const index = new ChatIndex(checkpoints);
    expect(await index.list()).toEqual([]);
    await expect(index.add(A)).rejects.toThrow("store down");
    expect(await index.list()).toEqual([]);
    down.clear();
    await index.add(A);
    expect(JSON.parse(new TextDecoder().decode(await store.checkpoints.get(CHAT_TURNS_KEY)))).toEqual([A]);
  });
});

describe("a restart that cannot start turns", () => {
  test("tells a chat whose message waited from before the wake, though nothing has named that chat yet", async () => {
    const before = rig();
    await before.say("hello", B);
    const woken = rig({ store: before.store });
    woken.turns.declined("away");
    await expect.poll(() => woken.said(B)).toEqual([turnsModule.WAITING_LINES.away]);
  });
});
