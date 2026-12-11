import { type Call, CommandError, defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import { describe, expect, test } from "vitest";
import { type AgentRunOptions, type RunLimits, startAgentRun } from "./agent-run.ts";
import type { PersonRecord } from "./person-record.ts";
import type { Committed, SyloMessage } from "./store.ts";
import { type Scripted, scriptedModel } from "./testing.ts";

// What a run's commands add to the ledger the claim check reads: a turn's check sees what the turn looked up (a "read" line), so a reply about earlier work is backed by
// what was found; a task's closing reply is checked against what it made, so its ledger has no read line.

interface Services {
  readonly ran: string[];
}

const noteSearch = defineCommand(
  {
    namespace: "note",
    action: "search",
    summary: "Searches the notes.",
    gate: "read",
    output: { maxChars: 200 },
    examples: [{ command: "sylo note search", description: "Search." }],
  },
  async (_flags, call: Call<Services>) => {
    call.ctx.ran.push("note search");
    return "Found 3: vegetarian, Mia's peanut allergy, window seats.\nSecond line.";
  },
);

const todoAdd = defineCommand(
  {
    namespace: "todo",
    action: "add",
    summary: "Adds a to-do.",
    gate: "write",
    output: { maxChars: 100 },
    examples: [{ command: "sylo todo add", description: "Add." }],
  },
  async (_flags, call: Call<Services>) => {
    call.ctx.ran.push("todo add");
    return "Added oat milk.";
  },
);

// A look-up that fails: it touched nothing and found nothing, so its result is no read.
const noteBroken = defineCommand(
  {
    namespace: "note",
    action: "broken",
    summary: "Searches the notes, and fails.",
    gate: "read",
    output: { maxChars: 100 },
    examples: [{ command: "sylo note broken", description: "Fails." }],
  },
  async () => {
    throw new CommandError({ code: "refused", message: "The notes could not be searched." });
  },
);

const commandLine = CommandLine.build([
  defineNamespace<Services>({ name: "note", summary: "Notes." }, [noteSearch, noteBroken]),
  defineNamespace<Services>({ name: "todo", summary: "To do." }, [todoAdd]),
]);

const LIMITS: RunLimits = { maxSteps: 6, maxCostUsd: 1, maxToolCallsPerStep: 3 };

function person(seq: number, text: string): Committed<PersonRecord> {
  return { from: "person", text, clientMessageId: `client-${seq}`, seq, at: seq };
}

function run(replies: readonly Scripted[], overrides: Partial<AgentRunOptions<Services>> = {}): AgentRunOptions<Services> {
  const committed: SyloMessage[] = [];
  let next = 0;
  return {
    streamFn: scriptedModel(replies).streamFn,
    systemPrompt: "You're the person's Sylo.",
    history: [],
    input: [person(1, "What do you know about my trip?")],
    tool: { commandLine, ctx: { ran: [] } },
    limits: LIMITS,
    speaks: "always",
    reply: {
      send: () => {},
      commit: async (message) => {
        committed.push(message);
      },
      newMessageId: () => `m${++next}`,
    },
    onTaken: async () => {},
    ...overrides,
  };
}

describe("the ledger the claim check reads", () => {
  test("a turn that only looked something up has a read line for it: the reply that says it is already on file is backed by what was found", async () => {
    const result = await startAgentRun(run([{ commands: ["sylo note search"] }, { text: ["Already on file: vegetarian and window seats."] }])).done;
    expect(result.claimable?.ledger).toHaveLength(1);
    expect(result.claimable?.ledger[0]).toBe("read: sylo note search => Found 3: vegetarian, Mia's peanut allergy, window seats.");
  });

  test("a manual a command printed is no read: it found nothing", async () => {
    const result = await startAgentRun(run([{ commands: ["sylo note search --nope"] }, { text: ["Already on file."] }])).done;
    expect(result.claimable?.ledger).toEqual([]);
  });

  test("reads and changes are in the order they ran, and a change keeps how it ended", async () => {
    const result = await startAgentRun(run([{ commands: ["sylo note search"] }, { commands: ["sylo todo add"] }, { text: ["Added oat milk."] }])).done;
    const ledger = result.claimable?.ledger ?? [];
    expect(ledger.map((line) => line.split(":")[0])).toEqual(["read", "done"]);
  });

  test("a look-up that failed is no read: an error is never a looked-up thing", async () => {
    const result = await startAgentRun(run([{ commands: ["sylo note broken"] }, { text: ["Already on file."] }])).done;
    expect(result.claimable?.ledger).toEqual([]);
  });
});
