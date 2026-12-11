// biome-ignore-all lint/security/noSecrets: the words and clocks below are made up for the tests.
// A read the chat turn let go of (a slow search past the call hold) that ends after the turn had answered must not speak on its own in a mode that keeps it
// quiet (lab's): the chat's next turn reads it as context. A late act, a failed command, a turn that did not answer, and the
// default and router modes tell it as they always did. Real `Turns`, a scripted model, the real tool with a real (short) call hold.
import { type Call, CommandError, defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import type { DeltaFrame, MessageFrame } from "@sylo/protocol/client/frames";
import { describe, expect, test } from "vitest";
import { FRONT_TURN_LIMITS } from "./agent-run.ts";
import { Turns } from "./chats.ts";
import { type MemoryStore, type ModelCall, memoryStore, type Scripted, scriptedModel } from "./testing.ts";
import type { MessageTurnWay, TurnReport, TurnsHost } from "./turns.ts";

interface Ctx {
  readonly ran: string[];
}

/** What a command waits on before it answers: the test settles it when the command should end. */
interface Gate {
  readonly done: PromiseWithResolvers<string>;
}

let gates: Gate[] = [];

const gated = async (call: Call<Ctx>, name: string): Promise<string> => {
  call.ctx.ran.push(name);
  const gate = gates.shift();
  return gate === undefined ? "No gate." : gate.done.promise;
};

const webSearch = defineCommand(
  {
    namespace: "web",
    action: "search",
    summary: "Search the web.",
    gate: "read",
    flags: [{ name: "query", type: "string", description: "What to search for.", required: true, maxLength: 400 }],
    output: { maxChars: 200 },
    examples: [{ command: 'sylo web search --query "tables tonight"', description: "A search." }],
  },
  async (flags, call: Call<Ctx>) => gated(call, `web search ${flags.query}`),
);

const taskSteer = defineCommand(
  {
    namespace: "task",
    action: "steer",
    summary: "Pass something on to a task that is going.",
    gate: "write",
    flags: [
      { name: "id", type: "string", description: "The task.", maxLength: 20 },
      { name: "text", type: "string", description: "What to tell it.", maxLength: 400 },
    ],
    output: { maxChars: 100 },
    examples: [{ command: 'sylo task steer --id t1 --text "Only after 10am."', description: "Steer one." }],
  },
  async (flags, call: Call<Ctx>) => gated(call, `task steer ${flags.id}`),
);

const commandLine = CommandLine.build([
  defineNamespace<Ctx>({ name: "web", summary: "The web." }, [webSearch]),
  defineNamespace<Ctx>({ name: "task", summary: "Background tasks." }, [taskSteer]),
]);

const QUIET_WAY: MessageTurnWay = {};
/** The hold is real time: a command not done in this long is let go of. */
const HOLD_MS = 60;
const SEARCH = "sylo web search --query height";
const STEER = 'sylo task steer --id t1 --text "Later."';

interface Rig {
  readonly store: MemoryStore;
  readonly turns: Turns<Ctx>;
  readonly reports: TurnReport[];
  readonly wakes: () => number;
  readonly now: () => number;
  tick(ms: number): void;
  send(text: string, thread?: string): Promise<void>;
  release(): Promise<void>;
  ended(count: number): Promise<void>;
  committed(): string[];
  /** Waits until the held command's end was heard and the turns have settled what it caused. */
  settle(): Promise<void>;
}

function rig(streamFn: ReturnType<typeof scriptedModel>["streamFn"], way: MessageTurnWay, store: MemoryStore = memoryStore()): Rig {
  const frames: (DeltaFrame | MessageFrame)[] = [];
  const reports: TurnReport[] = [];
  const ran: string[] = [];
  let now = 0;
  let scheduled: number | undefined;
  let routing = false;
  let wakes = 0;
  let nextId = 0;
  let clientIds = 0;
  const wake = (at: number, route: boolean): void => {
    scheduled = at;
    routing = route;
    wakes += 1;
  };
  const host: TurnsHost<Ctx> = {
    transcript: store.transcript,
    queue: store.queue,
    checkpoints: store.checkpoints,
    model: () => streamFn,
    tool: () => ({ commandLine, ctx: { ran } }),
    send: (frame) => {
      if (frame.type === "delta" || frame.type === "message") {
        frames.push(frame);
      }
    },
    serialize: (task) => task(),
    turning: () => {},
    now: () => now,
    newId: () => `m${++nextId}`,
    driveAt: (at) => wake(at, false),
    routeAt: (at) => wake(at, true),
    starved: () => {},
    ended: (report) => {
      reports.push(report);
    },
  };
  const turns = new Turns(host, { limits: { ...FRONT_TURN_LIMITS, callHoldMs: HOLD_MS }, message: way });
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));
  return {
    store,
    turns,
    reports,
    wakes: () => wakes,
    now: () => now,
    tick: (ms) => {
      now += ms;
    },
    send: async (text, thread) => {
      const stored = await store.transcript.admit(
        { from: "person", text, clientMessageId: `client-${++clientIds}`, ...(thread === undefined ? {} : { thread }) },
        now,
      );
      turns.admit(stored.message);
    },
    release: async () => {
      await expect.poll(() => scheduled).toBeDefined();
      now = Math.max(now, scheduled ?? now);
      scheduled = undefined;
      if (routing) {
        turns.route();
      }
      void turns.drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 });
      await settle();
    },
    ended: (count) => expect.poll(() => reports.length).toBeGreaterThanOrEqual(count),
    committed: () => frames.flatMap((frame) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : [])),
    settle,
  };
}

const seen = (call: ModelCall | undefined): string => JSON.stringify(call?.messages ?? []);

/** A held command, and the turn that let it go: the model asks for it, is told it is still running, and answers. */
function holding(command: string, answer: string, way: MessageTurnWay, extra: readonly Scripted[] = []) {
  const gate: Gate = { done: Promise.withResolvers<string>() };
  gates = [gate];
  const model = scriptedModel([{ commands: [command] }, { text: [answer] }, ...extra]);
  return { gate, model, sylo: rig(model.streamFn, way) };
}

describe("a read that ends after its turn answered, where late reads are kept quiet", () => {
  test("L1: it starts no turn and says nothing; the next turn of the chat reads it as context and answers once", async () => {
    const { gate, model, sylo } = holding(SEARCH, "About 330 metres.", QUIET_WAY, [{ text: ["You're welcome."] }]);
    await sylo.send("How tall is the Eiffel Tower?");
    await sylo.release();
    await sylo.ended(1);
    expect(sylo.committed()).toEqual(["About 330 metres."]);
    expect(model.calls).toHaveLength(2);
    const wakes = sylo.wakes();
    gate.done.resolve("The tower is 330 metres tall, antenna included.");
    await sylo.settle();
    // The search ended after the answer: no model call, no message, no turn, no wake to start one.
    expect(model.calls).toHaveLength(2);
    expect(sylo.committed()).toEqual(["About 330 metres."]);
    expect(sylo.reports).toHaveLength(1);
    expect(sylo.wakes()).toBe(wakes);
    // The person writes again: that turn holds the result, told as context with nothing owed.
    await sylo.send("thanks");
    await sylo.release();
    await sylo.ended(2);
    expect(model.calls).toHaveLength(3);
    expect(seen(model.calls[2])).toContain("You have answered already");
    expect(seen(model.calls[2])).toContain("The tower is 330 metres tall, antenna included.");
    expect(seen(model.calls[2])).not.toContain("tell the person what it came to");
    expect(sylo.committed()).toEqual(["About 330 metres.", "You're welcome."]);
  });

  test("L1b: a read that ends while its turn still runs is told as always (steered in, or kept for the turn's end and then made quiet)", async () => {
    const gate: Gate = { done: Promise.withResolvers<string>() };
    gates = [gate];
    const answering = Promise.withResolvers<void>();
    const model = scriptedModel([{ commands: [SEARCH] }, { text: ["About 330 metres."], hold: answering.promise }]);
    const sylo = rig(model.streamFn, QUIET_WAY);
    await sylo.send("How tall is the Eiffel Tower?");
    await sylo.release();
    await expect.poll(() => model.calls.length).toBe(2);
    gate.done.resolve("330 metres.");
    await sylo.settle();
    answering.resolve();
    await sylo.ended(1);
    await sylo.settle();
    // Once the turn ended answered, whatever it left unread is quiet: a drive finds nothing to start a turn on.
    const calls = model.calls.length;
    expect((await sylo.turns.unfinished()).queued).toBe(false);
    sylo.tick(60_000);
    void sylo.turns.drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 });
    await sylo.settle();
    expect(sylo.committed()).toEqual(["About 330 metres."]);
    expect(model.calls).toHaveLength(calls);
    expect(sylo.reports).toHaveLength(1);
  });

  test("L2: an act that ends after the answer, and one that failed, start a turn: the person hears how those ended", async () => {
    // A late act that did its work.
    const acted = holding(STEER, "Passing it on.", QUIET_WAY, [{ text: ["It went through."] }]);
    await acted.sylo.send("Tell the task later");
    await acted.sylo.release();
    await acted.sylo.ended(1);
    expect(acted.model.calls).toHaveLength(2);
    acted.gate.done.resolve("Passed on to task t1.");
    await acted.sylo.release();
    await acted.sylo.ended(2);
    expect(acted.model.calls).toHaveLength(3);
    expect(seen(acted.model.calls[2])).toContain("tell the person what it came to");
    expect(acted.sylo.committed()).toEqual(["Passing it on.", "It went through."]);

    // A late act that failed (so `acted` is unset too): it is not a read, so it is told.
    const failed = holding(STEER, "Passing it on.", QUIET_WAY, [{ text: ["That did not go through."] }]);
    await failed.sylo.send("Tell the task later");
    await failed.sylo.release();
    await failed.sylo.ended(1);
    failed.gate.done.reject(new CommandError({ code: "not_found", message: "No such task.", hint: "Say so in a line." }));
    await failed.sylo.release();
    await failed.sylo.ended(2);
    expect(failed.model.calls).toHaveLength(3);
    expect(seen(failed.model.calls[2])).toContain("with an error");
    expect(failed.sylo.committed()).toEqual(["Passing it on.", "That did not go through."]);
  });

  test("L5: a quiet result waits for a turn of its own chat: the main chat's turn does not take the side chat's", async () => {
    const { gate, model, sylo } = holding(SEARCH, "About 330 metres.", QUIET_WAY, [{ text: ["Hello."] }, { text: ["Welcome."] }]);
    await sylo.send("How tall is the Eiffel Tower?", "side-1");
    await sylo.release();
    await sylo.ended(1);
    gate.done.resolve("330 metres, from the side chat.");
    await sylo.settle();
    expect(model.calls).toHaveLength(2);
    // A message in the main chat: its turn holds none of the side chat's result, and starts because of the message alone.
    await sylo.send("Hi there");
    await sylo.release();
    await sylo.ended(2);
    expect(model.calls).toHaveLength(3);
    expect(seen(model.calls[2])).not.toContain("330 metres, from the side chat.");
    // The side chat's next message gets it.
    await sylo.send("thanks", "side-1");
    await sylo.release();
    await sylo.ended(3);
    expect(model.calls).toHaveLength(4);
    expect(seen(model.calls[3])).toContain("330 metres, from the side chat.");
  });
});
