// biome-ignore-all lint/security/noSecrets: sentences and addresses written out, which only look random.
import { defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import { describe, expect, test } from "vitest";
import { type AgentRunOptions, type RunState, startAgentRun } from "./agent-run.ts";
import type { PersonRecord } from "./person-record.ts";
import type { Committed, SyloMessage } from "./store.ts";
import { scriptedModel } from "./testing.ts";

// Lab: a link the person asked for stays in the words; without that ask a link at a reply's end is taken out whole (the `keepsLinks` field, never a pattern over the person's words).

const read = defineCommand(
  {
    namespace: "web",
    action: "read",
    summary: "Reads a page.",
    gate: "read",
    flags: [{ name: "url", type: "string", description: "The page.", maxLength: 200 }],
    output: { maxChars: 200 },
    examples: [{ command: "sylo web read --url https://example.com/p", description: "Read." }],
  },
  async (_flags, call) => {
    call.sources?.push({ url: "https://example.com/p", title: "Wool Runners", read: true });
    return "Wool Runners, $98.";
  },
);
const commandLine = CommandLine.build([defineNamespace<object>({ name: "web", summary: "The web." }, [read])]);

const REPLY = "The Wool Runners are $98 in your size, per [Allbirds](https://example.com/p).";
const READ = "sylo web read --url https://example.com/p";

function person(text: string): Committed<PersonRecord> & { readonly own: string } {
  return { from: "person", text, own: text, clientMessageId: "client-1", seq: 1, at: 1 };
}

async function replyTo(ask: string, links = false, said = REPLY): Promise<string> {
  const committed: SyloMessage[] = [];
  let next = 0;
  const options: AgentRunOptions<object> = {
    streamFn: scriptedModel([{ commands: [READ] }, { text: [said] }]).streamFn,
    systemPrompt: "You're the person's Sylo.",
    history: [],
    input: [person(ask)],
    tool: { commandLine: commandLine, ctx: {} },
    limits: { maxSteps: 4, maxCostUsd: 1, maxToolCallsPerStep: 2 },
    speaks: "always",
    reply: {
      takesBack: true,
      send: () => undefined,
      commit: async (message) => {
        committed.push(message);
      },
      newMessageId: () => `m${++next}`,
    },
    onTaken: async () => {},
    durable: { id: "turn-1", save: async (_state: RunState) => undefined },
    claimsActsOnly: true,
    offerLine: () => undefined,
    sources: {},
    keepsLinks: () => links,
  };
  await startAgentRun(options).done;
  return committed.map((message) => ("text" in message ? String(message.text) : "")).join("\n");
}

describe("a link the person asked for stays in the words", () => {
  test("with links asked for, the link stays a link and its page is still a source", async () => {
    const said = await replyTo("find me Allbirds Wool Runners in my size, with links", true);
    expect(said).toContain("per [Allbirds](https://example.com/p).");
    expect(said).toContain("[Wool Runners](https://example.com/p)");
  });

  test("with links asked for, a reply that ends in a list of links keeps that list in the words, above the one closing paragraph of sources", async () => {
    const list = "Here are the pairs:\n\n- [Wool Runners](https://example.com/p)\n- [Tree Runners](https://example.com/q)";
    const said = await replyTo("find me Allbirds shoes, with links", true, list);
    expect(said.startsWith(list)).toBe(true);
    const paragraphs = said.split("\n\n");
    expect(paragraphs.at(-1)).toBe("[Wool Runners](https://example.com/p)");
  });

  test("without that ask the trailing link is taken out whole and its page is the source", async () => {
    const said = await replyTo("find me Allbirds Wool Runners in my size");
    expect(said).toContain("The Wool Runners are $98 in your size.");
    expect(said).not.toContain("[Allbirds]");
    expect(said).toContain("[Wool Runners](https://example.com/p)");
  });

  test("the words of the ask decide nothing: the field does", async () => {
    expect(await replyTo("what did it find?", true)).toContain("per [Allbirds](https://example.com/p).");
    expect(await replyTo("find me Allbirds Wool Runners in my size, with links and URLs")).not.toContain("[Allbirds]");
  });
});
