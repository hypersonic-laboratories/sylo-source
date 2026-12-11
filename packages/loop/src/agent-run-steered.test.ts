import { type Call, defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import type { DeltaFrame } from "@sylo/protocol/client/frames";
import { describe, expect, test } from "vitest";
import { type AgentRunOptions, LOST_ACTION_FALLBACK, type RunLimits, startAgentRun } from "./agent-run.ts";
import { STEERED_LINE, steeredLineOf } from "./intake.ts";
import type { PersonRecord } from "./person-record.ts";
import type { Committed, SyloMessage } from "./store.ts";
import { type Scripted, scriptedModel } from "./testing.ts";

// A turn whose intake plan steered a task that is going (`AgentRunOptions.steeredLine`) never ends on "That isn't done": the job went to the task, so a reply that
// lost its call leaves the person the plan's own first line, once, and only when nothing else of the run reached them.

interface Services {
  readonly ran: string[];
}

const SESSION = { name: "session", type: "string", description: "The session.", maxLength: 40 } as const;
const send = defineCommand(
  {
    namespace: "remote",
    action: "send",
    summary: "Sends words to a coding session.",
    gate: "write",
    flags: [SESSION],
    output: { maxChars: 200 },
    examples: [{ command: "sylo remote send --session r1", description: "Send." }],
  },
  async (_flags, call: Call<Services>) => {
    call.ctx.ran.push("remote send");
    return "Sent.";
  },
);
const read = defineCommand(
  {
    namespace: "remote",
    action: "read",
    summary: "Reads what a coding session said.",
    gate: "read",
    flags: [SESSION],
    output: { maxChars: 200 },
    examples: [{ command: "sylo remote read --session r1", description: "Read." }],
  },
  async (_flags, call: Call<Services>) => {
    call.ctx.ran.push("remote read");
    return "r1 is waiting.";
  },
);
const commandLine = CommandLine.build([defineNamespace<Services>({ name: "remote", summary: "Coding sessions." }, [send, read])]);

const LIMITS: RunLimits = { maxSteps: 8, maxCostUsd: 1, maxToolCallsPerStep: 3 };
const ACK = "I'll switch the flight search to Oakland.";
const SEND = "sylo remote send --session r1";
const READ = "sylo remote read --session r1";

const person = (seq: number, text: string): Committed<PersonRecord> => ({ from: "person", text, clientMessageId: `client-${seq}`, seq, at: seq });
const said = (committed: readonly SyloMessage[]): string[] => committed.map((message) => ("text" in message ? String(message.text) : ""));

function run(replies: readonly Scripted[], overrides: Partial<AgentRunOptions<Services>> = {}) {
  const deltas: DeltaFrame[] = [];
  const committed: SyloMessage[] = [];
  const services: Services = { ran: [] };
  const model = scriptedModel(replies);
  let next = 0;
  const options: AgentRunOptions<Services> = {
    streamFn: model.streamFn,
    systemPrompt: "You're the person's Sylo.",
    history: [],
    input: [person(1, "Search from Oakland instead")],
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
    ...overrides,
  };
  return { options, model, services, committed, deltas };
}

describe("a turn no person line started (lab)", () => {
  test("a lost call commits nothing, where a person's own turn says 'That isn't done'", async () => {
    for (const lost of ["typed", "markup"] as const) {
      const outcome = run([{ text: [], lost }], { noPersonLine: () => true });
      await startAgentRun(outcome.options).done;
      expect(said(outcome.committed), lost).toEqual([]);
      const theirs = run([{ text: [], lost }], { noPersonLine: () => false });
      await startAgentRun(theirs.options).done;
      expect(said(theirs.committed), lost).toEqual([LOST_ACTION_FALLBACK]);
    }
  });
});

describe("a turn whose intake plan steered a task that is going", () => {
  test("a reply that lost its call, with nothing else said, is the plan's first line, once; without the line it is 'That isn't done'", async () => {
    for (const lost of ["typed", "markup"] as const) {
      const steered = run([{ text: [], lost }], { steeredLine: () => ACK });
      expect(await startAgentRun(steered.options).done, lost).toMatchObject({ outcome: "done", answered: true });
      expect(said(steered.committed), lost).toEqual([ACK]);
      expect(steered.services.ran).toEqual([]);
      const plain = run([{ text: [], lost }]);
      await startAgentRun(plain.options).done;
      expect(said(plain.committed), lost).toEqual([LOST_ACTION_FALLBACK]);
    }
    // a command typed as text, the form F3's model used
    const typed = run([{ text: [SEND] }], { steeredLine: () => ACK });
    await startAgentRun(typed.options).done;
    expect(said(typed.committed)).toEqual([ACK]);
    expect(typed.deltas.map((delta) => delta.text).join("")).toBe(ACK);
  });

  test("words the run already said stand alone: no second message follows them, lost call or refusal", async () => {
    for (const asked of [false, true]) {
      const spoke = run([{ text: ["On it."], lost: "typed", ...(asked ? { asked: true as const } : {}) }], { steeredLine: () => ACK });
      await startAgentRun(spoke.options).done;
      expect(said(spoke.committed), `asked ${asked}`).toEqual(["On it."]);
    }
    // a person's earlier message answered in the same run, then the steered one lost: the line is for the new message, which has nothing yet
    const plain = run([{ text: ["On it."], lost: "typed" }]);
    await startAgentRun(plain.options).done;
    expect(said(plain.committed)).toEqual(["On it.", LOST_ACTION_FALLBACK]);
  });

  test("the line is read when the run ends, so a steer the plan finishes after the run began still counts", async () => {
    let line: string | undefined;
    const late = run([{ commands: [READ] }, { text: [], lost: "typed" }], {
      steeredLine: () => line,
      // the plan's steer goes through while the run's first step is under way
      onTaken: async () => {
        line = ACK;
      },
    });
    const gate = startAgentRun(late.options);
    line = ACK;
    await gate.done;
    expect(said(late.committed)).toEqual([ACK]);
  });

  test("the fixed line is plain: no promise to retry, no dash, none of the words the copy rules ban", () => {
    expect(steeredLineOf(undefined)).toBe(STEERED_LINE);
    expect(steeredLineOf("  ")).toBe(STEERED_LINE);
    expect(steeredLineOf(` ${ACK} `)).toBe(ACK);
    expect(STEERED_LINE).not.toMatch(/isn't done|couldn't|wasn't able|agent|assistant|\bbot\b|worker|[–—]/i);
  });
});
