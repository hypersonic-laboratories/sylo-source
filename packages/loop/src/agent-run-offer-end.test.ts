// biome-ignore-all lint/security/noSecrets: sentences written out, which only look random.
import { type Call, CommandError, defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import { approvalText } from "@sylo/cli/output";
import type { DeltaFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  type AgentRunOptions,
  CLAIM_UNSAID,
  CLAIM_UNSAID_TURN,
  LOST_ACTION_FALLBACK,
  type RunLimits,
  type RunState,
  startAgentRun,
  UNFINISHED_PAGE_SAID,
} from "./agent-run.ts";
import { OFFER_END_ASK_MS, type OfferEndAsk } from "./offer-end.ts";
import type { PersonRecord } from "./person-record.ts";
import type { Committed, SyloMessage } from "./store.ts";
import { type Scripted, scriptedModel } from "./testing.ts";
import { NOTICES } from "./turns.ts";
import { recordOf } from "./work-history.ts";

// A closing reply that acted may end on an optional offer ("Want me to check back for its answer?"): the turn's own model says whether every question at its end is optional
// (`AgentRunOptions.offerEnd`), and a yes deletes exactly those questions before anything is written. `offerEnd` is the only lab gate (its wiring is `Turns.#claimsHeldRun` and
// `Runs.#offerEndFor`); every other gate is a fact of the run, and each has a test here that no other gate can stand in for (`PiRun.#offerEndStart`, `#closing`).

interface Services {
  readonly ran: string[];
  /** Runs while a send is under way: where a test has the person write to the run. */
  during?: () => void;
}

const SESSION_FLAG = { name: "session", type: "string", description: "The session.", maxLength: 40 } as const;
const WORDS_FLAG = { name: "text", type: "string", description: "The words, exactly as they go.", maxLength: 200 } as const;

const remoteSend = defineCommand(
  {
    namespace: "remote",
    action: "send",
    summary: "Sends words to a coding session.",
    gate: "write",
    flags: [SESSION_FLAG, WORDS_FLAG],
    output: { maxChars: 200 },
    examples: [{ command: "sylo remote send --session r1", description: "Send." }],
  },
  async (_flags, call: Call<Services>) => {
    call.ctx.ran.push("remote send");
    call.ctx.during?.();
    return "Sent.";
  },
);

const chatReact = defineCommand(
  {
    namespace: "chat",
    action: "react",
    summary: "React to their message.",
    gate: "write",
    flags: [{ name: "emoji", type: "string", description: "The reaction.", required: true, maxLength: 20 }],
    output: { maxChars: 100 },
    examples: [{ command: "sylo chat react --emoji 👍", description: "React." }],
  },
  async (_flags, call: Call<Services>) => {
    call.ctx.ran.push("chat react");
    return "Reacted.";
  },
);

// A payment as the command line answers it: a card for the person's tap, nothing gone yet.
const payBuy = defineCommand(
  {
    namespace: "pay",
    action: "buy",
    summary: "Buys something.",
    gate: "write",
    output: { maxChars: 300 },
    examples: [{ command: "sylo pay buy", description: "Buy." }],
  },
  async (_flags, call: Call<Services>) => {
    call.ctx.ran.push("pay buy");
    call.cards?.push("approval");
    return approvalText("pending");
  },
);

const timeDenied = defineCommand(
  {
    namespace: "time",
    action: "denied",
    summary: "Always held by a check.",
    gate: "write",
    output: { maxChars: 100 },
    examples: [{ command: "sylo time denied", description: "Held." }],
  },
  async (_flags, call: Call<Services>) => {
    call.ctx.ran.push("time denied");
    throw new CommandError({ code: "not_allowed", message: "Nothing was saved." });
  },
);

const commandLine = CommandLine.build([
  defineNamespace<Services>({ name: "remote", summary: "Coding sessions." }, [remoteSend]),
  defineNamespace<Services>({ name: "chat", summary: "Chat." }, [chatReact]),
  defineNamespace<Services>({ name: "pay", summary: "Payments." }, [payBuy]),
  defineNamespace<Services>({ name: "time", summary: "The clock." }, [timeDenied]),
]);

const LIMITS: RunLimits = { maxSteps: 8, maxCostUsd: 1, maxToolCallsPerStep: 3 };
const SEND = "sylo remote send --session r1 --text hello";
const PT1_HEAD = "Sent it to your Sylo4 session. It hasn't replied yet.";
const PT1 = `${PT1_HEAD} Want me to check back for its answer?`;

function person(seq: number, text: string): Committed<PersonRecord> & { readonly own: string } {
  return { from: "person", text, own: text, clientMessageId: `client-${seq}`, seq, at: seq };
}

type Offer = NonNullable<AgentRunOptions<Services>["offerEnd"]>;

/** A lab turn as the host gives it: the claim check, the hold, and the offer-end call; `lab: false` leaves out the hold. */
function run(replies: readonly Scripted[], offerEnd: Offer | undefined, overrides: Partial<AgentRunOptions<Services>> = {}, lab = true) {
  const deltas: DeltaFrame[] = [];
  const committed: SyloMessage[] = [];
  const saves: RunState[] = [];
  const services: Services = { ran: [] };
  const model = scriptedModel(replies);
  let next = 0;
  const options: AgentRunOptions<Services> = {
    streamFn: model.streamFn,
    systemPrompt: "You're the person's Sylo.",
    history: [],
    input: [person(1, "Send a test message into one of the sessions")],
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
    onTaken: async () => {},
    durable: { id: "turn-1", save: async (state: RunState) => void saves.push(state) },
    ...(lab ? { claimsActsOnly: true as const, sessionReads: true as const } : {}),
    ...(offerEnd === undefined ? {} : { offerEnd }),
    ...overrides,
  };
  return { options, model, services, committed, deltas, saves };
}

const said = (committed: readonly SyloMessage[]): string[] => committed.map((message) => ("text" in message ? String(message.text) : ""));
const streamed = (deltas: readonly DeltaFrame[]): string => JSON.stringify(deltas);

/** A call that records what it was asked and answers `answer`. */
function judge(answer: boolean | Error): { readonly offer: Offer; readonly asks: OfferEndAsk[] } {
  const asks: OfferEndAsk[] = [];
  return {
    asks,
    offer: async (ask) => {
      asks.push(ask);
      if (answer instanceof Error) {
        throw answer;
      }
      return answer;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("a reply that finished its act and ends on an optional offer", () => {
  test("a yes cuts exactly the questions: the frames, the committed message and the words the host reads afterwards all hold the trimmed head, and the call is told what it needs", async () => {
    const { offer, asks } = judge(true);
    const { options, committed, deltas, services } = run([{ commands: [SEND] }, { text: [PT1] }], offer);
    const result = await startAgentRun(options).done;
    expect(services.ran).toEqual(["remote send"]);
    expect(asks).toHaveLength(1);
    expect(asks[0]).toEqual({
      asked: ["Send a test message into one of the sessions"],
      did: ["remote send"],
      reply: PT1_HEAD,
      end: " Want me to check back for its answer?",
    });
    expect(said(committed)).toEqual([PT1_HEAD]);
    expect(streamed(deltas)).toContain("hasn't replied yet.");
    expect(streamed(deltas)).not.toContain("Want me");
    expect(result).toMatchObject({ outcome: "done", answered: true });
    // what the host reads after the turn (the standing-promise check) is the words the person has
    expect(result.standable?.text).toBe(PT1_HEAD);
  });

  test("a no, or an answer that is not a yes, leaves the reply byte for byte", async () => {
    const { offer, asks } = judge(false);
    const { options, committed } = run([{ commands: [SEND] }, { text: ["Sent it to Bob. What's Alice's email?"] }], offer);
    await startAgentRun(options).done;
    expect(asks).toHaveLength(1);
    expect(said(committed)).toEqual(["Sent it to Bob. What's Alice's email?"]);
  });

  test("G5: a payment or Vault card since the person's message closes the gate before the model is asked", async () => {
    const { offer, asks } = judge(true);
    const reply = "Sent it. Shall I go ahead with the $378 charge?";
    const { options, committed } = run([{ commands: [SEND, "sylo pay buy"] }, { text: [reply] }], offer);
    await startAgentRun(options).done;
    expect(asks).toHaveLength(0);
    expect(said(committed)).toEqual([reply]);
  });

  test("G4: a run that acted only by reacting, or by nothing, is never asked", async () => {
    const { offer, asks } = judge(true);
    const reply = "Got it, I put a thumbs up on that. Which one do you want me to send it to?";
    const first = run([{ commands: ["sylo chat react --emoji 👍"] }, { text: [reply] }], offer);
    await startAgentRun(first.options).done;
    const second = run([{ text: ["What is it you want doing?"] }], offer);
    await startAgentRun(second.options).done;
    expect(asks).toHaveLength(0);
    expect(said(first.committed)).toEqual([reply]);
    expect(said(second.committed)).toEqual(["What is it you want doing?"]);
  });

  test("an offer that is all there is of the reply is never cut", async () => {
    const { offer, asks } = judge(true);
    const { options, committed } = run([{ commands: [SEND] }, { text: ["Want me to send it?"] }], offer);
    await startAgentRun(options).done;
    expect(asks).toHaveLength(0);
    expect(said(committed)).toEqual(["Want me to send it?"]);
  });

  test("G3: a reply that streamed (the run was not holding it) is never cut, and the call is never made, whatever else would allow it", async () => {
    const { offer, asks } = judge(true);
    // offerEnd is set, the run acted and the reply is a question; only `#wholeNow` is false (no claimsHeld, speaks always): the reply streams as it is written
    const { options, committed, deltas } = run([{ commands: [SEND] }, { text: [PT1] }], offer, {}, false);
    await startAgentRun(options).done;
    expect(asks).toHaveLength(0);
    expect(said(committed)).toEqual([PT1]);
    expect(streamed(deltas)).toContain("Want me");
  });

  test("G6b: a refusal that stands (the last command was refused after a send that went through) closes the gate: the question may be needed", async () => {
    const { offer, asks } = judge(true);
    const reply = "Sent it. The other one was held. Want me to try it again?";
    const { options, committed } = run([{ commands: [SEND, "sylo time denied"] }, { text: [reply] }], offer);
    await startAgentRun(options).done;
    expect(asks).toHaveLength(0);
    expect(said(committed)).toEqual([reply]);
  });

  test("G6a: a refusal that was followed by a send that went through does not close the gate: the offer is cut", async () => {
    const { offer, asks } = judge(true);
    const { options, committed } = run([{ commands: ["sylo time denied", SEND] }, { text: [PT1] }], offer);
    await startAgentRun(options).done;
    expect(asks).toHaveLength(1);
    expect(said(committed)).toEqual([PT1_HEAD]);
  });

  test("G4: a send before the person's latest message does not license cutting the answer to it", async () => {
    const { offer, asks } = judge(true);
    const reply = "It is 17:40. Want me to check the weather as well?";
    const { options, committed, services } = run([{ commands: [SEND] }, { text: [reply] }], offer);
    let agentRun: ReturnType<typeof startAgentRun> | undefined;
    // the person writes again while the send is under way: the next reply answers that message, and the send came before it
    let written = false;
    services.during = () => {
      if (!written) {
        written = true;
        agentRun?.steer([person(2, "What time is it?")]);
      }
    };
    agentRun = startAgentRun(options);
    await agentRun.done;
    expect(services.ran).toEqual(["remote send"]);
    expect(asks).toHaveLength(0);
    expect(said(committed)).toEqual([reply]);
  });

  test("G9: the final reply of a run that ran out of steps (its wrap-up) is cut like any closing reply", async () => {
    const { offer, asks } = judge(true);
    const { options, committed } = run(
      [{ commands: [SEND] }, { commands: [SEND] }, { text: [PT1] }],
      offer,
      { limits: { ...LIMITS, maxSteps: 2 }, speaks: "answers" },
      false,
    );
    await startAgentRun(options).done;
    expect(asks).toHaveLength(1);
    expect(said(committed)).toEqual([PT1_HEAD]);
  });

  test("G8: a reply sent back for a note and answered with nothing stands as the promised words, and they are cut too", async () => {
    const { offer, asks } = judge(true);
    const nudge: NonNullable<AgentRunOptions<Services>["nudge"]> = (text) => (text.includes("Sent it") ? "Say what you did." : undefined);
    const { options, committed } = run([{ commands: [SEND] }, { text: [PT1] }, { text: [""] }], offer, { speaks: "answers", nudge }, false);
    await startAgentRun(options).done;
    // the call started on the reply as written was dropped with it; the words that stand got their own
    expect(asks.map((ask) => ask.reply)).toEqual([PT1_HEAD, PT1_HEAD]);
    expect(said(committed)).toEqual([PT1_HEAD]);
  });

  test("a call that throws, or answers after its time, leaves the reply as written", async () => {
    const thrown = judge(new Error("the model is down"));
    const first = run([{ commands: [SEND] }, { text: [PT1] }], thrown.offer);
    await startAgentRun(first.options).done;
    expect(thrown.asks).toHaveLength(1);
    expect(said(first.committed)).toEqual([PT1]);

    vi.useFakeTimers();
    const late: Offer = () => new Promise<boolean>((resolve) => setTimeout(() => resolve(true), OFFER_END_ASK_MS * 2));
    const second = run([{ commands: [SEND] }, { text: [PT1] }], late);
    const done = startAgentRun(second.options).done;
    await vi.advanceTimersByTimeAsync(OFFER_END_ASK_MS + 1);
    await done;
    expect(said(second.committed)).toEqual([PT1]);
  });
});

describe("a run that is not lab's is as it was", () => {
  test("no offerEnd, or an offerEnd without the lab hold, makes no call and writes the reply as it is", async () => {
    const { offer, asks } = judge(true);
    const plain = run([{ commands: [SEND] }, { text: [PT1] }], undefined);
    await startAgentRun(plain.options).done;
    const notLab = run([{ commands: [SEND] }, { text: [PT1] }], offer, {}, false);
    await startAgentRun(notLab.options).done;
    expect(asks).toHaveLength(0);
    expect(said(plain.committed)).toEqual([PT1]);
    expect(said(notLab.committed)).toEqual([PT1]);
  });

  test("G7: a task that speaks only its answers has its final reply cut, and a non-lab run (no offerEnd) never does", async () => {
    const { offer, asks } = judge(true);
    const { options, committed } = run([{ commands: [SEND] }, { text: [PT1] }], offer, { speaks: "answers" }, false);
    await startAgentRun(options).done;
    expect(asks).toHaveLength(1);
    expect(asks[0]?.did).toEqual(["remote send"]);
    expect(said(committed)).toEqual([PT1_HEAD]);
    const plain = run([{ commands: [SEND] }, { text: [PT1] }], undefined, { speaks: "answers" }, false);
    await startAgentRun(plain.options).done;
    expect(said(plain.committed)).toEqual([PT1]);
  });
});

describe("what the next turn reads of the run", () => {
  test("is the trimmed message: the work record keeps the commands and results alone, never the model's own words", async () => {
    const { offer } = judge(true);
    const { options, committed, saves } = run([{ commands: [SEND] }, { text: [PT1] }], offer);
    await startAgentRun(options).done;
    const last = saves.at(-1);
    expect(last).toBeDefined();
    const record = recordOf(last?.messages ?? [], { turn: "t1", at: 1, seqs: [1], time: 1, outside: false, sensitive: false });
    expect(JSON.stringify(record)).toContain("remote send");
    expect(JSON.stringify(record)).not.toContain("Want me");
    expect(JSON.stringify(record)).not.toContain("hasn't replied");
    // the history of the next turn is the committed message, trimmed
    expect(said(committed)).toEqual([PT1_HEAD]);
  });
});

describe("the words code writes in a closing reply never end on a question", () => {
  // They never pass the offer-end call, so none of them may ask what a cut would have taken out (G10). The failure notices that offer a retry are said after a failure and stay.
  test("G10: the fixed closing lines of a run, and the notices of a day or a week's limit", () => {
    for (const line of [LOST_ACTION_FALLBACK, CLAIM_UNSAID, CLAIM_UNSAID_TURN, UNFINISHED_PAGE_SAID, NOTICES.day_limit, NOTICES.sparks_out]) {
      expect(line.trimEnd().endsWith("?"), line).toBe(false);
    }
  });
});
