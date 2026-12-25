// `sylo ui`: how your Sylo shows a comparison, choices, places, a plan or numbers laid out in a reply, as a `sylo-ui` block (docs/specs/commands/
// v1.md, rule 79; the client protocol, rules 265 to 276). `sylo ui show` prints the format's page, which the model reads the first time it
// wants UI in a run, beside the run's other commands, so it costs no round trip; `--component` prints one component's. The page is made in
// ../ui-page.ts from the catalogue the parser checks blocks against, so what the model reads is what a block may hold. Nothing here writes,
// sends or keeps anything: the block is the model's own reply, which the loop repairs before it's committed.
import { defineCommand, defineNamespace, type Namespace } from "../command.ts";
import type { SyloContext } from "../context.ts";
import { UI_PAGE_MAX_CHARS, UI_SHOW_COMPONENTS, uiComponentPage, uiPage } from "../ui-page.ts";

export const uiShow = defineCommand(
  {
    namespace: "ui",
    action: "show",
    summary: "Show how to lay out a reply as UI: the syntax, every component, the actions and limits.",
    description:
      "Read it before your first block in a run. With a component it prints that one's items, limits and an example; with plan, the input a plan page is drawn from.",
    gate: "read",
    flags: [
      {
        name: "component",
        type: "string",
        description: "One component, such as table or options, or plan for the input of a plan page.",
        values: UI_SHOW_COMPONENTS,
      },
    ],
    output: { maxChars: UI_PAGE_MAX_CHARS },
    examples: [
      { command: "sylo ui show", description: "The whole page." },
      { command: "sylo ui show --component timeline", description: "How to write a timeline." },
      { command: "sylo ui show --component plan", description: "The input of a plan page for a day or a week." },
    ],
  },
  async (flags) => (flags.component === undefined ? uiPage() : uiComponentPage(flags.component)),
);

/** What `sylo ui ask` takes, and what the person's own words for each mean: the two prompts a phone's system can show. */
const ASK_FOR = ["location", "notifications"] as const;

export const uiAsk = defineCommand(
  {
    namespace: "ui",
    action: "ask",
    summary: "Offer a card that turns on location or notifications on their device.",
    description:
      "For when they ask you to turn on location or notifications, or you need a place or a way to tell them and they have it off. It changes nothing: the card under your reply opens the phone's own prompt when they tap it, and they may say no.",
    gate: "read",
    flags: [{ name: "for", type: "string", description: "What the card asks the device for.", values: ASK_FOR, required: true }],
    output: { maxChars: 600 },
    examples: [
      { command: "sylo ui ask --for location", description: "They said to turn on location." },
      { command: "sylo ui ask --for notifications", description: "They want to be told when something needs them." },
    ],
  },
  async (flags) => {
    const what = flags.for as (typeof ASK_FOR)[number];
    const use = what === "location" ? "local answers such as the weather, places nearby and their time zone" : "telling them when something needs them";
    return [
      `Say in a line what it is for (${use}), then write this block:`,
      "```sylo-ui",
      "root = Stack([c])",
      `c = PermissionAsk("${what}")`,
      "```",
      "Their tap on the card opens the phone's own prompt, or the phone's settings where it will not ask again, so your line and the card do the whole job. If they say no, drop it and don't ask again.",
    ].join("\n");
  },
);

export const UI: Namespace<SyloContext> = defineNamespace(
  {
    name: "ui",
    summary: "Tables, choices, places, plans, drafts in a reply. Turn on location or notifications on their phone: ask --for.",
  },
  [uiShow, uiAsk],
);
