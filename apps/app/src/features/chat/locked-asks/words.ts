/**
 * The two Locked cards as the designed card shows them. This file writes every word, as an `Ask` the approval card draws
 * (../approval/ActionApprovalCard), from what the request carries and nothing else: the person's own last message for an opening, the names the host
 * gave for a move. Your Sylo's own words are never on the card.
 *
 * WHAT IT MAY SAY: what is asked, that Locked stays closed unless they say yes, and what No leaves. WHAT IT MAY NOT: anything about what is inside Locked.
 * A device that can't answer (a browser, a device with no check) shows the card to read and says where to answer; it offers no button.
 */
import type { Ask, AskRow } from "../approval/ask";
import { askLabel } from "../approval/ask";
import type { ReceiptSpec } from "../cards/CardShell";
import { plain } from "../confirm/words";
import type { LockedAsk, LockedOutcome } from "./shelf";

export const ELSEWHERE_WORDS = "Answer on your phone or computer.";

export interface LockedAskInput {
  readonly card: LockedAsk;
  readonly name: string;
  /** What this device's check is called: "Face ID", "Touch ID", "your passcode". */
  readonly checkName: string;
  /** This device can answer: a phone or a computer app with a check. Otherwise the card is to read. */
  readonly canAnswer: boolean;
  readonly onYes: () => void;
  readonly onNotNow: () => void;
}

const MOST_ITEMS_SHOWN = 6;
const MOST_SAID = 280;

const capital = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

/** The person's own message, made safe to draw and shortened. */
function said(text: string): string {
  const clean = plain(text).replace(/\s+/g, " ").trim();
  return clean.length > MOST_SAID ? `${clean.slice(0, MOST_SAID - 1)}…` : clean;
}

function receipts(name: string, card: LockedAsk): Record<LockedOutcome, ReceiptSpec> {
  const open = card.kind === "open";
  return {
    answering: { mark: "working", text: open ? "Checking it’s you…" : "Moving it into Locked…" },
    declining: { mark: "working", text: `Telling ${name} not now…` },
    done: { mark: "done", text: open ? `Opened for this request. ${capital(name)} can look in Locked until it’s done.` : "Moved into Locked." },
    declined: { mark: "neutral", text: open ? "Not now. Locked stayed closed." : "Not now. Nothing was moved." },
    expired: { mark: "neutral", text: open ? "Out of time. Locked stayed closed." : "Out of time. Nothing was moved." },
    // only a move card ends this way: its items left the Drive, which this device can't tell from another device having moved them
    elsewhere: { mark: "neutral", text: open ? "Answered on another device." : "Those items are gone." },
    refused: { mark: "neutral", text: card.words ?? "That didn’t go through. Nothing was changed." },
  };
}

export function lockedAsk(input: LockedAskInput): Ask {
  const { card, name } = input;
  const open = card.kind === "open";
  const title = open ? `Let ${name} look in Locked?` : "Move into Locked?";
  const rows: AskRow[] = [];
  let detail: string | undefined;
  let reason: string;
  if (card.kind === "open") {
    reason = `For this one request. Otherwise ${name} can’t see inside.`;
    if (card.said !== undefined && card.said.trim() !== "") rows.push({ label: "You said", value: `“${said(card.said)}”` });
  } else {
    const shown = card.items.slice(0, MOST_ITEMS_SHOWN).map((item) => plain(item.name));
    const rest = card.items.length - shown.length;
    rows.push({ label: card.items.length === 1 ? "Item" : "Items", value: rest > 0 ? `${shown.join(", ")} and ${rest} more` : shown.join(", ") });
    if (rest > 0) detail = card.items.map((item) => plain(item.name)).join("\n");
    reason = `Once ${card.items.length === 1 ? "it’s" : "they’re"} in Locked, ${name} can’t see ${card.items.length === 1 ? "it" : "them"}.`;
  }
  const keeps = open ? "Locked stays closed." : "Nothing is moved.";
  const outcome = card.outcome ?? null;
  const problem = !input.canAnswer ? ELSEWHERE_WORDS : card.outcome === undefined ? card.words : undefined;
  const base = {
    id: card.request,
    title,
    glyph: "locked" as const,
    reason,
    rows,
    ...(detail === undefined ? {} : { detail }),
    ...(problem === undefined ? {} : { problem }),
    outcome,
    receipts: receipts(name, card),
    label: askLabel({ title, reason, rows, detail, problem }),
  };
  if (!input.canAnswer) return base;
  return {
    ...base,
    answers: {
      commit: open ? "Open" : "Move",
      hold: false,
      act: open ? `Let ${name} look in Locked, with ${input.checkName}` : "Move into Locked, with a check",
      commitHint: `Asks for ${input.checkName}.`,
      keeps,
      onApprove: input.onYes,
      onDecline: input.onNotNow,
    },
  };
}
