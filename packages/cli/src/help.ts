// The help pages the model reads with `sylo help`, and the refusal that carries a consequential action's page (docs/specs/commands/v1.md, rules
// 21 to 27). Pages are made only from definitions, so they hold nothing about the person and read the same for everyone on a build.
import { estimateTokens } from "@sylo/protocol/tokens";
import type { ActionDefinition, Catalog, FlagDefinition, Gate } from "./definition.ts";
import { listedActions, shownFlags } from "./definition.ts";
import { FormatError, formatError } from "./output.ts";

const GATE_LINES: Readonly<Record<Gate, string>> = {
  read: "Gate: read. Changes nothing.",
  write: "Gate: write. Changes only what you keep for the person; runs without an approval.",
  consequential: "Gate: consequential. Read this manual in each run before using it; this page says whether it waits for the person's approval.",
};

const INDEX_HEAD: readonly string[] = [
  "Usage: sylo <namespace> <action> [--flag value ...]",
  "sylo help <namespace> lists actions and flags; a wrong call shows the manual.",
];
const MANUALS_FIRST_LINE = "Consequential actions run only after their manual was read in the same run.";

export type HelpErrorCode = "unexpected_argument" | "unknown_namespace" | "unknown_action";
export type HelpResult = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly code: HelpErrorCode };

/** What `sylo help` followed by `words` prints, for a checked catalogue. */
export function help(catalog: Catalog, words: readonly string[], manualsFirst = true): HelpResult {
  const [namespace, action] = words;
  if (words.length > 2) {
    return { ok: false, code: "unexpected_argument" };
  }
  if (namespace === undefined) {
    return { ok: true, text: helpIndex(catalog, manualsFirst) };
  }
  const entry = catalog.namespaces.find((candidate) => candidate.name === namespace);
  if (entry === undefined) {
    return { ok: false, code: "unknown_namespace" };
  }
  const actions = byName(catalog.actions.filter((candidate) => candidate.namespace === namespace));
  if (action === undefined) {
    // Each action's usage line beneath its summary, so a namespace's page alone is enough to call any of its actions.
    const lines = listedActions(actions).flatMap((candidate) => [
      `  ${candidate.action} [${candidate.gate}]: ${candidate.summary}`,
      `    ${usageLine(candidate)}`,
    ]);
    return {
      ok: true,
      text: blocks([`sylo ${namespace}: ${entry.summary}`], ["Actions:", ...lines], [`sylo help ${namespace} <action> prints an action's manual.`]),
    };
  }
  const definition = actions.find((candidate) => candidate.action === action);
  return definition === undefined ? { ok: false, code: "unknown_action" } : { ok: true, text: actionHelp(definition) };
}

/**
 * The index, `sylo help`: with the line on consequential actions where their manual comes first, as it does but where a loop mode lifts it. `hub` names the
 * namespaces that are Hub apps the person added, in the order to list them: the prompt's index (`CommandLine.index`) gives them one bounded line, never one each.
 */
export function helpIndex(catalog: Catalog, manualsFirst = true, hub: readonly string[] = [], elsewhere: readonly string[] = []): string {
  const apps = new Set([...hub, ...elsewhere]);
  const namespaces = [...catalog.namespaces].filter((namespace) => !apps.has(namespace.name)).sort((a, b) => compareNames(a.name, b.name));
  const head = manualsFirst ? [...INDEX_HEAD, MANUALS_FIRST_LINE] : INDEX_HEAD;
  const line = hubAppsLine(hub.filter((name) => catalog.namespaces.some((namespace) => namespace.name === name)));
  return blocks(head, ["Namespaces:", ...namespaces.map((namespace) => `  ${namespace.name}: ${namespace.summary}`)], line === undefined ? [] : [line]);
}

/**
 * The most the prompt's index spends on the Hub apps the person added, in estimated tokens, however many they added: the prefix limit is measured with the
 * most a person can add (`pnpm prompt:measure`), so a person adding more changes nothing but this line.
 */
export const HUB_APPS_INDEX_TOKENS = 20;

const HUB_APPS_HEAD = "Their Hub apps:";

/**
 * The one line that names a person's Hub apps in the prompt: their ids in the order they were added when all of them fit `HUB_APPS_INDEX_TOKENS`, else how
 * many there are and where to read them (`sylo help`). The same apps always make the same line, so the prompt changes only when the set does. Undefined for none.
 */
export function hubAppsLine(ids: readonly string[]): string | undefined {
  if (ids.length === 0) {
    return undefined;
  }
  const named = `${HUB_APPS_HEAD} ${ids.join(", ")}.`;
  return estimateTokens(`\n\n${named}`) <= HUB_APPS_INDEX_TOKENS ? named : `${HUB_APPS_HEAD} ${ids.length} (sylo help lists them).`;
}

/** The action's manual, `sylo help <namespace> <action>`. */
export function actionHelp(definition: ActionDefinition): string {
  const command = `sylo ${definition.namespace} ${definition.action}`;
  const flags = shownFlags(definition);
  const head = [`${command}: ${definition.summary}`, ...(definition.description === undefined ? [] : [definition.description])];
  const output =
    definition.output.paged === true
      ? `Output: up to ${definition.output.maxChars} characters per call; continue longer output with --offset.`
      : `Output: up to ${definition.output.maxChars} characters; longer output is cut.`;
  const examples = definition.examples.flatMap((example) => [`  ${example.command}`, `    ${example.description}`]);
  return blocks(
    head,
    [GATE_LINES[definition.gate], `Usage: ${usageLine(definition)}`],
    flags.length === 0 ? [] : ["Flags:", ...flags.map(flagLine)],
    [output],
    ["Examples:", ...examples],
  );
}

/** `sylo <namespace> <action>` and each flag's usage term, `offset` last for a paged action. */
export function usageLine(definition: ActionDefinition): string {
  return [`sylo ${definition.namespace} ${definition.action}`, ...shownFlags(definition).map(usageTerm)].join(" ");
}

/** What a consequential action returns when its manual wasn't read in this run (rule 27). */
export function refusal(definition: ActionDefinition): string {
  if (definition.gate !== "consequential") {
    throw new FormatError("not_consequential", "only a consequential action is refused for an unread manual");
  }
  const message = `Read the manual for sylo ${definition.namespace} ${definition.action} below, then run the same command again.`;
  return `${formatError({ code: "help_required", message })}\n\n${actionHelp(definition)}`;
}

function blocks(...parts: readonly (readonly string[])[]): string {
  return parts
    .filter((part) => part.length > 0)
    .map((part) => part.join("\n"))
    .join("\n\n");
}

function byName(actions: readonly ActionDefinition[]): ActionDefinition[] {
  return [...actions].sort((a, b) => compareNames(a.action, b.action));
}

// Names are ASCII, so comparing UTF-16 code units is comparing code points, as the spec sorts.
function compareNames(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}

function form(flag: FlagDefinition): string {
  if (flag.type === "boolean") {
    return `--${flag.name}`;
  }
  if (flag.type === "integer") {
    return `--${flag.name} <n>`;
  }
  return flag.values === undefined ? `--${flag.name} <text>` : `--${flag.name} <${flag.values.join("|")}>`;
}

function usageTerm(flag: FlagDefinition): string {
  if (flag.type === "boolean") {
    return `[${form(flag)}]`;
  }
  const term = flag.maxItems === undefined ? form(flag) : `${form(flag)}...`;
  return flag.required === true ? term : `[${term}]`;
}

function flagLine(flag: FlagDefinition): string {
  const facts = flagFacts(flag);
  return `  ${form(flag)}${facts.length === 0 ? "" : ` (${facts.join(", ")})`}: ${flag.description}`;
}

function flagFacts(flag: FlagDefinition): string[] {
  if (flag.type === "boolean") {
    return [];
  }
  const facts: string[] = [];
  if (flag.required === true) {
    facts.push("required");
  } else if (flag.default !== undefined) {
    facts.push(`default ${flag.default}`);
  }
  if (flag.type === "integer") {
    facts.push(...boundsFact(flag.min, flag.max));
  } else if (flag.maxLength !== undefined) {
    facts.push(`at most ${flag.maxLength} chars`);
  }
  if (flag.maxItems !== undefined) {
    facts.push(`up to ${flag.maxItems} times`);
  }
  return facts;
}

function boundsFact(min: number | undefined, max: number | undefined): string[] {
  if (min !== undefined && max !== undefined) {
    return [`${min} to ${max}`];
  }
  if (min !== undefined) {
    return [`at least ${min}`];
  }
  return max === undefined ? [] : [`at most ${max}`];
}
