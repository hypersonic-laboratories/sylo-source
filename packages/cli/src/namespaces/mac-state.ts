// `sylo mac` with `mac-state` (the commands spec, rules 258 to 261, change `mac-acts-answer-with-the-window`): an action in a window answers with
// the window once it stopped changing, a look can wait for an element or for one to go, a look is never cut short of what the Mac sent, and `sylo mac do` runs a
// few actions in one go. Every look these make is the one `sylo mac look` makes (`askHost`), and every step is its single command's own call. Default mode keeps `MAC`.
import type { ActionSpec, Call, Command, FlagSpec, FlagValues, Namespace } from "../command.ts";
import { CommandError, defineNamespace, RefusalWithText } from "../command.ts";
import type { SyloContext } from "../context.ts";
import type { ActionDefinition } from "../definition.ts";
import { fenceOutside } from "../fence-outside.ts";
import { readFlags } from "../flags.ts";
import { type WindowState, windowLine } from "../mac-window.ts";
import { cutError, formatError, type ModelError } from "../output.ts";
import { codePointLength } from "../text.ts";
import { argsOf, askHost, contentLine, MAC_ACTIONS, type MacAction, type OpWords, RefusedForLook } from "./mac.ts";

/**
 * The settle loop after an action (rule 258). The first look waits 300 ms: macOS draws a click's or a key's effect within a frame or two, and its sheets and menus
 * animate in about 250 ms. Each later look waits 400 ms and is made only while the waits so far and its own come to 1.5 s at most. Two looks that read the same
 * end it, so a window that settled at once costs two looks (two relay round trips), and one still moving three.
 */
export const SETTLE_FIRST_MS = 300;
export const SETTLE_NEXT_MS = 400;
export const SETTLE_LOOKS = 3;
export const SETTLE_MOST_MS = 1500;
/** A look's wait for an element (rule 259): 5 seconds unless set, 30 at most, a look each second. */
export const WAIT_SECONDS = 5;
export const WAIT_MOST_SECONDS = 30;
export const WAIT_EVERY_MS = 1000;
/** The most a result here holds, the most any action's output may be: as much as a Mac's look sends (the device-host spec, rule 12), with our lines above it. */
const MOST_CHARS = 20000;
/** Room kept for our line that says how many lines of a window were left out. */
const CUT_ROOM = 160;
/** Room kept for the fence a mode with no gates puts around the window (`fenceOutside`) and for our lines after it. */
const FENCE_ROOM = 200;
/** The steps of `sylo mac do`, as `sylo browser act` bounds its own. */
export const MIN_STEPS = 1;
export const MAX_STEPS = 8;
export const MAX_STEPS_TEXT = 3200;
/** The longest a `wait` step of `sylo mac do` pauses. */
export const MAX_STEP_WAIT_SECONDS = 10;
/**
 * How long a run the person waits on holds one of these commands (`Command.holdMs`, rule 258): its own run when nothing waits on the person, past which it is told as
 * still going on their Mac. An action is the 3 s the loop holds any `sylo mac` command (past it a call is taken to be waiting on the person), then the settle loop:
 * its 1.5 s of waits and the last look's round trip (`LOOK_HOLD_MS`). A wait for an element is its seconds and a look; `do` is each step's 3 s or its pause, then the
 * settle loop, and is refused before any step when that passes `DO_HOLD_MOST_MS`, so a batch never holds the turn past 30 s.
 */
export const ACTION_HOLD_MS = 3000;
export const LOOK_HOLD_MS = 2000;
export const SETTLE_HOLD_MS = SETTLE_MOST_MS + LOOK_HOLD_MS;
export const DO_HOLD_MOST_MS = 30_000;

/** The Mac's own sentence at the end of an action's line, which the window after it replaces. */
const LOOK_AGAIN = / Look again to see what changed\.$/u;
/** The Mac's own last line when a look listed its most elements (the device-host spec, rule 12). */
const MORE_NOT_SHOWN = /\n\[more not shown\]\n?$/u;
/** An element's line in a look (`e12 button "Send"`): the Mac's numbers start at e1. */
const ELEMENT_LINE = /^e[1-9][0-9]* /mu;

const MORE_ELEMENTS =
  'The window has more elements than one look lists: sylo mac look --find "<words>" shows only those whose title, description or value holds the words.';

/** Words for the permissions a window's actions need, with where the person switches them on, as Full Disk Access's say (rule 153, amended). */
const PERMISSION_WORDS: readonly (readonly [string, { readonly message: string; readonly hint: string }])[] = [
  [
    "needs_permission accessibility",
    {
      message: "Their Mac hasn't given Sylo the Accessibility permission, which reading and working in a window needs.",
      hint: "Only the person can switch it on: System Settings, Privacy and Security, Accessibility, then Sylo. Sylo's setup screen on the Mac has a one-tap link. Tell them.",
    },
  ],
  [
    "needs_permission screen_recording",
    {
      message: "Their Mac hasn't given Sylo the Screen Recording permission, which reading the text in a picture of a window (--ocr) needs.",
      hint: "Only the person can switch it on: System Settings, Privacy and Security, Screen Recording, then Sylo. Sylo's setup screen on the Mac has a one-tap link. Look without --ocr meanwhile.",
    },
  ],
];
/** A computer that isn't a Mac has no System Settings: it reads the plain words every `mac` action has. */
const PERMISSION_NOT_MAC: readonly (readonly [string, { readonly message: string; readonly hint: string }])[] = [
  [
    "needs_permission accessibility",
    { message: "Their Mac lacks the Accessibility permission this needs.", hint: "Only the person can grant it, on the Mac." },
  ],
  [
    "needs_permission screen_recording",
    { message: "Their Mac lacks the Screen Recording permission this needs.", hint: "Only the person can grant it, on the Mac." },
  ],
];

function withPermissions(words: OpWords): OpWords {
  return {
    ...words,
    codes: new Map([...(words.codes ?? []), ...PERMISSION_WORDS]),
    notMac: new Map([...(words.notMac ?? []), ...PERMISSION_NOT_MAC]),
  };
}

function actionNamed(name: string): MacAction & { readonly op: string; readonly words: OpWords } {
  const found = MAC_ACTIONS.find((each) => each.command.definition.action === name);
  if (found?.op === undefined || found.words === undefined) {
    throw new Error(`no sylo mac ${name} of one op`);
  }
  return { ...found, op: found.op, words: found.words };
}

const LOOK = actionNamed("look");
const LOOK_WORDS = withPermissions(LOOK.words);

/** `spec` without the flags the command reads itself, which are never an argument of its op. */
function forTheMac(spec: ActionSpec, own: ReadonlySet<string>): ActionSpec {
  return { ...spec, flags: (spec.flags ?? []).filter((flag) => !own.has(flag.name)) };
}

/** The call a look or a step made by a command runs as: its own idempotency key, after the command's, so a resumed run makes each call once. */
function keyed(call: Call<SyloContext>, suffix: string): Call<SyloContext> {
  const { key, ...rest } = call;
  return key === undefined ? call : { ...rest, key: `${key}:${suffix}` };
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

function text(value: FlagValues[string]): string | undefined {
  return typeof value === "string" ? value : undefined;
}

type Seen = { readonly head: string; readonly text: string } | { readonly failed: ModelError };

/** One look of `app`, as `sylo mac look --app <app> [--find <find>]` makes it: every check, the Mac's own rules and its numbers for the next action. */
async function lookOnce(app: string, find: string | undefined, call: Call<SyloContext>, suffix: string): Promise<Seen> {
  try {
    return await askHost(LOOK.command.definition, LOOK.op, LOOK_WORDS, { app, ...(find === undefined ? {} : { find }) }, keyed(call, suffix));
  } catch (error) {
    if (error instanceof CommandError && !call.signal.aborted) {
      return { failed: error.error };
    }
    throw error;
  }
}

/** The window after an action: its last look's text, and how it was read (`WindowState`): two looks matched, they never did, one look, or a later one failed. */
type Settled = { readonly text: string; readonly state: WindowState } | { readonly failed: ModelError };

/** Looks after an action until two looks read the same or the bound passes (rule 258): the last look, and only what was seen of it. */
async function settle(app: string, find: string | undefined, call: Call<SyloContext>): Promise<Settled> {
  const start = Date.now();
  let last: string | undefined;
  let looks = 0;
  for (let n = 0; n < SETTLE_LOOKS; n++) {
    const wait = n === 0 ? SETTLE_FIRST_MS : SETTLE_NEXT_MS;
    if (n > 0 && Date.now() - start + wait > SETTLE_MOST_MS) {
      break;
    }
    await pause(wait, call.signal);
    call.signal.throwIfAborted();
    const seen = await lookOnce(app, find, call, `look${n + 1}`);
    if ("failed" in seen) {
      // The look that failed may have come after the Mac numbered the window again: the one read is shown, and not as numbers that hold.
      return last === undefined ? seen : { text: last, state: "stale" };
    }
    looks += 1;
    if (seen.text === last) {
      return { text: seen.text, state: "settled" };
    }
    last = seen.text;
  }
  return { text: last ?? "", state: looks > 1 ? "changing" : "once" };
}

/**
 * A look's text in at most `room` code points: cut at a line's end when it does not fit, with our line saying how many lines were left out and how to see them, and
 * our line after a look that listed the Mac's most elements. Never cut in a line, so no number is read half.
 */
function fitted(seen: string, room: number): { readonly text: string; readonly notes: readonly string[] } {
  const more = MORE_NOT_SHOWN.test(seen) ? [MORE_ELEMENTS] : [];
  const budget = room - (more.length === 0 ? 0 : codePointLength(MORE_ELEMENTS) + 1);
  if (codePointLength(seen) <= budget) {
    return { text: seen, notes: more };
  }
  const points = Array.from(seen).slice(0, Math.max(budget - CUT_ROOM, 0));
  const end = points.lastIndexOf("\n");
  const kept = points.slice(0, end > 0 ? end : points.length).join("");
  const left = seen
    .slice(kept.length)
    .split("\n")
    .filter((line) => line.trim() !== "").length;
  const cut = `[${left} more line${left === 1 ? "" : "s"} of the window not shown here: sylo mac look --find "<words>" shows only the elements that hold them]`;
  return { text: kept, notes: [cut, ...more] };
}

/** Whether a mode with no gates fences what a look hands the model, as the command line fences `sylo mac look` itself (`fenceOutside`). */
function fences(call: Call<SyloContext>): boolean {
  return call.ctx.fencesOutside?.({ namespace: "mac", action: "look", gate: "read" }) === true;
}

/**
 * The window a command other than `sylo mac look` shows: the work is marked as having read it (a look is outside content, as `sylo mac look`'s answer is) and it is
 * fenced where the mode fences outside content, then fitted into `room`.
 */
function windowShown(seen: string, room: number, call: Call<SyloContext>): string {
  (call.ctx.outsideHeard ?? call.ctx.outsideRead)?.();
  const fit = fitted(seen, room - FENCE_ROOM);
  return [fences(call) ? fenceOutside(fit.text, "mac look") : fit.text, ...fit.notes].join("\n");
}

/** What follows an action's line when no window could be read after it: plainly that, our words for why, and the look that reads it. */
function notRead(failed: ModelError): string {
  return `The window could not be read after this: ${failed.message} sylo mac look reads it once it can.`;
}

/**
 * Our line before the window of `app` after an action, and the window, fitted with `before` (what the command line puts first: a refusal's error) into the result.
 * The result's form (`Call.windows`) says which app's window it shows, and what it reads as once a later one of that app is in view: everything before the window.
 */
function afterLines(top: string, app: string, seen: { readonly text: string; readonly state: WindowState }, call: Call<SyloContext>, before = ""): string {
  const head = `${top}\n${windowLine(app, seen.state)}`;
  call.windows?.push({ app, head: `${before}${top}\n` });
  return `${head}\n${windowShown(seen.text, MOST_CHARS - codePointLength(before) - codePointLength(head) - 1, call)}`;
}

/**
 * Runs a window command with that Mac's window held for it (`HostCallOptions.alone`), every one of its calls carrying its token, and gives the window back when it
 * ends, however it ends: no other command of the person's acts or looks in that window while it runs, a released one included (rule 258).
 */
async function holdingWindow<T>(call: Call<SyloContext>, run: (held: Call<SyloContext>) => Promise<T>): Promise<T> {
  const token = call.key ?? Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const { hands } = call.ctx;
  const held: Call<SyloContext> = {
    ...call,
    ctx: { ...call.ctx, hands: { ...hands, call: (request, options) => hands.call(request, { ...options, alone: token }) } },
  };
  try {
    return await run(held);
  } finally {
    hands.release?.(token);
  }
}

/** Whether the host keeps the marks a window shown needs (`outsideHeard`, else `outsideRead`): where it keeps none, nothing of a window is shown. */
function marks(call: Call<SyloContext>): boolean {
  return call.ctx.outsideHeard !== undefined || call.ctx.outsideRead !== undefined;
}

/**
 * A refusal that did nothing and that a look answers (an older look's number, no recent look, a window that moved): still the refusal, its error and hint first, with one
 * look at the window as it is now after it (rule 258), when the host keeps marks and the look reads. Otherwise the refusal as it always was.
 */
async function refusedWithLook(error: RefusedForLook, app: string | undefined, call: Call<SyloContext>, suffix = "look"): Promise<never> {
  if (app === undefined || !marks(call)) {
    throw error;
  }
  const seen = await lookOnce(app, undefined, call, suffix);
  if ("failed" in seen) {
    throw error;
  }
  // The command line puts the error first (`RefusalWithText`): it is counted in the room the window has, and is what the result reads as once a later window is in view.
  const before = `${formatError(cutError(error.error))}\n`;
  throw new RefusalWithText(error.error, afterLines(`Nothing was done.\n${seen.head}`, app, { text: seen.text, state: "looked" }, call, before), {
    cause: error,
  });
}

/** The `--find` `do` takes for the window it answers with (a single action shows the whole window: its tool line has no room for one more flag). */
const AFTER_FIND: FlagSpec = {
  name: "find",
  type: "string",
  description: "Narrow the window it answers with, as look --find does.",
  maxLength: 100,
};

const ANSWERS_WITH_WINDOW = "Answers with the window once it settles.";

/** An action in a window that answers with the window (rule 258): click, type, key, scroll and menu, and open with --app. */
function settling(name: string, description: string): Command<SyloContext> {
  const action = actionNamed(name);
  const spec = action.command.definition;
  const words = withPermissions(action.words);
  const definition: ActionSpec = {
    ...spec,
    description,
    output: { maxChars: MOST_CHARS },
  };
  return {
    definition,
    // `open --url` names no app and makes no look: the loop's own hold.
    holdMs: (flags) => ACTION_HOLD_MS + (typeof flags.app === "string" ? SETTLE_HOLD_MS : 0),
    run: (flags, call) => holdingWindow(call, (held) => settled(flags, held)),
  };

  /** The action, then the window after it: a refusal a look answers keeps the look after its error. */
  async function settled(flags: FlagValues, call: Call<SyloContext>): Promise<string> {
    const app = text(flags.app);
    let answered: { readonly head: string; readonly text: string };
    try {
      answered = await askHost(definition, action.op, words, flags, call);
    } catch (error) {
      if (error instanceof RefusedForLook) {
        return refusedWithLook(error, app, call);
      }
      throw error;
    }
    // Where the host keeps no marks, nothing of a window is shown that the work isn't marked for: the action answers as it always did.
    if (app === undefined || !marks(call)) {
      return `${answered.head}\n${answered.text}`;
    }
    return afterAction(`${answered.head}\n${answered.text.replace(LOOK_AGAIN, "")}`, app, undefined, call);
  }
}

/** The window after an action whose line is `top`, or that it could not be read. */
async function afterAction(top: string, app: string, find: string | undefined, call: Call<SyloContext>): Promise<string> {
  const seen = await settle(app, find, call);
  return "failed" in seen ? `${top}\n${notRead(seen.failed)}` : afterLines(top, app, seen, call);
}

const OWN_LOOK: ReadonlySet<string> = new Set(["wait-for", "seconds"]);

const LOOK_DEFINITION: ActionSpec = {
  ...LOOK.command.definition,
  description:
    "Lists the window's size, then its elements: each one's number, such as e12, its kind, its title and its value. A password field is listed without its value. Not while the Mac's screen is locked. --wait-for waits until an element holds that text, for up to --seconds, and says whether it did; either way it answers with the window.",
  flags: [
    ...(LOOK.command.definition.flags ?? []),
    { name: "wait-for", type: "string", description: "Wait until an element holds this text.", maxLength: 100 },
    {
      name: "seconds",
      type: "integer",
      description: `With --wait-for, the longest to wait (${WAIT_SECONDS} unless set).`,
      min: 1,
      max: WAIT_MOST_SECONDS,
    },
  ],
  output: { maxChars: MOST_CHARS },
  examples: [
    ...LOOK.command.definition.examples,
    { command: 'sylo mac look --app Mail --wait-for "Sent" --seconds 10', description: "Wait up to ten seconds for something that says Sent." },
  ],
};
const LOOK_FOR_THE_MAC = forTheMac(LOOK_DEFINITION, OWN_LOOK);

const WAIT_TOGETHER: ModelError = {
  code: "invalid_flag_value",
  message: "sylo mac look takes --wait-for without --find or --ocr, and --seconds only with --wait-for.",
  hint: "sylo help mac look prints its manual.",
};

/** `sylo mac look` with its waits (rule 259) and a window never cut short of what the Mac sent (rule 260). */
const look: Command<SyloContext> = {
  definition: LOOK_DEFINITION,
  // A plain look is the loop's own hold; a wait is its seconds and the last look's round trip.
  holdMs: (flags) =>
    typeof flags["wait-for"] === "string" ? (typeof flags.seconds === "number" ? flags.seconds : WAIT_SECONDS) * 1000 + LOOK_HOLD_MS : ACTION_HOLD_MS,
  run: async (flags, call) => {
    const waitFor = text(flags["wait-for"]);
    if ((waitFor !== undefined && (flags.find !== undefined || flags.ocr === true)) || (waitFor === undefined && flags.seconds !== undefined)) {
      throw new CommandError(WAIT_TOGETHER);
    }
    if (waitFor === undefined) {
      const { head, text: seen } = await askHost(LOOK_FOR_THE_MAC, LOOK.op, LOOK_WORDS, flags, call);
      return windowAnswer(head, undefined, text(flags.app) ?? "", seen, call);
    }
    const seconds = typeof flags.seconds === "number" ? flags.seconds : WAIT_SECONDS;
    return holdingWindow(call, (held) => waited(text(flags.app) ?? "", waitFor, seconds, held));
  },
};

/** Whether a narrowed look lists an element: some line of it after the window's size is an element's. */
function lists(seen: string): boolean {
  return ELEMENT_LINE.test(seen.split("\n").slice(1).join("\n"));
}

/** Looks with `--find <words>` each second until an element holds them or `seconds` pass: the last look either way, and which. */
async function waited(app: string, words: string, seconds: number, call: Call<SyloContext>): Promise<string> {
  const start = Date.now();
  const until = start + seconds * 1000;
  for (let n = 1; ; n++) {
    const { head, text: seen } = await askHost(LOOK_FOR_THE_MAC, LOOK.op, LOOK_WORDS, { app, find: words }, keyed(call, `wait${n}`));
    if (lists(seen)) {
      const said = `An element holds that text now (after about ${Math.round((Date.now() - start) / 1000)} s); those that hold it:`;
      return windowAnswer(head, said, app, seen, call);
    }
    if (Date.now() + WAIT_EVERY_MS > until) {
      return windowAnswer(head, `No element held that text within ${seconds} s. The last look for it:`, app, seen, call);
    }
    await pause(WAIT_EVERY_MS, call.signal);
    call.signal.throwIfAborted();
  }
}

/** A look's answer: the content line, our line of what a wait found (`said`), the window's line and the window, fitted into the result, with its form (`Call.windows`). */
function windowAnswer(head: string, said: string | undefined, app: string, seen: string, call: Call<SyloContext>): string {
  const before = said === undefined ? head : `${head}\n${said}`;
  const top = `${before}\n${windowLine(app, "looked")}`;
  call.windows?.push({ app, head: `${before}\n` });
  const fit = fitted(seen, MOST_CHARS - codePointLength(top) - 1);
  return [top, fit.text, ...fit.notes].join("\n");
}

// `sylo mac do` (rule 261): its steps, each one of the single commands that work in a window, read into that command's own flags and checked by its own parser and the
// device-host spec's check before any step runs. No typed value of a step is echoed in what the model reads.

interface Step {
  /** The single command the step is; none for a pause. */
  readonly command?: { readonly definition: ActionSpec; readonly op: string; readonly words: OpWords };
  readonly flags: FlagValues;
  /** A pause's milliseconds. */
  readonly pause?: number;
  /** The verb and the ref, never a typed value. */
  readonly label: string;
  /** It can change what the window shows (a click, a key, a menu item, a scroll): no later step may name an element or a point. */
  readonly changes: boolean;
  /** It names an element (`ref`) or a point (`x`, `y`) of the latest look. */
  readonly points: boolean;
  /** It types into the element its `ref` names: one of a run of such steps at the start is filling a form, which may name its fields. */
  readonly fills: boolean;
}

/** The verbs whose step can change what the window shows, and so what a later step's ref or point lands on. */
const CHANGES_WINDOW: ReadonlySet<string> = new Set(["click", "key", "menu", "scroll", "type"]);

const STEP_ACTIONS: Readonly<Record<string, string>> = { click: "click", type: "type", key: "key", scroll: "scroll", menu: "menu" };
const NOT_STEPS: Readonly<Record<string, string>> = {
  open: "Bringing an app forward is not a step: run sylo mac open first.",
  look: "A look is not a step: the window comes after the last step.",
};
const STEP_KEYS: ReadonlySet<string> = new Set(["verb", "ref", "text", "x", "y", "double", "right", "times", "amount"]);
/** What each verb takes besides `verb`: `need`, `may`. */
const TAKES: Readonly<Record<string, Readonly<Record<string, "need" | "may">>>> = {
  click: { ref: "may", x: "may", y: "may", double: "may", right: "may" },
  type: { text: "need", ref: "may" },
  key: { text: "need", times: "may" },
  scroll: { text: "need", ref: "may", amount: "may" },
  menu: { text: "need" },
  wait: { text: "need" },
};
const SHAPES: Readonly<Record<string, string>> = {
  click: '{"verb":"click","ref":"e12"} or {"verb":"click","x":120,"y":80} (add "double":true or "right":true)',
  type: '{"verb":"type","ref":"e7","text":"Eggs"} (ref is optional: it types where the caret is)',
  key: '{"verb":"key","text":"cmd+n"} (add "times":3)',
  scroll: '{"verb":"scroll","text":"down"} (add "amount":10 or "ref":"e3")',
  menu: '{"verb":"menu","text":"File > New Note"}',
  wait: `{"verb":"wait","text":"2"} (seconds, 1 to ${MAX_STEP_WAIT_SECONDS})`,
};
const ALL_SHAPES =
  'Steps: [{"verb":"click","ref":"e12"},{"verb":"type","text":"Eggs"},{"verb":"key","text":"return"}], verbs click, type, key, scroll, menu, wait.';

function stepRefused(index: number, verb: string, reason: string): CommandError {
  const shape = Object.hasOwn(SHAPES, verb) ? `A ${verb} step is ${SHAPES[verb]}.` : ALL_SHAPES;
  return new CommandError({
    code: "invalid_flag_value",
    message: `Step ${index + 1} is not one that sylo mac do takes, so no step was done.`,
    hint: `${reason} ${shape}`.trim(),
  });
}

function allRefused(message: string, hint: string, cause?: unknown): CommandError {
  return new CommandError({ code: "invalid_flag_value", message, hint }, cause === undefined ? undefined : { cause });
}

/** The steps of `--steps`, or the refusal of the whole command: 1 to 8, each one whole, none run before every one has passed. */
export function parseMacSteps(given: string, app: string): readonly Step[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(given);
  } catch (error) {
    throw allRefused("--steps is not valid JSON, so no step was done.", `Write it as a JSON array of step objects. ${ALL_SHAPES}`, error);
  }
  const list: readonly unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  if (list.length < MIN_STEPS || list.length > MAX_STEPS) {
    throw allRefused(`sylo mac do takes ${MIN_STEPS} to ${MAX_STEPS} steps.`, `Pass them as --steps, a JSON array. ${ALL_SHAPES}`);
  }
  const steps = list.map((each, index) => parseStep(each, index, app));
  // A ref is pressed by accessibility with no check that it still shows what it showed, and rows are reused: after a step that can change the window, no element or point.
  const lands = landsElsewhere(steps);
  if (lands !== undefined) {
    throw stepRefused(
      lands.step,
      "",
      `It names an element or a point after step ${lands.after + 1}, which can change the window, so its number may land on something else. Split it: end this do at step ${lands.step}, then use the window it answers with.`,
    );
  }
  if (holdOfSteps(steps) > DO_HOLD_MOST_MS) {
    throw allRefused(
      `These steps could take longer than ${DO_HOLD_MOST_MS / 1000} seconds, so no step was done.`,
      `Each step counts ${ACTION_HOLD_MS / 1000} s and a wait its seconds: use fewer steps or shorter waits, or two do commands.`,
    );
  }
  return steps;
}

/**
 * The first step that names an element or a point after a step that can change the window (a click, a key, a menu item, a scroll, or typing: a search field filters
 * the list as it is typed into), and the step it comes after. A run of steps that type into named fields at the start is a form being filled, and may go on naming
 * its fields; once anything else comes, nothing more is named.
 */
function landsElsewhere(steps: readonly Step[]): { readonly step: number; readonly after: number } | undefined {
  let filling = true;
  let changed: number | undefined;
  for (const [at, step] of steps.entries()) {
    if (changed !== undefined && step.points && !(filling && step.fills)) {
      return { step: at, after: changed };
    }
    filling &&= step.fills;
    if (step.changes && changed === undefined) {
      changed = at;
    }
  }
  return undefined;
}

/** How long `steps` hold the run (`Command.holdMs`): each step's own time, then the settle loop. */
function holdOfSteps(steps: readonly Step[]): number {
  return steps.reduce((total, step) => total + (step.pause ?? ACTION_HOLD_MS), SETTLE_HOLD_MS);
}

function parseStep(each: unknown, index: number, app: string): Step {
  if (typeof each !== "object" || each === null || Array.isArray(each)) {
    throw stepRefused(index, "", "A step is an object.");
  }
  const step = each as Readonly<Record<string, unknown>>;
  const verb = typeof step.verb === "string" ? step.verb.toLowerCase().trim() : "";
  checkShape(step, verb, index);
  if (verb === "wait") {
    return { flags: {}, pause: waitSeconds(step.text, index) * 1000, label: "wait", changes: false, points: false, fills: false };
  }
  const action = actionNamed(STEP_ACTIONS[verb] ?? "");
  const definition = action.command.definition;
  const read = readFlags(definition as ActionDefinition, [`--app=${app}`, ...wordsOf(verb, step)], { strict: true });
  // The parser's checks, then the device-host spec's own check of the call, as the single command makes them before it sends: here before any step is sent.
  if (!read.ok || !fitsTheMac(definition, action.op, action.words, read.values)) {
    throw stepRefused(index, verb, "One of its values is not one the single command takes.");
  }
  // A ref is named back only in its own shape, which a number from a look has: never another typed value.
  const ref = typeof step.ref === "string" && /^e[1-9][0-9]{0,3}$/u.test(step.ref) ? ` ${step.ref}` : "";
  return {
    command: { definition, op: action.op, words: withPermissions(action.words) },
    flags: read.values,
    label: `${verb}${ref}`,
    changes: CHANGES_WINDOW.has(verb),
    points: step.ref !== undefined || step.x !== undefined || step.y !== undefined,
    fills: verb === "type" && step.ref !== undefined,
  };
}

/** Refuses a step that names no verb `do` takes, a key its verb doesn't take, or misses one it needs. */
function checkShape(step: Readonly<Record<string, unknown>>, verb: string, index: number): void {
  const not = Object.hasOwn(NOT_STEPS, verb) ? NOT_STEPS[verb] : undefined;
  if (not !== undefined) {
    throw stepRefused(index, "", not);
  }
  const takes = Object.hasOwn(TAKES, verb) ? TAKES[verb] : undefined;
  if (takes === undefined) {
    throw stepRefused(index, "", "A step names its verb.");
  }
  const keys = Object.keys(step).filter((key) => key !== "verb");
  if (keys.some((key) => !(STEP_KEYS.has(key) && Object.hasOwn(takes, key)))) {
    throw stepRefused(index, verb, `A ${verb} step takes only ${["verb", ...Object.keys(takes)].map((key) => `"${key}"`).join(", ")}.`);
  }
  const missing = Object.entries(takes).find(([key, need]) => need === "need" && step[key] === undefined);
  if (missing !== undefined) {
    throw stepRefused(index, verb, `A ${verb} step needs "${missing[0]}".`);
  }
  if (verb === "click" && (step.ref === undefined) === (step.x === undefined || step.y === undefined)) {
    throw stepRefused(index, verb, "A click names a ref, or a point with both x and y.");
  }
}

/** A wait step's seconds, 1 to `MAX_STEP_WAIT_SECONDS`, given as a number or its digits. */
function waitSeconds(given: unknown, index: number): number {
  const digits = typeof given === "string" && /^[0-9]{1,2}$/u.test(given) ? Number(given) : Number.NaN;
  const seconds = typeof given === "number" ? given : digits;
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_STEP_WAIT_SECONDS) {
    throw stepRefused(index, "wait", `A wait is 1 to ${MAX_STEP_WAIT_SECONDS} seconds.`);
  }
  return seconds;
}

/** Whether a step's flags pass the device-host spec's check of its op, as `argsOf` makes it for the single command. */
function fitsTheMac(definition: ActionSpec, op: string, words: OpWords, flags: FlagValues): boolean {
  try {
    argsOf(definition, op, words, flags);
    return true;
  } catch (error) {
    if (error instanceof CommandError) {
      return false;
    }
    throw error;
  }
}

/** A step's parts as its single command's flags, `--name=value` so no value is read as a flag. */
function wordsOf(verb: string, step: Readonly<Record<string, unknown>>): string[] {
  const named: Readonly<Record<string, string>> = { type: "text", key: "keys", scroll: "direction", menu: "path" };
  const words: string[] = [];
  const add = (flag: string, value: unknown): void => {
    if (value === true) {
      words.push(`--${flag}`);
    } else if (typeof value === "string" || typeof value === "number") {
      words.push(`--${flag}=${String(value)}`);
    } else if (value !== undefined && value !== false) {
      // A value of no type the flag takes: given so, the parser refuses it.
      words.push(`--${flag}=`);
    }
  };
  add("ref", step.ref);
  add("x", step.x);
  add("y", step.y);
  add("double", step.double);
  add("right", step.right);
  add("times", step.times);
  add("amount", step.amount);
  const textFlag = named[verb];
  if (textFlag !== undefined) {
    add(textFlag, step.text);
  }
  return words;
}

/** What `do` says of the steps done: none, the first, or the first to the last. */
function doneWords(done: number): string {
  if (done === 0) {
    return "No step was done.";
  }
  return done === 1 ? "Step 1 done." : `Steps 1 to ${done} done.`;
}

const DO_DEFINITION: ActionSpec = {
  namespace: "mac",
  action: "do",
  summary: "Do a few actions in one app's window on their Mac in one go, then see the window.",
  description: `Give --steps, a JSON array of 1 to ${MAX_STEPS} steps {"verb","ref","text"}: click (ref, or x and y) | type (text; ref optional) | key (text is the keys) | scroll (text is the direction) | menu (text is the path) | wait (text is seconds). Refs are of the latest look, and only before the first click, key, menu, scroll or type (fields typed into at the start excepted). Each step is its own command, with its checks and the Mac's own asking. It stops at the first step not done, says which and why, and answers with the window.`,
  gate: "consequential",
  flags: [
    { name: "app", type: "string", description: "The app, by the name the Mac shows, such as Notes.", required: true, maxLength: 64 },
    {
      name: "steps",
      type: "string",
      description: 'A JSON array of steps, such as [{"verb":"click","ref":"e12"},{"verb":"type","text":"Eggs"}].',
      required: true,
      maxLength: MAX_STEPS_TEXT,
    },
    AFTER_FIND,
  ],
  output: { maxChars: MOST_CHARS },
  examples: [
    {
      command: 'sylo mac do --app Notes --steps \'[{"verb":"key","text":"cmd+n"},{"verb":"type","text":"Groceries"},{"verb":"key","text":"return"}]\'',
      description: "A new note with a title, in one go.",
    },
  ],
};

/**
 * `sylo mac do` (rule 261): the steps one after another, each through its single command's own call (`askHost`, its checks and the Mac's rules), under the command's
 * key and the step's number. It stops at the first step that is not done (a refusal, a hold for the person's yes, a failure, the work stopped), and ends with the
 * window, as an action does (rule 258). A refusal of the first step, before anything was done, is that step's own error, as its single command's would be.
 */
const doSteps: Command<SyloContext> = {
  definition: DO_DEFINITION,
  // A batch whose steps don't parse runs nothing, and is the loop's own hold.
  holdMs: (flags) => {
    try {
      return holdOfSteps(parseMacSteps(text(flags.steps) ?? "", text(flags.app) ?? ""));
    } catch {
      return ACTION_HOLD_MS;
    }
  },
  run: (flags, call) => {
    const app = text(flags.app) ?? "";
    const steps = parseMacSteps(text(flags.steps) ?? "", app);
    return holdingWindow(call, (held) => doThem(steps, app, text(flags.find), held));
  },
};

/** The steps of a `do`, then the window, as rule 261 says. */
async function doThem(steps: readonly Step[], app: string, find: string | undefined, call: Call<SyloContext>): Promise<string> {
  const shows = marks(call);
  const ran = await runSteps(steps, app, shows, call);
  call.signal.throwIfAborted();
  const top = [ran.head ?? contentLine("a window"), ...ran.lines].join("\n");
  // Where the host keeps no marks, nothing of a window is shown that the work isn't marked for.
  return shows ? afterAction(top, app, find, call) : top;
}

/** Runs the steps until one is not done: each step's line, and the stop's, with the lines above them of the first step that answered. */
async function runSteps(
  steps: readonly Step[],
  app: string,
  shows: boolean,
  call: Call<SyloContext>,
): Promise<{ readonly head?: string; readonly lines: readonly string[] }> {
  const lines: string[] = [];
  let head: string | undefined;
  const ended = (stop: string) => ({ ...(head === undefined ? {} : { head }), lines: [...lines, stop] });
  for (const [k, step] of steps.entries()) {
    const notDone = `${doneWords(k)} Step ${k + 1} (${step.label}) not done:`;
    if (call.signal.aborted) {
      return ended(`${notDone} the work was stopped.`);
    }
    let answered: { readonly head?: string; readonly line: string };
    try {
      answered = await runStep(step, shows, keyed(call, `step${k + 1}`));
    } catch (error) {
      return ended(`${notDone} ${await stopWhy(error, k, app, call)}`);
    }
    head ??= answered.head;
    lines.push(`Step ${k + 1}: ${answered.line}`);
  }
  return { ...(head === undefined ? {} : { head }), lines };
}

/** What a step that failed in our own code says, in place of an error the model can't act on: the steps done before it stay said, with the window after them. */
const STEP_BROKE =
  "something went wrong on Sylo's side while sending it, so whether it happened on their Mac is not known. Look at the window before trying it again.";

/**
 * Why step `k` was not done, in our words: its error's message and hint. Before anything was done, a refusal is the step's own error, as its single command's (thrown),
 * with the window after it when a look answers it. After a step was done, any error, ours included, is said with the steps done and the window.
 */
async function stopWhy(error: unknown, k: number, app: string, call: Call<SyloContext>): Promise<string> {
  if (call.signal.aborted) {
    throw error;
  }
  if (k === 0) {
    if (error instanceof RefusedForLook) {
      return refusedWithLook(error, app, call);
    }
    throw error;
  }
  if (!(error instanceof CommandError)) {
    // Ours, so the host's tracker hears of it (the error alone, no window): the model reads plain words, with the steps done before it.
    call.failed?.(error);
    return STEP_BROKE;
  }
  return error.error.hint === undefined ? error.error.message : `${error.error.message} ${error.error.hint}`;
}

/** One step: a pause, or its single command's call, with the Mac's line (without its sentence about looking again where a window follows). */
async function runStep(step: Step, shows: boolean, call: Call<SyloContext>): Promise<{ readonly head?: string; readonly line: string }> {
  const { command } = step;
  if (command === undefined) {
    await pause(step.pause ?? 0, call.signal);
    return { line: "waited." };
  }
  const answered = await askHost(command.definition, command.op, command.words, step.flags, call);
  return { head: answered.head, line: shows ? answered.text.replace(LOOK_AGAIN, "") : answered.text };
}

const SETTLING: Readonly<Record<string, Command<SyloContext>>> = {
  look,
  click: settling(
    "click",
    `Name an element by its number from sylo mac look (--ref), or a point in that look's window (--x and --y, in its points). An element is pressed without moving the pointer when the app allows it. A click on something that pays, buys or books asks the person on the Mac first. The Apple menu and Services never work. It stops at once if the person uses the mouse or keyboard. ${ANSWERS_WITH_WINDOW}`,
  ),
  type: settling(
    "type",
    `Types one line where the caret is, or into the element --ref names after focusing it. Line breaks aren't typed: press Return with sylo mac key. Password fields are never typed into. It stops at once if the person uses the mouse or keyboard. ${ANSWERS_WITH_WINDOW}`,
  ),
  key: settling(
    "key",
    `Modifiers (ctrl, opt, shift, cmd), each followed by +, then one key: a letter, digit or punctuation key, or return, enter, tab, space, escape, delete, forward-delete, up, down, left, right, home, end, page-up, page-down, f1 to f12. A key press on something that pays always asks them on the Mac. Keys that switch apps, lock, log out, take screenshots or pause Sylo never work. ${ANSWERS_WITH_WINDOW}`,
  ),
  scroll: settling(
    "scroll",
    `Scrolls the window's middle, or the element --ref names, by --amount lines (5 when left out). It stops at once if the person uses the mouse or keyboard. ${ANSWERS_WITH_WINDOW}`,
  ),
  open: settling(
    "open",
    "With --app, an app comes to the front, and the command answers with its window as sylo mac look shows it. With --url, an https page opens in their browser for them to look at. Work on a website, in their Chrome too, is sylo browser, not this.",
  ),
  menu: settling(
    "menu",
    `Name the item by its menu titles from the menu bar down, joined by ' > ', as the Mac shows them. A menu item that pays or books asks the person on the Mac first. The Apple menu and Services never work. ${ANSWERS_WITH_WINDOW}`,
  ),
};

/** Lab's `sylo mac` (the capability `mac-state`): the namespace's actions in their order, the window's own as above, and `do` after the window's actions. */
export const MAC_WITH_STATE: Namespace<SyloContext> = defineNamespace(
  { name: "mac", summary: "Their Mac: apps, files, code, Obsidian." },
  MAC_ACTIONS.flatMap(({ command }) => {
    const name = command.definition.action;
    const own = Object.hasOwn(SETTLING, name) ? SETTLING[name] : undefined;
    return name === "menu" ? [own ?? command, doSteps] : [own ?? command];
  }),
);
