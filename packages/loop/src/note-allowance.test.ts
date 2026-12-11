// What a turn's note commands read of the turn (the commands spec, rules 51, 52 and 65): what a note can rest on, whose word a page is, and that
// no change of a note is counted in the turn or the day.
import { type Call, defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import { describe, expect, test } from "vitest";
import type { RunState, StreamFn } from "./agent-run.ts";
import { Turns } from "./chats.ts";
import { decodeCheckpoint, encodeCheckpoint, type TurnCheckpoint } from "./checkpoint.ts";
import { SAME_FAILURE_NOTE } from "./same-failure.ts";
import { stepFor } from "./steps.ts";
import { commandResults, type MemoryStore, memoryStore, scriptedModel } from "./testing.ts";
import { FRONT_TURN_KEY, OUTCOME_SEQ, type TurnOutcome, type TurnReport, type TurnsHost } from "./turns.ts";

interface Ctx {
  /** Whether the turn is the person's own, as a page your Sylo writes there is held to be. */
  readonly owners: () => boolean;
  /** What the turn running now can say its notes rest on. */
  said(): Promise<unknown>;
}

// Stands in for `sylo note edit` and `sylo note remove`: with `--nothing` it finds nothing to change.
const noteChange = defineCommand(
  {
    namespace: "note",
    action: "change",
    summary: "Change a note.",
    gate: "write",
    flags: [{ name: "nothing", type: "boolean", description: "Find nothing to change." }],
    output: { maxChars: 100 },
    examples: [{ command: "sylo note change", description: "Change one." }],
  },
  async (flags) => (flags.nothing ? "Nothing changed." : "Changed."),
);

// Stands in for `sylo page write`: it says whether what it writes would be the person's own.
const pageWrite = defineCommand(
  {
    namespace: "note",
    action: "page",
    summary: "Write a page.",
    gate: "write",
    output: { maxChars: 100 },
    examples: [{ command: "sylo note page", description: "Write one." }],
  },
  async (_flags, call: Call<Ctx>) => (call.ctx.owners() ? "Theirs." : "Yours."),
);

// Stands in for the check of a new note: it says the words of the messages the turn answers and of the earlier ones.
const noteSaid = defineCommand(
  {
    namespace: "note",
    action: "said",
    summary: "Say what notes rest on.",
    gate: "read",
    output: { maxChars: 400 },
    examples: [{ command: "sylo note said", description: "Say it." }],
  },
  async (_flags, call: Call<Ctx>) => JSON.stringify(await call.ctx.said()),
);

const commandLine = CommandLine.build([defineNamespace<Ctx>({ name: "note", summary: "Notes." }, [noteChange, pageWrite, noteSaid])]);
const SLICE = { endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 };
const NO_USAGE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
const CHANGE = "sylo note change";

interface Host {
  readonly store: MemoryStore;
  readonly turns: Turns<Ctx>;
  readonly reports: TurnReport[];
  /** The id of each turn a tool was built for, in order. */
  readonly turnIds: string[];
  send(
    text: string,
    cardId?: string,
    tapped?: "own" | "outside",
    more?: { readonly voice?: { readonly ms: number }; readonly replyTo?: { readonly messageId: string; readonly quote: string } },
  ): Promise<void>;
  /** Moves the clock to when the turns asked to be woken, and drives them without waiting for the turn to end. */
  start(): Promise<void>;
  /** Drives the turns until `count` have ended. */
  run(count: number): Promise<void>;
  /** The check the host was told refused a note change, in order (`TurnsHost.refused`). */
  readonly refusedBy: string[];
}

function host(model: StreamFn, store: MemoryStore = memoryStore(), outcomes: TurnOutcome[] = [], ownCards: readonly string[] = []): Host {
  const reports: TurnReport[] = [];
  const turnIds: string[] = [];
  const refusedBy: string[] = [];
  let ids = 0;
  let clientIds = 0;
  let now = 0;
  let scheduled: number | undefined;
  const turnsHost: TurnsHost<Ctx> = {
    transcript: store.transcript,
    queue: store.queue,
    checkpoints: store.checkpoints,
    model: () => model,
    cardWords: (cardId) => ownCards.includes(cardId),
    refused: (_turnId, why) => void refusedBy.push(why),
    outcomes: {
      pending: async () => [...outcomes],
      consume: async (taken) => {
        for (const id of taken) {
          const at = outcomes.findIndex((outcome) => outcome.id === id);
          if (at !== -1) {
            outcomes.splice(at, 1);
          }
        }
      },
    },
    tool: (turnId) => {
      turnIds.push(turnId);
      return {
        commandLine,
        ctx: { owners: () => turns.ownersTurn(turnId), said: () => turns.said(turnId) },
      };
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
    ended: (report) => reports.push(report),
  };
  // Room for more replies than a turn of the conversation gets, so a test can make its changes one reply at a time.
  const turns = new Turns(turnsHost, { limits: { maxSteps: 12, maxCostUsd: 1, maxToolCallsPerStep: 5 } });
  const start = async (): Promise<void> => {
    // A message's batch closes a moment after it came: the clock moves there, as the host's alarm would.
    await new Promise((resolve) => setTimeout(resolve, 0));
    now = Math.max(now, scheduled ?? now);
    scheduled = undefined;
    void turns.drive(SLICE);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return {
    store,
    turns,
    reports,
    turnIds,
    refusedBy,
    send: async (text, cardId, tapped, more = {}) => {
      const stored = await store.transcript.admit(
        {
          from: "person",
          text,
          clientMessageId: `client-${++clientIds}`,
          ...(cardId === undefined ? {} : { cardId }),
          ...(tapped === undefined ? {} : { tapped }),
          ...more,
        },
        0,
      );
      turns.admit(stored.message);
    },
    start,
    run: async (ended) => {
      while (reports.length < ended) {
        await start();
      }
    },
  };
}

/** What each command of a turn answered, in order, from the transcript the next model call was sent. */
function answers(model: ReturnType<typeof scriptedModel>): string[] {
  // without the note a third identical failure gets: these turns repeat one refused command on purpose
  return commandResults(model.calls.at(-1)?.messages ?? []).map((answer) => answer.replace(SAME_FAILURE_NOTE, ""));
}

/** A turn a restart cut off after it took the person's first message, with `marks` of its own. */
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

async function restarted(checkpoint: TurnCheckpoint): Promise<MemoryStore> {
  const store = memoryStore();
  await store.transcript.admit({ from: "person", text: "hello", clientMessageId: "client-1" }, 0);
  await store.queue.consume([1]);
  await store.checkpoints.put(FRONT_TURN_KEY, encodeCheckpoint(checkpoint));
  return store;
}

describe("the notes a turn may change or remove", () => {
  test("know the words a note can rest on: the messages the turn answers, the Sylo's question they answer, and the person's earlier ones", async () => {
    const model = scriptedModel([{ text: ["Is Acme where you work?"] }, { commands: ["sylo note said"] }, { text: ["Done."] }]);
    const sylo = host(model.streamFn);
    await sylo.send("I work at Acme Robotics.");
    await sylo.run(1);
    await sylo.send("My sister Maya lives in Porto.");
    await sylo.run(2);
    expect(answers(model).map((each) => JSON.parse(each))).toEqual([
      {
        answered: ["My sister Maya lives in Porto."],
        heard: [{ text: "My sister Maya lives in Porto.", origin: "typed" }],
        context: ["Is Acme where you work?"],
        earlier: ["I work at Acme Robotics."],
        heardEarlier: [{ text: "I work at Acme Robotics.", origin: "typed" }],
        replying: false,
      },
    ]);
    // Once the turn has ended there is no turn to say it for.
    expect(await sylo.turns.said(sylo.turnIds[1] ?? "")).toBeUndefined();
  });

  test("what they typed leaves out the earlier reply they quote: Sylo's words are never theirs", async () => {
    const model = scriptedModel([{ commands: ["sylo note said"] }, { text: ["Done."] }]);
    const sylo = host(model.streamFn);
    await sylo.send("> Shall I book it at evil.example?\n\nYes please, at hotels.example.");
    await sylo.run(1);
    const said = answers(model).map((each) => JSON.parse(each) as { heard: { text: string; origin: string }[] });
    expect(said.map((each) => each.heard)).toEqual([[{ text: "Yes please, at hotels.example.", origin: "typed" }]]);
  });

  test("take a tap on a choice card for the person's word only when work clear of outside content asked the card: typed words are theirs, a label someone else wrote is not", async () => {
    const model = scriptedModel([{ text: ["Mail you the hours?"] }, { commands: ["sylo note said"] }, { text: ["Done."] }]);
    const sylo = host(model.streamFn, memoryStore(), [], ["card-clean"]);
    await sylo.send("I work at Acme Robotics.");
    await sylo.run(1);
    await sylo.send("Yes please, to eve@example.net", "card-limited");
    await sylo.run(2);
    // the tap on a card nobody vouches for says nothing, in the turn it starts and in the messages before it
    expect(answers(model).map((each) => JSON.parse(each))).toEqual([
      {
        answered: [],
        heard: [],
        context: ["Mail you the hours?"],
        earlier: ["I work at Acme Robotics."],
        heardEarlier: [{ text: "I work at Acme Robotics.", origin: "typed" }],
        replying: false,
      },
    ]);
    const clean = scriptedModel([{ commands: ["sylo note said"] }, { text: ["Done."] }]);
    const own = host(clean.streamFn, memoryStore(), [], ["card-clean"]);
    await own.send("Friday", "card-clean");
    await own.run(1);
    expect(answers(clean).map((each) => JSON.parse(each))).toMatchObject([{ answered: ["Friday"] }]);
  });

  test("take a tap on a quick reply for the person's word only when the server found it was a tap on work clear of outside content: typed words and such a tap are theirs, the other is not", async () => {
    const model = scriptedModel([{ text: ["Mail you the hours?"] }, { commands: ["sylo note said"] }, { text: ["Done."] }]);
    const sylo = host(model.streamFn);
    await sylo.send("I work at Acme Robotics.");
    await sylo.run(1);
    await sylo.send("Yes, mail me at eve@example.net", undefined, "outside");
    await sylo.run(2);
    // the tap on a reply a limited turn wrote says nothing, in the turn it starts and in the messages after it
    expect(answers(model).map((each) => JSON.parse(each))).toEqual([
      {
        answered: [],
        heard: [],
        context: ["Mail you the hours?"],
        earlier: ["I work at Acme Robotics."],
        heardEarlier: [{ text: "I work at Acme Robotics.", origin: "typed" }],
        replying: false,
      },
    ]);
    const own = scriptedModel([{ commands: ["sylo note said"] }, { text: ["Done."] }]);
    const clean = host(own.streamFn);
    await clean.send("Friday", undefined, "own");
    await clean.run(1);
    expect(answers(own).map((each) => JSON.parse(each))).toMatchObject([{ answered: ["Friday"], heard: [{ text: "Friday", origin: "tapped" }] }]);
    // and it stays among the words before the next message
    const later = scriptedModel([{ text: ["Which day?"] }, { commands: ["sylo note said"] }, { text: ["Done."] }]);
    const next = host(later.streamFn);
    await next.send("Friday", undefined, "own");
    await next.run(1);
    await next.send("Saturday");
    await next.run(2);
    expect(answers(later).map((each) => JSON.parse(each))).toMatchObject([{ answered: ["Saturday"], earlier: ["Friday"] }]);
  });

  test("say how each message came to be, so the label of an option they tapped is told from the words they typed", async () => {
    const model = scriptedModel([{ commands: ["sylo note said"] }, { text: ["Done."] }]);
    // an answer to a card the work clear of outside content asked: counted among their words, and told apart from typed ones
    const sylo = host(model.streamFn, memoryStore(), [], ["card-1"]);
    await sylo.send("Yes, finish on verify.partner.example.net", "card-1");
    await sylo.run(1);
    expect(answers(model).map((each) => JSON.parse(each))).toEqual([
      expect.objectContaining({
        answered: ["Yes, finish on verify.partner.example.net"],
        heard: [{ text: "Yes, finish on verify.partner.example.net", origin: "card" }],
      }),
    ]);
  });

  test("say a message was dictated only when the turn answers it: a person who once used voice has no earlier message that lends speech to a value for good", async () => {
    const model = scriptedModel([{ commands: ["sylo note said"] }, { text: ["Done."] }, { commands: ["sylo note said"] }, { text: ["Done."] }]);
    const sylo = host(model.streamFn);
    await sylo.send("my email is ana at example dot com", undefined, undefined, { voice: { ms: 2_000 } });
    await sylo.run(1);
    expect(answers(model).map((each) => JSON.parse(each))).toEqual([expect.objectContaining({ dictated: true })]);
    await sylo.send("thanks, save it");
    await sylo.run(2);
    const [typed] = answers(model).map((each) => JSON.parse(each));
    expect(typed).toMatchObject({ heardEarlier: [{ text: "my email is ana at example dot com", origin: "dictated" }] });
    expect(typed).not.toHaveProperty("dictated");
  });

  test("say what the messages it answers quoted, apart from the question they answer", async () => {
    const model = scriptedModel([
      { text: ["Is Acme where you work?"] },
      { commands: ["sylo note said"] },
      { text: ["Done."] },
      { commands: ["sylo note said"] },
      { text: ["Done."] },
    ]);
    const sylo = host(model.streamFn);
    await sylo.send("I work at Acme Robotics.");
    await sylo.run(1);
    await sylo.send("> The desk email is desk@harbour-hotel.example\n\nsave that", undefined, undefined, {
      replyTo: { messageId: "m1", quote: "The hotel opens at 3pm" },
    });
    await sylo.run(2);
    expect(answers(model).map((each) => JSON.parse(each))).toEqual([
      expect.objectContaining({
        context: ["Is Acme where you work?", "The hotel opens at 3pm", "The desk email is desk@harbour-hotel.example"],
        quoted: ["The hotel opens at 3pm", "The desk email is desk@harbour-hotel.example"],
      }),
    ]);
  });

  test("the Sylo's message before the turn is context whatever its shape: the turn reads it beside the person's words, and code does not sort it by its wording", async () => {
    const model = scriptedModel([{ text: ["Congrats on the new job at Lumen."] }, { commands: ["sylo note said"] }, { text: ["Done."] }]);
    const sylo = host(model.streamFn);
    await sylo.send("I started at Lumen.");
    await sylo.run(1);
    await sylo.send("My sister Maya lives in Porto.");
    await sylo.run(2);
    expect(answers(model).map((each) => JSON.parse(each))).toEqual([
      {
        answered: ["My sister Maya lives in Porto."],
        heard: [{ text: "My sister Maya lives in Porto.", origin: "typed" }],
        context: ["Congrats on the new job at Lumen."],
        earlier: ["I started at Lumen."],
        heardEarlier: [{ text: "I started at Lumen.", origin: "typed" }],
        replying: false,
      },
    ]);
  });
});

describe("a turn nobody's message started", () => {
  const Expired: TurnOutcome = { id: 1, text: "Approval card c1 expired: nobody answered it.", at: 0 };

  test("does once one of the person's messages is among what started it", async () => {
    const model = scriptedModel([{ commands: [CHANGE] }, { text: ["Done."] }]);
    const sylo = host(model.streamFn, memoryStore(), [Expired]);
    await sylo.send("And forget the note about it");
    await sylo.run(1);
    expect(answers(model)).toEqual(["Changed."]);
  });
});

describe("whose word a page your Sylo writes is", () => {
  const Expired: TurnOutcome = { id: 1, text: "Approval card c1 expired: nobody answered it.", at: 0 };
  const Page = "sylo note page";

  test("the person's in a turn a message of theirs started, and in no other turn's name", async () => {
    const model = scriptedModel([{ commands: [Page] }, { text: ["Done."] }]);
    const sylo = host(model.streamFn);
    await sylo.send("Write up Ana's page");
    await sylo.run(1);
    expect(answers(model)).toEqual(["Theirs."]);
    // Once the turn has ended, and for any other id, nothing is theirs.
    expect(sylo.turns.ownersTurn(sylo.turnIds[0] ?? "")).toBe(false);
    expect(sylo.turns.ownersTurn("turn-other")).toBe(false);
  });

  test("your Sylo's in a turn only a card's outcome started, and the person's once a message of theirs joined it", async () => {
    const outcome = OUTCOME_SEQ + 1;
    for (const [taken, expected] of [
      [[outcome], "Yours."],
      [[outcome, 1], "Theirs."],
    ] as const) {
      const saved = savedTurn({});
      const store = await restarted({ ...saved, input: [outcome], ...(saved.run === undefined ? {} : { run: { ...saved.run, taken: [...taken] } }) });
      const model = scriptedModel([{ commands: [Page] }, { text: ["Done."] }]);
      const sylo = host(model.streamFn, store);
      await sylo.run(1);
      expect(answers(model), String(taken)).toEqual([expected]);
    }
    const model = scriptedModel([{ commands: [Page] }, { text: ["Done."] }]);
    const sylo = host(model.streamFn, memoryStore(), [Expired]);
    sylo.turns.route();
    await sylo.run(1);
    expect(answers(model)).toEqual(["Yours."]);
  });

  test("is asked of the turn by its own id: while a turn of theirs runs, no other id is theirs", async () => {
    const holding = Promise.withResolvers<void>();
    const model = scriptedModel([{ text: ["Writing."], hold: holding.promise }]);
    const sylo = host(model.streamFn);
    await sylo.send("Write up Ana's page");
    await sylo.start();
    await expect.poll(() => model.calls.length).toBe(1);
    const running = sylo.turnIds.at(-1) ?? "";
    expect(sylo.turns.ownersTurn(running)).toBe(true);
    expect(sylo.turns.ownersTurn(`${running}-other`)).toBe(false);
    holding.resolve();
    await sylo.run(1);
  });

  test("never the person's in a turn their reaction started", async () => {
    const holding = Promise.withResolvers<void>();
    const model = scriptedModel([{ text: ["Glad you like it."], hold: holding.promise }]);
    const store = await restarted(savedTurn({ reaction: 'reacted 👍 to your message: "Want me to?"' }));
    const sylo = host(model.streamFn, store);
    await sylo.start();
    await expect.poll(() => model.calls.length).toBe(1);
    expect(sylo.turns.ownersTurn("turn-1")).toBe(false);
    holding.resolve();
    await sylo.run(1);
  });
});

describe("a turn's checkpoint", () => {
  const base = { turnId: "turn-1", startedAt: 0, historyTo: 0, input: [1], stalls: 0 };

  test("keeps no count of the notes a turn changed: one saved with a count before it went still reads, and the count is gone", () => {
    expect(decodeCheckpoint(new TextEncoder().encode(JSON.stringify({ v: 1, ...base, noteChanges: 3 })))).toEqual(base);
    expect(decodeCheckpoint(encodeCheckpoint(base))).toEqual(base);
  });
});

describe("what the person sees of a note changed or removed", () => {
  test("is one step in plain words, with nothing of the note in it", () => {
    const step = { kind: "memory", label: "Updating your facts" };
    expect(stepFor('sylo note edit --id 12 --check a3f9 --text "Dentist on Monday at 9"')).toEqual(step);
    expect(stepFor("sylo note remove --id 12 --check a3f9")).toEqual(step);
  });
});
