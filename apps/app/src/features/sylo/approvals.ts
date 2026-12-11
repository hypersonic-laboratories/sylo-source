/**
 * Approvals: what Sylo asked your yes for, and what you said (Your Sylo's second section). Waiting
 * ones first; then the history, newest first. Built from the same story as Things and Chat:
 *
 *   - a thing that needs your yes (Lisbon: TAP 1331, $620) is waiting;
 *   - Chat's approval cards are waiting, approved or declined, as decided there;
 *   - so is what Sylo made that goes out only with your yes: an email to send, an event to add,
 *     a fix to apply (sent, added and applied count as yes; Undo puts it back to waiting);
 *   - errands that went ahead "after your yes" (the plumber, the expenses, the lenses) are approved.
 *
 *   approvals(things, chatItems, now)   // { waiting: Approval[], history: Approval[] }
 *
 * Every row opens its thing (or Chat, where a waiting card is answered). The yes itself is said on
 * the ask's own card (its slide, Face ID for money), never from this list.
 */

import { t } from "@lingui/core/macro";
import type { ChatItem } from "@/features/chat/store";
import type { SampleThing as Thing } from "@/features/things/types";

export type ApprovalStatus = "waiting" | "approved" | "declined";

export type Approval = {
  id: string;
  /** What you're asked to agree to, as an act: "Book TAP 1331 to Lisbon". */
  title: string;
  /** The facts that matter: the amount, the place ("$620 round trip · tap.pt"). */
  detail: string;
  site?: string;
  status: ApprovalStatus;
  /** Asked (waiting) or answered (the rest). */
  at: number;
  thingId?: string;
  /** Answered in Chat: the turn it's in. */
  turnId?: string;
};

const sendEmailTo = (who: string | undefined) => (who === undefined ? t`Send an email to someone` : t`Send an email to ${who}`);

/** The ask behind a thing that needs you, in plain words (the same facts its card shows). */
const ASKS: Record<string, { title: string; detail: string; site: string }> = {
  lisbon: { title: "Book TAP 1331 to Lisbon", detail: "$620 round trip · nonstop, aisle seats", site: "tap.pt" },
  dentist: { title: "Move your cleaning to Thursday", detail: "Thu 10 AM at Bloor Dental", site: "bloordental.ca" },
};

/** Errands that went ahead after your yes, and what you said yes to. */
const SAID_YES: Record<string, { title: string; detail: string; site?: string }> = {
  tap: { title: "Book Northside Plumbing", detail: "$180, paid to them on the day · homestars.com", site: "homestars.com" },
  expenses: { title: "Send your travel expenses to Priya", detail: "6 receipts · $1,284.60" },
  lenses: { title: "Order contact lenses", detail: "$96 · clearly.ca", site: "clearly.ca" },
};

export function approvals(things: readonly Thing[], items: readonly ChatItem[], now: number): { waiting: Approval[]; history: Approval[] } {
  const waiting: Approval[] = [];
  const history: Approval[] = [];

  // Chat's cards: as decided there
  const chatSites = new Set<string>();
  for (const it of items) {
    if (it.kind !== "assistant") continue;
    for (const { artifact: x, at, state } of it.artifacts ?? []) {
      const ask =
        x.kind === "email"
          ? { title: sendEmailTo(x.to[0]?.name ?? x.to[0]?.address), detail: x.subject }
          : x.kind === "invite"
            ? { title: t`Add ${{ title: x.title }} to your calendar`, detail: x.when }
            : x.kind === "diff"
              ? { title: x.title, detail: [x.repo, x.branch].filter(Boolean).join(" · ") }
              : null;
      if (!ask) continue;
      const status: ApprovalStatus = !state || state.status === "undone" ? "waiting" : state.status === "declined" ? "declined" : "approved";
      const entry: Approval = { id: `chat-${it.id}-${x.id}`, ...ask, status, at: status === "waiting" ? at : state!.at, turnId: it.id };
      (status === "waiting" ? waiting : history).push(entry);
    }
    if (!it.approval) continue;
    const a = it.approval;
    if (a.site?.domain) chatSites.add(a.site.domain);
    const title = a.ask.charAt(0).toUpperCase() + a.ask.slice(1);
    const detail = [a.amount?.display, a.subject, a.site?.domain].filter(Boolean).join(" · ");
    const entry: Approval = {
      id: `chat-${it.id}`,
      title,
      detail,
      site: a.site?.domain,
      status: it.decision ? it.decision.outcome : "waiting",
      at: it.decision?.at ?? it.approvalAt ?? now,
      turnId: it.id,
    };
    (entry.status === "waiting" ? waiting : history).push(entry);
  }

  for (const t of things) {
    // waiting on your yes (unless Chat already holds the same ask)
    const ask = ASKS[t.id];
    if (t.state === "needs" && ask && !chatSites.has(ask.site)) waiting.push({ id: `thing-${t.id}`, ...ask, status: "waiting", at: t.lineAt, thingId: t.id });
    // went ahead after your yes
    const yes = SAID_YES[t.id];
    const step = t.steps.find((s) => s.actions?.some((x) => /after your yes/i.test(x)));
    if (yes && step) history.push({ id: `yes-${t.id}`, ...yes, status: "approved", at: step.at, thingId: t.id });
  }

  return { waiting: waiting.sort((a, b) => b.at - a.at), history: history.sort((a, b) => b.at - a.at) };
}
