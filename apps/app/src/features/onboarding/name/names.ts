/**
 * Naming rules for the naming step. Pure functions, no UI.
 */
import { t } from "@lingui/core/macro";

/** Suggestions, in order. Sylo is the default everywhere a name is missing; Juno is one suggestion among the others. */
export const SUGGESTIONS = ["Juno", "Maple", "Otto", "Rook", "Pip"] as const;
export const DEFAULT_NAME = "Sylo";
/** Enough for "Professor Wigglesworth"; a name, not a sentence. */
export const MAX_NAME = 24;

/** Collapse runs of whitespace and trim; empty means "use the default". */
export function cleanName(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

export function finalName(raw: string): string {
  return cleanName(raw) || DEFAULT_NAME;
}

/** What the person would like to be called: a given name and a family name or two, never a sentence (the client protocol, rule 234). */
export const MAX_PERSON_NAME = 40;

/**
 * What the person typed as what they'd like to be called, as your Sylo takes it (the client protocol, rule 234): composed (NFC, so é is one
 * character, as the person sees it), with nothing hidden in it (a format character other than the two joiners names are written with, or a
 * half of an emoji cut off), each run of white space, a line separator or a tab included, one space, and none at either end. A pasted name
 * is cleaned rather than refused, so it never waits on this device unsent.
 */
export function cleanPersonName(raw: string): string {
  const visible = raw
    .normalize("NFC")
    .replace(/(?![\u200C\u200D])\p{Cf}/gu, "")
    .replace(/\p{Cs}/gu, "");
  return cleanName(visible.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " "));
}

/**
 * The button under "What should I call you?", in your Sylo's voice: what tapping it does. "Nice to meet you, Hamed" once a name is typed;
 * "Nice to meet you" before, dimmed (nothing to meet yet).
 */
export function meetLabel(raw: string): string {
  const name = shortName(cleanPersonName(raw));
  return name ? t`Nice to meet you, ${name}` : t`Nice to meet you`;
}

/**
 * Whether Make it yours asks what to call the person: only while this device knows no name for them. A name kept here (given before a
 * quit, or held by your Sylo and heard back) is known, so it isn't asked again; none at all (nothing heard, or your Sylo holds none) is asked.
 */
export function asksYourName(personName: string | null | undefined): boolean {
  return typeof personName !== "string" || cleanPersonName(personName) === "";
}

/**
 * The button under your Sylo's name and look, in its voice: "Call me Juno", and "Call me Sylo" while the field is empty (empty means
 * Sylo). A name too long for one line says "Continue" rather than call it by half a name.
 */
export function callMeLabel(raw: string): string {
  const name = finalName(raw);
  return shortName(name) === name ? t`Call me ${name}` : t`Continue`;
}

/** The most characters of a name a one-line button says ("Nice to meet you, …", "Call me …") on an iPhone's column. */
const SHORT_NAME = 16;

/**
 * A name as a one-line button says it: whole when it is short, else its first word (people are greeted by their first name), else
 * nothing, and the button says its words alone.
 */
export function shortName(name: string): string | undefined {
  if (!name) return undefined;
  if ([...name].length <= SHORT_NAME) return name;
  const first = name.split(" ")[0] ?? "";
  return first && [...first].length <= SHORT_NAME ? first : undefined;
}

// A job title ("Assistant") gets a gentle line: a nudge only, it is your call, so it never blocks.
const JOB_TITLES = new Set([
  "assistant",
  "ai",
  "ai assistant",
  "bot",
  "chatbot",
  "agent",
  "helper",
  "secretary",
  "butler",
  "concierge",
  "pa",
  "intern",
  "servant",
  "my assistant",
  "virtual assistant",
]);
export function isJobTitle(raw: string): boolean {
  return JOB_TITLES.has(cleanName(raw).toLowerCase());
}

/**
 * What the name field holds once a name is heard late: the name the person said in chat reaches the store after the step has mounted (the sync waits for the keys and the object), so it
 * fills a field nobody has touched. A name typed first is never replaced, and a field left empty on purpose (the dev states) is never filled.
 */
export function fieldWithHeardName(field: { readonly value: string; readonly touched: boolean; readonly fixed: boolean }, heard: string): string {
  const name = heard.trim();
  return field.fixed || field.touched || field.value !== "" || name === "" ? field.value : name;
}
