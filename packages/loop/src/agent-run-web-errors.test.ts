import { type Call, CommandError, defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import { describe, expect, test } from "vitest";
import { type AgentRunOptions, type RunLimits, startAgentRun } from "./agent-run.ts";
import type { PersonRecord } from "./person-record.ts";
import type { Committed, SyloMessage } from "./store.ts";
import { type ModelCall, type Scripted, scriptedModel, textOf } from "./testing.ts";

// A run whose web commands keep failing (pages that will not load) is stopped from spending on more of them: after `RunLimits.webErrorsMost` failures, each later `sylo web`
// command is answered at once that web work is closed and the model answers with what it has. Other commands are not shut with it.

interface Services {
  readonly ran: string[];
  /** Whether the nth `web read` fails. */
  fails: (nth: number) => boolean;
}

const webRead = defineCommand(
  {
    namespace: "web",
    action: "read",
    summary: "Reads a page.",
    gate: "read",
    output: { maxChars: 100 },
    flags: [{ name: "url", type: "string", description: "The page.", required: true, maxLength: 100 }],
    examples: [{ command: "sylo web read --url https://example.com/a", description: "Read." }],
  },
  async (flags, call: Call<Services>) => {
    call.ctx.ran.push(`web read ${flags.url}`);
    const nth = call.ctx.ran.filter((each) => each.startsWith("web read")).length;
    if (call.ctx.fails(nth)) {
      throw new CommandError({ code: "unavailable", message: "The page did not load." });
    }
    return `Page ${flags.url}.`;
  },
);

const noteSearch = defineCommand(
  {
    namespace: "note",
    action: "search",
    summary: "Searches notes.",
    gate: "read",
    output: { maxChars: 100 },
    examples: [{ command: "sylo note search", description: "Search." }],
  },
  async (_flags, call: Call<Services>) => {
    call.ctx.ran.push("note search");
    return "Nothing.";
  },
);

const commandLine = CommandLine.build([
  defineNamespace<Services>({ name: "web", summary: "Web." }, [webRead]),
  defineNamespace<Services>({ name: "note", summary: "Notes." }, [noteSearch]),
]);

const LIMITS: RunLimits = { maxSteps: 20, maxCostUsd: 1, maxToolCallsPerStep: 10 };

function run(
  replies: readonly Scripted[],
  services: Services,
  limits: RunLimits,
): { readonly options: AgentRunOptions<Services>; readonly committed: SyloMessage[]; readonly calls: readonly ModelCall[] } {
  const committed: SyloMessage[] = [];
  const model = scriptedModel(replies);
  let next = 0;
  const person: Committed<PersonRecord> = { from: "person", text: "Compare the flights.", clientMessageId: "client-1", seq: 1, at: 1 };
  return {
    committed,
    calls: model.calls,
    options: {
      streamFn: model.streamFn,
      systemPrompt: "You're the person's Sylo.",
      history: [],
      input: [person],
      tool: { commandLine, ctx: services },
      limits,
      speaks: "always",
      reply: {
        send: () => {},
        commit: async (message) => {
          committed.push(message);
        },
        newMessageId: () => `m${++next}`,
      },
      onTaken: async () => {},
    },
  };
}

const read = (nth: number): Scripted => ({ commands: [`sylo web read --url https://example.com/${nth}`] });
/** One read in each of `n` replies: the calls of one reply are admitted together, so the count is read between replies. */
const readsInTurn = (n: number): Scripted[] => Array.from({ length: n }, (_, index) => read(index + 1));
const ranReads = (services: Services): number => services.ran.filter((each) => each.startsWith("web read")).length;

describe("web commands that keep failing in one run", () => {
  test("run up to the limit and are then answered at once that web work is closed, across replies", async () => {
    const services: Services = { ran: [], fails: () => true };
    const { options, calls } = run([...readsInTurn(6), { text: ["The pages would not load."] }], services, { ...LIMITS, webErrorsMost: 4 });
    await startAgentRun(options).done;
    expect(ranReads(services)).toBe(4);
    const answers = (calls[6]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    expect(answers.filter((each) => each.includes("4 web commands failed in this run"))).toHaveLength(2);
  });

  test("count over the run and not in a row, and another command is not shut with them", async () => {
    const services: Services = { ran: [], fails: (nth) => nth % 2 === 1 };
    const { options } = run([...readsInTurn(8), { commands: ["sylo note search"] }, { text: ["Done."] }], services, { ...LIMITS, webErrorsMost: 3 });
    await startAgentRun(options).done;
    // failures at reads 1, 3 and 5 close it: reads 6 to 8 never run
    expect(ranReads(services)).toBe(5);
    expect(services.ran).toContain("note search");
  });

  test("have no limit when the run sets none", async () => {
    const services: Services = { ran: [], fails: () => true };
    const { options } = run([...readsInTurn(10), { text: ["Done."] }], services, LIMITS);
    await startAgentRun(options).done;
    expect(ranReads(services)).toBe(10);
  });
});
