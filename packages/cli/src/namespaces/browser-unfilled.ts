// Lab: what a failed entry of a form tells the task, and the submit it must not press over a field it failed to fill. The failed fills are one task's, held by its
// page memory (`PageMemory.failedFills`, an instance of that task); nothing here keeps state of its own. The answer to a failed entry names the field, why in our own
// words (never the box's detail), and what the field holds now; a press that submits is refused while a field a fill failed on still shows empty or other text.

import type { KnownNode } from "@sylo/protocol/box/checkout";
import type { Observation } from "@sylo/protocol/box/observation";
import { CommandError } from "../command.ts";
import type { ModelError } from "../output.ts";

/** A field a `type` or `select` failed on: its role and name (a new observation's ref still matches by them), and the words asked. */
export interface FailedFill {
  readonly ref: string;
  readonly role: string;
  readonly name: string;
  readonly text: string;
  /** A `select`: the page shows the option's label, which may differ in case. */
  readonly select?: true;
}

/** An address without its fragment or a closing slash: the same page however it is written. */
function pageKey(url: string): string {
  return url.trim().replace(/#.*$/u, "").replace(/\/$/u, "");
}

/** The fields a task's fills failed on at its current page; a field leaves it when a later fill succeeds, all of them when the page's address changes. */
export class FailedFills {
  #page: string | undefined;
  readonly #fields = new Map<string, FailedFill>();

  /** Notes that a fill of `field` failed on the page at `url`. */
  failed(url: string, field: FailedFill): void {
    this.#on(url);
    this.#fields.set(`${field.role}\n${field.name}`, field);
  }

  /** A later fill of the same field succeeded. */
  filled(field: Pick<FailedFill, "role" | "name">): void {
    this.#fields.delete(`${field.role}\n${field.name}`);
  }

  /** The fields still failed on the page at `url`: none once the address is another. */
  at(url: string): readonly FailedFill[] {
    this.#on(url);
    return [...this.#fields.values()];
  }

  clear(): void {
    this.#fields.clear();
    this.#page = undefined;
  }

  #on(url: string): void {
    const key = pageKey(url);
    if (this.#page !== key) {
      this.#fields.clear();
      this.#page = key;
    }
  }
}

/** The ops whose failure is told as a failed entry. */
const ENTRY_OPS: ReadonlySet<string> = new Set(["type", "select", "click", "press"]);
export function isEntryOp(action: string): boolean {
  return ENTRY_OPS.has(action);
}

const MAX_NAME = 40;
const MAX_NAMED = 3;

function short(name: string): string {
  const chars = Array.from(name.trim());
  return chars.length > MAX_NAME ? `${chars.slice(0, MAX_NAME - 1).join("")}…` : chars.join("");
}

/** Why a box said it failed, in our own words. */
function whyWords(code: string | undefined): string {
  switch (code) {
    case "budget":
      return "the browser ran out of time on it";
    case "changed":
      return "the page changed under it";
    case "obscured":
      return "something covers it";
    case "wrong_kind":
      return "it is not a field that takes that";
    default:
      return "the browser didn't confirm it";
  }
}

/** The hint a failed fill ends on, before the page. */
export const RETRY_LINE =
  "Retry that field once with its ref from this page, or fill it another way (a select for a list, a click for a radio); never press submit while a field you meant to fill is empty.";

/** The hint a failed click or press ends on: it may have gone through, so it is never retried blind. */
export const PRESS_LINE = "Observe the page first: it may have gone through, so press it again only if the page shows it did not.";

const VERBS: Readonly<Record<string, string>> = { type: "Typing into", select: "Choosing in", click: "Clicking", press: "Pressing a key in" };

/** A failed entry, told as a result with the field's value and the page as they are now. `line` and `held` are the fixed words; the page is added by the caller. */
export class EntryFailed extends CommandError {
  readonly line: string;
  /** What to do next, before the page: retry a fill, look before pressing again. */
  readonly next: string;
  /** A click or press, which may have gone through: never told as "not done". */
  readonly pressed: boolean;
  readonly field: { readonly role: string; readonly name: string } | undefined;

  constructor(action: string, node: KnownNode | undefined, code: string | undefined) {
    const named = node?.name === undefined || node.name === "" ? undefined : short(node.name);
    let target = "that element";
    if (node !== undefined) {
      target = named === undefined ? `that ${node.role}` : `the ${node.role} "${named}"`;
    }
    const why = whyWords(code);
    // Only a fill is retried: a click or press may have gone through (a form sent), so it is looked at first and pressed again only if it did not.
    const fills = action === "type" || action === "select";
    const interrupted: ModelError = {
      code: "interrupted",
      message: `${VERBS[action] ?? "Acting on"} ${target} failed: ${why}.`,
      hint: fills ? "Observe the page and retry it once with the fresh ref." : PRESS_LINE,
    };
    super(interrupted);
    this.line = `Failed, it may not have taken effect: ${interrupted.message}`;
    this.next = fills ? RETRY_LINE : PRESS_LINE;
    this.pressed = !fills;
    // Only a fill has a field whose value is told; a click or press names its control and no more.
    this.field = !fills || node === undefined || named === undefined ? undefined : { role: node.role, name: node.name ?? "" };
  }
}

/** What the page holds in the field now, in fixed words, from the observation taken after the failure. */
export function heldNow(latest: Observation | undefined, field: EntryFailed["field"]): string {
  if (field === undefined) {
    return "";
  }
  const node = latest?.nodes.find((each) => each.role === field.role && each.name === field.name);
  if (node === undefined) {
    return "That field is not on the page now.";
  }
  const value = node.value === undefined ? "" : node.value.trim();
  return value === "" ? "That field is empty now." : `That field holds ${JSON.stringify(Array.from(value).slice(0, 80).join(""))} now.`;
}

const SUBMIT_WORDS = /\b(submit|send|order|place|continue|confirm|next|save|book|pay|checkout|finish|register|sign ?up|apply|post)\b/iu;
const NOT_SUBMIT = /(picker|calendar|show|hide|toggle|close|cancel|reset|clear|back|help|menu|expand|collapse)/iu;

/** Whether a press submits a form: Enter, a button that isn't one of a page's own widgets, or a control whose name reads as sending. */
export function submits(press: { readonly key?: string; readonly control?: { readonly role: string; readonly name?: string } }): boolean {
  if (press.key === "enter") {
    return true;
  }
  const control = press.control;
  if (control === undefined) {
    return false;
  }
  const name = control.name ?? "";
  if (control.role === "button") {
    return !NOT_SUBMIT.test(name) || SUBMIT_WORDS.test(name);
  }
  return (control.role === "link" || control.role === "menuitem") && SUBMIT_WORDS.test(name);
}

function normal(text: string): string {
  return text.trim().replace(/\s+/gu, " ");
}

/** Whether a field holds what was asked: the same text once whitespace is normalised (a select's label also ignores case). Part of it, or it inside other text, is not. */
function holdsAsked(value: string | undefined, field: FailedFill): boolean {
  const held = normal(value ?? "");
  const wanted = normal(field.text);
  return held !== "" && (field.select === true ? held.toLowerCase() === wanted.toLowerCase() : held === wanted);
}

/** The failed fields the latest observation still shows empty or holding other text than was asked. A field the page no longer lists is not one. */
export function stillUnfilled(failed: readonly FailedFill[], latest: Observation | undefined): readonly FailedFill[] {
  if (latest === undefined) {
    return [];
  }
  return failed.filter((field) => {
    const nodes = latest.nodes.filter((node) => node.role === field.role && node.name === field.name);
    return nodes.length > 0 && !nodes.some((node) => holdsAsked(node.value, field));
  });
}

/** The refusal of a submit while fields it failed to fill still show empty or wrong. Nothing was pressed. */
export function unfilledRefusal(fields: readonly FailedFill[]): CommandError {
  const names = fields
    .slice(0, MAX_NAMED)
    .map((field) => `"${short(field.name)}"`)
    .join(", ");
  const more = fields.length > MAX_NAMED ? " and more" : "";
  return new CommandError({
    code: "not_allowed",
    message: `Nothing was pressed: ${names}${more} failed to fill and still shows empty or other text.`,
    hint: "Fill those fields first (observe, then type or select again with the fresh ref), then submit.",
  });
}
