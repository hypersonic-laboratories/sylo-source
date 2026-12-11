/**
 * What a guided-start card says and offers, from the marker and the device alone (client protocol, rules 291 to 295). The words are the app's,
 * never a block's: the block names the card and nothing else (`Connect("email")`, `Import()`), so nothing in this file takes a block, and no
 * text, link or package name a model wrote can reach a label or a tap here.
 *
 *   connectView({ marker, answer, mailbox })   // { phase: "taps" | "outcome", ... }
 *   importView({ marker, answer, assistant })
 *
 * A card draws its step from the marker, never from its own taps' history (rule 294): `asked` shows its taps, `connected`, `checked`,
 * `imported` and `skipped` the outcome and no taps, and with no marker, or a step not reached, the primary tap alone with no Not now.
 */

import { plural, t } from "@lingui/core/macro";
import type { OnboardingFrame } from "@sylo/protocol/client/frames";
import type { ImportFrom } from "../../mepedia/assistants";
import { lookOf } from "../../onboarding/connect/look";
import { type ConnectorAccount, type ConnectorProvider, type ConnectorsState, LEVELS } from "../../onboarding/connect/source";
import { eitherOf, mailboxes } from "../../onboarding/connect/view";
import type { AnswerState } from "./answers";
import type { FactsStage } from "./facts-stage";
import type { PlaceStage } from "./live";
import type { PlaceLookup } from "./place";

/** Not now: not offered, ready, sent and waiting for its result, or sent and settled (the whole card is then spent). */
export type NotNow = "none" | "ready" | "answering" | "spent";

/** The state of a card's taps: live, or spent while its Not now is answering or settled. */
function notNowOf(asked: boolean, answer: AnswerState | undefined): NotNow {
  if (!asked) return "none";
  return answer ?? "ready";
}

/** The one line a card shows when its Not now did not go through: refused, not answered in time, or not sent. */
export const notNowFailed = () => t`That didn't go through. Try again?`;

function retryOf(asked: boolean, input: { answer: AnswerState | undefined; failed?: boolean }): string | undefined {
  return asked && input.answer === undefined && input.failed ? notNowFailed() : undefined;
}

export type ConnectView =
  | {
      phase: "taps";
      /** The words above the taps. */
      line: string;
      /** The primary tap: on every device, a browser's companion included, where the connect sheet offers Read (rules 293, 1039). */
      connect: { label: string };
      notNow: NotNow;
      /** Whether the taps answer (not while Not now is answering or spent). */
      live: boolean;
      /** Said above Not now when the last one did not go through. */
      retry: string | undefined;
    }
  | {
      phase: "outcome";
      line: string;
      detail?: string;
      /** Whether the address of the account is read here, on this device (never from the block), and shown under the line. */
      address: boolean;
    };

export const connectLabel = () => t`Connect email`;

/** What the card that connects an app other than email shows (rule 291, from 1.191). */
export type ConnectAppView =
  | {
      phase: "taps";
      /** The words above the tap: the app's name. */
      line: string;
      /** What the app covers, under the line; empty for an app this build does not know. */
      covers: string;
      /** The tap that opens the connect sheet for the app (rule 293). */
      connect: { label: string };
      /** The lapsed account the tap connects again, when the app was connected and no longer is. */
      again: string | undefined;
    }
  | { phase: "outcome"; line: string; detail: string };

/**
 * The card for `Connect("<app id>")`, from what this device holds of that app alone, never from the block or the marker (rule 291): the account
 * connected, or a lapsed one to connect again, else the plain tap.
 */
export function connectAppView(input: {
  /** The app's name as this build knows it, or none for an id it does not know: the card then says only that an app is to be connected. */
  name: string | undefined;
  covers: string;
  /** The connected account of the app, as the person knows it (its address). */
  connected: string | undefined;
  /** The id of an account of the app that lapsed. */
  lapsed: string | undefined;
}): ConnectAppView {
  const name = input.name;
  if (name !== undefined && input.connected !== undefined) return { phase: "outcome", line: t`${name} connected`, detail: input.connected };
  if (name === undefined) return { phase: "taps", line: t`Connect an app`, covers: "", connect: { label: t`See your apps` }, again: undefined };
  const again = input.lapsed !== undefined;
  return {
    phase: "taps",
    line: again ? t`${name} needs connecting again` : t`Connect ${name}`,
    covers: input.covers,
    connect: { label: again ? t`Connect ${name} again` : t`Connect ${name}` },
    again: input.lapsed,
  };
}
/** What the card that turns a connected app's level on shows (`Connect("allow-<app>-<level>")`, rule 291). */
export type AllowAppView =
  | {
      phase: "taps";
      /** What the level lets your Sylo do in the app. */
      line: string;
      /** Where it is turned on, under the line. */
      covers: string;
      /** The tap that opens the app's Permissions, or none on a companion, which can't change a level (rule 797). */
      open: { label: string } | null;
    }
  | { phase: "outcome"; line: string; detail: string };

/**
 * The card for `Connect("allow-<app>-<level>")` from the app's live accounts on this device, never the block: the outcome once one allows the level,
 * else what the level lets your Sylo do and a tap to the app's Permissions (rule 799).
 */
export function allowAppView(input: {
  name: string;
  level: "draft" | "act";
  /** Whether the app is a mailbox, where acting is sending. */
  mail: boolean;
  /** The app's accounts this device holds that have not lapsed: one allows the level when its classes (or, with none read, its level and those below) hold it. */
  accounts: readonly Pick<ConnectorAccount, "label" | "level" | "allow" | "held">[];
  companion: boolean;
}): AllowAppView {
  const { name } = input;
  const allowing = input.accounts.find((account) => (account.allow ?? LEVELS.slice(0, LEVELS.indexOf(account.level) + 1)).includes(input.level));
  if (allowing !== undefined) {
    const line =
      input.level === "draft" ? t`Your Sylo can write drafts in ${name}` : input.mail ? t`Your Sylo can send from ${name}` : t`Your Sylo can act in ${name}`;
    // a browser is told no address
    return { phase: "outcome", line, detail: allowing.held === true ? t`Connected` : allowing.label };
  }
  const line =
    input.level === "draft" ? t`Let your Sylo write drafts in ${name}` : input.mail ? t`Let your Sylo send from ${name}` : t`Let your Sylo act in ${name}`;
  if (input.companion) {
    return { phase: "taps", line, covers: t`Turn it on from Sylo on your phone or computer: Settings → Connectors → ${name} → Permissions.`, open: null };
  }
  return { phase: "taps", line, covers: t`You turn it on in ${name}'s Permissions, and confirm it on this device.`, open: { label: t`Open Permissions` } };
}

export const notNowLabel = () => t`Not now`;

/**
 * What this device holds of the person's mail, as the connect core read it: `none` once it has read their accounts and found no connected mailbox,
 * `held` when it found one, and `unknown` until it has read them (rule 294, from version 1.105).
 */
export type Mailbox = "held" | "none" | "unknown";

/** Whether the accounts this device read hold a connected mailbox: any account of a provider that is one (Gmail, Outlook) that has not lapsed. */
export function mailboxOf(state: Pick<ConnectorsState, "status" | "providers" | "accounts">): Mailbox {
  if (state.status !== "ready") return "unknown";
  const mail = new Set(state.providers.filter((provider) => provider.mail).map((provider) => provider.id));
  return state.accounts.some((account) => mail.has(account.provider) && !account.lapsed) ? "held" : "none";
}

/** The most marks a card's head draws side by side (the names under its title say every one). */
const MARKS_SHOWN = 3;

/**
 * The head of the card for `Connect("email")`: the mailboxes its tap can connect, by their own marks, never one of them standing for email.
 * One mailbox offered: its mark and what it covers, as the card for any other app (`connectAppView`). More: each one's mark, in the order they
 * are offered, and their names ("Gmail or Outlook"); the tap then asks which (features/onboarding/connect/ConnectSheet). `fallback` is the mark
 * for a list with no mailbox in it, which is no list a person's Sylo sends.
 */
export function emailHead(providers: readonly ConnectorProvider[], fallback: string): { marks: string[]; covers: string } {
  const mail = mailboxes(providers);
  if (mail.length === 0) return { marks: [fallback], covers: lookOf(fallback).covers };
  if (mail.length === 1) return { marks: [mail[0].id], covers: lookOf(mail[0].id, mail[0].name).covers };
  return { marks: mail.slice(0, MARKS_SHOWN).map((provider) => provider.id), covers: eitherOf(mail.map((provider) => provider.name)) };
}

export function connectView(input: { marker: OnboardingFrame | undefined; answer: AnswerState | undefined; failed?: boolean; mailbox?: Mailbox }): ConnectView {
  const step = input.marker?.email;
  // A step that is over still offers the tap when no mailbox is held: the card is how your Sylo offers to connect email again (rule 289), and a
  // person who skipped the step or disconnected the account has no other tap on it. Without Not now, which has nothing to skip.
  const spent = step === "connected" || step === "checked" || step === "skipped";
  const offered = spent && input.mailbox === "none";
  if (spent && !offered) {
    return step === "skipped" ? { phase: "outcome", line: t`Email skipped`, address: false } : { phase: "outcome", line: t`Email connected`, address: true };
  }
  const asked = step === "asked";
  return {
    phase: "taps",
    line: t`Connect your email`,
    connect: { label: connectLabel() },
    notNow: offered ? "none" : notNowOf(asked, input.answer),
    // a tap made on this card while the step was asked has been answered; offered again, it is live
    live: offered || input.answer === undefined,
    retry: offered ? undefined : retryOf(asked, input),
  };
}

export type ImportView =
  | {
      phase: "taps";
      line: string;
      hint: string;
      notNow: NotNow;
      live: boolean;
      retry: string | undefined;
    }
  /** A paste was sent and its import is going: no check and no Mepedia yet, and no Tasks link of its own (your Sylo's message under it has one). */
  | { phase: "progress"; line: string; detail: string }
  | { phase: "outcome"; line: string; detail?: string; seeInMepedia: boolean; failed?: boolean };

export const copyPromptLabel = () => t`Copy prompt`;
export const copiedLabel = () => t`Copied`;
/** The card's second step, for the assistant its row shows chosen. */
export const openAssistantLabel = (name: ImportFrom) => t`Open ${name}`;
/** The name of the card's row of assistants, for a screen reader. */
export const assistantRowLabel = () => t`Which app`;
export const importHintWords = () => t`Then paste its reply here.`;
/** What the card says once Muse is the one picked: its prompt is its own, and asks for files rather than for a list. */
export const museHint = () => t`This prompt is Muse's own: it asks for its memory files, newest days first, each with its date. Then paste its reply here.`;

/** The line under the card's two taps for the assistant picked. */
export function importHint(from: ImportFrom | undefined): string {
  return from === "Muse" ? museHint() : importHintWords();
}

/**
 * The card for the stage the paste is at (./facts-stage): the taps before a paste, "Bringing in your facts" while its import goes, and done only once
 * the import ended. The marker gives Not now alone; it never makes the card done (it says `imported` as soon as your Sylo takes the paste). The facts
 * are counted only when this device can say so; otherwise the card says "your facts".
 */
export function importView(input: {
  marker: OnboardingFrame | undefined;
  stage: FactsStage;
  answer: AnswerState | undefined;
  brought?: number;
  failed?: boolean;
}): ImportView {
  if (input.stage === "done") {
    const n = input.brought;
    const line = n !== undefined && n > 0 ? plural(n, { one: "Brought in # fact", other: "Brought in # facts" }) : t`Brought in your facts`;
    return { phase: "outcome", line, seeInMepedia: true };
  }
  if (input.stage === "importing") return { phase: "progress", line: t`Bringing in your facts`, detail: t`This can take a few minutes.` };
  if (input.stage === "failed")
    return {
      phase: "outcome",
      line: t`Couldn’t bring in your facts`,
      detail: t`Paste the reply here again to try once more.`,
      seeInMepedia: false,
      failed: true,
    };
  if (input.stage === "skipped") return { phase: "outcome", line: t`Import skipped`, seeInMepedia: false };
  const step = input.marker?.import;
  return {
    phase: "taps",
    line: t`Bring in your facts`,
    hint: importHintWords(),
    notNow: notNowOf(step === "asked", input.answer),
    live: input.answer === undefined,
    retry: retryOf(step === "asked", input),
  };
}

export type PlaceView =
  | {
      phase: "taps";
      line: string;
      /** Enable location, or none where the phone's position is not read: the web and the desktop type the place in. */
      enable: { label: string } | null;
      /** None on a browser's companion: the server refuses it `place_set` (rule 994), so the place is told from the phone's app. */
      typeIt: { label: string } | null;
      notNow: NotNow;
      live: boolean;
      retry: string | undefined;
    }
  | { phase: "outcome"; line: string };

/** What the place card draws, from the marker and the device: `locatable` is a phone, where Enable location is offered. */
export function placeView(input: {
  marker: OnboardingFrame | undefined;
  answer: AnswerState | undefined;
  locatable: boolean;
  companion?: boolean;
  failed?: boolean;
}): PlaceView {
  const step = input.marker?.place;
  if (step === "set") return { phase: "outcome", line: t`Place saved` };
  if (step === "skipped") return { phase: "outcome", line: t`Place skipped` };
  return {
    phase: "taps",
    line: input.companion ? t`You can tell your Sylo where you're based from the Sylo app on your phone.` : t`Where are you based?`,
    enable: input.locatable && input.companion !== true ? { label: t`Enable location` } : null,
    typeIt: input.companion ? null : { label: t`Type it in` },
    notNow: notNowOf(step === "asked", input.answer),
    live: input.answer === undefined,
    retry: retryOf(step === "asked", input),
  };
}

/** Said on the place card only while the phone is looking for its position, so the wait of up to 15 s is not a card that seems to do nothing. */
export const placeLookingLine = (stage: PlaceStage["stage"]): string | undefined => (stage === "looking" ? t`Finding where you are…` : undefined);

export const placeTypedNote = () => t`No problem, type it in.`;
/** Said over the typed field when a place did not reach your Sylo: it is the person's to check and send again. */
export const placeNotSavedNote = () => t`Couldn't save that. Check it and tap Save.`;

/** What a lookup leads to: the place sent as the person's own words, or the typed field opened (with a note when the lookup did not give one). */
export function afterLookup(lookup: PlaceLookup): { readonly send: string } | { readonly type: { readonly note: string } } {
  return "text" in lookup ? { send: lookup.text } : { type: { note: placeTypedNote() } };
}
