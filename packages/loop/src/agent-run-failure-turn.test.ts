import { type Call, CommandError, defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import { describe, expect, test } from "vitest";
import { type AgentRunOptions, startAgentRun } from "./agent-run.ts";
import { turnFailureMessage } from "./failure-outcome.ts";
import type { PersonRecord } from "./person-record.ts";
import type { Committed, SyloMessage } from "./store.ts";
import { type Scripted, scriptedModel } from "./testing.ts";

// Lab: a conversation turn whose last browser command came back an error naming a blocker, with no command succeeding after it, closes on code's two sentences.

interface Services {
  /** What `browser open` answers: an error with a code and a text, or undefined for a page that opens. */
  fails: { readonly code: string; readonly message: string } | undefined;
}

const open = defineCommand(
  {
    namespace: "browser",
    action: "open",
    summary: "Opens a page.",
    gate: "read",
    output: { maxChars: 100 },
    flags: [{ name: "url", type: "string", description: "The page.", required: true, maxLength: 100 }],
    examples: [{ command: "sylo browser open --url https://example.com", description: "Open." }],
  },
  async (_flags, call: Call<Services>) => {
    if (call.ctx.fails !== undefined) {
      throw new CommandError({ code: call.ctx.fails.code as "unavailable", message: call.ctx.fails.message });
    }
    return "Opened.";
  },
);
const commandLine = CommandLine.build([defineNamespace<Services>({ name: "browser", summary: "The browser." }, [open])]);

const MODEL_WORDS =
  "I tried the sign-in twice. The browser wouldn't connect on the first try, then the page timed out, so I think the shop is down. See [the shop](https://example.com/p).";
const OPEN = 'sylo browser open --url "https://example.com"';

function person(text: string): Committed<PersonRecord> {
  return { from: "person", text, clientMessageId: "client-1", seq: 1, at: 1 };
}

async function turn(replies: readonly Scripted[], services: Services, lab: boolean): Promise<string[]> {
  const committed: SyloMessage[] = [];
  let next = 0;
  const options: AgentRunOptions<Services> = {
    streamFn: scriptedModel(replies).streamFn,
    systemPrompt: "You're the person's Sylo.",
    history: [],
    input: [person("sign in to the shop and show my last order")],
    tool: { commandLine, ctx: services },
    limits: { maxSteps: 6, maxCostUsd: 1, maxToolCallsPerStep: 4 },
    speaks: "always",
    reply: { takesBack: true, send: () => undefined, commit: async (message) => void committed.push(message), newMessageId: () => `m${++next}` },
    onTaken: async () => {},
    durable: { id: "turn-1", save: async () => undefined },
    claimsActsOnly: true,
    offerLine: () => undefined,
    sources: {},
    ...(lab ? { failureLine: (blocker) => turnFailureMessage(blocker) } : {}),
  };
  await startAgentRun(options).done;
  return committed.map((message) => ("text" in message ? String(message.text) : ""));
}

describe("a turn that ended on a failed browser command", () => {
  test("commits exactly code's two sentences, whatever the model wrote, with no sources under them", async () => {
    const said = await turn(
      [{ commands: [OPEN] }, { text: [MODEL_WORDS] }],
      { fails: { code: "load_failed", message: "The page timed out; the site is unreachable." } },
      true,
    );
    expect(said).toEqual(["I couldn't finish that. The site wouldn't load, so it's worth another go later."]);
  });

  test("a sign-in block gets that class's next step", async () => {
    const said = await turn([{ commands: [OPEN] }, { text: [MODEL_WORDS] }], { fails: { code: "hand_over", message: "Open it for them." } }, true);
    expect(said).toEqual(["I couldn't finish that. It needs you signed in there first."]);
  });

  test("the error's code decides its class, whatever its text says", async () => {
    const said = await turn(
      [{ commands: [OPEN] }, { text: [MODEL_WORDS] }],
      { fails: { code: "box_unavailable", message: "This page needs you signed in." } },
      true,
    );
    expect(said).toEqual(["I couldn't finish that. It couldn't get started just now. Say the word and I'll try again."]);
  });

  test("a command that works after the failure leaves the model's own words", async () => {
    const services: Services = { fails: { code: "browser_unreachable", message: "The page timed out." } };
    const said = await turn([{ commands: [OPEN] }, { commands: ["sylo help browser open"] }, { text: ["Here is your order."] }], services, true);
    expect(said.join("\n")).toContain("Here is your order.");
    expect(said.join("\n")).not.toContain("I couldn't finish that.");
  });

  test("a turn whose browser command worked, or a mode without the outcome, keeps the model's words", async () => {
    const worked = await turn([{ commands: [OPEN] }, { text: ["Here is your order."] }], { fails: undefined }, true);
    expect(worked.join("\n")).toContain("Here is your order.");
    const same = await turn([{ commands: [OPEN] }, { text: [MODEL_WORDS] }], { fails: { code: "browser_unreachable", message: "The page timed out." } }, false);
    expect(same.join("\n")).toContain("I tried the sign-in twice.");
  });
});
