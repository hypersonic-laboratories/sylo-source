import type { CommandGate } from "@sylo/cli/autonomy";
import { type Call, defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import { MAX_TEXT } from "@sylo/protocol/client/frames";
import { describe, expect, test } from "vitest";
import {
  type AgentRunOptions,
  type AgentRunResult,
  FRONT_TURN_LIMITS,
  outcomeMessages,
  type RunInput,
  type RunLimits,
  type RunSlice,
  type RunState,
  startAgentRun,
} from "./agent-run.ts";
import { decodeCheckpoint, encodeCheckpoint } from "./checkpoint.ts";
import { recordedWords } from "./person-record.ts";
import type { Committed, PersonRecord, SyloMessage } from "./store.ts";
import { type ScriptedModel, scriptedModel, textOf } from "./testing.ts";

interface Services {
  readonly ran: string[];
  readonly keys: (string | undefined)[];
  /** Runs inside `time now`, as the command runs. */
  during?: () => void;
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
  async (_flags, call: Call<Services>) => {
    call.ctx.ran.push("time now");
    call.ctx.during?.();
    return "12:00";
  },
);

const testPing = defineCommand(
  {
    namespace: "test",
    action: "ping",
    summary: "Reach no one, as a consequential action would reach someone.",
    gate: "consequential",
    output: { maxChars: 100 },
    examples: [{ command: "sylo test ping", description: "Ping no one." }],
  },
  async (_flags, call: Call<Services>) => {
    call.ctx.ran.push("test ping");
    call.ctx.keys.push(call.key);
    return "Pinged.";
  },
);

const commandLine = CommandLine.build([
  defineNamespace<Services>({ name: "time", summary: "The clock." }, [timeNow]),
  defineNamespace<Services>({ name: "test", summary: "Actions that reach no one." }, [testPing]),
]);

/** A run bound to four steps with four free manual ones, as a routine's is. */

const ASK: Committed<PersonRecord> = { from: "person", text: "What's the time?", clientMessageId: "client-1", seq: 1, at: 1 };

interface Harness {
  readonly services: Services;
  readonly committed: SyloMessage[];
  readonly taken: number[];
  /** Every state the run saved, read back through the checkpoint's encoding as a restarted object reads it. */
  readonly saves: RunState[];
  readonly result: Promise<AgentRunResult>;
  readonly run: ReturnType<typeof startAgentRun>;
}

interface StartOptions {
  readonly resume?: RunState;
  readonly slice?: RunSlice;
  readonly during?: () => void;
  readonly input?: readonly RunInput[];
  readonly gate?: CommandGate;
  readonly nudge?: AgentRunOptions<Services>["nudge"];
  readonly limits?: RunLimits;
}

function start(model: ScriptedModel, options: StartOptions = {}): Harness {
  const services: Services = { ran: [], keys: [], ...(options.during === undefined ? {} : { during: options.during }) };
  const committed: SyloMessage[] = [];
  const taken: number[] = [];
  const saves: RunState[] = [];
  let ids = 0;
  const runOptions: AgentRunOptions<Services> = {
    streamFn: model.streamFn,
    systemPrompt: "You are a test.",
    history: [],
    input: options.input ?? (options.resume === undefined ? [ASK] : []),
    tool: { commandLine, ctx: services, ...(options.gate === undefined ? {} : { gate: options.gate }) },
    limits: options.limits ?? FRONT_TURN_LIMITS,
    reply: {
      send: () => undefined,
      commit: async (message) => {
        committed.push(message);
      },
      newMessageId: () => `m${++ids}`,
    },
    durable: {
      id: "turn-1",
      save: async (state) => {
        const read = decodeCheckpoint(encodeCheckpoint({ turnId: "turn-1", startedAt: 0, historyTo: 0, input: [1], stalls: 0, run: state }))?.run;
        if (read === undefined) {
          throw new Error("the checkpoint didn't read back");
        }
        saves.push(read);
      },
      ...(options.resume === undefined ? {} : { resume: options.resume }),
    },
    ...(options.slice === undefined ? {} : { slice: options.slice }),
    ...(options.nudge === undefined ? {} : { nudge: options.nudge }),
    onTaken: async (message) => {
      taken.push(message.seq);
    },
  };
  const run = startAgentRun(runOptions);
  return { services, committed, taken, saves, result: run.done, run };
}

/** The last save made while the run's newest message was a model reply whose commands were running: where a restart mid-command resumes. */
function midCommands(saves: readonly RunState[]): RunState {
  const found = saves.findLast((state) => state.messages.at(-1)?.role === "assistant" && Object.keys(state.ledger).length > 0);
  if (found === undefined) {
    throw new Error("no save was made mid-commands");
  }
  return found;
}

function lastSave(saves: readonly RunState[]): RunState {
  const last = saves.at(-1);
  if (last === undefined) {
    throw new Error("the run saved nothing");
  }
  return last;
}

function toolResults(model: ScriptedModel, call: number): string[] {
  return (model.calls[call]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
}

/** A message that fills a frame exactly, so the writer commits it as soon as more words come. */
const FIRST = `First.${".".repeat(MAX_TEXT - 6)}`;

describe("a durable run", () => {
  test("saves after the person's message, each model reply, each command and each committed message", async () => {
    const run = start(scriptedModel([{ commands: ["sylo time now"] }, { text: ["It's noon."] }]));
    expect(await run.result).toMatchObject({ outcome: "done", steps: 2, toolCalls: 1, messages: 1 });
    const shape = run.saves.map((state) => ({
      roles: state.messages.map((message) => message.role),
      ledger: Object.entries(state.ledger).map(([key, entry]) => [key, entry.outcome?.text]),
      partial: state.partial,
    }));
    expect(shape).toEqual([
      { roles: ["user"], ledger: [], partial: [] },
      { roles: ["user", "assistant"], ledger: [], partial: [] },
      { roles: ["user", "assistant"], ledger: [["turn-1:1:0", "12:00"]], partial: [] },
      { roles: ["user", "assistant", "toolResult"], ledger: [], partial: [] },
      { roles: ["user", "assistant", "toolResult"], ledger: [], partial: ["It's noon."] },
      { roles: ["user", "assistant", "toolResult", "assistant"], ledger: [], partial: [] },
    ]);
    expect(run.saves.at(-1)).toMatchObject({ taken: [1], steps: 2, toolCalls: 1, committed: 1, answered: true });
    // Taken off the queue only once saved.
    expect(run.taken).toEqual([1]);
  });

  test("resumed after its commands ran, it serves the saved reply again: no command runs twice, and the model carries on", async () => {
    const first = start(scriptedModel([{ commands: ["sylo time now", "sylo time now"] }, { text: ["Done."] }]));
    await first.result;
    expect(first.services.ran).toEqual(["time now", "time now"]);
    const model = scriptedModel([{ text: ["It's noon."] }]);
    const resumed = start(model, { resume: midCommands(first.saves) });
    expect(await resumed.result).toMatchObject({ outcome: "done", steps: 2, toolCalls: 2, messages: 1, answered: true });
    expect(resumed.services.ran).toEqual([]);
    expect(model.calls).toHaveLength(1);
    expect(toolResults(model, 0)).toEqual(["12:00", "12:00"]);
    expect(resumed.committed.map((message) => message.text)).toEqual(["It's noon."]);
  });

  test("resumed after a check's commands, it still knows what the person has: the model is told, and its silence stands", async () => {
    const check = (text: string): { note: string; stands: boolean } | undefined => (text.startsWith("Noon") ? { note: "Check it.", stands: true } : undefined);
    const first = start(scriptedModel([{ text: ["Noon, I think."] }, { commands: ["sylo time now"] }, { text: [] }]), { nudge: check });
    await first.result;
    const saved = first.saves.findLast((state) => state.messages.at(-1)?.role === "toolResult" && state.committed === 1 && !state.answered);
    expect(saved).toMatchObject({ told: ["Noon, I think."], stood: true });
    const model = scriptedModel([{ text: [] }]);
    const resumed = start(model, { resume: saved as RunState });
    expect(await resumed.result).toMatchObject({ outcome: "done", answered: true });
    const notes = (model.calls[0]?.messages ?? []).filter((message) => message.role === "system").map(textOf);
    expect(notes.some((note) => note.startsWith("They have already read this from you in this turn:"))).toBe(true);
    expect(resumed.committed).toEqual([]);
  });

  test("a command a restart cut off before its outcome was saved isn't run again: the model hears it may have run", async () => {
    const first = start(scriptedModel([{ commands: ["sylo time now", "sylo time now"] }, { text: ["Done."] }]));
    await first.result;
    const saved = midCommands(first.saves);
    const model = scriptedModel([{ text: ["One of those may not have finished."] }]);
    const resumed = start(model, { resume: { ...saved, ledger: { ...saved.ledger, "turn-1:1:1": {} } } });
    await resumed.result;
    expect(resumed.services.ran).toEqual([]);
    const [kept, cut] = toolResults(model, 0);
    expect(kept).toBe("12:00");
    expect(cut).toMatch(/^error interrupted: /);
  });

  test("a command a restart cut off while it waited on the person's yes isn't run again: the model hears it did nothing", async () => {
    const first = start(scriptedModel([{ commands: ["sylo time now", "sylo time now"] }, { text: ["Done."] }]));
    await first.result;
    const saved = midCommands(first.saves);
    // As the checkpoint keeps it: written and read back.
    const waiting = { ...saved, ledger: { ...saved.ledger, "turn-1:1:1": { asking: true } } } as const;
    const read = decodeCheckpoint(encodeCheckpoint({ turnId: "turn-1", startedAt: 0, historyTo: 0, input: [1], stalls: 0, run: waiting }))?.run;
    expect(read?.ledger["turn-1:1:1"]).toEqual({ asking: true });
    const model = scriptedModel([{ text: ["That one wasn't done."] }]);
    const resumed = start(model, { resume: read ?? waiting });
    await resumed.result;
    expect(resumed.services.ran).toEqual([]);
    const [kept, cut] = toolResults(model, 0);
    expect(kept).toBe("12:00");
    expect(cut).toBe(
      "error expired: A restart cut this command off while it waited for the person's yes, so it did nothing.\nhint: Tell them it wasn't done, and run it again only if they ask.",
    );
  });

  test("a command waiting on the person's yes is saved as waiting, and as started again once they say yes, before it runs", async () => {
    const yes = Promise.withResolvers<void>();
    let asked = false;
    const gate: CommandGate = async (_call, _signal, asking) => {
      await asking?.();
      asked = true;
      await yes.promise;
      return undefined;
    };
    const run = start(scriptedModel([{ commands: ["sylo time now"] }, { text: ["It's noon."] }]), { gate });
    await expect.poll(() => asked).toBe(true);
    const waiting = lastSave(run.saves);
    const waited = run.saves.length;
    expect(waiting.ledger).toEqual({ "turn-1:1:0": { asking: true } });
    yes.resolve();
    await run.result;
    expect(run.services.ran).toEqual(["time now"]);
    // The save made between the yes and the handler: a restart there may have run it.
    expect(run.saves[waited]?.ledger).toEqual({ "turn-1:1:0": {} });
    // Resumed from the save made while it waited: the model hears it did nothing, and it doesn't run.
    const model = scriptedModel([{ text: ["That wasn't done."] }]);
    const resumed = start(model, { resume: waiting });
    await resumed.result;
    expect(resumed.services.ran).toEqual([]);
    expect(toolResults(model, 0)[0]).toMatch(/^error expired: A restart cut this command off while it waited/);
  });

  test("a consequential action runs once for its key, which its handler gets; a resumed run keeps the manuals it read", async () => {
    const first = start(scriptedModel([{ commands: ["sylo help test ping"] }, { commands: ["sylo test ping"] }, { text: ["Pinged them."] }]));
    await first.result;
    expect(first.services.ran).toEqual(["test ping"]);
    expect(first.services.keys).toEqual(["turn-1:2:0"]);
    // Cut off after the action ran: its recorded outcome is served, and it doesn't run again.
    const again = scriptedModel([{ text: ["Pinged them."] }]);
    const replayed = start(again, { resume: midCommands(first.saves) });
    await replayed.result;
    expect(replayed.services.ran).toEqual([]);
    expect(toolResults(again, 0).at(-1)).toBe("Pinged.");
    // Cut off before it started: it runs, under the same key, without being refused for an unread manual.
    const beforeIt = first.saves.findLast(
      (state) => state.steps === 2 && state.messages.at(-1)?.role === "assistant" && Object.keys(state.ledger).length === 0,
    );
    if (beforeIt === undefined) {
      throw new Error("no save before the action started");
    }
    const fresh = start(scriptedModel([{ text: ["Pinged them."] }]), { resume: beforeIt });
    await fresh.result;
    expect(fresh.services.ran).toEqual(["test ping"]);
    expect(fresh.services.keys).toEqual(["turn-1:2:0"]);
  });

  test("a reply a restart cut off mid-stream carries on after the messages it had committed", async () => {
    // A reply is one message, so a first message that is committed while the reply goes on is one that filled a frame.
    const first = start(scriptedModel([{ text: [FIRST, "Second half"], stall: true }]));
    await expect.poll(() => first.committed.length).toBe(1);
    const saved = lastSave(first.saves);
    first.run.stop();
    expect(saved).toMatchObject({ partial: [FIRST], committed: 1, steps: 0 });
    const model = scriptedModel([{ text: ["The rest."] }]);
    const resumed = start(model, { resume: saved });
    expect(await resumed.result).toMatchObject({ outcome: "done", steps: 1, messages: 2 });
    expect(resumed.committed.map((message) => message.text)).toEqual(["The rest."]);
    const sent = JSON.stringify(model.calls[0]?.messages);
    expect(sent).toContain("<resumed>");
    expect(sent).toContain(FIRST);
  });

  test("a run whose slice runs low yields after a step, and carries on from its save in the next slice", async () => {
    let now = 0;
    const slice: RunSlice = { endsAt: 1000, reserveMs: 500, now: () => now };
    const first = start(scriptedModel([{ commands: ["sylo time now"] }, { text: ["Too late for this slice."] }]), {
      slice,
      during: () => {
        now = 600;
      },
    });
    expect(await first.result).toMatchObject({ outcome: "yielded", steps: 1, toolCalls: 1 });
    const saved = lastSave(first.saves);
    expect(saved.messages.map((message) => message.role)).toEqual(["user", "assistant", "toolResult"]);
    const model = scriptedModel([{ text: ["It's noon."] }]);
    const next = start(model, { resume: saved, slice: { endsAt: 10_000, reserveMs: 500, now: () => now } });
    expect(await next.result).toMatchObject({ outcome: "done", steps: 2 });
    expect(toolResults(model, 0)).toEqual(["12:00"]);
  });

  test("a slice that ends mid-call cuts the call off and yields; the next slice makes the call again after what was committed", async () => {
    const slice: RunSlice = { endsAt: Date.now() + 50, reserveMs: 0, now: () => Date.now() };
    const first = start(scriptedModel([{ text: ["Partly"], stall: true }]), { slice });
    expect(await first.result).toMatchObject({ outcome: "yielded", steps: 0, messages: 1 });
    expect(first.committed.map((message) => message.text)).toEqual(["Partly"]);
    const model = scriptedModel([{ text: ["And the rest."] }]);
    const next = start(model, { resume: lastSave(first.saves) });
    expect(await next.result).toMatchObject({ outcome: "done", steps: 1, messages: 2 });
    expect(JSON.stringify(model.calls[0]?.messages)).toContain("Partly");
  });
});

describe("what a command's record in the ledger saves", () => {
  /** The saves that held command `key` as started (no outcome yet) and as finished (its outcome kept): each one a write of the whole checkpoint. */
  const marks = (saves: readonly RunState[], key: string) => ({
    started: saves.filter((state) => state.ledger[key] !== undefined && state.ledger[key].outcome === undefined && state.ledger[key].asking !== true).length,
    finished: saves.filter((state) => state.ledger[key]?.outcome !== undefined).length,
  });

  test("a command that only reads saves no start of its own: a restart in it runs it again, as it changed nothing", async () => {
    const run = start(scriptedModel([{ commands: ["sylo time now"] }, { text: ["It's noon."] }]));
    await run.result;
    expect(run.services.ran).toEqual(["time now"]);
    expect(marks(run.saves, "turn-1:1:0")).toEqual({ started: 0, finished: 1 });
  });

  test("a consequential command still saves its start and its end", async () => {
    const run = start(scriptedModel([{ commands: ["sylo help test ping"] }, { commands: ["sylo test ping"] }, { text: ["Pinged them."] }]));
    await run.result;
    expect(run.services.ran).toEqual(["test ping"]);
    expect(marks(run.saves, "turn-1:2:0")).toEqual({ started: 1, finished: 1 });
  });
});

describe("a card's outcome a durable run takes", () => {
  const Outcome: RunInput = {
    seq: 2 ** 40 + 1,
    text: "approved: The person approved sylo test ping on their device. Result:\nPinged.",
    at: 2,
    kind: "outcome",
  };

  test("is saved with the call made in the model's place, and a restart before the model read it calls the model to read it", async () => {
    const first = start(scriptedModel([{ text: ["Pinged."] }]), { input: [Outcome] });
    await first.result;
    expect(first.taken).toEqual([Outcome.seq]);
    // No save ends on the call alone: the first holds the call and its outcome, as the model reads them.
    expect(first.saves.map((state) => state.messages.map((message) => message.role))[0]).toEqual(["assistant", "toolResult"]);
    const read = first.saves.find((state) => state.messages.at(-1)?.role === "toolResult");
    if (read === undefined) {
      throw new Error("no save held the outcome");
    }
    const model = scriptedModel([{ text: ["Pinged."] }]);
    const resumed = start(model, { resume: { ...read, steps: 4 } });
    expect(await resumed.result).toMatchObject({ outcome: "done", answered: true });
    expect(toolResults(model, 0)).toEqual([Outcome.text]);
  });

  test("a save that ends on the call alone drops it: the outcome it was for is still its caller's", async () => {
    const [call] = outcomeMessages(Outcome);
    const model = scriptedModel([{ text: ["It's noon."] }]);
    const state: RunState = {
      messages: [{ role: "user", content: recordedWords(ASK), timestamp: 1 }, call],
      taken: [1],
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
    const resumed = start(model, { resume: state });
    expect(await resumed.result).toMatchObject({ outcome: "done", answered: true });
    expect(model.calls[0]?.messages.map((message) => message.role)).toEqual(["system", "user"]);
    expect(resumed.services.ran).toEqual([]);
  });
});

describe("a save its host asks for", () => {
  test("is written in order with the run's own while it runs, and writes nothing once the run has ended", async () => {
    const holding = Promise.withResolvers<void>();
    const run = start(scriptedModel([{ text: ["One moment."], hold: holding.promise }]));
    await expect.poll(() => run.saves.length).toBeGreaterThan(0);
    const before = run.saves.length;
    // While it runs: saved, as the run stands.
    expect(await run.run.save()).toBe(true);
    expect(run.saves).toHaveLength(before + 1);
    expect(run.saves.at(-1)).toEqual(run.saves.at(-2));
    holding.resolve();
    await run.result;
    // Once it has ended, its checkpoint is its host's to end or remove: a save now would write over that.
    const ended = run.saves.length;
    expect(await run.run.save()).toBe(false);
    expect(run.saves).toHaveLength(ended);
  });
});

describe("a turn's checkpoint", () => {
  const base = { turnId: "turn-1", startedAt: 0, historyTo: 0, input: [1], stalls: 0 };

  test("keeps what makes a turn a reaction turn, that it reacted, that it hands on, and the turn handed on to", () => {
    const marks = [{ reaction: 'reacted 👍 to your message: "Want me to?"' }, { reacted: true }, { handOff: true }, { handedOn: "(They reacted.)" }] as const;
    for (const mark of marks) {
      expect(decodeCheckpoint(encodeCheckpoint({ ...base, ...mark }))).toEqual({ ...base, ...mark });
    }
    const all = { ...base, reaction: "reacted 👍", reacted: true, handOff: true } as const;
    expect(decodeCheckpoint(encodeCheckpoint(all))).toEqual(all);
    // One written before these existed reads as a turn the person's message started.
    expect(decodeCheckpoint(encodeCheckpoint(base))).toEqual(base);
  });

  test.for([{ reaction: 1 }, { reaction: null }, { reacted: false }, { reacted: "yes" }, { handOff: 1 }, { handedOn: true }])(
    "is unreadable with %o, never read as some other turn",
    (planted) => {
      const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, ...base, ...planted }));
      expect(decodeCheckpoint(bytes)).toBeUndefined();
    },
  );
});
