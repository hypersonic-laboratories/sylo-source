// biome-ignore-all lint/security/noSecrets: the words and clocks below are made up for the tests.
// A picture asked for in lab is made in the chat turn (the plan marks it `picture`, an answer, never a task with a page), and drawing one takes far longer than the
// 10 s a command may hold a turn: about 25 s from words, a minute for a clip. Let go of at the hold, the turn wrote a "still drawing it" message and the picture
// came later in a turn of its own. The turn now waits for a picture up to its own hold (`RunLimits.makeHoldMs`), and the one reply carries it.
// Real `Turns` with lab's message way and intake, a scripted model, the real tool, and holds scaled down to real milliseconds.
import { type Call, defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import { ManualsRead } from "@sylo/cli/run";
import type { DeltaFrame, MessageFrame } from "@sylo/protocol/client/frames";
import { describe, expect, test, vi } from "vitest";
import { FRONT_CALL_HOLD_MS, FRONT_TURN_LIMITS, type RunLimits, type StreamFn } from "./agent-run.ts";
import { Turns } from "./chats.ts";
import { INTAKE_INSTRUCTION } from "./intake.ts";
import { LOOP_TURNS_OPTIONS } from "./loop-ways.ts";
import { InFlightCommands, type LateCommand, MAKE_CALL_HOLD_MS, syloAgentTool } from "./sylo-tool.ts";
import { type ModelCall, memoryStore, type Scripted, scriptedModel } from "./testing.ts";
import { type TurnReport, type TurnsHost, withCallHold } from "./turns.ts";

interface Ctx {
  readonly ran: string[];
}

/** The real hold, scaled: a command not done in this long is let go of; a picture is waited on this much longer. */
const HOLD_MS = 40;
const MAKE_HOLD_MS = 3_000;
/** How long the picture takes to draw: past the plain hold, inside the picture's. */
const DRAW_MS = 300;
const PICTURE = "Made picture p1 (a horse in a field). They see it under your next message.";

const imageMake = defineCommand(
  {
    namespace: "image",
    action: "make",
    summary: "Draw a picture.",
    gate: "write",
    flags: [{ name: "prompt", type: "string", description: "What to draw.", required: true, maxLength: 400 }],
    output: { maxChars: 200 },
    examples: [{ command: 'sylo image make --prompt "A horse"', description: "A picture." }],
  },
  async (flags, call: Call<Ctx>) => {
    call.ctx.ran.push(`image make ${flags.prompt}`);
    await new Promise((resolve) => setTimeout(resolve, DRAW_MS));
    return PICTURE;
  },
);

const taskStart = defineCommand(
  {
    namespace: "task",
    action: "start",
    summary: "Start a task.",
    gate: "write",
    flags: [
      { name: "title", type: "string", description: "Title.", maxLength: 80 },
      { name: "brief", type: "string", description: "Brief.", maxLength: 600 },
      { name: "page", type: "boolean", description: "A page." },
    ],
    output: { maxChars: 200 },
    examples: [{ command: 'sylo task start --title "Links" --brief "Find them."', description: "Start one." }],
  },
  async (flags, call: Call<Ctx>) => {
    call.ctx.ran.push(`task start ${flags.title}`);
    return "Started: t1";
  },
);

/** A write as slow as the picture, which is no picture. */
const noteAdd = defineCommand(
  {
    namespace: "note",
    action: "add",
    summary: "Keep a note.",
    gate: "write",
    flags: [{ name: "text", type: "string", description: "The note.", required: true, maxLength: 400 }],
    output: { maxChars: 100 },
    examples: [{ command: 'sylo note add --text "x"', description: "A note." }],
  },
  async (flags, call: Call<Ctx>) => {
    call.ctx.ran.push(`note add ${flags.text}`);
    await new Promise((resolve) => setTimeout(resolve, DRAW_MS));
    return "Kept.";
  },
);

const commandLine = CommandLine.build([
  defineNamespace<Ctx>({ name: "image", summary: "Pictures." }, [imageMake]),
  defineNamespace<Ctx>({ name: "task", summary: "Tasks." }, [taskStart]),
  defineNamespace<Ctx>({ name: "note", summary: "Notes." }, [noteAdd]),
]);

const MAKE = 'sylo image make --prompt "A horse in a field"';
const NOTE = 'sylo note add --text "Mira likes tea"';
const ACK = "I'll make a picture of a horse.";
const HORSE = { words: "generate a picture of a horse", wants: "made", picture: true, route: "answer" };

function planText(ack: string, items: readonly object[]): readonly string[] {
  const json = JSON.stringify({ ack, items });
  const cut = Math.floor(json.length / 2);
  return [json.slice(0, cut), json.slice(cut)];
}

const isIntake = (context: { readonly messages: readonly unknown[]; readonly systemPrompt?: string }): boolean =>
  (context.systemPrompt ?? JSON.stringify(context.messages[0])).includes(INTAKE_INSTRUCTION.slice(0, 40));

/** One model for the turn: the intake call answered from `intake`, every other call from `run`. */
function pair(intake: readonly Scripted[], run: readonly Scripted[]) {
  const intakeModel = scriptedModel(intake, undefined, { answersIntake: true });
  const runModel = scriptedModel(run);
  const streamFn: StreamFn = (model, context, options) => {
    if (isIntake(context)) {
      return intakeModel.streamFn(model, context, options);
    }
    return runModel.streamFn(model, context, options);
  };
  return { streamFn, run: runModel.calls as ModelCall[] };
}

function rig(streamFn: StreamFn, limits: RunLimits) {
  const store = memoryStore();
  const frames: (DeltaFrame | MessageFrame)[] = [];
  const reports: TurnReport[] = [];
  const ran: string[] = [];
  let now = 0;
  let scheduled: number | undefined;
  let routing = false;
  let nextId = 0;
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
    driveAt: (at) => {
      scheduled = at;
      routing = false;
    },
    routeAt: (at) => {
      scheduled = at;
      routing = true;
    },
    starved: () => {},
    ended: (report) => {
      reports.push(report);
    },
    workLedger: { digest: async () => ({ text: "" }), settled: async () => undefined },
  };
  const lab = LOOP_TURNS_OPTIONS;
  const turns = new Turns(host, { ...lab, limits });
  const drive = async (): Promise<void> => {
    await expect.poll(() => scheduled).toBeDefined();
    now = Math.max(now, scheduled ?? now);
    scheduled = undefined;
    if (routing) {
      turns.route();
    }
    void turns.drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 });
  };
  return {
    ran,
    reports,
    scheduled: () => scheduled,
    send: async (text: string): Promise<void> => {
      const stored = await store.transcript.admit({ from: "person", text, clientMessageId: "client-1" }, now);
      turns.admit(stored.message);
    },
    drive,
    committed: () => frames.flatMap((frame) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : [])),
  };
}

const seen = (call: ModelCall | undefined): string => JSON.stringify(call?.messages ?? []);
const LIMITS: RunLimits = { ...FRONT_TURN_LIMITS, callHoldMs: HOLD_MS, makeHoldMs: MAKE_HOLD_MS };

describe("a picture asked for in lab", () => {
  test("lab's turn waits on a picture past the plain hold, up to the picture's own deadline", () => {
    const limits = LOOP_TURNS_OPTIONS.limits;
    expect(limits?.makeHoldMs).toBe(MAKE_CALL_HOLD_MS);
    // the edge gives a picture 90 s (`PICTURE_TIMEOUT_MS`): about 25 s from words, 18 s to change one, a clip about a minute
    expect(MAKE_CALL_HOLD_MS).toBe(90_000);
    // every turn the person waits on has the plain hold capped at 10 s; the picture's hold goes through it untouched
    expect(limits).toBeDefined();
    const held = withCallHold({ limits: limits ?? FRONT_TURN_LIMITS });
    expect(held.limits.callHoldMs).toBe(FRONT_CALL_HOLD_MS);
    expect(held.limits.makeHoldMs).toBe(MAKE_CALL_HOLD_MS);
  });

  test("a picture that takes longer than the plain hold is one reply with the picture: no task, no in-between message, one model call after it", async () => {
    const model = pair([{ text: planText(ACK, [HORSE]) }], [{ commands: [MAKE] }, { text: ["Here's your horse."] }, { text: ["Never said."] }]);
    const sylo = rig(model.streamFn, LIMITS);
    await sylo.send("generate a picture of a horse");
    await sylo.drive();
    await expect.poll(() => sylo.reports.length, { timeout: 5_000 }).toBe(1);
    expect(sylo.ran).toEqual(["image make A horse in a field"]);
    expect(model.run).toHaveLength(2);
    // the model read the picture itself, never that it was still going
    expect(seen(model.run[1])).toContain("Made picture p1");
    expect(seen(model.run[1])).not.toContain("still_running");
    expect(sylo.committed()).toEqual(["Here's your horse."]);
    // nothing comes after it: no late result, no turn of its own
    await new Promise((resolve) => setTimeout(resolve, DRAW_MS));
    expect(sylo.scheduled()).toBeUndefined();
    expect(model.run).toHaveLength(2);
    expect(sylo.committed()).toEqual(["Here's your horse."]);
  });

  test("without the picture's hold the same picture is let go of at the plain hold, and the turn answers before it exists (the bug)", async () => {
    const model = pair([{ text: planText(ACK, [HORSE]) }], [{ commands: [MAKE] }, { text: ["Still drawing it."] }, { text: ["Here's your horse."] }]);
    const { makeHoldMs: _none, ...plain } = LIMITS;
    const sylo = rig(model.streamFn, plain);
    await sylo.send("generate a picture of a horse");
    await sylo.drive();
    await expect.poll(() => sylo.reports.length, { timeout: 5_000 }).toBe(1);
    expect(seen(model.run[1])).toContain("still_running");
    expect(seen(model.run[1])).not.toContain("Made picture p1");
    expect(sylo.committed()).toEqual(["Still drawing it."]);
  });

  test("a command that is no picture is still let go of at the plain hold, whatever the picture's hold", async () => {
    const model = pair(
      [{ text: planText("Saving it.", [{ words: "remember Mira likes tea", wants: "done", route: "answer" }]) }],
      [{ commands: [NOTE] }, { text: ["Saving it."] }, { text: ["Never said."] }],
    );
    const sylo = rig(model.streamFn, LIMITS);
    await sylo.send("remember Mira likes tea");
    await sylo.drive();
    await expect.poll(() => model.run.length, { timeout: 5_000 }).toBeGreaterThanOrEqual(2);
    expect(seen(model.run[1])).toContain("still_running");
  });
});

describe("the picture's hold, command by command", () => {
  /** Commands that end when the test says: a picture, a clip and a note. */
  function toolRig() {
    const ends: Record<string, PromiseWithResolvers<string>> = {};
    const waits = (name: string) => async (): Promise<string> => {
      ends[name] = Promise.withResolvers<string>();
      return ends[name].promise;
    };
    const one = (namespace: string, action: string, gate: "write" | "read", name: string) =>
      defineCommand(
        {
          namespace,
          action,
          summary: name,
          gate,
          flags: [{ name: "prompt", type: "string", description: "x", maxLength: 100 }],
          output: { maxChars: 100 },
          examples: [{ command: `sylo ${namespace} ${action} --prompt "x"`, description: name }],
        },
        waits(name),
      );
    const line = CommandLine.build([
      defineNamespace<Ctx>({ name: "image", summary: "Pictures." }, [one("image", "make", "write", "picture"), one("image", "list", "read", "list")]),
      defineNamespace<Ctx>({ name: "video", summary: "Clips." }, [one("video", "make", "write", "clip")]),
      defineNamespace<Ctx>({ name: "note", summary: "Notes." }, [one("note", "add", "write", "note")]),
    ]);
    const steers = new Set<() => void>();
    const late: LateCommand[] = [];
    const tool = syloAgentTool({ commandLine: line, ctx: { ran: [] } }, new ManualsRead(), {
      hold: {
        holdMs: FRONT_CALL_HOLD_MS,
        makeHoldMs: MAKE_CALL_HOLD_MS,
        steerAfterMs: 2_000,
        inflight: new InFlightCommands(),
        steered: (listener) => {
          steers.add(listener);
          return () => steers.delete(listener);
        },
        late: (each) => void late.push(each),
      },
    });
    let ids = 0;
    const run = (command: string) => {
      const answer: { error?: string | undefined; done: boolean } = { done: false };
      void tool.execute(`call-${++ids}`, { command }, new AbortController().signal).then((result) => {
        answer.error = (result.details as { readonly error?: string } | undefined)?.error;
        answer.done = true;
      });
      return answer;
    };
    const steer = (): void => {
      for (const listener of steers) {
        listener();
      }
    };
    return { run, ends, late, steer };
  }

  test("a picture and a clip hold the turn up to the picture's hold; a note and a read are let go of at the plain hold", async () => {
    vi.useFakeTimers();
    try {
      for (const command of ['sylo image make --prompt "a horse"', 'sylo video make --prompt "a horse running"']) {
        const { run } = toolRig();
        const answer = run(command);
        await vi.advanceTimersByTimeAsync(MAKE_CALL_HOLD_MS - 1);
        expect(answer.done, command).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(answer, command).toMatchObject({ done: true, error: "still_running" });
      }
      for (const command of ['sylo note add --prompt "tea"', 'sylo image list --prompt "x"']) {
        const { run } = toolRig();
        const answer = run(command);
        await vi.advanceTimersByTimeAsync(FRONT_CALL_HOLD_MS);
        expect(answer, command).toMatchObject({ done: true, error: "still_running" });
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("a picture that ends inside its hold is the call's own answer, and a message of theirs still lets the turn go on at once", async () => {
    vi.useFakeTimers();
    try {
      const quick = toolRig();
      const answer = quick.run('sylo image make --prompt "a horse"');
      await vi.advanceTimersByTimeAsync(25_000);
      quick.ends.picture?.resolve("Made picture p1.");
      await vi.advanceTimersByTimeAsync(0);
      expect(answer).toMatchObject({ done: true, error: undefined });
      expect(quick.late).toEqual([]);
      const steered = toolRig();
      const held = steered.run('sylo image make --prompt "a horse"');
      await vi.advanceTimersByTimeAsync(5_000);
      steered.steer();
      await vi.advanceTimersByTimeAsync(0);
      expect(held).toMatchObject({ done: true, error: "still_running" });
    } finally {
      vi.useRealTimers();
    }
  });
});
