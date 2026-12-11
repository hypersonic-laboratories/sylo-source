// What a `sylo browser` command becomes before it reaches the box (the commands spec, section "Browser tasks"): the call it makes from its
// flags and what the run has observed, or the refusal, and the press the handler has judged before the call goes (rule 85). No word of a
// control's name decides anything here: whether a press commits, and whether the person asked for it, is the judge's to read.
import { checkBoxArgs, fitsBoxArg } from "./ops.ts";

/** The `sylo browser` actions, which the box's browser ops serve. */
export const browserActions = [
  "open",
  "observe",
  "look",
  "click",
  "hover",
  "drag",
  "type",
  "select",
  "press",
  "scroll",
  "back",
  "forward",
  "reload",
  "tabs",
  "wait",
] as const;
export type BrowserAction = (typeof browserActions)[number];

/**
 * The role words of the controls whose press is judged before it reaches the box (rule 85): those that act, and the switches and boxes that
 * may save a setting as they change. Picking a radio, an option or a tab only picks.
 */
export const PRESS_ROLES: ReadonlySet<string> = new Set(["button", "link", "menuitem", "menuitemcheckbox", "menuitemradio", "switch", "checkbox"]);
/** What `sylo browser wait` waits without `--seconds`: the flag's default. */
export const DEFAULT_WAIT_SECONDS = 5;

/** A node as the run last observed it, by its ref: what fills a call's role and name, and what a press names to the judge. */
export interface KnownNode {
  readonly ref: string;
  readonly role: string;
  readonly name?: string;
  readonly states?: readonly string[];
}

/** A node of the latest observation, which may have no ref. */
export interface PageNode {
  readonly ref?: string;
  readonly role: string;
  readonly name?: string;
  readonly states?: readonly string[];
}

/** A command's flags once parsed: a boolean flag that is present is `true`, and one that is absent isn't there. */
export type BrowserFlags = Readonly<Partial<Record<string, string | number | boolean>>>;

/**
 * A press the handler judges before the call reaches the box (rule 85): a click on a control of `PRESS_ROLES`, Enter anywhere, Space on
 * such a control, or a site's keyboard shortcut (a key with Ctrl or Alt, or a letter, digit, symbol, Delete or Backspace outside a text
 * field), whose `keys` it names. `control` is the node pressed, as last observed, when the call names one or the page shows one focused.
 */
export interface Press {
  readonly key?: "enter" | "space" | "shortcut";
  readonly keys?: string;
  readonly control?: { readonly role: string; readonly name?: string };
}

/** Roles whose focus takes typed text: a key pressed in one types, and is no shortcut. */
const TEXT_ROLES: ReadonlySet<string> = new Set(["textbox", "searchbox", "combobox"]);

// A key a site may bind to an action of its own (Gmail's `#`, X's `l`, a mail app's Alt+S): with Ctrl or Alt, or a key that would type, or
// delete, while the focus is not in a field that takes text. An unknown focus counts as no field.
function isShortcut(keys: string, control: { readonly role: string } | undefined): boolean {
  const parts = keys.split("+");
  const key = parts.at(-1) ?? "";
  if (parts.slice(0, -1).some((modifier) => modifier === "ctrl" || modifier === "alt")) {
    return true;
  }
  const types = [...key].length === 1 || key === "delete" || key === "backspace";
  return types && (control === undefined || !TEXT_ROLES.has(control.role));
}

export type BrowserCallCode = "invalid_flag_value" | "page_changed";
export type BrowserCall =
  | { readonly ok: true; readonly op: string; readonly args: Readonly<Record<string, string | number | boolean>>; readonly press?: Press }
  | { readonly ok: false; readonly code: BrowserCallCode };

/**
 * The call a `sylo browser` action makes (rules 83 to 85), or its refusal, in this order: flags that break the action's rules or that the
 * call's types refuse, `invalid_flag_value`; a ref the run never observed, `page_changed`. A call that presses carries the `press` the handler
 * judges before it goes (rule 85). `known` is every node the run's observations listed, by ref, as last listed; `page` the nodes of the
 * latest observation not narrowed with `--find`.
 */
export function browserCall(action: BrowserAction, flags: BrowserFlags, known: readonly KnownNode[], page: readonly PageNode[]): BrowserCall {
  const nodes = new Map(known.map((each) => [each.ref, each]));
  const planned = plan(action, flags);
  if (planned === undefined || !Object.entries(planned.args).every(([name, value]) => fitsBoxArg(planned.op, name, value))) {
    return { ok: false, code: "invalid_flag_value" };
  }
  const ref = planned.args.ref;
  const node = typeof ref === "string" ? nodes.get(ref) : undefined;
  if (typeof ref === "string" && node === undefined) {
    return { ok: false, code: "page_changed" };
  }
  // Without a ref, a key goes to the node the latest observation shows focused, which the call then names so the box presses no other.
  const focused = planned.op === "press" ? page.find((each) => each.states?.includes("focused") === true) : undefined;
  const target = node ?? (focused?.ref === undefined ? undefined : nodes.get(focused.ref));
  const args = target === undefined || !TAKES_A_NODE.has(planned.op) ? planned.args : { ...planned.args, ref: target.ref, ...named(target) };
  if (!checkBoxArgs(planned.op, args).ok) {
    return { ok: false, code: "invalid_flag_value" };
  }
  const press = pressOf(planned.op, planned.args, target);
  return press === undefined ? { ok: true, op: planned.op, args } : { ok: true, op: planned.op, args, press };
}

const TAKES_A_NODE: ReadonlySet<string> = new Set(["click", "hover", "type", "select", "press", "scroll", "observe", "wait", "look"]);

function named(node: KnownNode): { readonly role: string; readonly name?: string } {
  return node.name === undefined ? { role: node.role } : { role: node.role, name: node.name };
}

// A click on a control of `PRESS_ROLES`; Enter, which may submit the form it is pressed in; Space on such a control; a site's shortcut
// (rule 85). Typing, picking an option and scrolling commit nothing, and Enter goes through `press`.
function pressOf(op: string, args: Readonly<Record<string, unknown>>, target: KnownNode | undefined): Press | undefined {
  const control = target === undefined ? undefined : named(target);
  const pressable = control !== undefined && PRESS_ROLES.has(control.role);
  // Either button, once or twice: a click on a control is its press (the browser-box spec, rule 200). A click that answers OK to the page's own question
  // confirms something, whatever it is on: it is a press of any node (rule 202).
  if (op === "click") {
    return control !== undefined && (pressable || args.dialog === "accept") ? { control } : undefined;
  }
  // A page that came from a form, loaded again, sends the form again: the press Enter in that form is.
  if (op === "reload") {
    return args.resend === true ? { key: "enter" } : undefined;
  }
  return op === "press" && typeof args.keys === "string" ? keyPress(args.keys, control, pressable) : undefined;
}

// The press a key is: Enter, Space on a control that acts, or a site's shortcut; none for a key that only types or moves.
function keyPress(keys: string, control: { readonly role: string; readonly name?: string } | undefined, pressable: boolean): Press | undefined {
  const key = keys.split("+").pop();
  if (key === "enter") {
    return enterPress(keys, control);
  }
  if (key === "space" && pressable && control !== undefined) {
    return { key, control };
  }
  if (isShortcut(keys, control)) {
    return control === undefined ? { key: "shortcut", keys } : { key: "shortcut", keys, control };
  }
  return undefined;
}

// A modified Enter (Ctrl+Enter sends in a mail or chat app, where a plain one is a newline) keeps its keys for the judge; a plain one has none.
function enterPress(keys: string, control: { readonly role: string; readonly name?: string } | undefined): Press {
  return { key: "enter", ...(keys === "enter" ? {} : { keys }), ...(control === undefined ? {} : { control }) };
}

interface Planned {
  readonly op: string;
  readonly args: Readonly<Record<string, string | number | boolean>>;
}

// The box op and arguments an action's flags name, before any node is looked up; undefined for flags that break the action's own rules.
function plan(action: BrowserAction, flags: BrowserFlags): Planned | undefined {
  const pick = (...names: readonly string[]): Record<string, string | number | boolean> =>
    Object.fromEntries(names.flatMap((name) => (flags[name] === undefined ? [] : [[name, flags[name]]])));
  const has = (name: string): boolean => flags[name] !== undefined;
  switch (action) {
    case "open":
      return { op: "open", args: pick("url", "new") };
    case "observe":
      return { op: "observe", args: pick("find", "section", "ref", "from", "outline", "links") };
    case "look":
      return { op: "look", args: pick("x", "y", "width", "height", "ref") };
    case "click":
      return clickPlan(pick, has);
    case "drag":
      return dragPlan(flags, has);
    case "hover":
      return has("ref") ? { op: "hover", args: pick("ref") } : undefined;
    case "type":
      return typePlan(flags, pick);
    case "select":
      return { op: "select", args: pick("ref", "option") };
    case "press":
      return { op: "press", args: pick("keys", "times", "ref") };
    case "scroll":
      // Both turn the wheel inside the element's panel (change `hard-widgets`).
      if (!(has("direction") || has("ref")) || (has("screens") && !has("direction"))) {
        return undefined;
      }
      return { op: "scroll", args: { ...pick("direction", "ref"), ...(has("screens") ? { amount: flags.screens ?? 1 } : {}) } };
    case "back":
      return { op: "back", args: {} };
    case "forward":
      return { op: "forward", args: {} };
    case "reload":
      return { op: "reload", args: pick("resend") };
    case "tabs":
      return tabsCall(flags, pick, has);
    case "wait":
      return { op: "wait", args: { seconds: flags.seconds ?? DEFAULT_WAIT_SECONDS, ...pick("text", "gone", "ref", "until") } };
  }
}

// A click names an element by its ref, or a point by both coordinates and no ref beside them. `--double` and `--right` are a click by ref's: the count and the button;
// `--hold` is a point's, the seconds the button stays down (the browser-box spec, rule 184).
function clickPlan(pick: (...names: readonly string[]) => Record<string, string | number | boolean>, has: (name: string) => boolean): Planned | undefined {
  if (!(has("x") || has("y"))) {
    if (has("hold")) {
      return undefined;
    }
    return { op: "click", args: { ...pick("ref", "dialog"), ...(has("double") ? { count: 2 } : {}), ...(has("right") ? { button: "right" } : {}) } };
  }
  return has("ref") || has("double") || has("right") || has("dialog") || !(has("x") && has("y")) ? undefined : { op: "click_at", args: pick("x", "y", "hold") };
}

// A text keeps its line breaks, each as one line feed, and then says `multiline`: it goes into a field of several lines without a key (the browser-box spec, rule 200).
function typePlan(flags: BrowserFlags, pick: (...names: readonly string[]) => Record<string, string | number | boolean>): Planned {
  const text = typeof flags.text === "string" ? flags.text.replace(/\r\n?/gu, "\n") : flags.text;
  const lines = typeof text === "string" && text.includes("\n");
  return { op: "type", args: { ...pick("ref"), ...(text === undefined ? {} : { text }), ...pick("clear"), ...(lines ? { multiline: true } : {}) } };
}

// A drag names where it starts and where it ends.
function dragPlan(flags: BrowserFlags, has: (name: string) => boolean): Planned | undefined {
  return has("x") && has("y") && has("to-x") && has("to-y")
    ? { op: "drag", args: { x: flags.x ?? 0, y: flags.y ?? 0, "to-x": flags["to-x"] ?? 0, "to-y": flags["to-y"] ?? 0 } }
    : undefined;
}

function tabsCall(
  flags: BrowserFlags,
  pick: (...names: readonly string[]) => Record<string, string | number | boolean>,
  has: (name: string) => boolean,
): Planned | undefined {
  const chosen = ["switch", "new", "close"].filter(has);
  if (chosen.length > 1 || (has("url") && !has("new"))) {
    return undefined;
  }
  if (has("switch")) {
    return { op: "tabs_switch", args: { tab: flags.switch ?? "" } };
  }
  if (has("close")) {
    return { op: "tabs_close", args: { tab: flags.close ?? "" } };
  }
  return has("new") ? { op: "tabs_new", args: pick("url") } : { op: "tabs_list", args: {} };
}
