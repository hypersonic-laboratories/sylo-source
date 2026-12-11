/**
 * Approvals as Your Sylo's list shows them, whoever they come from: the rows waiting on you, the rows answered, and how far back "Answered"
 * goes. The tab (ApprovalsTab) reads only this. Your Sylo's real approvals reach it through `liveApprovalsList` below; the sample-data
 * build's through ./useApprovalsList.ts (from ./approvals.ts).
 *
 * Nothing is approved from the list: a row opens the chat its card waits in, and the yes is said on the card.
 */

import { t } from "@lingui/core/macro";
import type { ApprovalWords } from "@/core/chat/approval";
import type { ApprovalReceipt, ApprovalView } from "@/core/chat/store";
import type { KindGlyphId } from "@/design/glyphs/sylo-kinds";
import type { AskGlyph } from "@/features/chat/approval/ask";
// by path, not by alias: the tests run this file in Node, where only types may come through '@/'
import { receiptWords, whenWords } from "../chat/approval/live";

export type ApprovalRow = {
  id: string;
  title: string;
  line?: string;
  meta: string;
  /** The disc at the row's start: a kind's glyph, else a site's letter, else the act's plain glyph. */
  leading: { kind?: KindGlyphId; site?: string; glyph: AskGlyph };
  /** Where the row leads: absent when it's only a record. */
  open?: () => void;
  hint?: string;
};

export type ApprovalsList = {
  waiting: ApprovalRow[];
  answered: ApprovalRow[];
  /** `checking`: your Sylo hasn't said yet what's waiting. `away`: it can't be reached right now, and the list is what this device last saw. */
  state: "ready" | "checking" | "away";
  /** How far back "Answered" goes, where that isn't everything. */
  note?: string;
};

const GLYPH: Record<ApprovalWords["kind"], AskGlyph> = {
  send: "send",
  event: "calendar",
  purchase: "pay",
  delete: "delete",
  share: "share",
  call: "call",
  app: "other",
  code: "other",
};

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A row's two lines under its title: the account it acts through, then its first detail ("To: …"), on one line each. */
function summary(words: ApprovalWords): string {
  const first = words.rows[0];
  const detail = first === undefined || first.value === "" ? undefined : `${first.label}: ${first.value.replace(/\n/g, ", ")}`;
  return detail === undefined ? words.account : `${words.account}\n${detail}`;
}

/**
 * Your Sylo's approvals as the list's rows: the open cards, oldest first, and what became of the latest ones this device saw open, newest
 * first. `open(thread)` leads to the chat a card waits in.
 */
const waitsUntil = (when: string) => t`Waits until ${when}`;

export function liveApprovalsList(input: {
  approvals: readonly ApprovalView[];
  receipts: readonly ApprovalReceipt[];
  now: number;
  /** Your Sylo's chat is connected, and has said what's waiting. */
  isOpen: boolean;
  hasSynced: boolean;
  open: (thread: string | null) => void;
}): ApprovalsList {
  const waiting = input.approvals.map((view): ApprovalRow => {
    const words = view.words;
    const thread = view.thread ?? null;
    // one your Sylo sent again changed while it was open: nothing of it is shown, and this device approves nothing under it
    const unread = view.isChanged
      ? { title: t`A request that changed while it waited`, line: t`This device won’t approve it. Ask again if you still want it.` }
      : { title: t`A request this device can’t read`, line: t`Answer it on another of your devices.` };
    return {
      id: view.cardId,
      title: words ? capital(words.ask) : unread.title,
      line: words ? summary(words) : unread.line,
      meta: waitsUntil(whenWords(view.expires, input.now)),
      leading: { glyph: words ? GLYPH[words.kind] : "other" },
      open: () => input.open(thread),
      hint: t`Opens Chat, where you can answer`,
    };
  });
  const answered = [...input.receipts].reverse().map((receipt): ApprovalRow => {
    const words = receipt.words;
    return {
      id: receipt.cardId,
      title: words ? capital(words.ask) : t`A request this device couldn’t read`,
      line: words ? summary(words) : undefined,
      meta: receiptWords(receipt),
      leading: { glyph: words ? GLYPH[words.kind] : "other" },
    };
  });
  return {
    waiting,
    answered,
    state: !input.isOpen ? "away" : input.hasSynced ? "ready" : "checking",
    // the chat keeps what became of the latest few cards this device saw open, for as long as the app stays open
    note: t`The latest few answers since the app opened.`,
  };
}
