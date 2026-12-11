// A browser task in a mode that tells changes (the commands spec, rule 255): its calls read a page's changes in place of its node lines while the page they rest on is
// read, and a call that cut nothing says it rebuilt nothing, however many results it shows by their changes.
import type { Message, ToolResultMessage } from "@earendil-works/pi-ai";
import { type Call, defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import { CHANGES_LINE, type PageForm, unchangedLine } from "@sylo/cli/page-diff";
import { CONTENT_LINE } from "@sylo/protocol/box/observation";
import { expect, test } from "vitest";
import { BROWSER_RUN_LIMITS, callSeries, startAgentRun } from "./agent-run.ts";
import { scriptedModel } from "./testing.ts";

const LINES = Array.from({ length: 40 }, (_, at) => `  e${at + 1} button "Add ${at + 1}"`);
const PAGE = ["Clicked.", 'Page: "P"', "URL: https://example.com/list", "Tabs:", "  t1 (this one)", CONTENT_LINE, ...LINES].join("\n");

function commandLine(): CommandLine<object> {
  let n = 0;
  const click = defineCommand(
    {
      namespace: "browser",
      action: "click",
      summary: "Click an element.",
      gate: "read",
      flags: [{ name: "ref", type: "string", description: "The ref.", required: true, maxLength: 20 }],
      output: { maxChars: 20_000 },
      examples: [{ command: "sylo browser click --ref e1", description: "Click." }],
    },
    async (_flags, call: Call<object>) => {
      n += 1;
      const form: PageForm = {
        id: `p${n}`,
        tab: "t1",
        lines: LINES.length,
        chars: LINES.join("\n").length,
        ...(n === 1 ? {} : { base: `p${n - 1}`, told: [CHANGES_LINE, '~   e2 button "Add 2" [focused]', unchangedLine(39)] }),
      };
      call.pages?.push(form);
      return PAGE;
    },
  );
  return CommandLine.build([defineNamespace<object>({ name: "browser", summary: "The browser." }, [click])]);
}

test("a call reads each page after the first by its changes, and says it rebuilt nothing when nothing was cut", async () => {
  const model = scriptedModel(
    Array.from({ length: 4 }, () => ({ commands: ["sylo browser click --ref e2"] })),
    { text: ["Done."] },
  );
  const run = startAgentRun({
    streamFn: model.streamFn,
    systemPrompt: "You are a test.",
    history: [],
    instructions: "Add it.",
    input: [],
    speaks: "answers",
    tool: { commandLine: commandLine(), ctx: {} },
    limits: BROWSER_RUN_LIMITS,
    toldPages: true,
    reply: { send: () => {}, commit: async () => {}, newMessageId: () => crypto.randomUUID() },
  });
  await run.done;
  const last = model.calls.at(-1)?.messages ?? [];
  const texts = last
    .filter((message): message is ToolResultMessage => (message as Message).role === "toolResult")
    .map((message) => message.content.map((part) => (part.type === "text" ? part.text : "")).join(""));
  expect(texts[0]).toBe(PAGE);
  expect(texts.slice(1).every((text) => text.includes(CHANGES_LINE) && !text.includes(CONTENT_LINE))).toBe(true);
  expect(model.calls.map((call) => callSeries(call.options?.metadata).rebase)).toEqual(model.calls.map(() => undefined));
});
