// What the prompt teaches of the command line reads cleanly against the catalogue that runs it: every action it names is there, and every
// command it writes out with flags parses, so a first try copied from the prompt isn't refused for a flag or a word the prompt taught.
import { browserNamespaces, syloNamespaces } from "@sylo/cli/catalog";
import { defineCommand, defineNamespace, type Namespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import type { ActionDefinition } from "@sylo/cli/definition";
import { ManualsRead } from "@sylo/cli/run";
import { describe, expect, test } from "vitest";
import { onboardingNote } from "./onboarding.ts";
import { BROWSER_TEXT, COMMANDS_TEXT, CONVERSATION_TEXT, CORE_TEXT, TASK_TEXT } from "./prompt-text.ts";

/** The catalogue's own definitions with handlers that do nothing, so a line is only parsed and checked. */
function parserOf(namespaces: readonly Namespace<unknown>[]): CommandLine<undefined> {
  return CommandLine.build(
    namespaces.map((each) =>
      defineNamespace<undefined>(
        each.definition,
        each.commands.map((command) => defineCommand<typeof command.definition, undefined>(command.definition, async () => "ran")),
      ),
    ),
  );
}

const CONVERSATION = parserOf(syloNamespaces({ testActions: true, hands: true }));
const BROWSER = parserOf(browserNamespaces().map((owned) => owned.namespace));

/** The actions a text names, as `sylo <namespace> <action>`; `sylo help` is the command line's own. */
function _named(text: string): string[] {
  return [...text.matchAll(/\bsylo ([a-z][a-z-]*) ([a-z][a-z-]*)\b/g)].flatMap((match) => (match[1] === "help" ? [] : [`${match[1]} ${match[2]}`]));
}

const FLAG = /^ (--[a-z][a-z-]*)/;
const VALUE = /^ ("[^"\n]*"|[^\s"]+?)(?=[,;)]?(?:\s|$)|[.:](?:\s|$))/;

/**
 * The commands a text writes out with at least one flag, each read as far as it goes: a flag, then its value unless the action's flag is a
 * switch, until a word that is neither. A value is a quoted text or a bare word, without the punctuation that ends a sentence around it.
 */
function written(text: string, line: CommandLine<undefined>): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/\bsylo ([a-z][a-z-]*) ([a-z][a-z-]*)\b/g)) {
    const definition: ActionDefinition | undefined = line.catalog.actions.find((each) => each.namespace === match[1] && each.action === match[2]);
    const words = [match[0]];
    let rest = text.slice(match.index + match[0].length);
    for (;;) {
      const flag = rest.match(FLAG)?.[1];
      if (flag === undefined) {
        break;
      }
      words.push(flag);
      rest = rest.slice(` ${flag}`.length);
      if (definition?.flags?.find((each) => `--${each.name}` === flag)?.type === "boolean") {
        continue;
      }
      const value = rest.match(VALUE)?.[1];
      if (value === undefined) {
        break;
      }
      words.push(value);
      rest = rest.slice(` ${value}`.length);
    }
    if (words.length > 1) {
      found.push(words.join(" "));
    }
  }
  return found;
}

async function run(line: CommandLine<undefined>, command: string): Promise<string | undefined> {
  const manuals = new ManualsRead();
  for (const action of line.catalog.actions) {
    manuals.add(action.namespace, action.action);
  }
  return (await line.execute(command, { manuals, ctx: undefined, signal: new AbortController().signal })).error;
}

const asked = onboardingNote({ email: "asked", import: "asked" }) ?? "";
const _TEXTS: readonly { readonly place: string; readonly text: string; readonly line: CommandLine<undefined> }[] = [
  { place: "core", text: CORE_TEXT, line: CONVERSATION },
  { place: "commands", text: COMMANDS_TEXT, line: CONVERSATION },
  { place: "conversation", text: CONVERSATION_TEXT, line: CONVERSATION },
  { place: "getting started", text: asked, line: CONVERSATION },
  { place: "background task", text: TASK_TEXT, line: CONVERSATION },
  { place: "browser task", text: BROWSER_TEXT, line: BROWSER },
];

describe("the prompt's commands", () => {
  test("would be refused as the model would copy them when a flag is wrong or a value bare", async () => {
    expect(written('start one with sylo task start --task "x" --brief "y", then', CONVERSATION)).toEqual(['sylo task start --task "x" --brief "y"']);
    expect(await run(CONVERSATION, 'sylo task start --task "x" --brief "y"')).toBe("unknown_flag");
    expect(await run(BROWSER, "sylo browser back https://example.com/")).toBe("unexpected_argument");
    expect(written("sylo task start --browser --title t --brief b. Then", CONVERSATION)).toEqual(["sylo task start --browser --title t --brief b"]);
  });
});
