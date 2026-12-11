// The greeting turn (the client protocol, rules 216 to 218) as the turns run it: once asked for and nothing else waits, with its instruction
// and an empty view, giving way to a message that comes before its first word, kept whole after it, and silent when it fails.
import { type Call, defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import type { DeltaFrame, MessageFrame, StepFrame } from "@sylo/protocol/client/frames";
import { describe, expect, test, vi } from "vitest";
import { newModelEventStream, type StreamFn } from "./agent-run.ts";
import { Turns } from "./chats.ts";
import { encodeCheckpoint } from "./checkpoint.ts";
import { type GreetingEnd, type GreetingMarker, keptGreeting } from "./greeting.ts";
import type { GreetingFacts } from "./prompt.ts";
import type { Committed, PersonMessage } from "./store.ts";
import { type MemoryStore, memoryStore, type ScriptedModel, scriptedModel, textOf } from "./testing.ts";
import { FRONT_TURN_KEY, GREETING_SEQ, type TurnKind, type TurnReport } from "./turns.ts";

interface Ran {
  readonly ran: string[];
}

const timeNow = defineCommand(
  {
    namespace: "time",
    action: "now",
    summary: "The current time.",
    gate: "read",
    output: { maxChars: 100 },
    examples: [{ command: "sylo time now", description: "The time now." }],
  },
  async (_flags, call: Call<Ran>) => {
    call.ctx.ran.push("time now");
    return "20:00";
  },
);

const commandLine = CommandLine.build([defineNamespace<Ran>({ name: "time", summary: "The clock." }, [timeNow])]);

type Event = DeltaFrame | MessageFrame | StepFrame | { readonly type: "turning"; readonly running: boolean };

const FACTS: GreetingFacts = { accounts: 1, notes: 43, imported: 41 };
const SLICE = { endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 };

interface Sylo {
  readonly store: MemoryStore;
  readonly turns: Turns<Ran>;
  readonly marker: GreetingMarker;
  readonly events: Event[];
  readonly reports: TurnReport[];
  readonly ends: GreetingEnd[];
  readonly kinds: TurnKind[];
  readonly ran: string[];
  /** A device asks, as the host's desk lets it: the marker is asked, and the turns are told. */
  ask(): void;
  send(text: string): Promise<Committed<PersonMessage>>;
  /** Drives the turns, as the host's alarm does. */
  drive(): Promise<void>;
  /** Moves the clock past any batch's close and drives: what the alarm a batch asks for does. */
  later(): Promise<void>;
  /** Moves the clock on, and nothing else. */
  tick(ms: number): void;
  committed(): string[];
}

function sylo(model: StreamFn | undefined, options: { readonly facts?: () => Promise<GreetingFacts>; readonly store?: MemoryStore } = {}): Sylo {
  const store = options.store ?? memoryStore();
  const values = new Map<string, unknown>();
  const marker = keptGreeting({ get: (key) => values.get(key), put: (key, value) => values.set(key, value) });
  const events: Event[] = [];
  const reports: TurnReport[] = [];
  const ends: GreetingEnd[] = [];
  const kinds: TurnKind[] = [];
  const ran: string[] = [];
  let ids = 0;
  let clientIds = 0;
  let now = 0;
  const turns: Turns<Ran> = new Turns<Ran>({
    transcript: store.transcript,
    queue: store.queue,
    checkpoints: store.checkpoints,
    model: () => model,
    tool: (_turnId, kind) => {
      kinds.push(kind);
      return { commandLine: kind === "greeting" ? commandLine.heldTo([]) : commandLine, ctx: { ran } };
    },
    greeting: {
      asked: () => marker.asked(),
      facts: options.facts ?? (async () => FACTS),
      begin: () => marker.begin(),
      dropped: () => marker.dropped(),
      ended: (end) => {
        ends.push(end);
        marker.ended(end);
      },
    },
    send: (frame) => events.push(frame),
    serialize: (task) => task(),
    turning: (running) => events.push({ type: "turning", running }),
    now: () => now,
    newId: () => `m${++ids}`,
    driveAt: () => undefined,
    routeAt: () => undefined,
    ended: (report) => reports.push(report),
  });
  const frames = (): (DeltaFrame | MessageFrame)[] =>
    events.filter((event): event is DeltaFrame | MessageFrame => event.type === "delta" || event.type === "message");
  return {
    store,
    turns,
    marker,
    events,
    reports,
    ends,
    kinds,
    ran,
    ask: () => {
      expect(marker.ask({ conversationEmpty: true, historyOwn: true, hasModel: model !== undefined })).toEqual({ outcome: "started" });
      turns.greet();
    },
    send: async (text) => {
      const stored = await store.transcript.admit({ from: "person", text, clientMessageId: `client-${++clientIds}` }, now);
      turns.admit(stored.message);
      return stored.message;
    },
    drive: () => turns.drive(SLICE),
    tick: (ms) => {
      now += ms;
    },
    later: () => {
      now += 10_000;
      return turns.drive(SLICE);
    },
    committed: () => frames().flatMap((frame) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : [])),
  };
}

/** Lets the microtasks a stream's events queue run out. */
async function settledTicks(): Promise<void> {
  for (let at = 0; at < 20; at += 1) {
    await Promise.resolve();
  }
}

function firstMessage(model: ScriptedModel, call = 0): string {
  return textOf(model.calls[call]?.messages.find((message) => message.role === "user"));
}

/** Words past what a response's words are held for before it is known to be an answer (PROGRESS_HOLD_CHARS): they are content, so they stream and stay a message. */
const PAST_HOLD = "Here is a long and detailed answer. ".repeat(12);

describe("a greeting turn", () => {
  test("starts once asked, reads its instruction and nothing else, writes in the main thread, and settles", async () => {
    const model = scriptedModel([{ text: ["Hi! I'm Maple. ", "I can help with your inbox. What's on your mind?"] }]);
    const greeting = sylo(model.streamFn);
    greeting.ask();
    await greeting.drive();
    expect(model.calls).toHaveLength(1);
    expect(model.calls[0]?.messages.filter((each) => each.role === "user")).toHaveLength(1);
    expect(firstMessage(model)).toContain("you write first.");
    expect(greeting.committed()).toEqual(["Hi! I'm Maple. I can help with your inbox. What's on your mind?"]);
    const message = greeting.events.find((event): event is MessageFrame => event.type === "message");
    expect(message).toMatchObject({ from: "sylo", turn: "m1" });
    expect(message).not.toHaveProperty("thread");
    expect(greeting.ends).toEqual(["written"]);
    expect(greeting.marker.mark()?.state).toBe("settled");
    expect(greeting.reports).toMatchObject([{ started: "greeting", outcome: "done", notice: undefined }]);
    expect(greeting.kinds).toEqual(["greeting"]);
    // Presence shows your Sylo writing from the start, as for any reply, and no step is shown.
    expect(greeting.events.at(0)).toEqual({ type: "turning", running: true });
    expect(greeting.events.at(-1)).toEqual({ type: "turning", running: false });
    expect(greeting.events.some((event) => event.type === "step")).toBe(false);
  });

  test("its instruction holds the facts as they are when it starts, read then", async () => {
    const model = scriptedModel([{ text: ["Hello."] }]);
    let facts: GreetingFacts = { accounts: 0, notes: 0, imported: 0 };
    const greeting = sylo(model.streamFn, { facts: async () => facts });
    greeting.ask();
    facts = { accounts: 1, notes: 41, imported: 41 };
    await greeting.drive();
    expect(firstMessage(model)).toContain("They connected their email account");
    expect(firstMessage(model)).toContain("They brought in about 40 notes");
    expect(firstMessage(model)).not.toContain("No account of theirs");
  });

  test("runs no command: each is refused, and the call after writes the greeting", async () => {
    const model = scriptedModel([{ commands: ["sylo time now"] }, { text: ["Hi, I'm Maple."] }]);
    const greeting = sylo(model.streamFn);
    greeting.ask();
    await greeting.drive();
    expect(greeting.ran).toEqual([]);
    expect(greeting.committed()).toEqual(["Hi, I'm Maple."]);
    expect(model.calls).toHaveLength(2);
  });

  test("calls the model twice at most, the second without commands, however often it reaches for one", async () => {
    const model = scriptedModel([], { commands: ["sylo time now"] });
    const greeting = sylo(model.streamFn);
    greeting.ask();
    await greeting.drive();
    expect(model.calls).toHaveLength(2);
    expect(model.calls[0]?.options?.toolChoice).not.toBe("none");
    expect(model.calls[1]?.options?.toolChoice).toBe("none");
    // A greeting is a few words: it doesn't think first.
    expect(model.calls[0]?.options?.reasoning).toBeUndefined();
    expect(greeting.ran).toEqual([]);
  });

  test("starts nothing until asked, and nothing for a person never offered one", async () => {
    const model = scriptedModel([{ text: ["Hello."] }]);
    const greeting = sylo(model.streamFn);
    await greeting.drive();
    expect(model.calls).toHaveLength(0);
    expect(await greeting.turns.unfinished()).toMatchObject({ turn: false, queued: false });
    greeting.ask();
    expect(await greeting.turns.unfinished()).toMatchObject({ turn: false, queued: true });
  });

  test("a greeting whose model hangs says nothing of its own: the silence line is for turns the person's words started", async () => {
    vi.useFakeTimers();
    try {
      const hold = Promise.withResolvers<void>();
      const model = scriptedModel([{ hold: hold.promise, text: [] }]);
      const greeting = sylo(model.streamFn);
      greeting.ask();
      const driving = greeting.drive();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(greeting.committed()).toEqual([]);
      hold.resolve();
      await driving;
    } finally {
      vi.useRealTimers();
    }
  });

  test("never twice: a second drive after it was written starts nothing", async () => {
    const model = scriptedModel([{ text: ["Hello."] }]);
    const greeting = sylo(model.streamFn);
    greeting.ask();
    await greeting.drive();
    await greeting.drive();
    expect(model.calls).toHaveLength(1);
    expect(greeting.marker.ask({ conversationEmpty: false, historyOwn: true, hasModel: true })).toEqual({ outcome: "refused", code: "not_new" });
  });
});

describe("the person writes first", () => {
  test("before it has sent a word: it gives way, nothing of it is ever sent, and their message is answered", async () => {
    const hold = Promise.withResolvers<void>();
    const model = scriptedModel([{ hold: hold.promise, text: [] }, { text: ["Hi there, how can I help?"] }]);
    const greeting = sylo(model.streamFn);
    greeting.ask();
    const driving = greeting.drive();
    await expect.poll(() => model.calls.length).toBe(1);
    await greeting.send("hey");
    hold.resolve();
    await driving;
    await greeting.later();
    expect(greeting.ends).toEqual(["gave_way"]);
    expect(greeting.committed()).toEqual(["Hi there, how can I help?"]);
    expect(greeting.events.filter((event) => event.type === "delta").every((event) => event.type === "delta" && event.turn !== "m1")).toBe(true);
    expect(greeting.reports.map((report) => report.started)).toEqual(["greeting", "message"]);
    expect(greeting.marker.mark()?.state).toBe("settled");
  });

  test("gives way the moment their message is admitted, before a word the model streams meanwhile can go out", async () => {
    const memory = memoryStore();
    let slow: Promise<void> | undefined;
    // The queue answers late, so a route that waits on it comes too late: the greeting gives way as the message is admitted.
    const store: MemoryStore = {
      ...memory,
      queue: {
        ...memory.queue,
        pending: async () => {
          await slow;
          return memory.queue.pending();
        },
      },
    };
    const words = Promise.withResolvers<void>();
    const greetingCall = scriptedModel([{ text: ["Hi, I'm Maple."] }]);
    const answer = scriptedModel([{ text: ["Hi there, how can I help?"] }]);
    let calls = 0;
    // The greeting's call writes a word as soon as it is let, whatever the abort says.
    const streamFn: StreamFn = (given, context, options) => {
      calls += 1;
      if (calls > 1) {
        return answer.streamFn(given, context, options);
      }
      const outer = newModelEventStream();
      void (async () => {
        await words.promise;
        const { signal: _, ...rest } = options ?? {};
        for await (const event of await greetingCall.streamFn(given, context, rest)) {
          outer.push(event);
        }
        outer.end();
      })();
      return outer;
    };
    const greeting = sylo(streamFn, { store });
    greeting.ask();
    const driving = greeting.drive();
    await expect.poll(() => calls).toBe(1);
    const release = Promise.withResolvers<void>();
    slow = release.promise;
    await greeting.send("hey");
    words.resolve();
    await expect.poll(() => greetingCall.calls.length).toBe(1);
    await settledTicks();
    release.resolve();
    await driving;
    slow = undefined;
    await greeting.later();
    expect(greeting.ends).toEqual(["gave_way"]);
    expect(greeting.committed()).toEqual(["Hi there, how can I help?"]);
  });

  test("while it is starting, past the check of an empty conversation: it gives way all the same once it runs", async () => {
    const facts = Promise.withResolvers<GreetingFacts>();
    const model = scriptedModel([{ text: ["Hi, I'm Maple."] }, { text: ["Hi there, how can I help?"] }]);
    let reading = false;
    const greeting = sylo(model.streamFn, {
      facts: () => {
        reading = true;
        return facts.promise;
      },
    });
    greeting.ask();
    const driving = greeting.drive();
    await expect.poll(() => reading).toBe(true);
    // the greeting has read an empty conversation and waits for its facts: no turn is running yet when the message comes
    expect(greeting.turns.in(undefined).current()).toBeUndefined();
    await greeting.send("hey");
    facts.resolve(FACTS);
    await driving;
    await greeting.later();
    expect(greeting.ends).toEqual(["gave_way"]);
    expect(greeting.committed()).toEqual(["Hi there, how can I help?"]);
    expect(greeting.reports.map((report) => report.started)).toEqual(["greeting", "message"]);
  });

  test("words the model writes after it gave way never go out, live or in a connection's sync", async () => {
    const gate = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const late = scriptedModel([{ text: ["Hi, I'm Maple."], hold: finish.promise }]);
    const answer = scriptedModel([{ text: ["Answering you."] }]);
    let calls = 0;
    // The greeting's call goes on writing after the stop: its words come once the person's message is in, whatever the abort says.
    const streamFn: StreamFn = (given, context, options) => {
      calls += 1;
      if (calls > 1) {
        return answer.streamFn(given, context, options);
      }
      const outer = newModelEventStream();
      void (async () => {
        await gate.promise;
        const { signal: _, ...rest } = options ?? {};
        for await (const event of await late.streamFn(given, context, rest)) {
          outer.push(event);
        }
        outer.end();
      })();
      return outer;
    };
    const greeting = sylo(streamFn);
    greeting.ask();
    const driving = greeting.drive();
    await expect.poll(() => calls).toBe(1);
    await greeting.send("hey");
    gate.resolve();
    await expect.poll(() => late.calls.length).toBe(1);
    await settledTicks();
    expect(greeting.turns.streaming()).toEqual([]);
    expect(greeting.events.filter((event) => event.type === "delta" || event.type === "message")).toEqual([]);
    finish.resolve();
    await driving;
    await greeting.later();
    expect(greeting.committed()).toEqual(["Answering you."]);
    expect(greeting.ends).toEqual(["gave_way"]);
  });

  test("a message after its first word steers nothing, even while the greeting is between its two calls", async () => {
    const hold = Promise.withResolvers<void>();
    const model = scriptedModel([
      { text: [`${PAST_HOLD}Hi, I'm Maple. `], commands: ["sylo time now"], hold: hold.promise },
      { text: ["What's on your mind?"] },
      { text: ["On it."] },
    ]);
    const greeting = sylo(model.streamFn);
    greeting.ask();
    const driving = greeting.drive();
    await expect.poll(() => greeting.events.some((event) => event.type === "delta")).toBe(true);
    await greeting.send("plan my week");
    // its batch closes while the greeting still works: routed now, it would steer a turn that takes steering
    greeting.tick(10_000);
    greeting.turns.route();
    await settledTicks();
    hold.resolve();
    await driving;
    await greeting.later();
    expect(model.calls[1]?.messages.map(textOf).join("\n")).not.toContain("plan my week");
    // the greeting took its instruction alone; the message was the next turn's
    expect(greeting.reports.map((report) => [report.started, report.taken])).toEqual([
      ["greeting", 1],
      ["message", 1],
    ]);
  });

  test("after its first word: it is finished and kept, their message steers nothing, and the next turn answers it, reading it", async () => {
    const hold = Promise.withResolvers<void>();
    const model = scriptedModel([{ text: [`${PAST_HOLD}Hi, I'm Maple. `], hold: hold.promise }, { text: ["Sure, here's a plan."] }]);
    const greeting = sylo(model.streamFn);
    greeting.ask();
    const driving = greeting.drive();
    await expect.poll(() => greeting.events.some((event) => event.type === "delta")).toBe(true);
    await greeting.send("plan my week");
    hold.resolve();
    await driving;
    await greeting.later();
    expect(greeting.ends).toEqual(["written"]);
    expect(greeting.committed()).toEqual([`${PAST_HOLD}Hi, I'm Maple.`, "Sure, here's a plan."]);
    // The greeting's call never read their message; the next turn's history holds the greeting.
    expect(model.calls[0]?.messages.map(textOf).join("\n")).not.toContain("plan my week");
    expect(model.calls[1]?.messages.map(textOf).join("\n")).toContain("Hi, I'm Maple.");
  });

  test("a message already in the conversation when it would start drops it, with no call of the model", async () => {
    const model = scriptedModel([{ text: ["Hello."] }]);
    const greeting = sylo(model.streamFn);
    greeting.ask();
    await greeting.send("hi");
    await greeting.later();
    expect(greeting.ends).toEqual([]);
    expect(greeting.marker.mark()?.state).toBe("settled");
    expect(firstMessage(model)).toBe("hi");
  });
});

describe("failing", () => {
  test("a failed call writes nothing in its place, no notice, and leaves one more try to a later ask, never by itself", async () => {
    const model = scriptedModel([{ fail: true }, { fail: true }], { text: ["Hello again."] });
    const greeting = sylo(model.streamFn);
    greeting.ask();
    await greeting.drive();
    expect(greeting.committed()).toEqual([]);
    expect(greeting.events.filter((event) => event.type !== "turning")).toEqual([]);
    expect(greeting.ends).toEqual(["silent"]);
    expect(greeting.reports).toMatchObject([{ started: "greeting", outcome: "failed", notice: undefined }]);
    await greeting.drive();
    expect(model.calls).toHaveLength(1);
    greeting.ask();
    await greeting.drive();
    expect(greeting.ends).toEqual(["silent", "silent"]);
    expect(greeting.marker.ask({ conversationEmpty: true, historyOwn: true, hasModel: true })).toEqual({ outcome: "refused", code: "greeted" });
  });

  test("an empty reply is a greeting that wrote nothing", async () => {
    const model = scriptedModel([{ text: [] }]);
    const greeting = sylo(model.streamFn);
    greeting.ask();
    await greeting.drive();
    expect(greeting.committed()).toEqual([]);
    expect(greeting.ends).toEqual(["silent"]);
  });

  test("facts that can't be read end it unwritten, with no call of the model", async () => {
    const model = scriptedModel([{ text: ["Hello."] }]);
    const greeting = sylo(model.streamFn, {
      facts: async () => {
        throw new Error("locked");
      },
    });
    greeting.ask();
    await greeting.drive();
    expect(model.calls).toHaveLength(0);
    expect(greeting.ends).toEqual(["silent"]);
    expect(greeting.marker.mark()).toEqual({ state: "offered", turns: 1 });
  });

  test("a restart before its first step ends it as one that wrote nothing, silently, and nothing starts it again", async () => {
    const store = memoryStore();
    await store.checkpoints.put(
      FRONT_TURN_KEY,
      encodeCheckpoint({ turnId: "t-1", startedAt: 0, historyTo: 0, input: [GREETING_SEQ], stalls: 0, greeting: true }),
    );
    const model = scriptedModel([{ text: ["Hello."] }]);
    const greeting = sylo(model.streamFn, { store });
    greeting.marker.ask({ conversationEmpty: true, historyOwn: true, hasModel: true });
    greeting.marker.begin();
    await greeting.drive();
    expect(model.calls).toHaveLength(0);
    expect(greeting.committed()).toEqual([]);
    expect(greeting.ends).toEqual(["silent"]);
    expect(greeting.reports).toMatchObject([{ started: "greeting", notice: undefined }]);
    expect(greeting.marker.asked()).toBe(false);
  });

  test("stopped, it is settled with what it had", async () => {
    const model = scriptedModel([{ text: [`${PAST_HOLD}Hi, I'm`], stall: true }]);
    const greeting = sylo(model.streamFn);
    greeting.ask();
    const driving = greeting.drive();
    await expect.poll(() => greeting.events.some((event) => event.type === "delta")).toBe(true);
    greeting.turns.stop();
    await driving;
    expect(greeting.marker.mark()?.state).toBe("settled");
    expect(greeting.ends).toHaveLength(1);
  });
});
