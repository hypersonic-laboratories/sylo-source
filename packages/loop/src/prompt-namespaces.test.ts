import { ALL_COMMAND_CAPS, syloCommandLine } from "@sylo/cli/catalog";
import { ManualsRead } from "@sylo/cli/run";
import { executeTool } from "@sylo/cli/tool";
import { describe, expect, test } from "vitest";
import { promptParts } from "./prompt.ts";
import { BROWSER_TEXT, COMMANDS_TEXT, CONVERSATION_TEXT, CORE_TEXT, LAB_GUIDE_TEXT, REACTIONS_TEXT, TASK_TEXT, UNCENSORED_TEXT } from "./prompt-text.ts";

// What the prompt files tell a run to type has to be in the command line that run has: a namespace the prompt names and the catalogue lacks is an
// `unknown_namespace` the model walks into every time (a browser task told to `sylo calc` while its catalogue had no `calc`).
// The generated texts are the Markdown in prompt/ (prompt-text.test.ts checks it), read the same way the Worker, Node and the tests all read it.
const PROMPTS: Readonly<Record<string, string>> = {
  "browser.md": BROWSER_TEXT,
  "lab/browser.md": BROWSER_TEXT,
  "core.md": CORE_TEXT,
  "lab/core.md": CORE_TEXT,
};
const promptFile = (name: string): string => PROMPTS[name] ?? "";
const namespacesIn = (text: string): string[] => [...new Set([...text.matchAll(/\bsylo ([a-z]+)\b/g)].map((match) => match[1] ?? ""))].toSorted();

// A browser task runs on the conversation's own line with `sylo browser` added (`inBrowser`), so its prompts are read against that line, not the narrow
// `browserCommandLine()`, which no Sylo runs a task on since there is one loop.
const BROWSER_TASK_LINE = syloCommandLine({ caps: ALL_COMMAND_CAPS, profiles: true, chats: true, testActions: false, inBrowser: true });

describe("the namespaces the prompts name", () => {
  const offered = new Set(BROWSER_TASK_LINE.catalog.namespaces.map((each) => each.name));

  test("a browser task's own prompts name only namespaces its command line has", () => {
    for (const file of ["browser.md", "lab/browser.md"]) {
      expect(
        // a `{{projects:` stretch is left out unless the line lists `sylo remote` and `sylo mac` (`worded`), so it is held to a line that does, below
        namespacesIn(promptFile(file).replace(/\{\{projects:[\s\S]*?\}\}/gu, "")).filter((name) => !offered.has(name)),
        file,
      ).toEqual([]);
    }
  });

  test("what a browser task's prompt says where the person has Remote and a computer linked is in its command line there", () => {
    const line = syloCommandLine({ caps: ALL_COMMAND_CAPS, hands: true, apps: ["remote"], sandbox: true, inBrowser: true, testActions: false });
    const there = new Set(line.catalog.namespaces.map((each) => each.name));
    const said = [...promptFile("browser.md").matchAll(/\{\{projects:([\s\S]*?)\}\}/gu)].flatMap((match) => namespacesIn(match[1] ?? ""));
    expect(said).toContain("remote");
    expect(said.filter((name) => !there.has(name))).toEqual([]);
  });

  test("the sum the shared prompts tell every run to use is in a browser task's command line too", () => {
    for (const file of ["core.md", "lab/core.md"]) {
      if (namespacesIn(promptFile(file)).includes("calc")) {
        expect(offered.has("calc"), file).toBe(true);
        expect(BROWSER_TASK_LINE.catalog.actions.map((each) => `${each.namespace} ${each.action}`)).toContain("calc eval");
      }
    }
  });
});

// The prompt a run reads is made from the Markdown and the index of its own command line: what it tells the model to type has to be an action of that
// line, a command line at a time. `sylo calc run` is in the lab prompt where the line offers it (the sandbox: staging and local) and is not where it does not.
describe("the actions the lab prompt names, in each command line", () => {
  // Lab, whose prompt names `sylo note profile`, `sylo chat send` and `sylo web places`, is the only mode with the general memory, the chats that reach each other and the places capability: every line it could run on carries all three.
  const CommandCaps = ALL_COMMAND_CAPS;
  const Lines: readonly [string, ReturnType<typeof syloCommandLine>][] = [
    ["production", syloCommandLine({ caps: CommandCaps, profiles: true, chats: true, testActions: false })],
    ["production with a Mac", syloCommandLine({ caps: CommandCaps, profiles: true, chats: true, testActions: false, hands: true })],
    ["a home", syloCommandLine({ caps: CommandCaps, profiles: true, chats: true, testActions: false, home: true })],
    ["a home's lab, which has no sandbox", syloCommandLine({ caps: CommandCaps, profiles: true, chats: true, testActions: true, home: true })],
    [
      "staging without the sandbox bound",
      syloCommandLine({ caps: CommandCaps, profiles: true, chats: true, testActions: true, hands: true, apps: ["remote"] }),
    ],
    [
      "staging",
      syloCommandLine({
        caps: CommandCaps,
        profiles: true,
        chats: true,
        testActions: true,
        hands: true,
        apps: ["remote"],
        sandbox: true,
        ledger: true,
        bundles: true,
      }),
    ],
    ["a browser task", BROWSER_TASK_LINE],
  ];
  const Action = /\bsylo ([a-z]+) ([a-z][a-z-]*)\b(?!')/g;

  test.for(Lines)("%s: the prompt names `sylo calc run` exactly when the line lists it, and `calc eval` always", ([, line]) => {
    const offers = line.catalog.actions.some((each) => each.namespace === "calc" && each.action === "run");
    for (const place of [undefined, "task", "browser"] as const) {
      const prompt = promptParts({ index: line.index(), now: 0, ...(place === undefined ? {} : { place }) })
        .map((part) => part.text)
        .join("\n\n");
      expect(prompt.includes("sylo calc run"), `${place}`).toBe(offers);
      expect(prompt, `${place}`).toContain("sylo calc eval");
      expect(prompt, `${place}`).not.toMatch(/\{\{|\}\}/);
    }
  });

  test.for(Lines)("%s: every action the mode's opening and rules name is in the line, for the namespaces it has", ([, line]) => {
    const actions = new Set(line.catalog.actions.map((each) => `${each.namespace} ${each.action}`));
    const namespaces = new Set(line.catalog.namespaces.map((each) => each.name));
    const prompt = promptParts({ index: line.index(), now: 0 })
      .filter((part) => part.name === "core" || part.name === "commands")
      .map((part) => part.text)
      .join("\n");
    const missing = [...prompt.matchAll(Action)]
      .filter((match) => match[1] !== "help" && namespaces.has(match[1] ?? ""))
      .map((match) => `${match[1]} ${match[2]}`)
      .filter((each) => !actions.has(each));
    expect([...new Set(missing)]).toEqual([]);
  });
});

// `task start --title` is required by its schema, so every line a prompt gives for it must pass one: a start without it is refused. A sentence that only names the command ("is sylo task start.") shows no call.
describe("a task's title", () => {
  const Texts = [
    CORE_TEXT,
    COMMANDS_TEXT,
    CONVERSATION_TEXT,
    REACTIONS_TEXT,
    TASK_TEXT,
    BROWSER_TEXT,
    ...Object.values({
      core: CORE_TEXT,
      commands: COMMANDS_TEXT,
      conversation: CONVERSATION_TEXT,
      task: TASK_TEXT,
      browser: BROWSER_TEXT,
      uncensored: UNCENSORED_TEXT,
    }),
    ...Object.values(LAB_GUIDE_TEXT),
  ];

  test("every `sylo task start` a prompt shows passes --title, `--open` included", () => {
    let shown = 0;
    for (const text of Texts) {
      for (const line of text.split("\n").filter((each) => /sylo task start(?![.`\w])/u.test(each))) {
        expect(line).toContain("--title");
        shown++;
      }
    }
    expect(shown).toBeGreaterThan(0);
  });

  // The command line is the same in every loop mode, so a start without a title is refused in all of them.
  test("a start without it is refused missing_flag", async () => {
    const commandLine = syloCommandLine({ testActions: false, hands: true });
    for (const command of ["sylo task start --open", "sylo task start --brief 'Find flights'", "sylo task start --browser --url https://www.example.com/"]) {
      const result = await executeTool(commandLine, { command }, { manuals: new ManualsRead(), ctx: {} as never, signal: new AbortController().signal });
      expect(result.error, command).toBe("missing_flag");
    }
  });
});
