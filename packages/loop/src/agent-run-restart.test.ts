import { type Call, defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import type { DeltaFrame } from "@sylo/protocol/client/frames";
import { describe, expect, test } from "vitest";
import { type AgentRunOptions, firstRequest, type RunInput, type RunLimits, type RunState, startAgentRun } from "./agent-run.ts";
import { FirstCall, type SpeculateReport } from "./first-call.ts";
import type { SyloMessage } from "./store.ts";
import { type Scripted, scriptedModel, textOf, usage } from "./testing.ts";

// A message of the person's that reaches a chat turn while its model call has shown them nothing ends that call unseen and has it asked again with the message in
// view (`AgentRunOptions.restartsOnSteer`): "actually make it Friday", sent while the turn was thinking, got the answer for Thursday
// and then a second turn. A call that has begun (a word, a command being written), a command that is running, and every run without the option go on as they did.

interface Services {
  readonly ran: string[];
  /** What a `cal find` waits for before it answers, when the test holds one. */
  hold?: Promise<void>;
}

const DAY = { name: "day", type: "string", description: "The day.", maxLength: 40 } as const;
const find = defineCommand(
  {
    namespace: "cal",
    action: "find",
    summary: "Finds a free hour on a day.",
    gate: "read",
    flags: [DAY],
    output: { maxChars: 200 },
    examples: [{ command: "sylo cal find --day thursday", description: "Find." }],
  },
  async (flags, call: Call<Services>) => {
    call.ctx.ran.push(`cal find ${String(flags.day)}`);
    await call.ctx.hold;
    return `${String(flags.day)} is free at 3.`;
  },
);
const commandLine = CommandLine.build([defineNamespace<Services>({ name: "cal", summary: "The calendar." }, [find])]);

const LIMITS: RunLimits = { maxSteps: 8, maxCostUsd: 1, maxToolCallsPerStep: 3 };
const FIND_THURSDAY = "sylo cal find --day thursday";
const FIND_FRIDAY = "sylo cal find --day friday";
const THURSDAY = "Thursday at 3 works.";
const FRIDAY = "Friday at 3 works.";

const person = (seq: number, text: string): RunInput => ({ seq, text, at: seq, own: text });
const said = (committed: readonly SyloMessage[]): string[] => committed.map((message) => ("text" in message ? String(message.text) : ""));

/** A promise and what settles it, for a reply or a command the test lets go of when it chooses. */
function gate(): { readonly held: Promise<void>; readonly open: () => void } {
  let open = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { held, open };
}

/** Waits for `met`, a turn of the event loop at a time: the run and the scripted model move on microtasks and timers of their own. */
async function until(met: () => boolean): Promise<void> {
  for (let turns = 0; turns < 500 && !met(); turns += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  expect(met()).toBe(true);
}

function harness(replies: readonly Scripted[], overrides: Partial<AgentRunOptions<Services>> = {}) {
  const deltas: DeltaFrame[] = [];
  const committed: SyloMessage[] = [];
  const taken: number[] = [];
  const saves: RunState[] = [];
  const services: Services = { ran: [] };
  const model = scriptedModel(replies);
  let next = 0;
  const options: AgentRunOptions<Services> = {
    streamFn: model.streamFn,
    systemPrompt: "You're the person's Sylo.",
    history: [],
    input: [person(1, "Find me an hour on Thursday")],
    tool: { commandLine, ctx: services },
    limits: LIMITS,
    speaks: "always",
    reply: {
      send: (frame) => deltas.push(frame),
      commit: async (message) => {
        committed.push(message);
      },
      newMessageId: () => `m${++next}`,
    },
    durable: { id: "turn-1", save: async (state) => void saves.push(state) },
    onTaken: async (input) => void taken.push(input.seq),
    ...overrides,
  };
  return { options, model, services, committed, deltas, taken, saves };
}

/** What the person said in a call, in order: the user messages the model read. */
const asked = (call: { readonly messages: readonly Parameters<typeof textOf>[0][] } | undefined): string[] =>
  (call?.messages ?? []).flatMap((message) => (message?.role === "user" ? [textOf(message)] : []));

const LAB = { restartsOnSteer: true as const };
const FRIDAY_ASK = person(2, "Actually make it Friday");

describe("a message that arrives while the turn's model call has shown nothing (lab)", () => {
  test("ends that call unseen and asks again with the message in view: one reply, for what they mean now", async () => {
    const turn = harness(
      [
        { stall: true, usage: usage(0.002) },
        { text: [FRIDAY], usage: usage(0.003) },
      ],
      LAB,
    );
    const run = startAgentRun(turn.options);
    await until(() => turn.model.calls.length === 1);
    expect(run.steer([FRIDAY_ASK])).toBe(true);
    const result = await run.done;
    expect(result).toMatchObject({ outcome: "done", answered: true, steps: 1, messages: 1 });
    // the call for Thursday was ended, and only that call: the run went on
    expect(turn.model.calls[0]?.options?.signal?.aborted).toBe(true);
    expect(turn.model.calls[1]?.options?.signal?.aborted).toBe(false);
    expect(turn.model.calls).toHaveLength(2);
    expect(asked(turn.model.calls[1])).toEqual(["Find me an hour on Thursday", "Actually make it Friday"]);
    // nothing stands where the call that was let go of was: the model reads its own turn's messages and no reply of its own
    expect(turn.model.calls[1]?.messages.filter((message) => message.role === "assistant")).toEqual([]);
    expect(said(turn.committed)).toEqual([FRIDAY]);
    // one message on the person's screen, under one id, and no frame of a reply that was never written
    expect(new Set(turn.deltas.map((frame) => frame.messageId))).toEqual(new Set(["m1"]));
    // the message left the queue for this turn, so no second turn answers it
    expect(turn.taken).toEqual([1, 2]);
    // what the call that was let go of used is the run's too
    expect(result.usage.costUsd).toBeCloseTo(0.005);
    expect(result.usage.input).toBe(200);
  });

  test("keeps nothing of the call it let go of in what the run saves, so a restart carries on from the person's messages", async () => {
    const turn = harness([{ stall: true }, { text: [FRIDAY] }], LAB);
    const run = startAgentRun(turn.options);
    await until(() => turn.model.calls.length === 1);
    run.steer([FRIDAY_ASK]);
    await run.done;
    const last = turn.saves.at(-1);
    expect(last?.taken).toEqual([1, 2]);
    expect(last?.messages.map((message) => message.role)).toEqual(["user", "user", "assistant"]);
    // every save in between held the person's messages and no reply: a restart then asks the step again, with both in view
    for (const save of turn.saves) {
      expect(save.messages.filter((message) => message.role === "assistant" && message.content.length === 0)).toEqual([]);
    }
  });

  test("an object reset right after the call was let go of carries on with both messages in view, and asks once", async () => {
    const turn = harness([{ stall: true }, { stall: true }], LAB);
    const run = startAgentRun(turn.options);
    await until(() => turn.model.calls.length === 1);
    run.steer([FRIDAY_ASK]);
    await until(() => turn.model.calls.length === 2);
    // what was saved as the step was asked again: both messages taken, and no reply
    const kept = turn.saves.at(-1);
    expect(kept?.messages.map((message) => message.role)).toEqual(["user", "user"]);
    run.stop();
    await run.done;
    const again = harness([{ text: [FRIDAY] }], { ...LAB, input: [person(1, "Find me an hour on Thursday"), FRIDAY_ASK] });
    await startAgentRun({ ...again.options, durable: { id: "turn-1", save: async () => undefined, resume: { ...(kept as RunState), stopped: false } } }).done;
    expect(again.model.calls).toHaveLength(1);
    expect(asked(again.model.calls[0])).toEqual(["Find me an hour on Thursday", "Actually make it Friday"]);
    expect(said(again.committed)).toEqual([FRIDAY]);
  });

  test("a call that was thinking towards a command never runs it", async () => {
    const thinking = gate();
    const turn = harness([{ hold: thinking.held, commands: [FIND_THURSDAY] }, { commands: [FIND_FRIDAY] }, { text: [FRIDAY] }], LAB);
    const run = startAgentRun(turn.options);
    await until(() => turn.model.calls.length === 1);
    run.steer([FRIDAY_ASK]);
    // the provider's reply lands after the call was let go of: nothing of it is read
    thinking.open();
    await run.done;
    expect(turn.services.ran).toEqual(["cal find friday"]);
    expect(turn.model.calls).toHaveLength(3);
    expect(said(turn.committed)).toEqual([FRIDAY]);
  });

  test("three messages in a row restart three times, and the reply reads all of them: no count of restarts ends the person's say", async () => {
    const turn = harness([{ stall: true }, { stall: true }, { stall: true }, { commands: [FIND_FRIDAY] }, { text: ["Friday at 3, with Ana."] }], LAB);
    const run = startAgentRun(turn.options);
    await until(() => turn.model.calls.length === 1);
    run.steer([FRIDAY_ASK]);
    await until(() => turn.model.calls.length === 2);
    run.steer([person(3, "And invite Ana")]);
    await until(() => turn.model.calls.length === 3);
    run.steer([person(4, "In the afternoon")]);
    await until(() => turn.model.calls.length >= 4);
    expect(asked(turn.model.calls[3])).toEqual(["Find me an hour on Thursday", "Actually make it Friday", "And invite Ana", "In the afternoon"]);
    await run.done;
    expect(turn.services.ran).toEqual(["cal find friday"]);
    expect(said(turn.committed)).toEqual(["Friday at 3, with Ana."]);
    expect(turn.taken).toEqual([1, 2, 3, 4]);
  });

  test("two messages handed over together restart once", async () => {
    const turn = harness([{ stall: true }, { text: [FRIDAY] }], LAB);
    const run = startAgentRun(turn.options);
    await until(() => turn.model.calls.length === 1);
    run.steer([FRIDAY_ASK, person(3, "And invite Ana")]);
    await run.done;
    expect(turn.model.calls).toHaveLength(2);
    expect(asked(turn.model.calls[1])).toEqual(["Find me an hour on Thursday", "Actually make it Friday", "And invite Ana"]);
  });

  test("a card's outcome restarts nothing: only the person's own words do", async () => {
    const thinking = gate();
    const turn = harness([{ hold: thinking.held, commands: [FIND_THURSDAY] }, { text: [THURSDAY] }], LAB);
    const run = startAgentRun(turn.options);
    await until(() => turn.model.calls.length === 1);
    run.steer([{ seq: 2, text: "approved", at: 2, kind: "outcome" }]);
    expect(turn.model.calls[0]?.options?.signal?.aborted).toBe(false);
    thinking.open();
    await run.done;
    expect(turn.services.ran).toEqual(["cal find thursday"]);
  });

  test("a message the run already holds, handed over again beside a card's outcome, restarts nothing", async () => {
    const thinking = gate();
    const turn = harness([{ hold: thinking.held, commands: [FIND_THURSDAY] }, { text: [THURSDAY] }], LAB);
    const run = startAgentRun(turn.options);
    await until(() => turn.model.calls.length === 1);
    run.steer([person(1, "Find me an hour on Thursday"), { seq: 2, text: "approved", at: 2, kind: "outcome" }]);
    expect(turn.model.calls[0]?.options?.signal?.aborted).toBe(false);
    thinking.open();
    await run.done;
    expect(turn.services.ran).toEqual(["cal find thursday"]);
  });

  test("a message handed over after the step was asked again, before its call opened, is in view for that call: the call without it is never made", async () => {
    // the run takes the first message it was let go of for (`onTaken`), and the second arrives then: pi has already looked for messages
    let run: ReturnType<typeof startAgentRun> | undefined;
    const turn = harness([{ stall: true, usage: usage(0.002) }, { text: ["Friday at 3, with Ana."] }], LAB);
    const taken: number[] = [];
    const options = {
      ...turn.options,
      onTaken: async (input: RunInput) => {
        taken.push(input.seq);
        if (input.seq === 2) {
          run?.steer([person(3, "And invite Ana")]);
        }
      },
    };
    run = startAgentRun(options);
    await until(() => turn.model.calls.length === 1);
    run.steer([FRIDAY_ASK]);
    const result = await run.done;
    // two calls reached the model: the one let go of, and the one with all three messages
    expect(turn.model.calls).toHaveLength(2);
    expect(asked(turn.model.calls[1])).toEqual(["Find me an hour on Thursday", "Actually make it Friday", "And invite Ana"]);
    expect(said(turn.committed)).toEqual(["Friday at 3, with Ana."]);
    expect(taken).toEqual([1, 2, 3]);
    // the call that was never made cost nothing
    expect(result.usage.costUsd).toBeCloseTo(0.002);
    expect(result.steps).toBe(1);
  });

  test("a call let go of that takes the run over its ceiling ends in the wrap-up call, which reads the message and answers it", async () => {
    const turn = harness([{ stall: true, usage: usage(0.02) }, { text: [FRIDAY] }], {
      ...LAB,
      limits: { ...LIMITS, maxCostUsd: 0.01 },
    });
    const run = startAgentRun(turn.options);
    await until(() => turn.model.calls.length === 1);
    run.steer([FRIDAY_ASK]);
    const result = await run.done;
    expect(result).toMatchObject({ wrapUp: "cost", answered: true, messages: 1 });
    expect(turn.model.calls).toHaveLength(2);
    expect(asked(turn.model.calls[1]).slice(0, 2)).toEqual(["Find me an hour on Thursday", "Actually make it Friday"]);
    expect(turn.model.calls[1]?.messages.filter((message) => message.role === "assistant")).toEqual([]);
    expect(said(turn.committed)).toEqual([FRIDAY]);
    expect(turn.taken).toEqual([1, 2]);
  });

  test("a stop while the call is out still stops the run", async () => {
    const turn = harness([{ stall: true }], LAB);
    const run = startAgentRun(turn.options);
    await until(() => turn.model.calls.length === 1);
    run.stop();
    const result = await run.done;
    expect(result.outcome).toBe("stopped");
    expect(turn.model.calls).toHaveLength(1);
    expect(said(turn.committed)).toEqual([]);
  });
});

describe("a message that arrives once the reply has begun, or while a command runs", () => {
  test("after the first words the call goes on, in lab as in the default mode: the reply stands and the message waits for the next turn", async () => {
    for (const overrides of [LAB, {}]) {
      const rest = gate();
      const turn = harness([{ text: [THURSDAY], hold: rest.held }], overrides);
      const run = startAgentRun(turn.options);
      await until(() => turn.deltas.length > 0);
      expect(run.steer([FRIDAY_ASK])).toBe(true);
      expect(turn.model.calls[0]?.options?.signal?.aborted).toBe(false);
      rest.open();
      await run.done;
      expect(turn.model.calls).toHaveLength(1);
      expect(said(turn.committed)).toEqual([THURSDAY]);
      // never read by this run: it stays with the caller, whose next turn answers it
      expect(turn.taken).toEqual([1]);
    }
  });

  test("while a command runs the message is read with its result, in lab as in the default mode", async () => {
    for (const overrides of [LAB, {}]) {
      const command = gate();
      const turn = harness([{ commands: [FIND_THURSDAY] }, { text: [FRIDAY] }], overrides);
      turn.services.hold = command.held;
      const run = startAgentRun(turn.options);
      await until(() => turn.services.ran.length === 1);
      run.steer([FRIDAY_ASK]);
      command.open();
      await run.done;
      expect(turn.model.calls).toHaveLength(2);
      expect(turn.model.calls[1]?.messages.map((message) => message.role)).toEqual(["system", "user", "assistant", "toolResult", "user"]);
      expect(turn.services.ran).toEqual(["cal find thursday"]);
      expect(said(turn.committed)).toEqual([FRIDAY]);
    }
  });
});

describe("the default mode", () => {
  test("lets go of no call: a message that arrives while it thinks is read after the step it was thinking towards", async () => {
    const thinking = gate();
    const turn = harness([{ hold: thinking.held, commands: [FIND_THURSDAY] }, { text: [THURSDAY] }]);
    const run = startAgentRun(turn.options);
    await until(() => turn.model.calls.length === 1);
    run.steer([FRIDAY_ASK]);
    expect(turn.model.calls[0]?.options?.signal?.aborted).not.toBe(true);
    thinking.open();
    await run.done;
    expect(turn.services.ran).toEqual(["cal find thursday"]);
    expect(turn.model.calls).toHaveLength(2);
    expect(turn.model.calls[1]?.messages.map((message) => message.role)).toEqual(["system", "user", "assistant", "toolResult", "user"]);
  });

  test("hands its calls the signal it always did, and no other", async () => {
    const turn = harness([{ text: [THURSDAY] }]);
    const lab = harness([{ text: [THURSDAY] }], LAB);
    await startAgentRun(turn.options).done;
    await startAgentRun(lab.options).done;
    // the request is the same in both: what a call that may be let go of adds is its own signal, which is no part of a request
    const bytes = (call: (typeof turn.model.calls)[number] | undefined): string => JSON.stringify({ ...call?.options, signal: undefined, wire: call?.wire });
    expect(bytes(lab.model.calls[0])).toBe(bytes(turn.model.calls[0]));
  });
});

describe("a turn whose first call was made ahead", () => {
  test("lets go of that call too: it is ended, and the step is asked again of the run's own model with the message in view", async () => {
    const turn = harness([{ text: [FRIDAY] }], LAB);
    const early = scriptedModel([{ stall: true }]);
    const reports: SpeculateReport[] = [];
    const first = new FirstCall(early.streamFn, (report) => reports.push(report));
    const request = await firstRequest(turn.options);
    expect(request).toBeDefined();
    first.start(request as NonNullable<typeof request>);
    await until(() => early.calls.length === 1);
    const run = startAgentRun({ ...turn.options, first });
    await until(() => reports.length === 1);
    expect(reports[0]?.outcome).toBe("adopted");
    run.steer([FRIDAY_ASK]);
    await run.done;
    expect(first.signal.aborted).toBe(true);
    expect(turn.model.calls).toHaveLength(1);
    expect(asked(turn.model.calls[0])).toEqual(["Find me an hour on Thursday", "Actually make it Friday"]);
    expect(said(turn.committed)).toEqual([FRIDAY]);
  });
});
