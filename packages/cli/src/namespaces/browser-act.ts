// `sylo browser act`'s steps (docs/specs/commands/changes/browser-act.md, browser-act-structured.md): `--steps` is a JSON array of `{verb, ref, text}`, which a model writes
// the way it writes any tool argument; the old `--step "<verb> [<ref>] [<rest>]"` is still read. Either way every step is parsed whole before any of them runs. A step is
// one of the single commands a form takes (click, type, select, press, wait, scroll) and nothing else: it becomes the same flags that command takes, and goes through the same
// function and gates (`stepAction` in browser.ts). Pay, fill, open, back, tabs, look, drag, upload and keep are never steps. Our own words only: no value of a step is echoed.

import type { BrowserAction, BrowserFlags } from "@sylo/protocol/box/checkout";
import { fitsBoxArg } from "@sylo/protocol/box/ops";
import { CommandError } from "../command.ts";
import type { ModelError } from "../output.ts";

/** The fewest and the most steps one act takes. */
export const MIN_STEPS = 1;
export const MAX_STEPS = 8;
/** The most characters of one step. */
export const MAX_STEP = 300;
/** The most characters of `--steps`: eight steps of the longest length and the JSON around them. */
export const MAX_STEPS_TEXT = 3200;

/** One step, parsed: the single command it is, the flags that command takes, and the words the stop text names it by (the verb and the ref, never a typed value). */
export interface ActStep {
  readonly action: BrowserAction;
  readonly flags: BrowserFlags;
  readonly label: string;
  /** The ref the step acts on, when it names one: pinned to the role and name it had when the model chose it. */
  readonly ref?: string;
}

const REF_SHAPE = /^e[1-9][0-9]*$/u;
const SECONDS_SHAPE = /^[0-9]{1,2}$/u;

/** A step the act does not take, by the single command that does. */
const SINGLE_ONLY: Readonly<Record<string, string>> = {
  pay: "A payment is never a step: run sylo browser pay with the paying button's ref.",
  fill: "A sign-in field is never a step: run sylo browser fill.",
  upload: "A file is never a step: run sylo browser upload.",
  keep: "A key is never a step: run sylo browser keep.",
  open: "A new page is not a step: run sylo browser open.",
  back: "Going back is not a step: run sylo browser back.",
  tabs: "A tab is not a step: run sylo browser tabs.",
  look: "A look is not a step: run sylo browser look.",
  observe: "A look at the page is not a step: run sylo browser observe.",
  drag: "A drag is not a step: run sylo browser drag.",
};

/** The shape of each verb's step, as the refusal of a step of that verb shows it. */
const SHAPES: Readonly<Record<string, string>> = {
  click: '{"verb":"click","ref":"e12"}',
  type: '{"verb":"type","ref":"e14","text":"Lisbon"} (add "clear":true to empty the field first)',
  select: '{"verb":"select","ref":"e18","text":"2 adults"}',
  press: '{"verb":"press","ref":"e14","text":"enter"} (ref is optional)',
  wait: '{"verb":"wait","text":"5"} (text is seconds, 1 to 30, or words to wait for)',
  scroll: '{"verb":"scroll","text":"down"} (text is up or down; or "ref":"e30" alone)',
};
const ALL_SHAPES = 'Steps: [{"verb":"click","ref":"e12"},{"verb":"type","ref":"e14","text":"Lisbon"}], verbs click, type, select, press, wait, scroll.';

function shapeHint(verb: string): string {
  const shape = Object.hasOwn(SHAPES, verb) ? SHAPES[verb] : undefined;
  return shape === undefined ? ALL_SHAPES : `A ${verb} step is ${shape}.`;
}

function refused(index: number, verb: string, reason: string): CommandError {
  const error: ModelError = {
    code: "invalid_flag_value",
    message: `Step ${index + 1} is not one that sylo browser act takes, so no step was done.`,
    hint: `${reason} ${shapeHint(verb)}`,
  };
  return new CommandError(error);
}

function refusedAll(message: string, hint: string): CommandError {
  return new CommandError({ code: "invalid_flag_value", message, hint });
}

/**
 * The steps of an act, or the refusal of the whole act. `steps` is the JSON array (or one step object) of `--steps`; `given` is the old `--step` list of strings. Exactly one
 * of them is given; a count outside 1 to 8 or any one step that is not a step refuses everything, and nothing runs before every step has passed.
 */
export function parseSteps(given: unknown, steps?: unknown): readonly ActStep[] {
  const old = Array.isArray(given) ? given : [];
  const json = typeof steps === "string" ? steps : undefined;
  if (old.length > 0 && json !== undefined) {
    throw refusedAll("Give sylo browser act its steps once, as --steps or as --step each, not both.", ALL_SHAPES);
  }
  const raw = json === undefined ? old : listOf(json);
  if (raw.length < MIN_STEPS || raw.length > MAX_STEPS) {
    throw refusedAll(`sylo browser act takes ${MIN_STEPS} to ${MAX_STEPS} steps.`, `Pass them as --steps, a JSON array. ${ALL_SHAPES}`);
  }
  return raw.map((each, index) => parseEach(each, index));
}

/** `--steps` as a list: a JSON array, or one step on its own. */
function listOf(text: string): readonly unknown[] {
  const parsed = jsonOf(text);
  if (parsed === undefined) {
    throw refusedAll("--steps is not valid JSON, so no step was done.", `Write it as a JSON array of step objects. ${ALL_SHAPES}`);
  }
  return Array.isArray(parsed.value) ? parsed.value : [parsed.value];
}

function jsonOf(text: string): { readonly value: unknown } | undefined {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

function parseEach(each: unknown, index: number): ActStep {
  if (typeof each === "string") {
    return parseStep(each, index);
  }
  if (typeof each !== "object" || each === null) {
    throw refused(index, "", "A step is an object.");
  }
  return structuredStep(each as Readonly<Record<string, unknown>>, index);
}

/** What a verb takes, by its two words: "need" (must be given), "may" or "no". */
type Take = "need" | "may" | "no";
const TAKES: Readonly<Record<string, readonly [Take, Take]>> = {
  click: ["need", "no"],
  type: ["need", "need"],
  select: ["need", "need"],
  press: ["may", "need"],
  wait: ["no", "may"],
  scroll: ["may", "may"],
};
const KEYS: ReadonlySet<string> = new Set(["verb", "ref", "text", "clear"]);

/** One `{verb, ref, text}` step, checked for what its verb takes, then read as the one-line step it spells so both forms share one reading. */
function structuredStep(step: Readonly<Record<string, unknown>>, index: number): ActStep {
  const verb = typeof step.verb === "string" ? step.verb.toLowerCase().trim() : "";
  if (Object.hasOwn(SINGLE_ONLY, verb)) {
    throw refused(index, verb, SINGLE_ONLY[verb] ?? "");
  }
  const takes = Object.hasOwn(TAKES, verb) ? TAKES[verb] : undefined;
  if (takes === undefined) {
    throw refused(index, "", "A step names its verb.");
  }
  const text = typeof step.text === "number" && Number.isInteger(step.text) ? String(step.text) : step.text;
  const reason = misshapen(step, verb, takes, text);
  if (reason !== undefined) {
    throw refused(index, verb, reason);
  }
  const rest = [step.ref, text].filter((value) => typeof value === "string" && value.trim() !== "").join(" ");
  const parsed = parseStep(`${verb}${step.clear === true ? "!" : ""} ${rest}`.trim(), index);
  // The one-line spelling trims what follows the ref; text given as its own part is typed as it is given (a space at its end is the person's).
  return verb === "type" && typeof text === "string" && typeof parsed.flags.text === "string" ? { ...parsed, flags: { ...parsed.flags, text } } : parsed;
}

/** Why a step's parts are not the ones its verb takes, in words that carry none of its values; undefined when they are. */
function misshapen(step: Readonly<Record<string, unknown>>, verb: string, takes: readonly [Take, Take], text: unknown): string | undefined {
  if (Object.keys(step).some((key) => !KEYS.has(key))) {
    return "A step has only verb, ref, text and clear.";
  }
  if ((step.ref !== undefined && typeof step.ref !== "string") || (text !== undefined && typeof text !== "string")) {
    return "ref and text are text.";
  }
  if (step.clear !== undefined && (step.clear !== true || verb !== "type")) {
    return "Only a type step has clear, and it is true.";
  }
  // A ref is one element's ref and nothing after it: joined into the one-line spelling, "e1 Where" would be a ref and the start of the text.
  if (typeof step.ref === "string" && step.ref.trim() !== "" && !REF_SHAPE.test(step.ref)) {
    return "A ref is an element's ref, such as e12.";
  }
  const [wantsRef, wantsText] = takes;
  const given = (value: unknown) => typeof value === "string" && value.trim() !== "";
  const wrong = (want: Take, value: unknown) => (want === "need" && !given(value)) || (want === "no" && value !== undefined);
  // A scroll takes a direction or a ref, exactly one.
  return wrong(wantsRef, step.ref) || wrong(wantsText, text) || (verb === "scroll" && given(step.ref) === given(text))
    ? "That step has the wrong parts."
    : undefined;
}

function parseStep(text: string, index: number): ActStep {
  const trimmed = text.trim();
  const [word, rest] = split(trimmed);
  const verb = word.toLowerCase();
  if (trimmed === "" || [...trimmed].length > MAX_STEP || /\p{Cc}/u.test(trimmed)) {
    throw refused(index, verb, "A step is one line of at most 300 characters.");
  }
  const step = Object.hasOwn(SINGLE_ONLY, verb) ? undefined : stepOf(verb, rest);
  if (step === undefined || !fitsFlags(step)) {
    throw refused(index, verb.replace(/!$/u, ""), hintFor(verb, rest));
  }
  return step;
}

/** What the refusal of a step says: the single command for a verb that is never a step, the click's own rule, or the grammar. */
function hintFor(verb: string, rest: string): string {
  const single = Object.hasOwn(SINGLE_ONLY, verb) ? SINGLE_ONLY[verb] : undefined;
  if (single !== undefined) {
    return single;
  }
  return verb === "click" && !REF_SHAPE.test(rest)
    ? "A click names an element by its ref, such as e12; a point is sylo browser click --x --y."
    : "Check the step's parts.";
}

/** The first word of `text` and what follows it. */
function split(text: string): readonly [string, string] {
  const space = text.search(/\s/u);
  return space === -1 ? [text, ""] : [text.slice(0, space), text.slice(space).trim()];
}

const REF_ONLY = (rest: string): ActStep | undefined =>
  REF_SHAPE.test(rest) ? { action: "click", flags: { ref: rest }, label: `click ${rest}`, ref: rest } : undefined;

function typeOf(clear: boolean, rest: string): ActStep | undefined {
  const [ref, text] = split(rest);
  return REF_SHAPE.test(ref) && text !== ""
    ? { action: "type", flags: { ref, text, ...(clear ? { clear: true } : {}) }, label: `type${clear ? "!" : ""} ${ref}`, ref }
    : undefined;
}

function selectOf(rest: string): ActStep | undefined {
  const [ref, option] = split(rest);
  return REF_SHAPE.test(ref) && option !== "" ? { action: "select", flags: { ref, option }, label: `select ${ref}`, ref } : undefined;
}

function pressOf(rest: string): ActStep | undefined {
  const [first, others] = split(rest);
  if (REF_SHAPE.test(first)) {
    return others !== "" && !/\s/u.test(others)
      ? { action: "press", flags: { keys: others.toLowerCase(), ref: first }, label: `press ${first}`, ref: first }
      : undefined;
  }
  return first !== "" && others === "" ? { action: "press", flags: { keys: first.toLowerCase() }, label: "press" } : undefined;
}

const STEPS: Readonly<Record<string, (rest: string) => ActStep | undefined>> = {
  click: REF_ONLY,
  type: (rest) => typeOf(false, rest),
  "type!": (rest) => typeOf(true, rest),
  select: selectOf,
  press: pressOf,
  wait: waitOf,
  scroll: scrollOf,
};

function stepOf(verb: string, rest: string): ActStep | undefined {
  return Object.hasOwn(STEPS, verb) ? STEPS[verb]?.(rest) : undefined;
}

function waitOf(rest: string): ActStep | undefined {
  if (rest === "") {
    return { action: "wait", flags: {}, label: "wait" };
  }
  if (SECONDS_SHAPE.test(rest)) {
    return { action: "wait", flags: { seconds: Number(rest) }, label: "wait" };
  }
  return { action: "wait", flags: { text: rest }, label: "wait" };
}

function scrollOf(rest: string): ActStep | undefined {
  if (rest === "up" || rest === "down") {
    return { action: "scroll", flags: { direction: rest }, label: `scroll ${rest}` };
  }
  return REF_SHAPE.test(rest) ? { action: "scroll", flags: { ref: rest }, label: `scroll ${rest}`, ref: rest } : undefined;
}

// The box's own limits on each argument, so a step it would refuse is refused with the whole act, before any step runs.
function fitsFlags(step: ActStep): boolean {
  const op = step.action;
  return Object.entries(step.flags).every(([name, value]) => fitsBoxArg(op, name, value));
}
