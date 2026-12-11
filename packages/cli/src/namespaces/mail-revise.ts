// The person's change to an email whose approval card is open (client protocol, rules 748 to 752): the members of a `sylo mail send` action with
// the recipients, subject and text the person left. Read as the command reads its own flags, so a revised message is one the command could have proposed.
import type { ActionMembers, ActionValue } from "../approval.ts";
import { codePointLength } from "../text.ts";
import { isPlainAddress } from "./mime.ts";

/** What the person left of the message. */
export interface MailEdit {
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly subject: string;
  readonly text: string;
}

export type Revised =
  | { readonly ok: true; readonly members: Record<string, ActionValue>; readonly edit: MailEdit }
  | { readonly ok: false; readonly code: "invalid_message" | "unchanged" };

const MAX_ADDRESSES = 20;
const MAX_SUBJECT = 200;
const MAX_TEXT = 20_000;

/** The members of a `sylo mail send` action as the card holds them, for a revision to compare against. */
export function mailEditOf(members: ActionMembers): MailEdit {
  return {
    to: strings(members.to),
    cc: strings(members.cc),
    subject: typeof members.subject === "string" ? members.subject : "",
    text: typeof members.text === "string" ? members.text : "",
  };
}

/** `members` with the edit in place of their recipients, subject and text, and every other member (a reply's id) as it was; or why not. */
export function reviseSend(members: ActionMembers, edit: MailEdit): Revised {
  if (!isWhole(edit)) {
    return { ok: false, code: "invalid_message" };
  }
  const was = mailEditOf(members);
  if (same(was.to, edit.to) && same(was.cc, edit.cc) && was.subject === edit.subject && was.text === edit.text) {
    return { ok: false, code: "unchanged" };
  }
  const { to: _to, cc: _cc, subject: _subject, text: _text, ...kept } = members;
  const revised: Record<string, ActionValue> = { ...kept, to: [...edit.to] };
  // an empty subject is left out, as an action object keeps no empty text; the reading side takes none as ""
  if (edit.subject !== "") {
    revised.subject = edit.subject;
  }
  revised.text = edit.text;
  if (edit.cc.length > 0) {
    revised.cc = [...edit.cc];
  }
  return { ok: true, members: revised, edit };
}

function isWhole(edit: MailEdit): boolean {
  return (
    isAddresses(edit.to, 1) &&
    isAddresses(edit.cc, 0) &&
    // one line, as `sylo mail send` takes it
    !/[\p{Cc}\u2028\u2029]/u.test(edit.subject) &&
    codePointLength(edit.subject) <= MAX_SUBJECT &&
    // a message with nothing in it is one `sylo mail send` would refuse after the person's yes
    edit.text.trim() !== "" &&
    codePointLength(edit.text) <= MAX_TEXT
  );
}

function isAddresses(addresses: readonly string[], least: number): boolean {
  return addresses.length >= least && addresses.length <= MAX_ADDRESSES && addresses.every(isPlainAddress) && new Set(addresses).size === addresses.length;
}

function strings(value: ActionValue | undefined): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function same(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}
