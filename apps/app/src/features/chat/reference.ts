// A reference over the composer: the one thing the message being written is about. A message you reply to, a fact to correct, a routine
// to edit, a post to discuss, an idea or a task to act on, a document: each shows as a chip over the field (a label and one line of it) (./ReferenceChip.tsx) and
// goes out with the message.
//
// The protocol carries plain text, so the reference travels in it the way a reply's quote does (./reply.ts): `> ` lines, a blank line, then
// the person's own words. A reply quotes the message itself; any other kind says what it is about, "About this routine: Weekly review",
// which your Sylo reads as it is and the transcript draws as the thing the message was about.
//
//   referenceQuote({ kind: "routine", label: "Weekly review", … })  // "About this routine: Weekly review"
//   readReferenceQuote("About this routine: Weekly review")         // { kind: "routine", label: "Weekly review" }
//   referenceWords(reference, "Sylo")                                // "Editing: Weekly review", the line the chip shows

import { t } from "@lingui/core/macro";
import { MAX_TEXT } from "@sylo/protocol/client/frames";

import { plainText, splitReply, withReply } from "./reply";

export type ReferenceKind = "reply" | "fact" | "routine" | "idea" | "post" | "task" | "document" | "hub";

/** What is being referred to: the kind, one line of it, and the chat the message is written in. */
export type Reference = {
  readonly kind: ReferenceKind;
  /** The preview: one line, cut with an ellipsis. For a reply, the part of the message it quotes. */
  readonly label: string;
  /** The chat it was made for ("main", or a side chat's id): it never follows the person into another. */
  readonly chat: string;
  /** A reply: the message's id and whose it is. */
  readonly messageId?: string;
  readonly who?: "sylo" | "you";
  /** A reply to the words selected in the message: those words, whole (./reply.ts `selectedPart`); the label is them on one line, cut. */
  readonly selected?: string;
  /**
   * The thing's own key as the wire carries it after the label, "skill: book-a-table" (a Hub item's kind and id): what an edge from before the Hub read the item
   * by finds it through. It is the loop's, never the person's words: the chip, the sent bubble and a screen reader all use the label alone.
   */
  readonly key?: string;
  /** The words it put in the composer, for the person to carry on from ("Edit this routine: "): the × takes them out again if untouched. */
  readonly prefix?: string;
};

/** The kinds that are things, in the words the message and the screen use for them. */
export const REFERENCE_NOUN: Record<Exclude<ReferenceKind, "reply">, string> = {
  fact: "fact",
  routine: "routine",
  idea: "idea",
  post: "post",
  task: "task",
  document: "document",
  hub: "hub item",
};

const leadWord = (kind: Exclude<ReferenceKind, "reply">): string => {
  switch (kind) {
    case "fact":
      return t`Correcting`;
    case "routine":
      return t`Editing`;
    case "idea":
      return t`Acting on`;
    case "task":
      return t`Working on`;
    case "hub":
      return t`Looking at`;
    default:
      return t`Discussing`;
  }
};

/** What a screen shows over a message that is about a thing: the words of `referenceQuote`, in the person's language (the quote itself stays English: the thread's marker). */
export const referenceAbout = (kind: Exclude<ReferenceKind, "reply">): string => {
  switch (kind) {
    case "fact":
      return t`About this fact`;
    case "routine":
      return t`About this routine`;
    case "idea":
      return t`About this idea`;
    case "post":
      return t`About this post`;
    case "task":
      return t`About this task`;
    case "document":
      return t`About this document`;
    case "hub":
      return t`About this hub item`;
  }
};

/** The most characters a preview keeps; it is cut by whole characters, with an ellipsis. */
export const LABEL_MAX = 120;

/** A preview as the chip and the message carry it: plain words on one line, no longer than a line needs. */
export function referenceLabel(text: string): string {
  const one = plainText(text).replace(/\s+/g, " ").trim();
  const chars = [...one];
  return chars.length <= LABEL_MAX
    ? one
    : `${chars
        .slice(0, LABEL_MAX - 1)
        .join("")
        .trimEnd()}…`;
}

/** The chip's lead: what is being done with the thing. */
export function referenceLead(reference: Pick<Reference, "kind" | "who">, name: string): string {
  return reference.kind === "reply" ? (reference.who === "you" ? t`Replying to yourself` : t`Replying to ${name}`) : leadWord(reference.kind);
}

/** The line the chip shows, and what a screen reader says for the whole chip (with its remove button). */
export const referenceWords = (reference: Reference, name: string) => `${referenceLead(reference, name)}: ${reference.label}`;
export const referenceSpoken = (reference: Reference, name: string) => t`${{ words: referenceWords(reference, name) }}, remove`;

/** What goes above the person's words: a reply's own quote, or a line saying what the message is about. */
export function referenceQuote(reference: Pick<Reference, "kind" | "label" | "key">): string {
  if (reference.kind === "reply") return reference.label;
  const key = reference.key === undefined ? "" : ` (${reference.key})`;
  return `About this ${REFERENCE_NOUN[reference.kind]}: ${reference.label}${key}`;
}

/**
 * Words aimed at a task (Reply in chat on a task), carrying the task they are about as any reference does: "About this task: <title>" over them, which every
 * screen draws as the task the message was about, on the device that sent it and after a reload on every other. Words that already open with a quote (a reply to a
 * message, a reference chip) keep it, as a message holds one quote.
 */
export function aboutTask(words: string, title: string): string {
  const label = referenceLabel(title);
  if (label === "" || splitReply(words).quote !== null) return words;
  const aimed = withReply(words, referenceQuote({ kind: "task", label }));
  // the line is never what makes a message too long to send
  return [...aimed].length > MAX_TEXT ? words : aimed;
}

const KIND_OF_NOUN = Object.fromEntries(Object.entries(REFERENCE_NOUN).map(([kind, noun]) => [noun, kind])) as Record<string, Exclude<ReferenceKind, "reply">>;

/**
 * What the wire carries after a Hub item's name, " (skill: book-a-table)": the Hub's kind and id, which are not the person's words (see `Reference.key`). A reference
 * shows only the name of the thing, so the suffix is never drawn, spoken or kept as the label.
 */
const KIND_AND_ID = / \((?:skill|soul|app): [a-z0-9][a-z0-9-]*\)$/u;

/** The name a reference shows for its label: the label as it is, bar a kind-and-id suffix an earlier client wrote. */
export const referenceName = (label: string): string => {
  const name = label.replace(KIND_AND_ID, "");
  return name === "" ? label : name;
};

/** A sent quote read back: the thing it says the message was about (by its name), or null for an ordinary reply's quote. */
export function readReferenceQuote(quote: string): { kind: Exclude<ReferenceKind, "reply">; label: string } | null {
  const match = /^About this (fact|routine|idea|post|task|document|hub item): (\S.*)$/.exec(quote);
  const kind = match?.[1] ? KIND_OF_NOUN[match[1]] : undefined;
  return kind && match?.[2] ? { kind, label: kind === "hub" ? referenceName(match[2]) : match[2] } : null;
}

/**
 * The draft without the words a reference put in it, when the person hasn't touched them (they still stand as a line of their own);
 * anything else they wrote stays. A line they added to or changed is theirs now, so the draft is returned as it is.
 */
export function withoutPrefix(draft: string, prefix: string | undefined): string {
  if (!prefix) return draft;
  const lines = draft.split("\n");
  const at = lines.findIndex((line) => line === prefix || line === prefix.trimEnd());
  return at < 0
    ? draft
    : lines
        .filter((_, i) => i !== at)
        .join("\n")
        .trim();
}

/**
 * Whether the chip still shows: only in the chat it was made for, and, when it put words in the composer, only while the composer still
 * holds some (a person who cleared them has dropped the matter). A reply puts nothing there and stays until it is sent or removed.
 */
export function referenceStays(reference: Reference | null, chat: string, draft: string): boolean {
  if (reference === null || reference.chat !== chat) return false;
  return reference.prefix === undefined || draft.trim() !== "";
}
