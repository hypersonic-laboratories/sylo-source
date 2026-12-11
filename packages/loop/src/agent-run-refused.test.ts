import { type Call, CommandError, defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import { describe, expect, test } from "vitest";
import { type AgentRunOptions, type RunLimits, startAgentRun } from "./agent-run.ts";
import type { PersonRecord } from "./person-record.ts";
import type { Committed, SyloMessage } from "./store.ts";
import { type ModelCall, type Scripted, scriptedModel, textOf } from "./testing.ts";

// A command the run is refused again and again for a reason that is the run's own to bear (shut to this work, or its share spent) is run a few times and then answered at once
// that it is closed (`RunLimits.refusedMost`), whether the model asks for it in one reply or over many: a write that cannot go through is not tried once for every item.

interface Services {
  readonly ran: string[];
  /** Whether `todo add` is open to this work, asked with the add's place among them from 1. */
  open: boolean | ((nth: number) => boolean);
  /** The error code a refused `todo add` carries; `unavailable` when absent. */
  refusal?: string;
}

const todoAdd = defineCommand(
  {
    namespace: "todo",
    action: "add",
    summary: "Adds a to-do.",
    gate: "write",
    output: { maxChars: 100 },
    flags: [{ name: "title", type: "string", description: "What to do.", required: true, maxLength: 100 }],
    examples: [{ command: 'sylo todo add --title "Oat milk"', description: "Add." }],
  },
  async (flags, call: Call<Services>) => {
    call.ctx.ran.push(`todo add ${flags.title}`);
    const nth = call.ctx.ran.filter((each) => each.startsWith("todo add")).length;
    if (!(typeof call.ctx.open === "function" ? call.ctx.open(nth) : call.ctx.open)) {
      throw new CommandError({ code: call.ctx.refusal ?? "unavailable", message: "Tasks isn't open to you here." });
    }
    return `Added ${flags.title}.`;
  },
);

const noteAdd = defineCommand(
  {
    namespace: "note",
    action: "add",
    summary: "Adds a note.",
    gate: "write",
    output: { maxChars: 100 },
    flags: [{ name: "text", type: "string", description: "The note.", required: true, maxLength: 100 }],
    examples: [{ command: 'sylo note add --text "Oat milk"', description: "Add." }],
  },
  async (flags, call: Call<Services>) => {
    call.ctx.ran.push(`note add ${flags.text}`);
    return `Noted ${flags.text}.`;
  },
);

const commandLine = CommandLine.build([
  defineNamespace<Services>({ name: "todo", summary: "To do." }, [todoAdd]),
  defineNamespace<Services>({ name: "note", summary: "Notes." }, [noteAdd]),
]);

const LIMITS: RunLimits = { maxSteps: 8, maxCostUsd: 1, maxToolCallsPerStep: 10 };

function person(seq: number, text: string): Committed<PersonRecord> {
  return { from: "person", text, clientMessageId: `client-${seq}`, seq, at: seq };
}

function run(
  replies: readonly Scripted[],
  services: Services,
  limits: RunLimits,
): { readonly options: AgentRunOptions<Services>; readonly committed: SyloMessage[]; readonly calls: readonly ModelCall[] } {
  const committed: SyloMessage[] = [];
  const model = scriptedModel(replies);
  let next = 0;
  return {
    committed,
    calls: model.calls,
    options: {
      streamFn: model.streamFn,
      systemPrompt: "You're the person's Sylo.",
      history: [],
      input: [person(1, "Put a list together.")],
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

const adds = (n: number): string[] => Array.from({ length: n }, (_, index) => `sylo todo add --title "Item ${index + 1}"`);
const ranAdds = (services: Services): number => services.ran.filter((each) => each.startsWith("todo add")).length;

describe("a command refused again and again", () => {
  test("is run three times and then answered at once that it is closed, within one reply", async () => {
    const services: Services = { ran: [], open: false };
    const { options, calls } = run([{ commands: adds(8) }, { text: ["I could not add them to your Tasks."] }], services, { ...LIMITS, refusedMost: 3 });
    await startAgentRun(options).done;
    expect(ranAdds(services)).toBe(3);
    const answers = (calls[1]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    expect(answers).toHaveLength(8);
    expect(answers.filter((each) => each.includes("was refused 3 times in a row here"))).toHaveLength(5);
  });

  test("a full Drive (`drive_full`) is a closed refusal too: run three times, then answered at once", async () => {
    const services: Services = { ran: [], open: false, refusal: "drive_full" };
    const { options, calls } = run([{ commands: adds(8) }, { text: ["Your Drive is full."] }], services, { ...LIMITS, refusedMost: 3 });
    await startAgentRun(options).done;
    expect(ranAdds(services)).toBe(3);
    const answers = (calls[1]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    expect(answers.filter((each) => each.includes("was refused 3 times in a row here"))).toHaveLength(5);
  });

  test("stays closed over later replies, and another command is not shut with it", async () => {
    const services: Services = { ran: [], open: false };
    const { options } = run([{ commands: adds(3) }, { commands: [...adds(2), 'sylo note add --text "Oat milk"'] }, { text: ["Done."] }], services, {
      ...LIMITS,
      refusedMost: 3,
    });
    await startAgentRun(options).done;
    expect(ranAdds(services)).toBe(3);
    expect(services.ran).toContain("note add Oat milk");
  });

  test("a success ends the count, so refusals that never come three in a row never close it", async () => {
    // refused, refused, made, refused, refused, made: the fifth add is the third refusal in all, but not in a row
    const services: Services = { ran: [], open: (nth) => nth % 3 === 0 };
    const { options } = run([{ commands: adds(3) }, { commands: adds(3) }, { text: ["Done."] }], services, { ...LIMITS, refusedMost: 3 });
    await startAgentRun(options).done;
    expect(ranAdds(services)).toBe(6);
  });

  test("reading the manual of a closed command does not reopen it", async () => {
    const services: Services = { ran: [], open: false };
    const { options } = run([{ commands: [...adds(2), "sylo help todo add", ...adds(3)] }, { text: ["I could not add them."] }], services, {
      ...LIMITS,
      refusedMost: 3,
    });
    await startAgentRun(options).done;
    expect(ranAdds(services)).toBe(3);
  });

  test("stays closed over a run's launches when the count is kept for the run", async () => {
    const services: Services = { ran: [], open: false };
    const refusals = new Map<string, number>();
    for (const batch of [adds(3), adds(3)]) {
      const { options } = run([{ commands: batch }, { text: ["Done."] }], services, { ...LIMITS, refusedMost: 3 });
      await startAgentRun({ ...options, tool: { commandLine, ctx: services, refusals } }).done;
    }
    expect(ranAdds(services)).toBe(3);
  });

  test("without the limit every call is run, as a run always did", async () => {
    const services: Services = { ran: [], open: false };
    const { options } = run([{ commands: adds(8) }, { text: ["I could not add them."] }], services, LIMITS);
    await startAgentRun(options).done;
    expect(ranAdds(services)).toBe(8);
  });
});
