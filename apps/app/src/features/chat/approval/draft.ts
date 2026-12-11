/**
 * An email's draft as its fields hold it, and what to say when it can't be saved: shared by the card's own fields and the full editor, so
 * both read the same addresses, make the same complaints and send your Sylo the same words (client protocol, rules 748 to 752).
 *
 *   const values = draftValues(draft);                  // the card's parts as text for the fields
 *   const problem = draftProblem(values);               // a line for the person, or undefined when it can be saved
 *   const edit = draftEdit(values);                     // the whole message, for `revise`
 *   saidOf({ ok: false, code: "invalid_message" })      // what a refusal says
 */
import { t } from "@lingui/core/macro";
import type { ApprovalRow } from "@/core/chat/approval";
import type { ApprovalView, ReviseOutcome } from "@/core/chat/store";

import type { DraftEdit, DraftSaved } from "./ask";

/** The fields' text: addresses as one comma-separated line each. */
export type DraftValues = { to: string; cc: string; subject: string; text: string };

const MAX_ADDRESSES = 20;
/** Plain on purpose: your Sylo checks the address as the command does; this only keeps an obvious slip from making the trip. */
const LOOKS_LIKE_ADDRESS = /^[^\s@<>,;"()]+@[^\s@<>,;"()]+\.[^\s@<>,;"()]+$/;

export function draftValues(draft: { to: readonly string[]; cc: readonly string[]; subject: string; text: string }): DraftValues {
  return { to: draft.to.join(", "), cc: draft.cc.join(", "), subject: draft.subject, text: draft.text };
}

/** Addresses typed in a field: separated by commas, semicolons or white space, once each. */
export function parseAddresses(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).filter((part) => part !== ""))];
}

/** The whole message the fields hold. A subject is one line: a line break typed in it is a space. */
export function draftEdit(values: DraftValues): DraftEdit {
  return { to: parseAddresses(values.to), cc: parseAddresses(values.cc), subject: values.subject.replace(/\s*[\r\n]+\s*/g, " ").trim(), text: values.text };
}

export function sameDraft(a: DraftEdit, b: DraftEdit): boolean {
  const same = (x: readonly string[], y: readonly string[]) => x.length === y.length && x.every((item, i) => item === y[i]);
  return same(a.to, b.to) && same(a.cc, b.cc) && a.subject === b.subject && a.text === b.text;
}

/**
 * Whether `next`, the card your Sylo says took `was`'s place, is the person's edit and nothing else: a send, from the same account, that says
 * what they typed. A yes is held on it only if so (rule 96: what a person approves is what their device showed them).
 */
export function isTheEdit(was: ApprovalView | undefined, next: ApprovalView, edit: DraftEdit): boolean {
  const words = next.words;
  if (was === undefined || words === undefined || words.kind !== "send" || words.email === undefined) return false;
  const before = was.words;
  return (
    next.cardId !== was.cardId &&
    before?.account === words.account &&
    before.ask === words.ask &&
    sameDraft(draftOf(words.email), edit) &&
    sameRows(otherRows(before.rows), otherRows(words.rows))
  );
}

/** What a card lists besides the parts a person edits (a file attached, the message replied to): an edit leaves these as they were. */
const otherRows = (rows: readonly ApprovalRow[]): string[] =>
  rows.filter((row) => row.label !== "To" && row.label !== "Cc" && row.label !== "Subject").map((row) => `${row.label}\u0000${row.value}`);

const sameRows = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((row, index) => row === b[index]);

const draftOf = (email: { to: readonly string[]; cc: readonly string[]; subject: string; text: string }): DraftEdit => ({
  to: [...email.to],
  cc: [...email.cc],
  subject: email.subject,
  text: email.text,
});

/** Which field a problem belongs to, so the screen can say it next to the field. */
export type DraftProblem = { field: "to" | "cc" | "text"; line: string };

/** What stops these fields being saved, or undefined: a send needs a recipient, and each one a plain address. */
export function draftProblem(values: DraftValues): DraftProblem | undefined {
  const to = parseAddresses(values.to);
  const cc = parseAddresses(values.cc);
  if (to.length === 0) return { field: "to", line: t`Add who it goes to.` };
  if (to.length > MAX_ADDRESSES) return { field: "to", line: t`At most ${MAX_ADDRESSES} people.` };
  if (cc.length > MAX_ADDRESSES) return { field: "cc", line: t`At most ${MAX_ADDRESSES} people.` };
  const badTo = to.find((address) => !LOOKS_LIKE_ADDRESS.test(address));
  if (badTo !== undefined) return { field: "to", line: t`“${badTo}” isn’t an email address. Use name@example.com.` };
  const badCc = cc.find((address) => !LOOKS_LIKE_ADDRESS.test(address));
  if (badCc !== undefined) return { field: "cc", line: t`“${badCc}” isn’t an email address. Use name@example.com.` };
  if (values.text.trim() === "") return { field: "text", line: t`Write the message first.` };
  return undefined;
}

/** What a revision's outcome says to the person: the card that took its place, or why it couldn't be saved. */
export function saidOf(outcome: ReviseOutcome): DraftSaved {
  if (outcome.ok) return { ok: true, cardId: outcome.cardId };
  switch (outcome.code) {
    case "unchanged":
      // nothing to save: the card is as it was, which is what the person asked for
      return { ok: false, problem: t`Nothing changed.` };
    case "invalid_message":
      return { ok: false, problem: t`That can’t be sent: check the addresses and the subject.` };
    case "not_open":
      return { ok: false, problem: t`This draft was already answered, so it can’t change.` };
    case "timeout":
      return { ok: false, problem: t`Your changes didn’t save in time. Try again.` };
    case "busy":
      return { ok: false, problem: t`Saving your last change. One moment.` };
    default:
      return { ok: false, problem: t`Your changes couldn’t be saved here. Try again, or use another device.` };
  }
}
