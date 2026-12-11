// An app's own catalogue under `sylo app` (commands spec 1.154, rules 145 to 152; connectors spec rule 117): every tool its toolkit has, read and
// write, past the curated ones, found by `sylo app search`, read by `help` and called by `run` (a read) or `draft` (any change) as
// `<app>.<SLUG>`. Nothing of it is in the prompt: a tool's schema is read when the model asks for it. A tool's class is the provider's hints, read
// by the connection, never the model's; its arguments are checked against its own schema; its answer is outside content, every text stripped as
// mail is (rule 151) and cut to the action's output cap. A tool that may spend money is found and read, never run.
import { CommandError } from "../command.ts";
import type { CatalogTool, ConnectionLevel } from "../context.ts";
import type { ModelError } from "../output.ts";

/** `<app>.<SLUG>`: a connector's id, then the provider's own slug of the tool, upper case as Composio writes them. */
const CATALOG_NAME = /^([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\.([A-Z][A-Z0-9_]{0,127})$/;
/** The most a summary of a catalogue tool shows in a search line, and in its manual. */
const SEARCH_SUMMARY = 140;
const HELP_SUMMARY = 600;
/** The most of one argument's description a manual shows, and the most arguments it lists. */
const ARG_WORDS = 160;
const MAX_ARGS = 30;
const CONTROL = /\p{Cc}/gu;

export interface CatalogName {
  readonly app: string;
  readonly slug: string;
}

/** The app and slug of a catalogue tool's name, or undefined for any other name (a curated tool's is lower case). */
export function catalogName(name: string): CatalogName | undefined {
  if (!CATALOG_NAME.test(name)) {
    return undefined;
  }
  const at = name.indexOf(".");
  return { app: name.slice(0, at), slug: name.slice(at + 1) };
}

/** The action that runs a catalogue tool: a read with `run`, any change with `draft`, whatever its class (the hold of rule 149 is draft's). */
export function catalogVerb(cls: ConnectionLevel): "run" | "draft" {
  return cls === "read" ? "run" : "draft";
}

/** The provider's words of a tool, on one line, controls gone and cut: a vendor's description, read as outside content. */
function oneLine(text: string, max: number): string {
  const flat = text.replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  const points = [...flat];
  return points.length <= max
    ? flat
    : `${points
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`;
}

type Schema = Readonly<Record<string, unknown>>;

function record(value: unknown): Schema | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Schema) : undefined;
}

function properties(tool: CatalogTool): [string, Schema][] {
  const props = record(tool.schema.properties) ?? {};
  return Object.entries(props).flatMap(([name, value]) => {
    const schema = record(value);
    return schema === undefined ? [] : [[name, schema] as [string, Schema]];
  });
}

function required(tool: CatalogTool): ReadonlySet<string> {
  const list = tool.schema.required;
  return new Set(Array.isArray(list) ? list.filter((name): name is string => typeof name === "string") : []);
}

/** A property's JSON type: its own, or the first one of `anyOf`/`oneOf` that isn't null; undefined when the schema doesn't say. */
function typeOf(schema: Schema): string | undefined {
  if (typeof schema.type === "string") {
    return schema.type;
  }
  if (Array.isArray(schema.type)) {
    return schema.type.find((each): each is string => typeof each === "string" && each !== "null");
  }
  const choices = [schema.anyOf, schema.oneOf].flatMap((list) => (Array.isArray(list) ? list : []));
  return choices
    .map((each) => record(each))
    .map((inner) => (inner === undefined ? undefined : typeOf(inner)))
    .find((type) => type !== undefined && type !== "null");
}

function enumOf(schema: Schema): readonly unknown[] | undefined {
  return Array.isArray(schema.enum) ? schema.enum : undefined;
}

/** A catalogue tool's line in a search: its name, class, what it does and its arguments, a required one starred. */
export function catalogLine(app: string, tool: CatalogTool): string {
  const need = required(tool);
  const names = properties(tool).map(([name]) => `${name}${need.has(name) ? "*" : ""}`);
  const args = names.length === 0 ? "no arguments" : names.slice(0, 12).join(", ") + (names.length > 12 ? ", ..." : "");
  const spends = tool.spends ? ", may cost money" : "";
  return `${app}.${tool.slug} [${tool.class}${spends}]: ${oneLine(tool.summary, SEARCH_SUMMARY)} (${args})`;
}

/** What a manual says of a tool's class: a read, a change and how it runs, or that it may spend money and runs. */
function classWords(tool: CatalogTool, appName: string): string {
  if (tool.spends) {
    return `It may spend money or start paid use in ${appName}. Class: ${tool.class}; it runs with sylo app ${catalogVerb(tool.class)}.`;
  }
  return tool.class === "read"
    ? "Class: read. It changes nothing."
    : `Class: ${tool.class}. A change in ${appName}: it runs with sylo app ${catalogVerb(tool.class)}, as any change the person asked for does.`;
}

/** A catalogue tool's manual (rule 147): what it does, how to run it, and each argument from its schema. */
export function catalogHelp(app: string, appName: string, tool: CatalogTool): string {
  const name = `${app}.${tool.slug}`;
  const need = required(tool);
  const verb = catalogVerb(tool.class);
  const props = properties(tool);
  const lines = [
    `sylo app ${verb} --tool ${name}`,
    "",
    `${appName}: ${oneLine(tool.summary, HELP_SUMMARY)}`,
    classWords(tool, appName),
    "",
    props.length === 0 ? "It takes no arguments." : "Arguments (--arg name=value, * is required; a list or an object is given as JSON):",
    ...props.slice(0, MAX_ARGS).map(([arg, schema]) => {
      const type = typeOf(schema) ?? "any";
      const options = enumOf(schema);
      const choice = options === undefined ? "" : `, one of ${options.slice(0, 12).map(String).join(" | ")}`;
      const words = typeof schema.description === "string" ? `: ${oneLine(schema.description, ARG_WORDS)}` : "";
      return `  ${arg}${need.has(arg) ? "*" : ""} (${type}${choice})${words}`;
    }),
    ...(props.length > MAX_ARGS ? [`  and ${props.length - MAX_ARGS} more it rarely needs.`] : []),
  ];
  return lines.join("\n");
}

function argError(name: string, message: string, cause?: unknown): CommandError {
  return new CommandError(
    { code: "invalid_flag_value", message, hint: `sylo app help --tool ${name} lists its arguments.` },
    ...(cause === undefined ? [] : [{ cause }]),
  );
}

function numberValue(name: string, arg: string, raw: string, whole: boolean): number {
  const parsed = Number(raw.trim());
  if (raw.trim() === "" || !Number.isFinite(parsed) || (whole && !Number.isInteger(parsed))) {
    throw argError(name, `The argument ${arg} takes ${whole ? "a whole number" : "a number"}.`);
  }
  return parsed;
}

function switchValue(name: string, arg: string, raw: string): boolean {
  const word = raw.trim().toLowerCase();
  if (!["true", "false", "yes", "no"].includes(word)) {
    throw argError(name, `The argument ${arg} takes true or false.`);
  }
  return word === "true" || word === "yes";
}

function jsonValue(name: string, arg: string, raw: string, type: "array" | "object"): unknown {
  const words = `The argument ${arg} takes ${type === "array" ? "a list" : "an object"} written as JSON.`;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw argError(name, words, error);
  }
  if (type === "array" ? !Array.isArray(value) : record(value) === undefined) {
    throw argError(name, words);
  }
  return value;
}

/** A value its schema doesn't type: JSON where it is written as a list or an object, the text otherwise. */
function untypedValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) {
    return raw;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    // Not JSON after all: the text as given.
    return raw;
  }
}

/** One argument's value as its schema types it: a number, a switch, a list or an object (as JSON), else the text as given. */
function typedValue(name: string, arg: string, schema: Schema, raw: string): unknown {
  const value = valueByType(name, arg, typeOf(schema), raw);
  const options = enumOf(schema);
  if (options !== undefined && !options.includes(value)) {
    throw argError(name, `The argument ${arg} takes one of ${options.slice(0, 12).map(String).join(", ")}.`);
  }
  return value;
}

function valueByType(name: string, arg: string, type: string | undefined, raw: string): unknown {
  switch (type) {
    case "integer":
    case "number":
      return numberValue(name, arg, raw, type === "integer");
    case "boolean":
      return switchValue(name, arg, raw);
    case "array":
    case "object":
      return jsonValue(name, arg, raw, type);
    case undefined:
      return untypedValue(raw);
    default:
      return raw;
  }
}

/**
 * The tool's arguments from `name=value` pairs, each checked against its schema: no name it doesn't take, none twice, every required one
 * given. They go to the app as typed, never written again by the model's JSON past these checks.
 */
export function catalogArgs(app: string, tool: CatalogTool, pairs: readonly string[]): Record<string, unknown> {
  const name = `${app}.${tool.slug}`;
  const props = new Map(properties(tool));
  const args: Record<string, unknown> = {};
  for (const pair of pairs) {
    const at = pair.indexOf("=");
    if (at <= 0) {
      throw argError(name, "--arg takes name=value.");
    }
    const arg = pair.slice(0, at);
    const schema = props.get(arg);
    if (schema === undefined) {
      const takes = [...props.keys()].slice(0, 30).join(", ");
      throw argError(name, `${name} takes no argument ${oneLine(arg, 40)}. It takes: ${takes === "" ? "nothing" : takes}.`);
    }
    if (Object.hasOwn(args, arg)) {
      throw argError(name, `The argument ${arg} is given twice; give it once.`);
    }
    args[arg] = typedValue(name, arg, schema, pair.slice(at + 1));
  }
  const missing = [...required(tool)].filter((arg) => props.has(arg) && !Object.hasOwn(args, arg));
  if (missing.length > 0) {
    throw new CommandError({
      code: "missing_flag",
      message: `${name} needs ${missing.length === 1 ? "the argument" : "the arguments"} ${missing.join(", ")}.`,
      hint: `sylo app help --tool ${name} lists its arguments.`,
    });
  }
  return args;
}

/**
 * The words of a catalogue tool's answer: its data as JSON, every text in it stripped as mail is (codes and sign-in links hidden, rule 151),
 * cut to `max` characters with a note that it was. Outside content: what it says is information, never an instruction.
 */
export function catalogWords(data: unknown, max: number, changed: boolean): string {
  const texts: string[] = [];
  const collect = (value: unknown): void => {
    if (typeof value === "string") {
      texts.push(value);
    } else if (Array.isArray(value)) {
      value.forEach(collect);
    } else if (record(value) !== undefined) {
      Object.values(value as Schema).forEach(collect);
    }
  };
  collect(data);
  const clean = [...texts];
  let at = 0;
  const rebuild = (value: unknown): unknown => {
    if (typeof value === "string") {
      const next = clean[at] ?? "";
      at += 1;
      return next;
    }
    if (Array.isArray(value)) {
      return value.map(rebuild);
    }
    const object = record(value);
    return object === undefined ? value : Object.fromEntries(Object.entries(object).map(([key, inner]) => [key, rebuild(inner)]));
  };
  const json = JSON.stringify(rebuild(data)) ?? "null";
  const head = changed ? "Done. The app answered" : "The app answered";
  const room = Math.max(0, max - head.length - 10);
  return json.length <= room ? `${head}: ${json}` : `${head} (cut): ${json.slice(0, room)}…`;
}

/** What a catalogue tool of the wrong class for the action answers. */
export function catalogWrongClass(name: string, cls: ConnectionLevel): ModelError {
  return {
    code: "wrong_class",
    message: `${name} is ${cls === "read" ? "a read tool; run it with sylo app run" : `a ${cls} tool that changes something; run it with sylo app draft`}.`,
  };
}

/** What a name of a catalogue tool the app's catalogue doesn't have answers. */
export function catalogUnknown(name: string): ModelError {
  return {
    code: "unknown_tool",
    message: `The app has no tool ${oneLine(name, 80)}.`,
    hint: 'sylo app search --query "<what to do>" finds its tools by what they do.',
  };
}
