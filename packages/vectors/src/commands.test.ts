// Runs the commands spec's vectors against the command line's definitions, help pages and output rules in @sylo/cli, what the model reads
// about an approval card and a routine card, and the call a `sylo browser` action makes against @sylo/protocol/box/checkout.
import { readFileSync } from "node:fs";
import { checkAction, checkCatalog } from "@sylo/cli/check";
import { checkFlagSchema, flagJsonSchema } from "@sylo/cli/flag-schema";
import { actionHelp, help, refusal } from "@sylo/cli/help";
import {
  type ApprovalTextOutcome,
  allowedText,
  approvalOutcomeText,
  approvalText,
  FormatError,
  formatError,
  keptOutput,
  limitOutput,
  placedText,
  preapprovedText,
  type RoutineAlike,
  type RoutineAllowOutcome,
  type RoutineTextOutcome,
  routineAlikeText,
  routineJoinedText,
  routineLiveText,
  routineOutcomeText,
  routineText,
  transcendedText,
} from "@sylo/cli/output";
import { readPart } from "@sylo/cli/result-shape";
import { type BrowserAction, type BrowserFlags, browserActions, browserCall, type KnownNode, type PageNode } from "@sylo/protocol/box/checkout";
import { boxCodes, boxCommandCode, boxOps } from "@sylo/protocol/box/ops";
import { commandCode, deviceHostCodes, opClasses } from "@sylo/protocol/host/ops";
import { describe, expect, test } from "vitest";
import coverage from "../coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, type VectorCase, VectorFields, type VectorValue, vectorFilePath } from "./vectors.ts";

const repoRoot = new URL("../../../", import.meta.url);
const file = parseVectorFile(readFileSync(new URL(vectorFilePath("commands", 1), repoRoot), "utf8"), "commands", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "commands (TypeScript)";
const OPERATIONS = [
  "describe_action",
  "help",
  "refuse",
  "format_error",
  "limit_output",
  "keep_output",
  "read_part",
  "check_flag_schema",
  "approval_text",
  "routine_text",
  "browser_call",
];
const ours = file.cases.filter((vector) => OPERATIONS.includes(vector.operation));

describe(`commands ${file.version.major}.${file.version.minor}`, () => {
  test.for(ours)("$id", (vector) => {
    check(vector);
  });

  test("claims exactly the cases it runs", () => {
    expect(claimedCases(coverage, RUNNER, file)).toEqual(ours.map((vector) => vector.id));
  });

  test("runs every operation the file has", () => {
    expect(new Set(file.cases.map((vector) => vector.operation))).toEqual(new Set(OPERATIONS));
  });

  // So the device-host spec can't turn a Mac's answer into a code the model was never told of.
  test("lists every code a device host's answer becomes among the codes for running a command", () => {
    const listed = runningCodes(readFileSync(new URL("docs/specs/commands/v1.md", repoRoot), "utf8"));
    const outcomes = ["refused", "failed"] as const;
    const given = deviceHostCodes.flatMap((code) => opClasses.flatMap((opClass) => outcomes.map((outcome) => commandCode(outcome, code, opClass))));
    expect(given.filter((code) => !listed.includes(code))).toEqual([]);
    expect(listed).toEqual(expect.arrayContaining(["several_macs", "declined", "needs_permission", "interrupted"]));
  });

  // So the browser-box spec can't turn the box's answer into a code the model was never told of.
  test("lists every code a browser box's answer becomes among the codes for running a command", () => {
    const listed = runningCodes(readFileSync(new URL("docs/specs/commands/v1.md", repoRoot), "utf8"));
    const outcomes = ["refused", "failed", "lost"] as const;
    const given = boxOps.flatMap((op) => outcomes.flatMap((outcome) => boxCodes.map((code) => boxCommandCode(op, outcome, code))));
    expect(given.filter((code) => code === undefined || !listed.includes(code))).toEqual([]);
    expect(listed).toEqual(expect.arrayContaining(["page_changed", "hand_over", "browser_unreachable"]));
  });

  test("lists the codes an approval card's outcome and a connection give among the codes for running a command", () => {
    const listed = runningCodes(readFileSync(new URL("docs/specs/commands/v1.md", repoRoot), "utf8"));
    expect(listed).toEqual(expect.arrayContaining(["not_connected", "several_accounts", "level_too_low", "declined", "expired", "unavailable"]));
    const codes = ours.filter((vector) => vector.operation === "format_error" && "expected" in vector).map((vector) => vector.inputs.text("code"));
    expect(codes).toEqual(expect.arrayContaining(["several_accounts", "level_too_low", "expired"]));
  });
});

/** The codes of the error table's "Running a command" block, in order. */
function runningCodes(spec: string): string[] {
  const block = spec.split("| **Running a command** | |\n")[1]?.split("\n| **")[0] ?? "";
  return [...block.matchAll(/^\| `([a-z0-9_]+)` \|/gm)].map((match) => match[1] ?? "");
}

type Outcome = { readonly ok: true; readonly outputs: unknown } | { readonly ok: false; readonly code: string };

function check(vector: VectorCase): void {
  const outcome = run(vector.operation, vector.inputs);
  if ("error" in vector) {
    expect(outcome).toEqual({ ok: false, code: vector.error });
  } else {
    expect(outcome).toEqual({ ok: true, outputs: plain(vector.expected) });
  }
}

function run(operation: string, inputs: VectorFields): Outcome {
  switch (operation) {
    case "describe_action":
      return describeAction(inputs);
    case "help":
      return helpFor(inputs);
    case "refuse":
      return refuse(inputs);
    case "format_error":
      return formatted(inputs);
    case "limit_output": {
      const limits = { maxChars: inputs.integer("max_chars"), paged: inputs.boolean("paged") };
      return { ok: true, outputs: { text: limitOutput(inputs.text("text"), limits, inputs.integer("offset")) } };
    }
    case "keep_output":
      return { ok: true, outputs: { text: keptOutput(builtText(inputs), { maxChars: inputs.integer("max_chars") }, inputs.text("id")) } };
    case "read_part":
      return partRead(inputs);
    case "check_flag_schema": {
      const result = checkFlagSchema(plain(inputs.get("schema")));
      return result.ok ? { ok: true, outputs: { accepted: true } } : { ok: false, code: result.code };
    }
    case "approval_text":
      return caught(() => approvalTextFor(inputs));
    case "routine_text":
      return caught(() => routineTextFor(inputs));
    case "browser_call":
      return browserCallFor(inputs);
    default:
      throw new Error(`no check for \`${operation}\``);
  }
}

function describeAction(inputs: VectorFields): Outcome {
  const checked = checkAction(plain(inputs.get("definition")));
  if (!checked.ok) {
    return { ok: false, code: checked.error.code };
  }
  const schema = flagJsonSchema(checked.value);
  // Every schema the command line hands out passes its own check.
  expect(checkFlagSchema(schema)).toEqual({ ok: true });
  return { ok: true, outputs: { help: actionHelp(checked.value), schema } };
}

/**
 * A long result's text, written in the file as its parts: a text, or `{"repeat": <text>, "times": <n>}` for a text said n times, joined with nothing
 * between them. A kept result is told by its shape only past 20,000 characters, which no case could hold written out.
 */
function builtText(inputs: VectorFields): string {
  return inputs
    .array("parts")
    .map((part) => {
      if (typeof part === "string") {
        return part;
      }
      if (part instanceof VectorFields) {
        return part.text("repeat").repeat(part.integer("times"));
      }
      throw new Error("each of `parts` is a text or a repeat");
    })
    .join("");
}

/** `sylo task read --items --fields --list` of a kept result's text (rule 248): the part, or `invalid_flag_value` as the command answers every refusal of its own. */
function partRead(inputs: VectorFields): Outcome {
  const asked = (name: string): string | undefined => (inputs.names().includes(name) ? inputs.text(name) : undefined);
  const part = readPart(builtText(inputs), { items: asked("items"), fields: asked("fields"), list: asked("list") }, inputs.text("name"));
  return "refused" in part ? { ok: false, code: "invalid_flag_value" } : { ok: true, outputs: { text: part.text } };
}

function helpFor(inputs: VectorFields): Outcome {
  const checked = checkCatalog(plain(inputs.get("catalog")));
  if (!checked.ok) {
    return { ok: false, code: checked.error.code };
  }
  const words = inputs.array("words").map((word) => {
    if (typeof word !== "string") {
      throw new Error("each of `words` is text");
    }
    return word;
  });
  const result = help(checked.value, words);
  return result.ok ? { ok: true, outputs: { text: result.text } } : { ok: false, code: result.code };
}

function refuse(inputs: VectorFields): Outcome {
  const checked = checkAction(plain(inputs.get("definition")));
  if (!checked.ok) {
    return { ok: false, code: checked.error.code };
  }
  return caught(() => refusal(checked.value));
}

function formatted(inputs: VectorFields): Outcome {
  const base = { code: inputs.text("code"), message: inputs.text("message") };
  const error = inputs.names().includes("hint") ? { ...base, hint: inputs.text("hint") } : base;
  return caught(() => formatError(error));
}

/** The call a `sylo browser` action makes, or the first refusal of rule 84 (rules 83 to 85). */
function browserCallFor(inputs: VectorFields): Outcome {
  const action = browserActions.find((each) => each === inputs.text("action"));
  if (action === undefined) {
    throw new Error(`no browser action \`${inputs.text("action")}\``);
  }
  const call = browserCall(
    action satisfies BrowserAction,
    flagsOf(inputs.object("flags")),
    inputs.array("known").map(nodeOf),
    inputs.array("page").map(nodeOf),
  );
  return call.ok
    ? { ok: true, outputs: { op: call.op, args: call.args, ...(call.press === undefined ? {} : { press: call.press }) } }
    : { ok: false, code: call.code };
}

function flagsOf(fields: VectorFields): BrowserFlags {
  return Object.fromEntries(
    fields.names().map((name) => {
      const value = fields.get(name);
      if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
        throw new Error(`flag \`${name}\` is text, a number or true`);
      }
      return [name, value];
    }),
  );
}

// A node as the vectors write it: its ref when it has one, its role, and its name and states when it has them.
function nodeOf(value: VectorValue): KnownNode & PageNode {
  if (!(value instanceof VectorFields)) {
    throw new Error("a node is an object");
  }
  const names = value.names();
  const states = names.includes("states") ? value.array("states").map((state) => (typeof state === "string" ? state : "")) : undefined;
  return {
    ref: names.includes("ref") ? value.text("ref") : "",
    role: value.text("role"),
    ...(names.includes("name") ? { name: value.text("name") } : {}),
    ...(states === undefined ? {} : { states }),
  };
}

/** A pending line names no card; an outcome names the action it was for (rules 39 and 41). */
function approvalTextFor(inputs: VectorFields): string {
  const outcome = approvalOutcome(inputs.text("outcome"));
  if (outcome === "pending") {
    return approvalText(outcome);
  }
  if (outcome === "placed") {
    return placedText(inputs.text("action"), inputs.text("result"));
  }
  if (outcome === "allowed") {
    return allowedText(inputs.text("action"), inputs.text("result"));
  }
  if (outcome === "preapproved") {
    return preapprovedText(inputs.text("action"), inputs.text("result"));
  }
  if (outcome === "transcended") {
    return transcendedText(inputs.text("action"), inputs.text("result"));
  }
  return approvalOutcomeText(outcome, inputs.text("action"), inputs.names().includes("result") ? inputs.text("result") : undefined);
}

/** A card of an `alike` case: the card's id, whether it is a routine kept, and the words and difference it shows when given. */
function alikeCardOf(each: VectorValue): RoutineAlike {
  const fields = each instanceof VectorFields ? each : undefined;
  if (fields === undefined) {
    throw new Error("a card of an alike case is an object");
  }
  const has = (name: string): boolean => fields.names().includes(name);
  return {
    card: fields.text("card"),
    ...(has("kept") && fields.boolean("kept") ? { kept: true as const } : {}),
    ...(has("title") ? { title: fields.text("title") } : {}),
    ...(has("does") ? { does: fields.text("does") } : {}),
    ...(has("differs") ? { differs: fields.text("differs") } : {}),
  };
}

/** A pending line names no card; an outcome names none (rules 47 and 48). */
function routineTextFor(inputs: VectorFields): string {
  if (inputs.text("outcome") === "joined") {
    return routineJoinedText(inputs.names().includes("title") ? inputs.text("title") : undefined);
  }
  if (inputs.text("outcome") === "live") {
    return routineLiveText(inputs.text("routine"), inputs.names().includes("title") ? inputs.text("title") : undefined);
  }
  if (inputs.text("outcome") === "alike") {
    return routineAlikeText(inputs.array("cards").map(alikeCardOf));
  }
  const outcome = routineOutcome(inputs.text("outcome"));
  if (outcome === "pending") {
    return routineText(outcome);
  }
  const allow = inputs.names().includes("allow") ? routineAllow(inputs.text("allow")) : undefined;
  return routineOutcomeText(outcome, inputs.names().includes("routine") ? inputs.text("routine") : undefined, allow);
}

function routineAllow(allow: string): RoutineAllowOutcome {
  const known = (["kept", "dropped"] as const).find((each) => each === allow);
  if (known === undefined) {
    throw new Error(`no routine allow outcome \`${allow}\``);
  }
  return known;
}

function approvalOutcome(outcome: string): ApprovalTextOutcome {
  const known = (["pending", "approved", "placed", "allowed", "preapproved", "transcended", "declined", "expired"] as const).find((each) => each === outcome);
  if (known === undefined) {
    throw new Error(`no approval outcome \`${outcome}\``);
  }
  return known;
}

function routineOutcome(outcome: string): RoutineTextOutcome {
  const known = (["pending", "signed", "declined", "expired"] as const).find((each) => each === outcome);
  if (known === undefined) {
    throw new Error(`no routine outcome \`${outcome}\``);
  }
  return known;
}

function caught(write: () => string): Outcome {
  try {
    return { ok: true, outputs: { text: write() } };
  } catch (error) {
    if (error instanceof FormatError) {
      return { ok: false, code: error.code };
    }
    throw error;
  }
}

// Definitions and schemas go to the code under test as the plain JSON they were in the file; this spec's vectors hold no bytes.
function plain(value: VectorValue): unknown {
  if (value instanceof VectorFields) {
    return Object.fromEntries(value.names().map((name) => [name, plain(value.get(name))]));
  }
  if (Array.isArray(value)) {
    return value.map(plain);
  }
  if (value instanceof Uint8Array) {
    throw new Error("the commands vectors hold no bytes");
  }
  return value;
}
