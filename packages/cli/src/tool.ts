// The model's one tool. Its name, description and parameters go to the model with every call and count toward the prompt prefix, so this is
// the only place they're written; change them only with a measurement. A loop adapts this to its own tool type.
import type { CommandLine, ExecuteContext, Outcome } from "./command-line.ts";
import type { JsonObject } from "./flag-schema.ts";
import { formatError, type ModelError } from "./output.ts";
import { quote, tokenize } from "./parse.ts";
import { NAME } from "./text.ts";

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  /** Plain JSON Schema, which passes the flag schema check like every schema the command line hands out. */
  readonly parameters: JsonObject;
}

export const SYLO_TOOL = {
  name: "sylo",
  description: "Run one sylo command line, such as sylo help. Quote values that hold spaces.",
  parameters: {
    type: "object",
    properties: { command: { type: "string" } },
    required: ["command"],
    additionalProperties: false,
  },
} as const satisfies ToolDefinition;

const BAD_ARGUMENTS = { code: "invalid_syntax", message: "The sylo tool takes one argument, command: the command line as a string." } as const;

/** Runs one call of the tool. `input` is the arguments object the model sent, checked here because a model can send anything. */
export async function executeTool<C>(commandLine: CommandLine<C>, input: unknown, context: ExecuteContext<C>): Promise<Outcome> {
  const command = typeof input === "object" && input !== null && Object.hasOwn(input, "command") ? Reflect.get(input, "command") : undefined;
  if (typeof command !== "string") {
    return { text: formatError(BAD_ARGUMENTS), error: BAD_ARGUMENTS.code, action: undefined };
  }
  return await commandLine.execute(command, context);
}

type Refusal = { readonly ok: false; readonly error: ModelError };
export type Called = { readonly ok: true; readonly line: string } | Refusal;

const MAX_WORD = 24;

function refused(code: string, message: string, hint?: string): Refusal {
  return { ok: false, error: { code, message, ...(hint === undefined ? {} : { hint }) } };
}

/** A property's value as the words of its flag: one `--name=value` word each, a switch alone, nothing for a switch that is false; undefined when it can't be one value. */
function wordsOf(name: string, value: unknown): readonly string[] | undefined {
  if (value === true) {
    return [`--${name}`];
  }
  if (value === false) {
    return [];
  }
  if (Array.isArray(value)) {
    const each = value.map((item) => (typeof item === "string" || typeof item === "number" ? wordsOf(name, item) : undefined));
    return each.every((words) => words !== undefined) ? each.flat() : undefined;
  }
  if (typeof value === "string") {
    return value.isWellFormed() && !value.includes("\0") ? [`--${name}=${value}`] : undefined;
  }
  return typeof value === "number" && Number.isSafeInteger(value) ? [`--${name}=${value}`] : undefined;
}

/**
 * The one map from a tool call's arguments to the command line it is, a function of the arguments alone (never of the tool's name): what runs,
 * and what every reader of a record (the privacy floors, the outside marks, the ledger) reads, are this line. `{ action:
 * "note add", text: "x" }` is `sylo note add --text=x`; `{ command }` is the line as written. A value can't change meaning inside the line: each
 * flag is one word, quoted whole, and the line is read back into words and compared with what was given, so a value that can't be written
 * as one word is refused rather than written differently. Errors name the catalogue's and the typed names, never a value (rule 30).
 */
export function lineOfCall(args: unknown): Called {
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    return refused(BAD_ARGUMENTS.code, BAD_ARGUMENTS.message);
  }
  if (!Object.hasOwn(args, "action")) {
    const command = Object.hasOwn(args, "command") ? Reflect.get(args, "command") : undefined;
    return typeof command === "string" ? { ok: true, line: command } : refused(BAD_ARGUMENTS.code, BAD_ARGUMENTS.message);
  }
  const named = nameOfAction(Reflect.get(args, "action"));
  if (named === undefined) {
    return refused("invalid_syntax", "action is one command's name in two words, such as note add.", "Give the namespace and the action, nothing else.");
  }
  const flags = flagWords(args);
  return flags.ok ? readBack(["sylo", ...named, ...flags.words], flags.owners) : flags;
}

/** An action's two words, when it is exactly two words of the names a command has. */
function nameOfAction(action: unknown): [string, string] | undefined {
  const words = typeof action === "string" ? action.split(" ") : [];
  const [namespace, verb] = words;
  return words.length === 2 && namespace !== undefined && verb !== undefined && words.every((word) => NAME.test(word) && word.length <= MAX_WORD)
    ? [namespace, verb]
    : undefined;
}

/** The line the words make, when the command line reads it back as those words: a value can't change meaning inside it. `owners` is the property each word after the first three is of. */
function readBack(words: readonly string[], owners: readonly string[]): Called {
  const line = words.map(quote).join(" ");
  const read = tokenize(line);
  const at = read.ok ? read.words.findIndex((word, index) => word !== words[index]) : 0;
  if (read.ok && read.words.length === words.length && at === -1) {
    return { ok: true, line };
  }
  // The property of the first word that does not read back (the first property when the line does not read at all); none of the first three words is one.
  const name = read.ok ? owners[Math.max(at, 0) - 3] : owners[0];
  return refused(
    "invalid_flag_value",
    name === undefined ? "The call can't be written as one command line." : `--${name} can't be written as one value.`,
    "Shorten it, or send it as a command line in the sylo tool.",
  );
}

/** The words every property but `action` writes, in key order, and the property each word is of. */
function flagWords(args: object): { readonly ok: true; readonly words: string[]; readonly owners: string[] } | Refusal {
  const words: string[] = [];
  const owners: string[] = [];
  for (const name of Object.keys(args)) {
    if (name === "action") {
      continue;
    }
    if (!NAME.test(name) || name.length > 32) {
      return refused("unknown_flag", "A property's name is a flag's name: lower case words joined by hyphens.", "Give the flags of the action beside action.");
    }
    const written = wordsOf(name, Reflect.get(args, name));
    if (written === undefined) {
      return refused(
        "invalid_flag_value",
        `--${name} can't be written as one value.`,
        "A flag takes text, a whole number, a list of those, or true for a switch.",
      );
    }
    words.push(...written);
    owners.push(...written.map(() => name));
  }
  return { ok: true, words, owners };
}

/** The command line a tool call's arguments are, or undefined when they are none: what the readers of a record use in place of `arguments.command`. */
export function commandOfCall(args: unknown): string | undefined {
  const called = lineOfCall(args);
  return called.ok ? called.line : undefined;
}
