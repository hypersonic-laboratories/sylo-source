// biome-ignore-all lint/security/noSecrets: sentences written out, which only look random.
import { type Call, CommandError, defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import type { DeltaFrame } from "@sylo/protocol/client/frames";
import { describe, expect, test } from "vitest";
import { type AgentRunOptions, type RunLimits, type RunState, startAgentRun } from "./agent-run.ts";
import type { PersonRecord } from "./person-record.ts";
import type { Committed, SyloMessage } from "./store.ts";
import { type Scripted, scriptedModel } from "./testing.ts";

// A model turn's reply commits as the model wrote it: no outcome gate sends it back, no line of code's replaces or follows it, no sentence of it is cut by
// shape. What code carried it said itself (a code turn has no run at all); what the model says in its own turn stands, under the general claim check alone.

const TEXT_FLAG = { name: "text", type: "string", description: "The words.", maxLength: 200 } as const;

const noteAdd = defineCommand(
  {
    namespace: "note",
    action: "add",
    summary: "Keeps a note.",
    gate: "write",
    flags: [TEXT_FLAG],
    output: { maxChars: 200 },
    examples: [{ command: "sylo note add --text x", description: "Keep it." }],
  },
  async (_flags, _call: Call<object>) => {
    throw new CommandError({ code: "same_note", message: "Nothing was saved." });
  },
);

const remoteSend = defineCommand(
  {
    namespace: "remote",
    action: "send",
    summary: "Sends words to a coding session.",
    gate: "write",
    flags: [TEXT_FLAG],
    output: { maxChars: 200 },
    examples: [{ command: "sylo remote send --text hello", description: "Send." }],
  },
  async () => "Sent.",
);

const commandLine = CommandLine.build([
  defineNamespace<object>({ name: "note", summary: "Notes." }, [noteAdd]),
  defineNamespace<object>({ name: "remote", summary: "Coding sessions." }, [remoteSend]),
]);

const LIMITS: RunLimits = { maxSteps: 8, maxCostUsd: 1, maxToolCallsPerStep: 3 };
const NOTE = "sylo note add --text 'The plumber comes Friday at 10 am'";
const SEND = "sylo remote send --text hello";
const CODE_LINES = /isn['’]?t (?:saved|set)|on your list yet|did not go through|Not done: the/iu;

function person(seq: number, text: string): Committed<PersonRecord> & { readonly own: string } {
  return { from: "person", text, own: text, clientMessageId: `client-${seq}`, seq, at: seq };
}

/** A lab turn as the host gives it, claim check included (always a no), with a refused note write behind it. */
function run(replies: readonly Scripted[], limits: RunLimits = LIMITS) {
  const deltas: DeltaFrame[] = [];
  const committed: SyloMessage[] = [];
  let next = 0;
  const model = scriptedModel(replies);
  const options: AgentRunOptions<object> = {
    streamFn: model.streamFn,
    systemPrompt: "You're the person's Sylo.",
    history: [],
    input: [person(1, "Note: the plumber comes Friday at 10 am")],
    tool: { commandLine, ctx: {} },
    limits,
    speaks: "always",
    reply: {
      takesBack: true,
      send: (frame) => deltas.push(frame),
      commit: async (message) => {
        committed.push(message);
      },
      newMessageId: () => `m${++next}`,
    },
    onTaken: async () => {},
    durable: { id: "turn-1", save: async (_state: RunState) => undefined },
    claimsActsOnly: true,
    sessionReads: true,
    // As the lab host wires it: the offer line a turn's own offer would get (none made here).
    offerLine: () => undefined,
  };
  return { options, model, committed, deltas };
}

const said = (committed: readonly SyloMessage[]): string[] => committed.map((message) => ("text" in message ? String(message.text) : ""));

describe("a model turn's reply commits as written", () => {
  test("P3-a: 'I'll call Dr. Lee for the bill. Anything else?' commits whole, with no sentence cut and no line added", async () => {
    const reply = "I'll call Dr. Lee for the bill. Anything else?";
    const { options, model, committed } = run([{ commands: [NOTE] }, { text: [reply] }]);
    const result = await startAgentRun(options).done;
    expect(said(committed)).toEqual([reply]);
    // no send-back: two calls, the command and the reply
    expect(model.calls).toHaveLength(2);
    expect(result).toMatchObject({ outcome: "done", answered: true });
  });

  test("P3-a: a reply that says a write was kept when none was is the model's own words: nothing of code's is sent back, replaced or appended", async () => {
    const reply = "Plumber's locked in: Friday at 10 am.";
    const { options, model, committed } = run([{ commands: [NOTE] }, { text: [reply] }]);
    await startAgentRun(options).done;
    expect(said(committed)).toEqual([reply]);
    expect(model.calls).toHaveLength(2);
  });

  test("P3-b: a turn that hits its step cap after a refused write commits its own words and no 'isn't set yet' or 'did not go through' line", async () => {
    const { options, committed } = run([{ commands: [NOTE] }, { text: ["Plumber's locked in."] }], { ...LIMITS, maxSteps: 2 });
    await startAgentRun(options).done;
    expect(said(committed)).toEqual(["Plumber's locked in."]);
    expect(said(committed).join(" ")).not.toMatch(CODE_LINES);
  });

  test("P3-b: a lost call after a refused write is the plain word it always was, never code's 'isn't saved yet' line", async () => {
    const { options, committed } = run([{ commands: [NOTE] }, { text: ["Plumber's locked in."] }, { commands: [SEND] }]);
    await startAgentRun(options).done;
    expect(said(committed).join(" ")).not.toMatch(CODE_LINES);
  });
});
