// Every run reads its command results through `fitContext` and saves them the same way: a long run neither carries each result it ever had in
// every call, nor in its checkpoint, and the words of the person and the card outcomes it was handed stay as they were.
import type { Message, ToolResultMessage } from "@earendil-works/pi-ai";
import { type Call, defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import { expect, test } from "vitest";
import { BACKGROUND_RUN_LIMITS, type RunState, startAgentRun } from "./agent-run.ts";
import { KEPT_STEPS, OLD_RESULT_CHARS, OLD_RESULT_LINE, RESULTS_KEPT_CHARS } from "./context-fit.ts";
import { scriptedModel, textOf } from "./testing.ts";

const SEARCH = (at: number): string => `Result ${at}: ${"The Lisbon hotel costs 140 euros a night. ".repeat(450)}`;

function commandLine(): CommandLine<object> {
  let at = 0;
  const search = defineCommand(
    {
      namespace: "web",
      action: "look",
      summary: "Look something up.",
      gate: "read",
      flags: [{ name: "about", type: "string", description: "What.", required: true, maxLength: 20 }],
      output: { maxChars: 20_000 },
      examples: [{ command: "sylo web look --about x", description: "Look." }],
    },
    async (_flags, _call: Call<object>) => {
      at += 1;
      return SEARCH(at);
    },
  );
  return CommandLine.build([defineNamespace<object>({ name: "web", summary: "The web." }, [search])]);
}

function resultsOf(messages: readonly Message[]): string[] {
  return messages.filter((message): message is ToolResultMessage => message.role === "toolResult").map((message) => textOf(message));
}

test("a run's calls and its checkpoint read its older command results cut once they come to more than a run can use, its newest whole, and the person's words whole", async () => {
  const steps = 14;
  const model = scriptedModel(
    Array.from({ length: steps }, () => ({ commands: ["sylo web look --about x"] })),
    { text: ["Done."] },
  );
  const saves: RunState[] = [];
  const run = startAgentRun({
    streamFn: model.streamFn,
    systemPrompt: "You are a test.",
    history: [],
    instructions: "Find a hotel in Lisbon.",
    input: [{ seq: 1, text: `${"Under 150 euros, near the river. ".repeat(60)}`, at: 1 }],
    speaks: "answers",
    tool: { commandLine: commandLine(), ctx: {} },
    limits: { ...BACKGROUND_RUN_LIMITS, maxSteps: 30 },
    reply: { send: () => {}, commit: async () => {}, newMessageId: () => "m" },
    durable: { id: "run1", save: async (state: RunState) => void saves.push(state) },
  });
  const result = await run.done;
  expect(result.outcome).toBe("done");
  expect(result.steps).toBe(steps + 1);

  const last = model.calls.at(-1)?.messages ?? [];
  const read = resultsOf(last);
  expect(read).toHaveLength(steps);
  // The newest results to the budget stay whole, and never fewer than the last steps'.
  const whole = Math.max(KEPT_STEPS, Math.floor(RESULTS_KEPT_CHARS / SEARCH(1).length));
  const cut = steps - whole;
  expect(cut).toBeGreaterThan(0);
  for (const [at, text] of read.entries()) {
    const full = SEARCH(at + 1);
    expect(text).toBe(at < cut ? `${full.slice(0, OLD_RESULT_CHARS)}\n${OLD_RESULT_LINE}` : full);
  }
  // What the person wrote reaches every call whole.
  expect(last.filter((message) => message.role === "user").map(textOf)).toContain("Under 150 euros, near the river. ".repeat(60));

  // The checkpoint holds the same, so a run carried on after a restart reads what it read before.
  const saved = resultsOf(saves.at(-1)?.messages ?? []);
  expect(saved).toEqual(read);
});

test("a card's outcome the run took is saved and read as it was given, however many steps came after", async () => {
  const model = scriptedModel(
    Array.from({ length: 14 }, () => ({ commands: ["sylo web look --about x"] })),
    { text: ["Done."] },
  );
  const text = `Approved: ${"the Lisbon hotel for 140 euros a night, ".repeat(40)}`;
  const saves: RunState[] = [];
  const run = startAgentRun({
    streamFn: model.streamFn,
    systemPrompt: "You are a test.",
    history: [],
    instructions: "Book it.",
    input: [{ seq: 5, text, at: 1, kind: "outcome" }],
    speaks: "answers",
    tool: { commandLine: commandLine(), ctx: {} },
    limits: { ...BACKGROUND_RUN_LIMITS, maxSteps: 30 },
    reply: { send: () => {}, commit: async () => {}, newMessageId: () => "m" },
    durable: { id: "run2", save: async (state: RunState) => void saves.push(state) },
  });
  await run.done;
  expect(resultsOf(model.calls.at(-1)?.messages ?? [])).toContain(text);
  expect(resultsOf(saves.at(-1)?.messages ?? [])).toContain(text);
});
