// The tools of `sylo app` (commands spec, rules 145 to 152): each a curated definition of one of a connected app's tools, read through its
// own manual, with arguments checked against its own definitions and a mapper that makes our own words of the app's answer. A tool's class
// is its gate: `read` runs with `sylo app run`, `draft` with `sylo app draft` (gate write), `act` with `sylo app act` (consequential).
import { estimateTokens } from "@sylo/protocol/tokens";
import { checkAction } from "../check.ts";
import { CommandError } from "../command.ts";
import type { ActionDefinition, Example, FlagDefinition, Gate } from "../definition.ts";
import { typedName } from "../flags.ts";
import type { ModelError } from "../output.ts";
import { codePointLength, NAME } from "../text.ts";
import { stripTexts } from "./mail-strip.ts";

/**
 * What `sylo app` keeps in the run's manuals when the person's words named an app that isn't connected, and `sylo mail` when a draft or a send found no mail
 * connected, which `sylo task start --browser` reads once. No action has this name.
 */

export type ToolClass = "read" | "draft" | "act";

/** An argument a tool takes: a flag's definition (rule 3), never repeated, and the words an approval card shows it by. */
export type ToolArg = Exclude<FlagDefinition, { readonly maxItems: number }> & { readonly label?: string };

/** The values of a tool's arguments, defaults filled in: absent only for an optional argument without a default. */
export type ArgValues = { readonly [name: string]: string | number | boolean | undefined };

/**
 * The approval an `act` tool takes (rule 150): the action kind `app`, whose fields are the arguments, or `delete`, whose one item is the
 * argument `item` names and whose `what` says what is deleted. The tool's app and the connection's provider are the same. An `app` tool
 * declares where it reaches: `others` for a tool that posts where other people read it, which waits for the person's approval, `self` for one
 * that reaches no one else, which runs when the person asked for it. A tool that declares neither is refused when the tools are checked, and
 * one that gets past that anyway is held (a missing declaration is never read as `self`). Every `app` tool also says outright that it `pays`
 * nothing (`pays: false`): a tool that can spend the person's money is not an `app` tool, and one without the word keeps its card at every level,
 * the person's Transcendence included.
 */
export type ToolApproval =
  | { readonly kind: "app"; readonly reaches: "others" | "self"; readonly pays: false }
  | { readonly kind: "delete"; readonly what: string; readonly item: string };

/** Where a draft tool writes: the argument, what the line calls it, and how its name is had (the argument itself, or a read of the app). */
export interface ToolDestination {
  readonly arg: string;
  readonly label: string;
  /** The argument names itself (a path or a name), or does for the values this says (a path, where an id may be given instead). */
  readonly readable?: true | ((value: string) => boolean);
  /**
   * The read tool that names an id: the `name=value` pairs it is called with (the id, and the call's own list where the id lives in one), and the
   * name for the id in that tool's structured answer, if the answer has one.
   */
  readonly read?: {
    readonly tool: string;
    readonly args: (id: string, values: ArgValues) => readonly string[];
    /** The name, from the read's structured answer (the app's data, never the words written for the model). */
    readonly name: (data: Json, id: string) => string | undefined;
  };
}

export interface AppTool {
  /** `<app>.<name>`, as the connector's entry lists it. */
  readonly name: string;
  readonly class: ToolClass;
  readonly summary: string;
  readonly description?: string;
  readonly args: readonly ToolArg[];
  readonly output: { readonly maxChars: number };
  readonly examples: readonly Example[];
  /** The mapper and its version, `<app>.<name>@<n>`, as the connector's entry names it: a new version whenever its words change. */
  readonly mapper: string;
  readonly approval?: ToolApproval;
  /**
   * Where a `draft` tool reaches, which every draft tool says and which can only be `self`: a draft runs with no card, so it may change the
   * person's own account and nothing more. A tool that posts, shares or invites where others read it is an `act` tool whose approval says
   * `others`. A comment on a page in the person's own Notion is a draft, by decision (prompts are for payments and Vault alone): it is held to
   * work that has read nothing (`ownWords: "clean"`) and shown as a step. A draft tool that does not say is refused when the tools are checked.
   */
  readonly reaches?: "self";
  /**
   * `"clean"` holds a `draft` tool harder than the rule every draft tool is under (`written`, below): it runs only in work that has read nothing
   * at all, whatever its words, and with no coding session's lines in view, because what it writes is read by other people (a comment). Only a
   * draft tool says it, and a host that cannot say refuses the tool.
   */
  readonly ownWords?: "clean";
  /**
   * The words a `draft` tool puts into the person's account, one entry for each piece of text it writes (a title, a body line, a cell, a value, a
   * name, a day, every folder of a path a write may make: never an id, a path to an item that must exist or a column's name). Every draft tool says,
   * so the one check (`sylo app draft`, then the host: commands spec, rule 149) sees every text a write can carry: after the work has read outside
   * content, the write still runs when every one of them is made of words the person said in the messages the turn answers, and the read only chose
   * where it goes. A tool that writes no text of its own (it completes a task by its id) says none: it runs before an outside read and is held after
   * one, since no word of the person's stands for it.
   */
  written?(values: ArgValues): readonly string[];
  /**
   * Where a `draft` tool writes, for the line that shows a held call to the person (commands spec, rule 149): the argument that names the place,
   * and its name. An argument that is itself a name or a path is `readable`; an id is named by a read tool of the same app. A held call whose
   * destination can't be named gets no line, and no yes in chat lifts it. A tool with none writes into the account itself (a new document).
   */
  readonly destination?: ToolDestination;
  /**
   * The fields a held call of a `draft` tool is shown to the person as (rule 149), each named as they read it, when its arguments are not that
   * already (a row's columns, one field each). Every argument but the destination is in them, whole. Absent, each argument is a field of its own.
   */
  shows?(values: ArgValues): readonly { readonly name: string; readonly value: string }[];
  /** The tool's own arguments, built from ours alone, with the constants the definition fixes. */
  arguments(values: ArgValues): Readonly<Record<string, unknown>>;
  /**
   * A read tool whose one question the app can only answer in two calls (its filter takes one kind at a time): the second call's arguments, or
   * nothing when this ask needs one call. Both are sent together; if either fails the tool fails, never a half answer.
   */
  second?(values: ArgValues): Readonly<Record<string, unknown>> | undefined;
  /** The one answer made of a two-call tool's two, read by `map` as if the app had given it. */
  join?(first: unknown, second: unknown, values: ArgValues): unknown;
  /**
   * A read tool whose app answers one page of a longer list, with a cursor for the next, and filters each page itself (Slack's channel search
   * reads a page of conversations and keeps those that match): the calls are made one after another until the app gives no cursor or `max`
   * calls have been made, and each costs a request of the person's minute like any other. A page that fails after the first ends the
   * reading with what was read, and `join` is told what was left, so the words say the list is partial and never read it as whole. A tool with
   * `pages` has no MCP form.
   */
  readonly pages?: {
    /** The most calls one run makes, the first included. */
    readonly max: number;
    /** The cursor a page's data hands over for the next, or nothing at the end. */
    next(data: unknown): string | undefined;
    /** The arguments of the call that follows `cursor`; it throws for a cursor it will not send, which ends the reading as a failed page does. */
    arguments(values: ArgValues, cursor: string): Readonly<Record<string, unknown>>;
    /** The one answer made of the pages' data in order, read by `map` as if the app had given it; `rest` is the cursor of what was not read, if any. */
    join(pages: readonly unknown[], rest: string | undefined, values: ArgValues): unknown;
  };
  /**
   * From connectors 1.21: the tool as its app's MCP server takes it, for a connection served by MCP. A tool without one answers `unsupported`
   * there. Its arguments are built from ours alone, as `arguments` are; its answer reaches `map` as `{ mcp: { text, json, truncated } }`.
   */
  readonly mcp?: {
    /** The manual's words for a connection served by MCP, where they differ from the tool's own (which are for a Composio connection). */
    readonly manual?: ToolManual;
    /** Undefined when these values have no MCP form: the connection then answers `unsupported`, and `unsupported` here is what the model reads. */
    arguments(values: ArgValues): Readonly<Record<string, unknown>> | undefined;
    readonly unsupported?: ModelError;
    /** What the model reads when the MCP server answers it couldn't; the tool's `failed` is for the other backend. */
    readonly failed?: ModelError;
  };
  /** Our words of the tool's answer: outside content whose every text is stripped (rule 151), ids shown only when they look like ids. */
  /** `mode` is passed by tools/src/composio/sanitise.test.ts and no longer read. */
  map(data: unknown, values: ArgValues, mode?: unknown): string;
  /** What the model reads when the tool answers it couldn't: our own words, never the app's. */
  readonly failed?: ModelError;
}

/** One app's tools, at the toolkit version they were written for. */
export interface AppTools {
  /** The connector's id. */
  readonly app: string;
  /** The app's name, as the person knows it. */
  readonly name: string;
  readonly version: string;
  /** From connectors 1.21: the version of the MCP definitions of its tools that have one, as the connector's `mcp` binding pins it. */
  readonly mcp?: { readonly version: string; readonly note?: string };
  /** A line a search adds when it shows one of this app's tools. */
  readonly note?: string;
  readonly tools: readonly AppTool[];
}

/** The words of a manual that a connection's backend changes: the summary, the description and the description of some arguments, by name. */
export interface ToolManual {
  readonly summary?: string;
  readonly description?: string;
  readonly args?: Readonly<Record<string, string>>;
}

/** The most tokens a tool's manual may cost (rule 146). */
export const MAX_TOOL_PAGE_TOKENS = 500;

/** The most pages a paged read tool may make in one run: each is a request of the person's minute (60). */
export const MAX_PAGES = 10;

const VERBS: Readonly<Record<ToolClass, string>> = { read: "run", draft: "draft", act: "act" };
const GATES: Readonly<Record<ToolClass, Gate>> = { read: "read", draft: "write", act: "consequential" };
const GATE_LINES: Readonly<Record<Gate, string>> = {
  read: "Gate: read. Changes nothing.",
  write: "Gate: write. Changes only what you keep for the person; runs without an approval.",
  consequential: "Gate: consequential. Read this manual in each run before using it; this page says whether it waits for the person's approval.",
};
const TOOL_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const VERSION = /^[0-9]{8}_[0-9]{2}$/;
const INTEGER = /^-?[0-9]{1,16}$/;
const LABEL = /^[^\p{Cc}]{1,60}$/u;

/** The action of `sylo app` that runs a tool of `class`. */
export function toolVerb(cls: ToolClass): string {
  return VERBS[cls];
}

export function toolGate(cls: ToolClass): Gate {
  return GATES[cls];
}

/** The tool as an action definition (rule 146), which the commands spec's definition checks read: its arguments are its flags. */
export function toolDefinition(tool: AppTool): ActionDefinition {
  const flags = tool.args.map(({ label: _, ...flag }) => flag);
  return {
    namespace: "app",
    action: toolVerb(tool.class),
    summary: tool.summary,
    ...(tool.description === undefined ? {} : { description: tool.description }),
    gate: toolGate(tool.class),
    ...(flags.length === 0 ? {} : { flags }),
    output: { maxChars: tool.output.maxChars },
    examples: [...tool.examples],
  };
}

/** The tool's manual, `sylo app help --tool <name>` (rule 147): an action's page, the tool named and its arguments as `--arg`. */
export function toolHelp(tool: AppTool, native = false): string {
  return pageOf(native ? withManual(tool) : tool);
}

/** The tool with its manual's words for a connection served by MCP, when it has them. */
export function withManual(tool: AppTool): AppTool {
  const manual = tool.mcp?.manual;
  if (manual === undefined) {
    return tool;
  }
  return {
    ...tool,
    summary: manual.summary ?? tool.summary,
    ...(manual.description === undefined ? {} : { description: manual.description }),
    args: tool.args.map((arg) => {
      const description = manual.args?.[arg.name];
      return description === undefined ? arg : { ...arg, description };
    }),
  };
}

/**
 * The pieces of text a body puts down, for the check against the person's own words: a line each, without the mark that makes it a heading, a
 * bullet, a number, a to-do or a quote (those are the format, not words), and a typed \n taken as the line break it stands for, as a write does.
 */
export function lineWords(body: unknown): string[] {
  if (body === undefined) {
    return [];
  }
  return typedBreaks(String(body))
    .split("\n")
    .map((line) => line.replace(/^\s*(?:#{1,6}|[-*>]|\d+\.|\[[ xX]\])\s+/u, "").trim())
    .filter((line) => line !== "");
}

/**
 * Names a held write's destination from a read's structured answer, never from words written for the model (rule 149): the `field` of the one
 * item under `list` (the answer itself when `list` is undefined) whose `id` is the id, on one line with hidden marks stripped. Undefined when no
 * item has that id, or more than one claims it.
 */
export function namedItem(list: string | undefined, field: string): (data: Json, id: string) => string | undefined {
  return (data, id) => {
    const found = (list === undefined ? [data] : items(member(data, list))).filter((item) => {
      const own = member(item, "id");
      return (typeof own === "string" || typeof own === "number") && String(own) === id;
    });
    const [name = ""] = stripTexts([found.length === 1 ? (text(member(found[0], field)) ?? "") : ""]);
    const shown = oneLine(name, 200).trim();
    return shown === "" ? undefined : shown;
  };
}

/** A text with its line breaks as a write puts them down: a command line cannot hold one, so a typed \n stands for it unless the text has real ones. */
export function typedBreaks(raw: string): string {
  const real = raw.replace(/\r\n?/g, "\n");
  return real.includes("\n") ? real : real.replace(/\\n/g, "\n");
}

/**
 * The names a path from the top puts down, for the check against the person's own words: every folder of it, since a write at a path may make each
 * folder above the new one that is not there yet (nothing here proves it does not), and a folder's name is text like any other. An id, or any value
 * that is no path from the top, writes none of its own.
 */
export function pathWords(path: unknown): string[] {
  const given = String(path ?? "");
  return given.startsWith("/") ? given.split("/").filter((part) => part !== "") : [];
}

function pageOf(tool: AppTool): string {
  const command = `sylo app ${toolVerb(tool.class)} --tool ${tool.name}`;
  const head = [`${command}: ${tool.summary}`, ...(tool.description === undefined ? [] : [tool.description])];
  const usage = [command, ...tool.args.map(usageTerm)].join(" ");
  const examples = tool.examples.flatMap((example) => [`  ${example.command}`, `    ${example.description}`]);
  return [
    head,
    [GATE_LINES[toolGate(tool.class)], `Usage: ${usage}`],
    tool.args.length === 0 ? [] : ["Args:", ...tool.args.map(argLine)],
    [`Output: up to ${tool.output.maxChars} characters; longer output is cut.`],
    ["Examples:", ...examples],
  ]
    .filter((block) => block.length > 0)
    .map((block) => block.join("\n"))
    .join("\n\n");
}

function form(arg: ToolArg): string {
  if (arg.type === "boolean") {
    return `--arg ${arg.name}=<true|false>`;
  }
  if (arg.type === "integer") {
    return `--arg ${arg.name}=<n>`;
  }
  return arg.values === undefined ? `--arg ${arg.name}=<text>` : `--arg ${arg.name}=<${arg.values.join("|")}>`;
}

function usageTerm(arg: ToolArg): string {
  return arg.type !== "boolean" && arg.required === true ? form(arg) : `[${form(arg)}]`;
}

function argLine(arg: ToolArg): string {
  const facts: string[] = [];
  if (arg.type !== "boolean") {
    if (arg.required === true) {
      facts.push("required");
    } else if (arg.default !== undefined) {
      facts.push(`default ${arg.default}`);
    }
    if (arg.type === "integer") {
      facts.push(...bounds(arg.min, arg.max));
    } else if (arg.maxLength !== undefined) {
      facts.push(`at most ${arg.maxLength} chars`);
    }
  }
  return `  ${arg.name}${facts.length === 0 ? "" : ` (${facts.join(", ")})`}: ${arg.description}`;
}

function bounds(min: number | undefined, max: number | undefined): string[] {
  if (min !== undefined && max !== undefined) {
    return [`${min} to ${max}`];
  }
  if (min !== undefined) {
    return [`at least ${min}`];
  }
  return max === undefined ? [] : [`at most ${max}`];
}

/**
 * The problems of a set of apps' tools, empty when every tool passes (rules 146 and 150): a name of its app's, a definition the commands
 * spec's checks pass, examples of its own command, a manual of at most 500 tokens, an approval exactly for `act`, a label for each field an
 * `app` approval shows, and a delete's item a required argument.
 */
export function toolProblems(sets: readonly AppTools[]): string[] {
  const problems: string[] = [];
  const names = new Set<string>();
  for (const set of sets) {
    if (!NAME.test(set.app) || !VERSION.test(set.version)) {
      problems.push(`${set.app}: its id or version is malformed`);
    }
    for (const tool of set.tools) {
      if (names.has(tool.name)) {
        problems.push(`${tool.name}: named twice`);
      }
      names.add(tool.name);
      problems.push(...oneToolProblems(set, tool), ...approvalProblems(tool), ...writtenProblems(tool));
    }
  }
  return problems;
}

function oneToolProblems(set: AppTools, tool: AppTool): string[] {
  const at = tool.name;
  const problems: string[] = [];
  if (!TOOL_NAME.test(tool.name) || !tool.name.startsWith(`${set.app}.`)) {
    problems.push(`${at}: not a tool name of ${set.app}'s`);
  }
  if (!tool.mapper.startsWith(`${tool.name}@`) || !/^[1-9][0-9]{0,5}$/.test(tool.mapper.slice(tool.name.length + 1))) {
    problems.push(`${at}: its mapper isn't named after it`);
  }
  if (!["read", "draft", "act"].includes(tool.class)) {
    problems.push(`${at}: its class is none of read, draft and act`);
    return problems;
  }
  const checked = checkAction(toolDefinition(tool));
  if (!checked.ok) {
    problems.push(`${at}: ${checked.error.code} at ${checked.error.path}`);
  }
  if (
    tool.pages !== undefined &&
    (tool.class !== "read" || tool.mcp !== undefined || !Number.isInteger(tool.pages.max) || tool.pages.max < 2 || tool.pages.max > MAX_PAGES)
  ) {
    problems.push(`${at}: only a read tool without an MCP form reads pages, 2 to ${MAX_PAGES} of them`);
  }
  const command = `sylo app ${toolVerb(tool.class)} --tool ${tool.name}`;
  if (!tool.examples.every((example) => example.command === command || example.command.startsWith(`${command} `))) {
    problems.push(`${at}: an example isn't its own command`);
  }
  if (estimateTokens(toolHelp(tool)) > MAX_TOOL_PAGE_TOKENS || estimateTokens(toolHelp(tool, true)) > MAX_TOOL_PAGE_TOKENS) {
    problems.push(`${at}: its manual is over ${MAX_TOOL_PAGE_TOKENS} tokens`);
  }
  return problems;
}

/** What only a draft tool may say, said by a tool that is not one. */
function nonDraftProblems(tool: AppTool): string[] {
  if (tool.ownWords !== undefined || tool.written !== undefined) {
    return [`${tool.name}: only a draft tool can be held to the person's own words`];
  }
  if (tool.reaches !== undefined) {
    return [`${tool.name}: only a draft tool says where it reaches; an act tool's approval does`];
  }
  return [];
}

/** A draft tool says which texts it writes: with none named, a write after a read could carry any. */
function writtenProblems(tool: AppTool): string[] {
  return tool.class === "draft" && tool.written === undefined
    ? [`${tool.name}: a draft tool says which texts it writes (written), and says none when it writes no text of its own`]
    : [];
}

function approvalProblems(tool: AppTool): string[] {
  const { approval } = tool;
  if (tool.class === "draft" && tool.reaches !== "self") {
    return [`${tool.name}: a draft tool says it reaches only the person (reaches self); one that reaches others is an act tool`];
  }
  const stray = tool.class === "draft" ? [] : nonDraftProblems(tool);
  if (stray.length > 0) {
    return stray;
  }
  if ((tool.class === "act") !== (approval !== undefined)) {
    return [`${tool.name}: an approval is for act tools alone, and every act tool has one`];
  }
  if (approval?.kind === "app" && !["others", "self"].includes(approval.reaches)) {
    return [`${tool.name}: an app approval says where it reaches, others or self`];
  }
  if (approval?.kind === "app" && (approval as { readonly pays?: unknown }).pays !== false) {
    return [`${tool.name}: an app approval says it pays nothing, pays: false`];
  }
  if (approval?.kind === "app" && !tool.args.every((arg) => arg.label !== undefined && LABEL.test(arg.label))) {
    return [`${tool.name}: every field an app approval shows needs a label`];
  }
  if (approval?.kind === "delete") {
    const item = tool.args.find((arg) => arg.name === approval.item);
    if (item === undefined || item.type !== "string" || item.required !== true || !NAME.test(approval.what)) {
      return [`${tool.name}: a delete's item is one required text argument, and its what a name`];
    }
  }
  return [];
}

/** Throws at the first problem, so a build whose tools break the spec never starts. */
export function checkedTools(sets: readonly AppTools[]): readonly AppTools[] {
  const [first] = toolProblems(sets);
  if (first !== undefined) {
    throw new Error(`the app tools break the commands spec: ${first}`);
  }
  return sets;
}

/**
 * Reads `--arg name=value` pairs against the tool's arguments (rule 149): every name one of its own, given once, each value of its type and
 * within its bounds, every required one given; defaults filled in. Messages name an argument only when it is one of the tool's.
 */
export function readArgs(tool: AppTool, pairs: readonly string[]): ArgValues {
  const given = givenArgs(tool, pairs);
  const values: Record<string, string | number | boolean | undefined> = {};
  for (const arg of tool.args) {
    const raw = given.get(arg.name);
    if (raw !== undefined) {
      values[arg.name] = argValue(arg, raw, tool);
    } else if (arg.type === "boolean") {
      values[arg.name] = false;
    } else if (arg.required === true) {
      throw new CommandError({ code: "missing_flag", message: `${tool.name} needs the argument ${arg.name}.`, hint: usageHint(tool) });
    } else {
      values[arg.name] = arg.default;
    }
  }
  return values;
}

/**
 * Reads only the `name=value` pairs given, each against the tool's argument of that name as `readArgs` reads it, filling in nothing: the
 * values a routine's allowance pins (commands spec, rule 154).
 */
export function readGivenArgs(tool: AppTool, pairs: readonly string[]): ArgValues {
  const values: Record<string, string | number | boolean> = {};
  for (const [name, raw] of givenArgs(tool, pairs)) {
    const arg = tool.args.find((each) => each.name === name);
    if (arg !== undefined) {
      values[name] = argValue(arg, raw, tool);
    }
  }
  return values;
}

/** Each pair's raw value by its argument's name: every pair `name=value`, every name the tool's, none twice. */
function givenArgs(tool: AppTool, pairs: readonly string[]): ReadonlyMap<string, string> {
  const given = new Map<string, string>();
  for (const pair of pairs) {
    const at = pair.indexOf("=");
    if (at < 0) {
      throw argError(`--arg takes name=value, such as --arg ${tool.args[0]?.name ?? "name"}=...`, tool);
    }
    const name = pair.slice(0, at);
    if (!tool.args.some((each) => each.name === name)) {
      const typed = typedName(name, 32);
      const takes = `It takes: ${tool.args.map((each) => each.name).join(", ")}.`;
      throw argError(typed === undefined ? `${tool.name} takes no such argument. ${takes}` : `${tool.name} takes no argument ${typed}. ${takes}`, tool);
    }
    if (given.has(name)) {
      throw argError(`The argument ${name} is given twice; give it once.`, tool);
    }
    given.set(name, pair.slice(at + 1));
  }
  return given;
}

function argValue(arg: ToolArg, raw: string, tool: AppTool): string | number | boolean {
  switch (arg.type) {
    case "boolean":
      return switchValue(arg, raw, tool);
    case "integer":
      return integerValue(arg, raw, tool);
    default:
      return textValue(arg, raw, tool);
  }
}

function switchValue(arg: ToolArg, raw: string, tool: AppTool): boolean {
  if (raw !== "true" && raw !== "false") {
    throw argError(`The argument ${arg.name} is true or false.`, tool);
  }
  return raw === "true";
}

function integerValue(arg: Extract<ToolArg, { readonly type: "integer" }>, raw: string, tool: AppTool): number {
  const value = INTEGER.test(raw) ? Number(raw) : Number.NaN;
  const inBounds = (arg.min === undefined || value >= arg.min) && (arg.max === undefined || value <= arg.max);
  if (!Number.isSafeInteger(value) || !inBounds) {
    throw argError(`The argument ${arg.name} takes a whole number${rangeWords(arg.min, arg.max)}.`, tool);
  }
  return value;
}

function textValue(arg: Extract<ToolArg, { readonly type: "string" }>, raw: string, tool: AppTool): string {
  if (arg.values !== undefined) {
    if (!arg.values.includes(raw)) {
      throw argError(`The argument ${arg.name} takes one of: ${arg.values.join(", ")}.`, tool);
    }
    return raw;
  }
  if (raw.trim() === "") {
    throw argError(`The argument ${arg.name} can't be empty.`, tool);
  }
  const most = arg.maxLength ?? 20000;
  if (codePointLength(raw) > most) {
    throw argError(`The argument ${arg.name} takes at most ${most} characters.`, tool);
  }
  return raw;
}

function rangeWords(min: number | undefined, max: number | undefined): string {
  if (min !== undefined && max !== undefined) {
    return ` from ${min} to ${max}`;
  }
  if (min !== undefined) {
    return ` of at least ${min}`;
  }
  return max === undefined ? "" : ` of at most ${max}`;
}

function argError(message: string, tool: AppTool): CommandError {
  return new CommandError({ code: "invalid_flag_value", message, hint: usageHint(tool) });
}

function usageHint(tool: AppTool): string {
  return `sylo app help --tool ${tool.name} prints its manual.`;
}

// Reading a tool's answer: outside content, read member by member, nothing assumed of its shape.

export type Json = unknown;

export function member(value: Json, name: string): Json {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Readonly<Record<string, unknown>>)[name] : undefined;
}

export function items(value: Json): readonly Json[] {
  return Array.isArray(value) ? value : [];
}

export function text(value: Json): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function count(value: Json): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;
}

/** Outside content on one line: runs of spaces and control characters as one space, cut at `max` code points. */
export function oneLine(value: string, max: number): string {
  const line = value.replace(/[\s\p{Cc}\u2028\u2029]+/gu, " ").trim();
  const points = Array.from(line);
  return points.length <= max ? line : `${points.slice(0, max - 1).join("")}…`;
}

/** Outside content kept in lines, its line ends made one, without control characters. */
export function lines(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[\p{Cc}\u2028\u2029]/gu, (character) => (character === "\n" || character === "\t" ? character : " "))
    .trim();
}

/** A provider's time as its UTC date, `2026-10-20`, or undefined when it isn't one. */
export function dayOf(value: Json): string | undefined {
  const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(at) ? new Date(at).toISOString().slice(0, 10) : undefined;
}

/** A provider's time as its UTC date and minute, `2026-10-20 09:15 UTC`, or undefined when it isn't one. */
export function momentOf(value: Json): string | undefined {
  const at = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(at) ? `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC` : undefined;
}

/** A provider's id, shown only when it has the form `shape` gives: anything else could be words a page wrote. */
export function idOf(value: Json, shape: RegExp): string | undefined {
  const number = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : undefined;
  const id = typeof value === "string" ? value : number;
  return id !== undefined && shape.test(id) ? id : undefined;
}
