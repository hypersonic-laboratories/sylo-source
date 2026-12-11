/**
 * What a turn waits on the person for, as the status says it: one `OpenAsk` for each approval, request and artifact that still waits (pure: the
 * accessory, the Chat badge, the presence, the name pill and ./needs.ts all read these and no other source, so "Needs you" is only ever drawn over
 * an ask a card holds).
 */
import { t } from "@lingui/core/macro";
import { vaultStepOf } from "./cards/browser/vault-step";
import type { AssistantItem } from "./store";

/**
 * One thing a turn waits on you for, said the way the accessory, the Chat badge and the presence
 * say it: `line` completes "{name} …" ("wants to book a flight · $620", "needs the code
 * aircanada.com sent"); `need` completes "{name} needs you: …". `pose` sets the hedgehog's (guard
 * for money and for sending as you). Never a secret, never a tool name.
 */
export type OpenAsk = {
  id: string;
  line: string;
  need: string;
  pose: "money" | "send" | "other";
  takeover?: string;
  /**
   * The ask in a few words, what the status names it by ("Needs you: justworks.com sign-in"): a noun phrase with no name and no verb, never a
   * secret and never a tool name. `Needs you` with no source would give the person nothing to look for.
   */
  source: string;
  /** The approval docks above the composer, so it is always in view in Chat; every other ask is a card in its turn's row. */
  dock?: true;
  /** A sign-in card: a tap on its notification that finds no card of that id lands on the chat's open sign-in (./need-find.ts `cardTarget`). */
  signin?: true;
  /** A sign-in card's newest request, when it is not the id the card keeps: a tap that names it lands on the card. */
  latest?: string;
};

/**
 * What a turn waits on you for, oldest first: an approval not yet answered, a request not yet
 * answered, something Sylo made that only goes out with your yes (an email, a calendar event, a
 * fix to apply). Code and documents are only there to read: they never wait.
 */
export function openAsks(turn: AssistantItem): OpenAsk[] {
  const asks: OpenAsk[] = [];
  if (turn.approval && !turn.decision) {
    const a = turn.approval;
    const pose = a.kind === "money" ? "money" : a.kind === "send" ? "send" : "other";
    asks.push({
      id: a.id,
      line: a.amount ? t`wants to ${{ ask: a.ask }} · ${{ amount: a.amount.display }}` : t`wants to ${{ ask: a.ask }}`,
      need: a.amount ? t`${{ ask: a.ask }} for ${{ amount: a.amount.display }}` : a.ask,
      pose,
      source: sourceWords(a.ask),
      dock: true,
    });
  }
  for (const { request: r, answer, at } of turn.requests ?? []) {
    if (answer) continue;
    const site = r.site?.domain;
    switch (r.kind) {
      case "otp":
        asks.push({
          id: r.id,
          line: site ? t`needs the code ${site} sent` : t`needs the code you were sent`,
          need: site ? t`the code ${site} sent` : t`the code you were sent`,
          pose: "other",
          source: site ? t`${site} code` : t`A code`,
        });
        break;
      case "signin":
        asks.push({
          id: r.id,
          line: site ? t`needs you to sign in to ${site}` : t`needs you to sign in`,
          need: site ? t`sign in to ${site}` : t`sign in`,
          pose: "other",
          source: site ? t`${site} sign-in` : t`A sign-in`,
          signin: true,
          ...(r.latest === undefined ? {} : { latest: r.latest }),
        });
        break;
      case "card":
        asks.push({
          id: r.id,
          line: t`needs a card to ${{ purpose: r.purpose }}`,
          need: t`a card to ${{ purpose: r.purpose }}`,
          pose: "money",
          source: site ? t`${site} payment` : t`A payment`,
        });
        break;
      case "cvc":
        asks.push({ id: r.id, line: t`needs your card’s security code`, need: t`your card’s security code`, pose: "money", source: t`Card security code` });
        break;
      case "choice":
        asks.push({ id: r.id, line: t`has a question`, need: r.question, pose: "other", source: t`A question` });
        break;
      case "file":
        asks.push({ id: r.id, line: t`needs ${{ what: r.what }}`, need: r.what, pose: "other", source: sourceWords(r.what) });
        break;
      case "handoff":
        // a browser opened for the person is an offer, never a wait on them (rule 505), and a hand-over on a browser that has closed waits on no one
        if (r.opened === true || turn.browser?.closedAt) break;
        // a step that waits on the Vault, on a browser's web login at Transcendence, is no ask for 90 s: a device on that computer answers it by itself
        // (./cards/browser/vault-step.ts, the one place that decides it; it asks again at once below Transcendence, and after the 90 s)
        if (vaultStepOf({ id: r.id, vault: r.vault, site: r.site, at, run: turn.browser?.run })?.quiet === true) break;
        asks.push({
          id: r.id,
          // short: the capsule has room for about 44 letters with the name, and the site is what says where
          line: site ? t`needs you on ${site}` : t`needs you to take control`,
          need: r.reason,
          pose: "other",
          takeover: r.reason,
          source: site ? t`Take control on ${site}` : t`Take control`,
        });
        break;
    }
  }
  for (const { artifact: a, state } of turn.artifacts ?? []) {
    if (state) continue;
    if (a.kind === "email") {
      const to = a.to[0]?.name ?? a.to[0]?.address ?? t`someone`;
      asks.push({ id: a.id, line: t`wants to send an email to ${to}`, need: t`send an email to ${to}`, pose: "send", source: t`Email to ${to}` });
    } else if (a.kind === "invite") {
      asks.push({
        id: a.id,
        line: t`wants to add ${{ title: a.title }} to your calendar`,
        need: t`add ${{ title: a.title }} to your calendar`,
        pose: "other",
        source: t`Calendar event`,
      });
    } else if (a.kind === "diff") {
      const where = a.branch ?? a.repo ?? t`your code`;
      asks.push({ id: a.id, line: t`wants to apply a fix to ${where}`, need: t`apply a fix to ${where}`, pose: "other", source: t`A fix to apply` });
    } else if (a.kind === "text") {
      // you send it from Messages (Sylo can't), so no guard pose
      asks.push({
        id: a.id,
        line: t`wants you to text ${{ name: a.to.name }}`,
        need: t`text ${{ name: a.to.name }}`,
        pose: "other",
        source: t`Text to ${{ name: a.to.name }}`,
      });
    } else if (a.kind === "call") {
      asks.push({
        id: a.id,
        line: t`wants you to call ${{ name: a.to.name }}`,
        need: t`call ${{ name: a.to.name }}`,
        pose: "other",
        source: t`Call ${{ name: a.to.name }}`,
      });
    }
  }
  return asks;
}

/** A phrase from an ask, set as a source: its first letter up, and no longer than the status has room for. */
export function sourceWords(phrase: string): string {
  const words = phrase
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!?]+$/, "");
  const cut = words.length > 32 ? `${words.slice(0, 31).trimEnd()}…` : words;
  return cut.charAt(0).toUpperCase() + cut.slice(1);
}

/** Whether a turn is waiting on you (any open ask: see openAsks). */
export function turnNeedsYou(turn: AssistantItem): boolean {
  return openAsks(turn).length > 0;
}
