// The checks a command definition and a catalogue pass before anything is built from them (docs/specs/commands/v1.md, rules 8 to 20). Definitions
// are plain data, so the spec's vectors and a TypeScript catalogue go through the same checks.
import type * as z from "zod";
import { type ActionDefinition, actionDefinitionSchema, type Catalog, catalogSchema, type FlagDefinition } from "./definition.ts";
import { actionHelp } from "./help.ts";
import { codePointLength } from "./text.ts";

// About 600 tokens of English, the most one manual may cost.
export const MAX_HELP_PAGE = 2400;

// In reporting order: within a pass, the first code that applies is the one reported.
export const DEFINITION_ERROR_CODES = [
  "unknown_member",
  "missing_member",
  "invalid_type",
  "invalid_name",
  "invalid_text",
  "invalid_value",
  "duplicate_flag",
  "invalid_flag",
  "invalid_output",
  "invalid_example",
  "help_too_long",
  "duplicate_namespace",
  "duplicate_action",
  "undefined_namespace",
  "empty_namespace",
] as const;
export type DefinitionErrorCode = (typeof DEFINITION_ERROR_CODES)[number];

/** Where a definition breaks the spec: `path` is for the author, written from the root `$`, and isn't part of the contract. */
export interface DefinitionError {
  readonly code: DefinitionErrorCode;
  readonly path: string;
}

export type Checked<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: DefinitionError };

/** Checks one action definition: the shape pass, then the consistency pass. */
export function checkAction(input: unknown): Checked<ActionDefinition> {
  const parsed = actionDefinitionSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: shapeError(parsed.error.issues, input) };
  }
  return firstOf(actionProblems(parsed.data, "$"), parsed.data);
}

/** Checks a whole catalogue: every definition's shape, then each action's consistency, then the catalogue itself. */
export function checkCatalog(input: unknown): Checked<Catalog> {
  const parsed = catalogSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: shapeError(parsed.error.issues, input) };
  }
  const catalog = parsed.data;
  const consistency = catalog.actions.flatMap((action, index) => actionProblems(action, `$.actions[${index}]`));
  return firstOf(consistency.length > 0 ? consistency : catalogProblems(catalog), catalog);
}

function firstOf<T>(problems: readonly DefinitionError[], value: T): Checked<T> {
  const first = earliest(problems);
  return first === undefined ? { ok: true, value } : { ok: false, error: first };
}

function earliest(problems: readonly DefinitionError[]): DefinitionError | undefined {
  let first: DefinitionError | undefined;
  for (const problem of problems) {
    if (first === undefined || DEFINITION_ERROR_CODES.indexOf(problem.code) < DEFINITION_ERROR_CODES.indexOf(first.code)) {
      first = problem;
    }
  }
  return first;
}

const NAME_MEMBERS: ReadonlySet<PropertyKey> = new Set(["namespace", "action", "name"]);
const TEXT_MEMBERS: ReadonlySet<PropertyKey> = new Set(["summary", "description", "command", "says"]);

function shapeError(issues: readonly z.core.$ZodIssue[], input: unknown): DefinitionError {
  const problems = issues.map((issue) => ({ code: shapeCode(issue, input), path: formatPath(issue.path) }));
  return earliest(problems) ?? { code: "invalid_type", path: "$" };
}

// zod reports what failed; the spec's code also depends on which member it was and on the raw value (missing, or of another JSON type).
function shapeCode(issue: z.core.$ZodIssue, input: unknown): DefinitionErrorCode {
  const found = valueAt(input, issue.path);
  switch (issue.code) {
    case "unrecognized_keys":
      return "unknown_member";
    case "invalid_type":
      return found.present ? "invalid_type" : "missing_member";
    case "invalid_union":
    case "invalid_value":
      if (!found.present) {
        return "missing_member";
      }
      return typeof found.value === "string" ? "invalid_value" : "invalid_type";
    default:
      return issue.code === "too_big" || issue.code === "too_small" ? rangeCode(issue, issue.path) : memberCode(issue.path);
  }
}

function rangeCode(issue: z.core.$ZodIssueTooBig | z.core.$ZodIssueTooSmall, path: readonly PropertyKey[]): DefinitionErrorCode {
  return issue.origin === "string" ? memberCode(path) : "invalid_value";
}

function memberCode(path: readonly PropertyKey[]): DefinitionErrorCode {
  const member = path.findLast((key) => typeof key === "string");
  if (member !== undefined && NAME_MEMBERS.has(member)) {
    return "invalid_name";
  }
  return member !== undefined && TEXT_MEMBERS.has(member) ? "invalid_text" : "invalid_value";
}

function valueAt(input: unknown, path: readonly PropertyKey[]): { readonly present: boolean; readonly value?: unknown } {
  let current: unknown = input;
  for (const key of path) {
    if (typeof current !== "object" || current === null || !Object.hasOwn(current, key)) {
      return { present: false };
    }
    current = Reflect.get(current, key);
  }
  return { present: true, value: current };
}

function formatPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>((text, key) => (typeof key === "number" ? `${text}[${key}]` : `${text}.${String(key)}`), "$");
}

function actionProblems(definition: ActionDefinition, path: string): DefinitionError[] {
  const problems: DefinitionError[] = [];
  const seen = new Set<string>();
  for (const [index, flag] of (definition.flags ?? []).entries()) {
    const flagPath = `${path}.flags[${index}]`;
    if (seen.has(flag.name)) {
      problems.push({ code: "duplicate_flag", path: `${flagPath}.name` });
    }
    seen.add(flag.name);
    if (!isConsistentFlag(flag)) {
      problems.push({ code: "invalid_flag", path: flagPath });
    }
  }
  if (definition.output.paged === true && definition.gate !== "read") {
    problems.push({ code: "invalid_output", path: `${path}.output.paged` });
  }
  const command = `sylo ${definition.namespace} ${definition.action}`;
  for (const [index, example] of definition.examples.entries()) {
    if (example.command !== command && !example.command.startsWith(`${command} `)) {
      problems.push({ code: "invalid_example", path: `${path}.examples[${index}].command` });
    }
  }
  if (codePointLength(actionHelp(definition)) > MAX_HELP_PAGE) {
    problems.push({ code: "help_too_long", path });
  }
  return problems;
}

function isConsistentFlag(flag: FlagDefinition): boolean {
  if (flag.type === "boolean") {
    return true;
  }
  const hasDefault = flag.default !== undefined;
  if (hasDefault && (flag.required === true || flag.maxItems !== undefined)) {
    return false;
  }
  if (flag.type === "integer") {
    const { min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = flag;
    return min <= max && (flag.default === undefined || (flag.default >= min && flag.default <= max));
  }
  if (flag.values === undefined) {
    return flag.maxLength !== undefined && !hasDefault;
  }
  const isDefaultAllowed = flag.default === undefined || flag.values.includes(flag.default);
  return flag.maxLength === undefined && new Set(flag.values).size === flag.values.length && isDefaultAllowed;
}

function catalogProblems(catalog: Catalog): DefinitionError[] {
  const problems: DefinitionError[] = [];
  const namespaces = new Set<string>();
  for (const [index, namespace] of catalog.namespaces.entries()) {
    if (namespaces.has(namespace.name)) {
      problems.push({ code: "duplicate_namespace", path: `$.namespaces[${index}].name` });
    }
    namespaces.add(namespace.name);
  }
  const commands = new Set<string>();
  const used = new Set<string>();
  for (const [index, action] of catalog.actions.entries()) {
    const command = `${action.namespace} ${action.action}`;
    if (commands.has(command)) {
      problems.push({ code: "duplicate_action", path: `$.actions[${index}]` });
    }
    commands.add(command);
    used.add(action.namespace);
    if (!namespaces.has(action.namespace)) {
      problems.push({ code: "undefined_namespace", path: `$.actions[${index}].namespace` });
    }
  }
  for (const [index, namespace] of catalog.namespaces.entries()) {
    if (!used.has(namespace.name)) {
      problems.push({ code: "empty_namespace", path: `$.namespaces[${index}]` });
    }
  }
  return problems;
}
