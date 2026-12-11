// biome-ignore-all lint/security/noSecrets: made-up asks, ids and blocks written out.
// The contract that an ask which needs an app the person has not connected ends in that app's Connect card (client protocol, rule 291), over every app
// the catalogue has and the person's mail and calendar: the real catalogue and the real sylo tool over a host with none of them (or only Todoist), a
// scripted model that does what models do with the refusal, and the real loop's reply writer. The model's reply is the worst a model does: words alone, a
// card it got wrong, a block of quick replies that leaves the card no room, or the card written right; the committed reply holds the card in every case.

import { APP_TOOLS } from "@sylo/cli/app";
import { syloCommandLine } from "@sylo/cli/catalog";
import { CommandError } from "@sylo/cli/command";
import type { Connectors } from "@sylo/cli/context";
import { fakeContext } from "@sylo/cli/testing";
import { connectCardsIn, findUiBlocks, validateUiBlock } from "@sylo/protocol/client/ui";
import { describe, expect, test } from "vitest";
import { type AgentRunOptions, startAgentRun } from "./agent-run.ts";
import type { Committed, PersonRecord, SyloMessage } from "./store.ts";
import { scriptedModel } from "./testing.ts";

const NOW = Date.UTC(2026, 10, 4, 18, 0);
const LINE = syloCommandLine({ testActions: false });

/** A host with no app connected, or only Todoist: everything else is refused as not connected, as the edge refuses it. */
function host(withTodoist: boolean): Connectors {
  const todoist = { id: "conn-todoist-000000001", label: "ana@example.com", provider: "todoist", level: "act" as const };
  const held = withTodoist ? [todoist] : [];
  return {
    connected: async () => held.map(({ provider, level }) => ({ provider, level })),
    accounts: async () => held.map((each) => ({ ...each, state: "ready" as const })),
    connection: async (wanted) => {
      const account = held.find((each) => wanted.provider === undefined || each.provider === wanted.provider);
      if (account === undefined) {
        throw new CommandError({ code: "not_connected", message: "No connected account serves this; the person can connect one in the app." });
      }
      return {
        ...account,
        call: async () => {
          throw new Error("nothing real is called");
        },
      };
    },
  };
}

function person(text: string): Committed<PersonRecord> {
  return { from: "person", text, clientMessageId: "client-1", seq: 1, at: 1 };
}

/** One turn: the model runs `commands`, then answers with `answer`; what the person has at the end is the committed messages. */
async function turn(commands: readonly string[], answer: string, withTodoist = false): Promise<string[]> {
  const committed: SyloMessage[] = [];
  let next = 0;
  const model = scriptedModel([{ commands }, { text: [answer] }]);
  const options: AgentRunOptions<ReturnType<typeof fakeContext>["ctx"]> = {
    streamFn: model.streamFn,
    systemPrompt: "You're the person's Sylo.",
    history: [],
    input: [person("Do the thing")],
    tool: { commandLine: LINE, ctx: { ...fakeContext({ now: NOW }).ctx, connectors: host(withTodoist) } },
    limits: { maxSteps: 4, maxCostUsd: 1, maxToolCallsPerStep: 3 },
    reply: {
      send: () => undefined,
      commit: async (message) => {
        committed.push(message);
      },
      newMessageId: () => `m${++next}`,
    },
    onTaken: async () => undefined,
  };
  await startAgentRun(options).done;
  return committed.map((message) => message.text);
}

/** What a model writes for the person when it has been told the app isn't connected, each a way the card used to go missing. */
const ANSWERS: readonly { readonly way: string; readonly text: (name: string, id: string) => string }[] = [
  { way: "words alone", text: (name) => `${name} isn't connected yet, so I can't look there.` },
  {
    way: "a card it got wrong",
    text: (name) => `${name} isn't connected yet.\n\n\`\`\`sylo-ui\nroot = Stack([c])\nc = Connect("${name} Inc")\n\`\`\``,
  },
  {
    way: "quick replies that leave no room",
    text: (name) => `${name} isn't connected yet.\n\n\`\`\`sylo-ui\nroot = Stack([b])\nb = Buttons([Button("Search ${name} in my browser")])\n\`\`\``,
  },
  { way: "the card written right", text: (name, id) => `${name} isn't connected yet.\n\n\`\`\`sylo-ui\nroot = Stack([c])\nc = Connect("${id}")\n\`\`\`` },
  { way: "a link in place of a card", text: (name) => `${name} isn't connected yet. Connect it at https://example.invalid/connect.` },
];

function holds(messages: readonly string[], id: string): boolean {
  const shown = messages.flatMap((text) => connectCardsIn(text));
  return shown.filter((each) => each === id).length === 1 && shown.every((each) => each === id);
}

describe("an ask that needs an app that is not connected ends in that app's card", () => {
  const apps = APP_TOOLS.map((set) => ({ id: set.app, name: set.name }));

  test("covers every app the catalogue has", () => {
    expect(apps.length).toBeGreaterThanOrEqual(10);
    expect(apps.map((app) => app.id)).toContain("slack");
  });

  for (const app of apps) {
    for (const answer of ANSWERS) {
      test(`${app.name}, a search for it, the model writing ${answer.way}`, async () => {
        const messages = await turn([`sylo app search --query "${app.name.toLowerCase()} something"`], answer.text(app.name, app.id));
        expect(holds(messages, app.id), messages.join("\n---\n")).toBe(true);
        // the last thing the person gets is the card, a block the client draws
        const last = messages.at(-1) ?? "";
        expect(validateUiBlock(findUiBlocks(last)[0]?.body ?? "")).toMatchObject({ kind: "ui", root: { children: [{ type: "Connect", provider: app.id }] } });
      });
    }
  }

  test("Slack, with Todoist connected, when the model runs a Slack tool outright", async () => {
    const messages = await turn(["sylo app run --tool slack.channels --arg query=design"], "Slack isn't connected yet.", true);
    expect(holds(messages, "slack")).toBe(true);
  });

  test("a connected app gets no card: Todoist asked while Todoist is connected", async () => {
    const messages = await turn(['sylo app search --query "todoist tasks"'], "Here are your tasks.", true);
    expect(messages).toEqual(["Here are your tasks."]);
  });

  test("their email, asked for with none connected, ends in the email card, whichever way the model wrote it", async () => {
    for (const answer of ANSWERS) {
      const messages = await turn(["sylo mail search --query from:ana"], answer.text("Your email", "email"));
      expect(holds(messages, "email"), answer.way).toBe(true);
    }
  });

  test("their calendar, asked for with none connected, ends in the Google Calendar card", async () => {
    for (const answer of ANSWERS) {
      const messages = await turn(["sylo calendar list"], answer.text("Your calendar", "google-calendar"));
      expect(holds(messages, "google-calendar"), answer.way).toBe(true);
    }
  });

  test("two apps named in one ask end in one card block holding both, once each", async () => {
    const messages = await turn(['sylo app search --query "slack and github"'], "Neither is connected yet.");
    const shown = messages.flatMap((text) => connectCardsIn(text));
    expect([...shown].sort()).toEqual(["github", "slack"]);
  });
});
