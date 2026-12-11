/**
 * A request to change the Vault or the autonomy level as the designed card shows it (client protocol, rules 819 to 824). This file writes
 * every word on the card, as an `Ask` the approval card draws (../approval/ActionApprovalCard), from what the request carries and nothing
 * else: a site, a username, a card's nickname, a level. The person types any secret on the Vault's own form, never here.
 *
 *   const ask = vaultAsk({ request, outcome, name, now, onOpen, onNotNow });
 *
 * WHAT IT MAY SAY: what your Sylo wants to save, update or change, and that nothing happens until the person does it themselves. WHAT IT MAY
 * NOT: that your Sylo sees or keeps a password or a card's number, or whether the Vault already holds a login for the site (the card reads
 * the same either way: the plan, not the words, decides which form opens).
 */

import { t } from "@lingui/core/macro";
import type { AutonomyLevel } from "@sylo/protocol/client/frames";
import type { VaultRequestFrame } from "@sylo/protocol/client/vault-requests";
import { LEVEL } from "../../onboarding/autonomy/copy";
import { fieldsInWords, isTravel } from "../../vault/personal";
import { unableNext } from "../../vault/unable";
import type { Ask, AskRow } from "../approval/ask";
import { askLabel } from "../approval/ask";
import type { ReceiptSpec } from "../cards/CardShell";
import { plain, whenWords } from "../confirm/words";

/** What a request can become: on its way (this device's answer sent), or how it ended. */
export type VaultOutcome = "changing" | "declining" | "done" | "declined" | "expired" | "closed" | "late" | "unable";

export interface VaultAskInput {
  readonly request: VaultRequestFrame;
  /** This device's answer, once sent: `unable` when it can't confirm it with a passkey, and the request waits for another device. */
  readonly answered?: "done" | "declined" | "unable";
  /** The level now, for a request to change it. */
  readonly current?: AutonomyLevel;
  /** Why the last try didn't go through. */
  readonly problem?: string;
  /** Its time has passed on this device's clock: the yes is off, Not now still answers. */
  readonly past: boolean;
  readonly name: string;
  readonly now: number;
  /** The platform, for the next step a device that can't confirm is given (its own screen lock, or another device). */
  readonly os?: "ios" | "android" | "web" | "desktop";
  readonly onYes: () => void;
  readonly onNotNow: () => void;
}

const capital = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

/** Which receipt the card shows, or null while it waits for an answer. */
export function vaultOutcome(request: VaultRequestFrame, answered: "done" | "declined" | "unable" | undefined): VaultOutcome | null {
  switch (request.state) {
    case "open":
      // unable: it still waits, for the person's other devices
      return answered === undefined || answered === "unable" ? null : answered === "done" ? "changing" : "declining";
    case "done":
      return "done";
    case "declined":
      return "declined";
    // answered here, and ended without that answer: it came too late
    case "expired":
    case "closed":
      if (answered === "unable") return "unable";
      return answered === "done" ? "late" : request.state;
  }
}

/** The card's title and the form button's spoken label for what is asked: "Sylo wants to save your netflix.com login". A request for details reads "needs your details". */
function askWords(request: VaultRequestFrame, Name: string, name: string): { title: string; act: string } {
  const { ask } = request;
  switch (ask.what) {
    case "details":
      return {
        title: isTravel(ask.fields) ? t`${Name} needs your travel details` : t`${Name} needs your details`,
        act: t`Open the form to fill in your details`,
      };
    case "login": {
      if (ask.site === undefined) return { title: t`${Name} wants to save a login`, act: t`Open the form to save a login` };
      const site = plain(ask.site);
      if (ask.op === "make") return { title: t`${Name} is making an account at ${site}`, act: t`Confirm it’s you to save your ${site} login` };
      return ask.op === "edit"
        ? { title: t`${Name} wants to update your ${site} login`, act: t`Open the form to update your ${site} login` }
        : { title: t`${Name} wants to save your ${site} login`, act: t`Open the form to save your ${site} login` };
    }
    case "card": {
      if (ask.op === "edit" && ask.name !== undefined) {
        const card = plain(ask.name);
        return { title: t`${Name} wants to update your ${card}`, act: t`Open the form to update your ${card}` };
      }
      return { title: t`${Name} wants to add a card`, act: t`Open the form to add a card` };
    }
    case "autonomy": {
      const level = LEVEL[ask.level].title;
      return { title: t`${Name} wants to change how much it does on its own`, act: t`Change how much ${name} does on its own to ${level}` };
    }
  }
}

/** What each outcome reads as, once the card has one. */
function receipts(request: VaultRequestFrame, name: string, os: VaultAskInput["os"]): Record<VaultOutcome, ReceiptSpec> {
  const Name = capital(name);
  const { ask } = request;
  const did =
    ask.what === "login"
      ? ask.site === undefined
        ? t`Saved your login.`
        : ask.op === "edit"
          ? t`Updated your ${plain(ask.site)} login.`
          : t`Saved your ${plain(ask.site)} login.`
      : ask.what === "card"
        ? ask.op === "edit" && ask.name !== undefined
          ? t`Updated your ${plain(ask.name)}.`
          : t`Saved your card.`
        : ask.what === "details"
          ? t`Saved your details.`
          : t`Changed to ${LEVEL[ask.level].title}.`;
  return {
    changing: { mark: "working", text: t`Telling ${name} yes…` },
    declining: { mark: "working", text: t`Telling ${name} not now…` },
    done: { mark: "done", text: did },
    declined: { mark: "neutral", text: t`Not now. Nothing was changed.` },
    expired: { mark: "neutral", text: t`Out of time. Nothing was changed.` },
    closed: { mark: "neutral", text: t`${Name} stopped asking. Nothing was changed.` },
    late: { mark: "neutral", text: t`Your answer came too late. Nothing was changed.` },
    // a lock, not a dash: the person can do something about it, and it must read at a glance (a neutral capsule on the thread fades into it)
    unable: {
      mark: "lock",
      text:
        ask.what === "login" && ask.op === "make"
          ? t`Approve on your phone.`
          : t`This device can’t confirm it’s you, so nothing was changed. ${unableNext(os)}`,
    },
  };
}

export function vaultAsk(input: VaultAskInput): Ask {
  const { request, name } = input;
  const { ask } = request;
  const Name = capital(name);
  const { title, act } = askWords(request, Name, name);
  const makes = ask.what === "login" && ask.op === "make";
  const rows: AskRow[] = [];
  if (ask.what === "login" && ask.username !== undefined) rows.push({ label: t`Username`, value: plain(ask.username) });
  if (ask.what === "card" && ask.op === "add" && ask.name !== undefined) rows.push({ label: t`Nickname`, value: plain(ask.name) });
  if (ask.what === "details") rows.push({ label: t`Needs`, value: fieldsInWords(ask.fields) });
  if (ask.what === "autonomy" && request.state === "open") {
    if (input.current !== undefined && input.current !== ask.level) rows.push({ label: t`Now`, value: LEVEL[input.current].title });
    rows.push({ label: t`Change to`, value: LEVEL[ask.level].title });
  }
  const reason =
    ask.what === "autonomy"
      ? LEVEL[ask.level].meaning
      : ask.what === "login"
        ? ask.op === "make"
          ? t`Confirm it’s you to save its login in your Vault.`
          : t`You type the password yourself. It goes to your Vault.`
        : ask.what === "details"
          ? t`You fill these in yourself. They are saved in your Personal Info.`
          : t`You type the card yourself. It goes to your Vault.`;
  const when = whenWords(request.expires, input.now);
  const until = request.state === "open" ? t`${Name} waits until ${when}. If you don’t answer, nothing changes.` : undefined;
  const unable = input.answered === "unable" && request.state === "open";
  const problem =
    input.problem ??
    (unable
      ? makes
        ? t`Approve on your phone.`
        : t`This device can’t confirm it’s you. ${unableNext(input.os)}`
      : input.past && request.state === "open"
        ? t`Its time has passed.`
        : undefined);
  const yes = makes ? t`Confirm` : ask.what === "autonomy" ? t`Change it` : ask.what === "details" ? t`Fill in` : t`Open`;
  return {
    id: request.requestId,
    title,
    glyph: ask.what === "card" ? "pay" : ask.what === "login" ? "login" : ask.what === "autonomy" ? "level" : "other",
    rows,
    reason,
    until,
    ...(problem === undefined ? {} : { problem }),
    answers: {
      commit: yes,
      hold: false,
      act,
      commitHint: ask.what === "autonomy" || makes ? t`Asks that it is you first.` : t`Opens the form. Nothing is saved until you save it.`,
      keeps: t`Nothing is changed.`,
      yesOff: input.past || unable,
      onApprove: input.onYes,
      onDecline: input.onNotNow,
    },
    outcome: vaultOutcome(request, input.answered),
    receipts: receipts(request, name, input.os),
    label: askLabel({ title, reason, rows, until, problem }),
  };
}
