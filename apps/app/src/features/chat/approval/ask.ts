/**
 * An ask: one approval as the designed card shows it, whoever it comes from. The card (ActionApprovalCard) reads nothing else: a real approval
 * from your Sylo reaches it through ./live.ts, and the sample chat's through ./SampleApproval.tsx. Whoever builds one writes every word on it.
 *
 *   <ActionApprovalCard ask={ask} fresh light="moving" />
 *
 * - `rows` and `detail` are all of what the yes allows: the card shows every row, and all of `detail` behind "Show all". Nothing here is cut.
 * - `answers` is absent when this device gives the ask no yes (a card it can't read, or one that changed while it waited): the card says
 *   why in `problem`, and offers `notNow`, the no alone. Declining only takes away, so no ask is ever left with nothing to press.
 * - `outcome` is null while the card waits; once set it names one of `receipts`, and the card becomes that receipt in place. Back to null
 *   (an Undo, or a yes your Sylo didn't take), the card returns as it was.
 */
import type { SiteRef } from "@/mock/events";

import type { ReceiptSpec } from "../cards/CardShell";

/** What the act is, for the glyph at the card's head. */
export type AskGlyph = "send" | "mail" | "calendar" | "share" | "delete" | "pay" | "call" | "login" | "locked" | "level" | "other";

export type AskRow = { label: string; value: string; note?: string };

/** The yes and the no, on an ask this device can answer. */
export type AskAnswers = {
  /** The yes, in the act's own words: "Send", "Hold to delete". */
  commit: string;
  /** A hold, for what can't be taken back; otherwise a tap. */
  hold: boolean;
  /** The act itself, for a screen reader's direct path past the hold: "Delete 14 backup folders". */
  act: string;
  commitHint?: string;
  /** What "Not now" leaves as it was, for its hint: "Nothing is sent." */
  keeps: string;
  /** The yes can't be given right now (the ask's time has passed here): it looks unavailable, and "Not now" still answers. */
  yesOff?: boolean;
  /** Names what the yes is for. A hold is made anew when it changes, so one begun for one action never completes for another. */
  reading?: string;
  /** `"ignored"`: the press counted for nothing (./live.ts `restedAnswers`), and the control is made ready for another. */
  onApprove: () => unknown;
  onDecline: () => unknown;
  /** A wider yes, only where there is one to give: the same without asking again until the errand ends. */
  errand?: { hint: string; onPress: () => void };
  /**
   * Always approve: opens the account's settings at its pre-approval, where the person may set one up (client protocol, rule 807). It
   * approves nothing itself, and the card stays as it is. Only on a card a pre-approval could cover.
   */
  always?: { hint: string; onPress: () => void };
};

/** The no alone, on an ask this device gives no yes to: it holds nothing that approves. */
export type AskNotNow = {
  /** What "Not now" leaves as it was, for its hint. */
  keeps: string;
  onDecline: () => void;
};

/** What the person changed on an email's card, or left: the whole message. */
export type DraftEdit = { to: readonly string[]; cc: readonly string[]; subject: string; text: string };

/** How a revision ended, for the card or the editor that asked: the card that took its place, or why none did, in words for the person. */
export type DraftSaved = { ok: true; cardId: string } | { ok: false; problem: string };

/**
 * An email the person may change before they send it: its parts, and the way to change them: the full editor (Edit, or the card's expand
 * control). Absent for an ask that isn't an email, and for one this device can't revise.
 */
export type AskDraft = {
  from: string;
  to: readonly string[];
  cc: readonly string[];
  subject: string;
  text: string;
  /** Opens the full editor on the message. */
  onOpenEditor: () => void;
  /** Who a reply's card left off its recipients, because only a message's text names them: said on the card, each with one tap to put them on the Cc line. */
  leftOff?: { addresses: readonly string[]; onAdd: (address: string) => void };
};

export type Ask = {
  id: string;
  /** "{name} wants to send a message" */
  title: string;
  glyph: AskGlyph;
  /** Where it acts, under the title: the account it goes through, or a service. */
  surface?: string;
  site?: SiteRef;
  /** The contact a message goes to, drawn at the head as the People screens draw them, in the glyph's place. */
  person?: { name?: string; account: string; photo?: string };
  /** One line of why, when there is one. */
  reason?: string;
  rows: readonly AskRow[];
  /** Exactly what goes out (a message's whole text): never cut. */
  detail?: string;
  /** The detail is a command or a tool's input the yes runs: shown whole, in mono, never folded behind "Show all" (a long line past the fold could hold the part that matters). */
  wholeDetail?: boolean;
  /** The detail is shown to its end, with no "Show all": the words a contact will read are the ones the yes sends. */
  unfolded?: boolean;
  /** How long the ask stands, as a sentence. */
  until?: string;
  /** Why an answer didn't go through, or why there is none to give here. */
  problem?: string;
  answers?: AskAnswers;
  /** An email the person may change before sending (./DraftBody.tsx). */
  draft?: AskDraft;
  /** The one answer on an ask without `answers`, while it waits: "Not now". */
  notNow?: AskNotNow;
  outcome: string | null;
  receipts: Readonly<Record<string, ReceiptSpec>>;
  /** Everything the card says, for a screen reader: the act, where, every row, the whole detail, how long it stands. */
  label: string;
};

/** An ask's words as one sentence-by-sentence reading, in the order the card shows them. */
export function askLabel(parts: {
  title: string;
  where?: string;
  reason?: string;
  rows: readonly AskRow[];
  detail?: string;
  until?: string;
  problem?: string;
}): string {
  const said = [
    parts.title,
    parts.where,
    parts.reason,
    ...parts.rows.map((row) => `${row.label}: ${row.value}${row.note ? `, ${row.note}` : ""}`),
    parts.detail,
    parts.until,
    parts.problem,
  ];
  return said
    .filter((part): part is string => typeof part === "string" && part.trim() !== "")
    .map((part) => (/[.!?…]$/.test(part.trim()) ? part.trim() : `${part.trim()}.`))
    .join(" ");
}
