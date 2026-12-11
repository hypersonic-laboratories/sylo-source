import { type Call, CommandError, defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import { PERSON_ACTIVE_MESSAGE } from "@sylo/cli/mac-in-the-way";
import { describe, expect, test } from "vitest";
import { type AgentRunOptions, type RunLimits, startAgentRun } from "./agent-run.ts";
import type { PersonRecord } from "./person-record.ts";
import type { Committed, SyloMessage } from "./store.ts";
import { type ModelCall, type Scripted, scriptedModel, textOf } from "./testing.ts";

// A run whose `sylo mac` commands keep being turned away because the person is using their Mac stops trying: after `RunLimits.macInTheWayMost` in a row, each later acting
// `sylo mac` command is answered at once that the Mac is closed to the run and the model is told to say it needs the Mac. Looks and other commands are not shut with it.

interface Services {
  readonly ran: string[];
  /** Whether the nth `mac click` is turned away by the person. */
  fails: (nth: number) => boolean;
}

const click = defineCommand(
  {
    namespace: "mac",
    action: "click",
    summary: "Clicks.",
    gate: "read",
    output: { maxChars: 100 },
    examples: [{ command: "sylo mac click", description: "Click." }],
  },
  async (_flags, call: Call<Services>) => {
    call.ctx.ran.push("mac click");
    const nth = call.ctx.ran.filter((each) => each === "mac click").length;
    if (call.ctx.fails(nth)) {
      throw new CommandError({ code: "unavailable", message: PERSON_ACTIVE_MESSAGE });
    }
    return "Clicked.";
  },
);

const look = defineCommand(
  {
    namespace: "mac",
    action: "look",
    summary: "Looks.",
    gate: "read",
    output: { maxChars: 100 },
    examples: [{ command: "sylo mac look", description: "Look." }],
  },
  async (_flags, call: Call<Services>) => {
    call.ctx.ran.push("mac look");
    return "A window.";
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
  defineNamespace<Services>({ name: "mac", summary: "Mac." }, [click, look]),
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

const clickIn = (n: number): Scripted[] => Array.from({ length: n }, () => ({ commands: ["sylo mac click"] }));
const ranClicks = (services: Services): number => services.ran.filter((each) => each === "mac click").length;

describe("mac commands the person keeps turning away in one run", () => {
  test("stop after the limit in a row, and the model is told to say it needs the Mac", async () => {
    const services: Services = { ran: [], fails: () => true };
    const { options, calls } = run([...clickIn(6), { text: ["I need your Mac."] }], services, { ...LIMITS, macInTheWayMost: 3 });
    await startAgentRun(options).done;
    expect(ranClicks(services)).toBe(3);
    const answers = (calls[6]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    expect(answers.filter((each) => each.includes("closed to this work for now"))).toHaveLength(3);
    expect(answers.join("\n")).toContain("you need their Mac for a minute");
    // A run with neither a task to start nor a browser of its own (the default mode's task) reads the answer as it always was.
    expect(answers.join("\n")).not.toContain("browser");
    expect(answers.join("\n")).not.toContain("sylo task start");
  });

  test("a run with sylo browser of its own goes on in it for a website, which never waits on their Mac", async () => {
    const services: Services = { ran: [], fails: () => true };
    const { options, calls } = run([...clickIn(4), { text: ["On it in a browser."] }], services, { ...LIMITS, macInTheWayMost: 3, macClosedBrowses: true });
    await startAgentRun(options).done;
    const answers = (calls[4]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    const closed = answers.filter((each) => each.includes("closed to this work for now"));
    expect(closed).toHaveLength(1);
    expect(closed[0]).toContain("go on now with sylo browser, which needs no Mac and works in their Chrome first");
    expect(closed[0]).toContain("Only for an app or a file on their Mac");
    expect(closed[0]).not.toContain("sylo task start");
  });

  test("a run that can start a task goes on in a browser for a website, which never waits on their Mac", async () => {
    const services: Services = { ran: [], fails: () => true };
    const { options, calls } = run([...clickIn(4), { text: ["On it in a browser."] }], services, { ...LIMITS, macInTheWayMost: 3, macClosedStarts: true });
    await startAgentRun(options).done;
    expect(ranClicks(services)).toBe(3);
    const answers = (calls[4]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    const closed = answers.filter((each) => each.includes("closed to this work for now"));
    expect(closed).toHaveLength(1);
    expect(closed[0]).toContain("go on now in a browser task, which needs no Mac and works in their Chrome first: sylo task start --browser");
    // Telling them it needs their Mac is left for an app or a file on it.
    expect(closed[0]).toContain("Only for an app or a file on their Mac");
  });

  test("a click that works ends the count, and looks and other commands stay open", async () => {
    const services: Services = { ran: [], fails: (nth) => nth !== 3 && nth <= 5 };
    const { options } = run(
      [...clickIn(2), ...clickIn(1), ...clickIn(2), { commands: ["sylo mac look"] }, { commands: ["sylo note search"] }, ...clickIn(2), { text: ["Done."] }],
      services,
      {
        ...LIMITS,
        macInTheWayMost: 3,
      },
    );
    await startAgentRun(options).done;
    // clicks 1 and 2 turned away, 3 works (count reset), 4 and 5 turned away: two in a row, so click 6 and 7 still run
    expect(ranClicks(services)).toBe(7);
    expect(services.ran).toContain("mac look");
    expect(services.ran).toContain("note search");
  });

  test("a closed Mac still answers a look", async () => {
    const services: Services = { ran: [], fails: () => true };
    const { options } = run([...clickIn(3), { commands: ["sylo mac look"] }, { text: ["Done."] }], services, { ...LIMITS, macInTheWayMost: 3 });
    await startAgentRun(options).done;
    expect(services.ran).toContain("mac look");
  });

  test("have no limit when the run sets none", async () => {
    const services: Services = { ran: [], fails: () => true };
    const { options } = run([...clickIn(8), { text: ["Done."] }], services, LIMITS);
    await startAgentRun(options).done;
    expect(ranClicks(services)).toBe(8);
  });
});
