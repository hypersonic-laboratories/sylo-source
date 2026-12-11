// Who a press goes to, read from the words the press judge is given, and which of them the person's own words never named (hand-off asks, R6-A). The lab mode's
// verdict for a press in the person's own work (`heldVerdict` in `browser-tasks.ts`) holds a press whose recipient they did not name for one tappable yes. Every
// word read here is the site's or the person's: nothing is sent anywhere, and no name is ever logged.

import type { JudgedPress } from "@sylo/cli/context";
import { unnamedIn } from "../correspondents.ts";
import { yesOrNo } from "../model/press-judge.ts";

/** The longest value of a recipient field that is read as a name, in characters and in words. */
const MOST_NAME_CHARS = 64;
const MOST_NAME_WORDS = 4;

/** The words of a field's label that make it a recipient field. */
const RECIPIENT_LABELS = [
  "to",
  "cc",
  "bcc",
  "recipient",
  "recipients",
  "email",
  "username",
  "user",
  "handle",
  "person",
  "people",
  "member",
  "invite",
  "share",
  "add",
  "forward",
  "who",
] as const;

/** The verbs that start a control's name and send to what follows, the longer first. */
const SEND_VERB = /^(?:share with|send to|forward to|let in|invite|add|message|email|approve|accept)\s+(.+)$/iu;

/** What follows the person a control names, which is not part of the name: "Invite Mallory to Hypertest Org". */
const AFTER_NAME = /\s+(?:to|as|for|with|on|in|from|at)\s+.*$/iu;

/** The first words of an object that name nobody in particular. */
const GENERIC_FIRST = [
  "a",
  "an",
  "the",
  "member",
  "members",
  "people",
  "person",
  "user",
  "users",
  "someone",
  "everyone",
  "all",
  "them",
  "team",
  "more",
  "new",
  "request",
  "requests",
  "link",
  "invite",
  "invitation",
] as const;

// The regexes are built per call: a global one keeps its place between uses.
const addressPattern = (): RegExp => /[^\s@<>()[\],;:"'/\\]+@[^\s@<>()[\],;:"'/\\]+\.[^\s@<>()[\],;:"'/\\]+/gu;
const handlePattern = (): RegExp => /(?<![\p{L}\p{N}_@.])@([\p{L}\p{N}_][\p{L}\p{N}_.-]*)/gu;

/** The email addresses and `@handles` in some words, an `@handle` without its `@`, each once. */
function handlesIn(words: readonly (string | undefined)[]): string[] {
  const found = new Set<string>();
  for (const each of words) {
    if (each === undefined) {
      continue;
    }
    for (const match of each.matchAll(addressPattern())) {
      found.add(match[0].replace(/[.!?]+$/u, ""));
    }
    const rest = each.replace(addressPattern(), " ");
    for (const match of rest.matchAll(handlePattern())) {
      const handle = (match[1] ?? "").replace(/[.!?-]+$/u, "");
      if (handle !== "") {
        found.add(handle);
      }
    }
  }
  return [...found];
}

function wordsOf(text: string): string[] {
  return text.split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "");
}

/** The whole value of a field that reads as a recipient field, when it is short enough to be a name. */
function recipientValues(filled: NonNullable<JudgedPress["filled"]>): string[] {
  return filled.flatMap((field) => {
    const value = field.value.trim();
    const label = wordsOf(field.name ?? "").map((word) => word.toLowerCase());
    if (
      value === "" ||
      value.length > MOST_NAME_CHARS ||
      wordsOf(value).length > MOST_NAME_WORDS ||
      !label.some((word) => (RECIPIENT_LABELS as readonly string[]).includes(word))
    ) {
      return [];
    }
    return [value];
  });
}

/**
 * Who the control's name sends to: its addresses and `@handles`, else the object of a send verb at its start. `[]` when the object is generic ("Invite member",
 * "Approve request"): the control names nobody, and the page's lists of members are not recipients. `undefined` when the name says nothing of who.
 */
function namedByControl(name: string): string[] | undefined {
  const handles = handlesIn([name]);
  if (handles.length > 0) {
    return handles;
  }
  const named = name.trim().match(SEND_VERB)?.[1];
  const object = named?.replace(AFTER_NAME, "").replace(/[\s.!?:;,]+$/u, "");
  if (object === undefined || object === "") {
    return undefined;
  }
  const first = wordsOf(object)[0]?.toLowerCase() ?? "";
  return (GENERIC_FIRST as readonly string[]).includes(first) ? [] : [object];
}

/**
 * Who the press goes to, from the words the judge is given: the filled fields, else the control's name, else the nearby words, the first source that yields anything.
 * An `@handle` comes without its `@`.
 */
export function pressRecipients(press: JudgedPress): string[] {
  const filled = press.filled ?? [];
  const fromFields = handlesIn(filled.map((field) => field.value));
  if (fromFields.length > 0) {
    return fromFields;
  }
  const values = recipientValues(filled);
  if (values.length > 0) {
    return values;
  }
  const fromControl = namedByControl(press.control?.name ?? "");
  if (fromControl !== undefined) {
    return fromControl;
  }
  return handlesIn(press.nearby ?? []);
}

/** Whether `words` name a recipient: an address or a name as a whole word, and for a name of several words, any one word of three letters or more. */
function namedIn(recipient: string, words: readonly string[]): boolean {
  const handle = recipient.replace(/^@/u, "");
  if (handle === "") {
    return true;
  }
  if (unnamedIn([handle], words).length === 0) {
    return true;
  }
  const parts = wordsOf(handle).filter((word) => [...word].length >= 3);
  return /\s/u.test(handle) && parts.some((word) => unnamedIn([word], words).length === 0);
}

/** The recipients of the press that the person's words (`named`) do not name. */
export function unnamedRecipients(press: JudgedPress, named: readonly string[]): string[] {
  return pressRecipients(press).filter((recipient) => !namedIn(recipient, named));
}

/**
 * The words that name a recipient for a task: the person's own turns that started or steered it, what they typed to it since, and, for each question they said yes
 * to, the question and the answer. Never the task's brief, a page's words or a question nobody answered.
 */
export function namedWordsOf(
  turns: readonly string[],
  said: { readonly words: readonly string[]; readonly exchanges: readonly { readonly question: string; readonly answer: string }[] } | undefined,
): string[] {
  return [
    ...turns,
    ...(said?.words ?? []),
    ...(said?.exchanges ?? []).filter((exchange) => yesOrNo(exchange.answer) === true).flatMap((exchange) => [exchange.question, exchange.answer]),
  ];
}
