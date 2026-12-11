/**
 * The sample chat's approvals on the designed card: a turn's `approval` (mock/events: scripted, with its own words) as an `Ask`, answered
 * through the sample chat store. Only the sample-data build and the dev states have a turn that carries one; a real approval comes from your
 * Sylo through ./live.ts and the dock (ApprovalDock), never from here.
 *
 *   <SampleApproval turn={turn} name="Sylo" />   // turn.approval: kind send · calendar · share · delete · other
 *
 * - The primary's words come from the script (`approval.action`), else by kind: "Send", "Change it", "Share", "Hold to delete", "Allow".
 *   "Allow for this errand" is the wider yes (no asking again until the errand ends), so it's the quieter way, never louder than "Not now".
 * - A yes waits with Undo before the sample Sylo goes on (6 s; 30 s with a screen reader, as every Undo): the receipt carries Undo for the
 *   window, and Undo brings the card back, waiting, as it was (store.undecide).
 * - The header hedgehog nods after a no (store.decide); the card itself never carries it.
 */

import { t } from "@lingui/core/macro";
import { useState } from "react";
import { haptic } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { ApprovalRequest } from "@/mock/events";
import { useUndoOpen } from "../cards/artifacts/kit";
import type { ReceiptSpec } from "../cards/CardShell";
import { FRESH_CARD } from "../cards/props";
import { useOwnsLight } from "../light";
import { type AssistantItem, useChat } from "../store";
import { ActionApprovalCard } from "./ActionApprovalCard";
import { type Ask, type AskGlyph, askLabel } from "./ask";

type Kind = Exclude<ApprovalRequest["kind"], "money">;
type Outcome = "approved" | "approved-undo" | "errand" | "errand-undo" | "declined";

const GLYPH: Record<Kind, AskGlyph> = { send: "send", calendar: "calendar", share: "share", delete: "delete", other: "other" };

/** The primary's words when the script brings none. */
const act = (): Record<Kind, string> => ({ send: t`Send`, calendar: t`Change it`, share: t`Share`, delete: t`Hold to delete`, other: t`Allow` });

/** What "Not now" leaves as it was, for its hint. */
const keeps = (): Record<Kind, string> => ({
  send: t`Nothing is sent.`,
  calendar: t`Nothing changes.`,
  share: t`Nothing is shared.`,
  delete: t`Nothing is deleted.`,
  other: t`Nothing happens.`,
});

export function SampleApproval({ turn, name }: { turn: AssistantItem; name: string }) {
  useLanguageUpdates();
  const approval = turn.approval!;
  const kind = (approval.kind === "money" ? "other" : approval.kind) as Kind;
  const decision = turn.decision;
  // why an initializer: the one place a render may read the clock (a seeded card sits still)
  const [fresh] = useState(() => !decision && !!turn.approvalAt && Date.now() - turn.approvalAt < FRESH_CARD);
  const owns = useOwnsLight("approval", turn.id, approval.id);
  const undoOpen = useUndoOpen(decision);
  const said: Outcome | null = !decision ? null : decision.outcome === "declined" ? "declined" : decision.forErrand ? "errand" : "approved";
  const outcome: Outcome | null = said && said !== "declined" && undoOpen ? `${said}-undo` : said;

  const yes = approval.receipt?.approved ?? t`Done`;
  // inside the window: Undo takes the yes back and the card waits again (`commit`)
  const undo = {
    label: t`Undo`,
    hint: t`Takes back your yes. ${{ keeps: keeps()[kind] }}`,
    onPress: () => {
      haptic("commit");
      useChat.getState().undecide(turn.id);
    },
  };
  const receipts: Record<Outcome, ReceiptSpec> = {
    approved: { mark: "done", text: yes },
    "approved-undo": { mark: "done", text: yes, actions: [undo] },
    errand: { mark: "done", text: t`Allowed for this errand · ${yes}` },
    "errand-undo": { mark: "done", text: t`Allowed for this errand · ${yes}`, actions: [undo] },
    declined: { mark: "neutral", text: approval.receipt?.declined ?? t`You said not now.` },
  };

  const decide = (o: "approved" | "declined", forErrand?: boolean) => useChat.getState().decide(turn.id, o, { forErrand });
  const title = t`${name} wants to ${{ ask: approval.ask }}`;
  const where = approval.surface ?? approval.site?.domain;
  const until = approval.holdsUntil ? t`Your yes holds until ${{ holdsUntil: approval.holdsUntil }}` : undefined;
  const rows = approval.rows ?? [];
  const ask: Ask = {
    id: approval.id,
    title,
    glyph: GLYPH[kind],
    surface: approval.surface,
    site: approval.site,
    reason: approval.subject,
    rows,
    detail: approval.detail,
    until,
    answers: {
      commit: approval.action ?? act()[kind],
      hold: kind === "delete",
      act: approval.title,
      commitHint: kind === "delete" ? t`Hold until it fills. You can undo it for a few seconds. After that it can’t be brought back.` : undefined,
      keeps: keeps()[kind],
      onApprove: () => decide("approved"),
      onDecline: () => decide("declined"),
      errand: approval.forErrand
        ? { hint: t`${name} does the same without asking again until this errand ends`, onPress: () => decide("approved", true) }
        : undefined,
    },
    outcome,
    receipts,
    label: askLabel({ title, where: where ? `In ${where}` : undefined, reason: approval.subject, rows, detail: approval.detail, until }),
  };

  return <ActionApprovalCard ask={ask} fresh={fresh} light={owns ? "moving" : "still"} />;
}
