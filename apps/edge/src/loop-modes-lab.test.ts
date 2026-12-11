import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { isIntakeCall, type ScriptedModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { PROTOCOL_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holdClock, releaseClock } from "./test-clock.ts";
import { connect } from "./test-device.ts";
import { isReply, replied } from "./test-replied.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({
  turnModel: () => model.streamFn,
  labelModel: () => undefined,
}));

const WAIT_MS = 20_000;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };

// The clock is held for each test: the prompts these tests compare are made from the time, to the minute.
beforeEach(() => holdClock());

afterEach(() => {
  releaseClock();
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

interface Sent {
  /** The model, the system prompt, the tools and every message, as the text they would be on the wire. */
  readonly body: string;
  readonly options: { readonly reasoning?: unknown; readonly maxTokens?: unknown; readonly toolChoice?: unknown };
}

/**
 * The model, scripted, with everything it is sent kept call by call. What differs between any two runs is evened out: a message's own `timestamp`, which is the clock's (held, so the prompt's time is
 * the same), the ids the object makes at random (a task's, in the result of the command that started it), and the
 * thinking pi stamps on each reply it replays, which the options below show.
 */
function recordingModel(replies: Parameters<typeof scriptedModel>[0]): ScriptedModel & { readonly sent: Sent[] } {
  const scripted = scriptedModel(replies);
  const sent: Sent[] = [];
  const streamFn: StreamFn = (modelArg, context, options) => {
    // The intake call (a turn in lab reads the person's words first) is no step of the turn: it is answered with nothing and is not kept.
    if (isIntakeCall(context.messages)) {
      return scripted.streamFn(modelArg, context, options);
    }
    const body = JSON.stringify({ model: modelArg, context })
      .replace(/"timestamp":\d+/g, '"timestamp":0')
      .replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?\b/g, "(an id)")
      .replace(/"thinkingLevel":"[a-z]+"/g, '"thinkingLevel":"(a level)"');
    const { reasoning, maxTokens, toolChoice } = options ?? {};
    sent.push({ body, options: { reasoning, maxTokens, toolChoice } });
    return scripted.streamFn(modelArg, context, options);
  };
  return { streamFn, calls: scripted.calls, sent };
}

/**
 * One turn that reads the notes and starts a task, and the task, which reads them too: everything each sent the model.
 */
async function turnAndTask(name: string) {
  const device = await connect(name, modes);
  await device.open(0, PROTOCOL_MINOR);
  const turnHeld = Promise.withResolvers<void>();
  const taskHeld = Promise.withResolvers<void>();
  const conversation = recordingModel([
    { commands: ["sylo note list"], hold: turnHeld.promise },
    { commands: ["sylo task start --title 'Hours' --brief 'Find the opening hours.'"] },
    { text: ["On it."] },
  ]);
  const task = recordingModel([{ commands: ["sylo note list"], hold: taskHeld.promise }, { text: ["Open nine to five."] }]);
  model.streamFn = splitModel(conversation, task);
  device.send({ type: "send", clientMessageId: "m-1", text: "Find the opening hours, and what notes do I have?" });

  await vi.waitFor(() => expect(conversation.calls.length).toBeGreaterThan(0), { timeout: WAIT_MS });
  turnHeld.resolve();
  await vi.waitFor(() => expect(task.calls.length).toBeGreaterThan(0), { timeout: WAIT_MS });
  taskHeld.resolve();
  await replied(device, "On it.");
  await device.until((frame) => frame.type === "run_end", WAIT_MS);
  // The task's own reply tells them, and no turn of the conversation follows it.
  await replied(device, "Open nine to five.");
  await vi.waitFor(() => expect(conversation.calls).toHaveLength(3), { timeout: WAIT_MS });
  return { turn: conversation, task };
}

const bodies = (sent: readonly Sent[]): string[] => sent.map((each) => each.body);
const optionsOf = (sent: readonly Sent[]): Sent["options"][] => sent.map((each) => each.options);

/** Lines of each place's text in the loop's prompt and in lab's, as a body holds them. */
const LOOP_CONVERSATION = "Keep this chat free";
const LAB_CONVERSATION = "What you give a task is the task's";
const LAB_TASK = "You're doing one job for your Sylo";
/** The note the loop's chat turn reads once a task it started is on its way, so it says so and stops. */
const HANDED_OFF = "A background task is on it, and nothing more runs in this turn";

describe("the loop in your Sylo's object", () => {
  it("has its own prompt, goes on through a task start, thinks medium in the chat and as long as it can in a task they asked for, and writes up to 64K", async () => {
    const lab = await turnAndTask("dev-me");
    expect(lab.turn.sent).toHaveLength(3);
    expect(lab.task.sent).toHaveLength(2);

    expect(bodies(lab.turn.sent).every((body) => body.includes(LAB_CONVERSATION) && !body.includes(LOOP_CONVERSATION))).toBe(true);
    expect(bodies(lab.task.sent).every((body) => body.includes(LAB_TASK))).toBe(true);
    // The turn goes on in a call like the others once its task started, and is told nothing to say so and stop.
    expect(bodies(lab.turn.sent).some((body) => body.includes(HANDED_OFF))).toBe(false);
    expect(optionsOf(lab.turn.sent).map((each) => each.reasoning)).toEqual(["medium", "medium", "medium"]);
    expect(optionsOf(lab.turn.sent).map((each) => each.maxTokens)).toEqual([65_536, 65_536, 65_536]);
    expect(optionsOf(lab.task.sent).map((each) => each.reasoning)).toEqual(["max", "max"]);
    expect(optionsOf(lab.task.sent).map((each) => each.maxTokens)).toEqual([65_536, 65_536]);
  }, 60_000);
});

describe("a lab chat turn that runs long, in your Sylo's object", () => {
  it("is not told 15 s in to finish or hand the rest on, starts a worker in a line to them, frees the chat, and the worker's result comes back to the same chat", async () => {
    const device = await connect("modes-lab-wait", modes);
    await device.open(0, PROTOCOL_MINOR);
    const stepHeld = Promise.withResolvers<void>();
    const taskHeld = Promise.withResolvers<void>();
    const conversation = recordingModel([
      { commands: ["sylo note list"], hold: stepHeld.promise },
      { commands: ["sylo task start --title 'Podcast' --brief 'Summarise the podcast from what is found.'"] },
      { text: ["This one is long, so it goes in the background."] },
    ]);
    const task = recordingModel([{ commands: ["sylo note list"], hold: taskHeld.promise }, { text: ["The podcast is about sleep."] }]);
    model.streamFn = splitModel(conversation, task);
    const waited = "They've been waiting a while";
    try {
      device.send({ type: "send", clientMessageId: "m-1", text: "Summarise this two hour podcast for me" });
      await vi.waitFor(() => expect(conversation.calls.length).toBe(1), { timeout: WAIT_MS });
      // The turn has run past 15 s when its first step ends.
      vi.setSystemTime(Date.now() + 16_000);
      stepHeld.resolve();
      const handed = await device.until(isReply("goes in the background"), WAIT_MS);
      // The faked clock stands still, so the rest runs on the real one.
      vi.useRealTimers();
      // The chat is free before the worker is done: the turn has ended while the worker is still held.
      await vi.waitFor(() => expect(conversation.calls).toHaveLength(3), { timeout: WAIT_MS });
      await vi.waitFor(() => expect(task.calls.length).toBeGreaterThan(0), { timeout: WAIT_MS });
      expect(task.calls).toHaveLength(1);
      taskHeld.resolve();
      const result = await device.until(isReply("The podcast is about sleep."), WAIT_MS);
      await device.until((frame) => frame.type === "run_end", WAIT_MS);
      // Lab tells no turn it has been waiting, at any call.
      expect(conversation.sent.map((each) => each.body.includes(waited))).toEqual([false, false, false]);
      // The turn reads the plain worker-started line, and no hand-off note on top of it.
      expect(conversation.sent[2]?.body).toContain("Tell them you're on it");
      expect(conversation.sent[2]?.body).not.toContain("it's going in the background");
      // The line and the result are in the one chat the person wrote in.
      expect((handed.frame as { thread?: string }).thread).toBeUndefined();
      expect((result.frame as { thread?: string }).thread).toBeUndefined();
      // The worker's own reply is the result: the conversation takes no turn to tell it.
      expect(conversation.calls).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  }, 60_000);
});

/** What the device was told by your Sylo, in order. */
const sylosSaid = (device: { readonly arrivals: readonly { readonly frame: unknown }[] }): string[] =>
  device.arrivals.flatMap(({ frame }) => {
    const each = frame as { type?: string; from?: string; text?: string };
    return each.type === "message" && each.from === "sylo" && each.text !== undefined ? [each.text] : [];
  });

describe("a lab chat turn that runs long is never cut: it runs to its end as the one run of the ask", () => {
  /** A turn held past 50 s, then four more rounds of commands and its answer, in the chat it was asked in; `thread` is that chat's side thread, or none for the main chat. */
  async function longTurn(name: string, thread: string | undefined) {
    const device = await connect(name, modes);
    await device.open(0, PROTOCOL_MINOR);
    const stepHeld = Promise.withResolvers<void>();
    const conversation = recordingModel([
      { commands: ["sylo note list"], hold: stepHeld.promise },
      { commands: ["sylo time now"] },
      { commands: ["sylo time now"] },
      { commands: ["sylo time now"] },
      { commands: ["sylo time now"] },
      { text: ["The podcast is about sleep."] },
    ]);
    model.streamFn = conversation.streamFn;
    let ticker: ReturnType<typeof setInterval> | undefined;
    try {
      device.send({ type: "send", clientMessageId: "m-1", text: "Summarise this two hour podcast for me", ...(thread === undefined ? {} : { thread }) });
      await vi.waitFor(() => expect(conversation.calls.length).toBe(1), { timeout: WAIT_MS });
      // The clock stands 50 s ahead from here on and keeps running: past the time and the rounds a move to the background used to cut a turn at.
      const skewed = Date.now() + 50_000;
      const origin = performance.now();
      vi.setSystemTime(skewed);
      ticker = setInterval(() => vi.setSystemTime(skewed + performance.now() - origin), 20);
      stepHeld.resolve();
      const result = await device.until(isReply("The podcast is about sleep."), WAIT_MS);
      return { conversation, device, result };
    } finally {
      if (ticker !== undefined) {
        clearInterval(ticker);
      }
      vi.useRealTimers();
    }
  }

  it("answers in its own message after every round: no run is started, no task card appears, and the model is called six times", async () => {
    const { conversation, device, result } = await longTurn("modes-lab-uncut", undefined);
    expect(conversation.sent).toHaveLength(6);
    expect(device.arrivals.some(({ frame }) => (frame as { type?: string }).type === "run_start")).toBe(false);
    expect(sylosSaid(device)).toEqual(["The podcast is about sleep."]);
    expect((result.frame as { thread?: string }).thread).toBeUndefined();
  }, 60_000);

  it("does the same in a side chat", async () => {
    const { conversation, device, result } = await longTurn("modes-lab-uncut-side", "side-1");
    expect(conversation.sent).toHaveLength(6);
    expect(device.arrivals.some(({ frame }) => (frame as { type?: string }).type === "run_start")).toBe(false);
    expect((result.frame as { thread?: string }).thread).toBe("side-1");
  }, 60_000);
});
