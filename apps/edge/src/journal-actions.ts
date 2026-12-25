// The journal's words for an approved action, a routine and a connection (client protocol, rules 314 to 316), made from the action object the
// person approved and from fixed words, never from a model's prose. An entry holds at most what a card showed: who a message went to and its
// subject, never its body; what was paid and to whom; what was removed or shared and with whom.
import type { ActionKind, ActionValue, ApprovedAction } from "@sylo/cli/approval";
import type { Draft, DraftParams, DraftRef } from "./journal.ts";
import { type ActionPhrases, noticeWords } from "./notice-words.ts";

/** How the card ended, as the desk's `#settle` knows it: declined, expired, or approved with the outcome of carrying the action out. */
export type CardEnd =
  | { readonly state: "declined" }
  | { readonly state: "expired" }
  | { readonly state: "approved"; readonly outcome: "done" | "failed" | "interrupted" };

const CONNECTOR_KINDS = {
  send: "connector.sent",
  event: "connector.event",
  purchase: "connector.purchase",
  delete: "connector.deleted",
  share: "connector.shared",
} as const satisfies Record<Exclude<ActionKind, "call" | "app" | "code">, Draft["kind"]>;

// How carrying out an approved action ended, in the entry's words. An interrupted one is not said to have failed: a restart or a timeout came
// between the approval's use and its outcome, and the action may or may not have taken effect (rule 95).
const OUTCOME_WORDS = { done: "Done", failed: "It didn't go through", interrupted: "I couldn't tell if it went through" } as const;

const CARD_KINDS = { declined: "approval.declined", expired: "approval.expired", approved: "approval.given" } as const;

/** A card as the journal is told of it; `command` is the one that proposed it. */
export interface SettledCard {
  readonly cardId: string;
  readonly thread: string | undefined;
  readonly command?: string;
}

/** Whether a card's command sends to one of the person's contacts, not to an address. */
export const toContact = (command: string | undefined): boolean => command === "people tell" || command === "people ask";

/** The entry for a card that left `open` (rule 315): written once, from the settled action object, after the card's state changed. */
export function approvalDraft(card: SettledCard, end: CardEnd, action: ApprovedAction): Draft {
  // A message to a contact is only kept by the yes: what is written when it goes is the outbox's own entry, so this one doesn't say it is done.
  const kept = end.state === "approved" && end.outcome === "done" && toContact(card.command);
  return {
    kind: CARD_KINDS[end.state],
    thread: card.thread,
    ref: { card: card.cardId },
    p: { act: actionWords(action, undefined, card.command), ...(end.state === "approved" && !kept ? { outcome: OUTCOME_WORDS[end.outcome] } : {}) },
  };
}

/** The entry for an action that was carried out (rule 316): written only once the outcome is known to be `done`, so a send that failed never reads as sent. */
export function connectorDraft(card: SettledCard, action: ApprovedAction, zone: string | undefined): Draft | undefined {
  // The outbox writes a message to a contact as it goes (the people spec), which may be long after the yes, or never.
  if (toContact(card.command)) {
    return undefined;
  }
  return connectorEntry({ card: card.cardId }, card.thread, action, zone);
}

/**
 * The entry for an action that went out with no card at Transcendence (rule 316): the connector's entry alone, as an approved action's, and none of
 * an approval, since no one gave one. A task's entry refers to the task; a turn has nothing to open.
 */
export function transcendedDraft(
  work: { readonly origin: "turn" | "run"; readonly id: string; readonly thread: string | undefined },
  action: ApprovedAction,
  zone: string | undefined,
): Draft | undefined {
  const ref = work.origin === "run" ? { run: work.id } : undefined;
  // An app's tool has no entry kind of its own: an approved one is recorded by its card's entry (`approval.given`), and at Transcendence, with no
  // card, by the entry of what was shared. It names the thing and where it went in `what` alone: it was not given to any person, so no `who`.
  if (action.kind === "app") {
    return {
      kind: "connector.shared",
      thread: work.thread,
      ...(ref === undefined ? {} : { ref }),
      p: { what: appPostWords(action.members.tool, action.members.app) },
    };
  }
  return connectorEntry(ref, work.thread, action, zone);
}

/** `a comment on GitHub`, `an issue on GitHub`: what an app's tool posted and where, from the tool's own name, never a model's words. */
function appPostWords(tool: ActionValue | undefined, app: ActionValue | undefined): string {
  const name = typeof tool === "string" ? (tool.split(".").at(-1) ?? tool).toLowerCase() : "";
  const where = typeof app === "string" && app !== "" ? (APP_NAMES[app.toLowerCase()] ?? `${app.slice(0, 1).toUpperCase()}${app.slice(1)}`) : "an app";
  return `${postThing(name)} on ${where}`;
}

function postThing(name: string): string {
  if (name.includes("comment")) {
    return "a comment";
  }
  return name.includes("issue") ? "an issue" : "an update";
}

const APP_NAMES = Object.freeze({ github: "GitHub" }) as Readonly<Record<string, string>>;

function connectorEntry(ref: DraftRef | undefined, thread: string | undefined, action: ApprovedAction, zone: string | undefined): Draft | undefined {
  // A call reaches no connector: how it went is the call's own record, not a connector's entry. An app action has no entry kind of its own
  // yet, so its card's entry (`approval.given`) is its record.
  if (action.kind === "call" || action.kind === "app" || action.kind === "code") {
    return undefined;
  }
  return { kind: CONNECTOR_KINDS[action.kind], thread, ...(ref === undefined ? {} : { ref }), p: connectorParams(action, zone) };
}

/** `sending an email to a@b.c and 2 more`, `paying Shop $4.50`: the action as a gerund (design 3.2); in the person's language when `language` names one. */
export function actionWords(action: ApprovedAction, language?: string, command?: string): string {
  const { members } = action;
  const words = noticeWords(language).action;
  switch (action.kind) {
    case "send":
      return (toContact(command) ? words.tell : words.send)(recipients(members.to, words));
    case "event":
      return members.target === undefined ? words.addEvent(text(members.title) ?? words.event) : words.changeEvent(text(members.title) ?? words.event);
    case "purchase":
      return words.pay(text(members.merchant) ?? words.shop, amount(members.amount, text(members.currency)));
    case "delete":
      return words.delete(things(members.items, text(members.what), words));
    case "share":
      return words.share(things(members.items, text(members.what), words));
    case "call":
      return words.call(text(members.name) ?? words.business);
    case "app":
      return words.use(text(members.tool) ?? words.tool);
    case "code":
      return words.code;
  }
}

function connectorParams(action: ApprovedAction, zone: string | undefined): DraftParams {
  const { members } = action;
  switch (action.kind) {
    case "send":
      return { to: recipients(members.to), what: text(members.subject) };
    case "event":
      return { what: text(members.title), when: when(members.start, zone) };
    case "purchase":
      return { merchant: text(members.merchant), amount: amount(members.amount, text(members.currency)), what: text(members.items) };
    case "delete":
      return { what: things(members.items, text(members.what)) };
    case "share":
      return { what: things(members.items, text(members.what)), who: texts(members.with).join(", ") };
    case "call":
      return { what: text(members.topic), who: text(members.name) };
    case "app":
      return { what: text(members.tool) };
    case "code":
      // A coding program's step is the card's own record and nothing of what it said goes into an entry.
      return {};
  }
}

const RUN_WORDS = { done: "Done", failed: "Couldn't finish", stopped: "Stopped" } as const;

/** How a routine's run ended, as the row says it (design 3.2). */
export function runWords(outcome: "done" | "failed" | "stopped"): string {
  return RUN_WORDS[outcome];
}

/** Why a run ended without its findings, in your Sylo's own plain words (the run's notice, never an error or a limit); undefined for no notice. */
export function failedReason(notice: string | undefined): string | undefined {
  switch (notice) {
    case "lost_thread":
    case "unanswered":
    case "partway":
    case "stuck":
    case "stalled":
    case "no_answer":
      return "I got stuck";
    case "out_of_room":
      return "it needed more digging than I could do in one go";
    case "day_limit":
      return "I had done all I could for the day";
    case "sparks_out":
      return "this week's Sparks were used up";
    case "model_down":
    case "model_overloaded":
    case "model_rate_limited":
      return "I could not reach the model";
    case "model_refused":
    case "model_no_money":
    case "model_bad_model":
    case "model_signed_out":
    case "model_not_eligible":
    case "model_plan_limit":
      return "I could not reach your model";
    default:
      return undefined;
  }
}

/** The connection a person made or ended (rule 316): the provider's name and what it may do at the level granted, never the account. */
export function connectionDraft(kind: "connector.connected" | "connector.disconnected", provider: string, level: string | undefined): Draft {
  return { kind, p: { provider, ...(kind === "connector.connected" && level !== undefined ? { what: levelWords(level) } : {}) } };
}

function levelWords(level: string): string | undefined {
  switch (level) {
    case "read":
      return "read what's in it";
    case "draft":
      return "read it and write drafts";
    case "act":
      return "read it and act in it, with your yes";
    default:
      return undefined;
  }
}

/**
 * Why a routine's occurrence didn't run, in your Sylo's own plain words (design 3.2); undefined for a code the person needn't be told of: a
 * routine they paused or stopped, one forgotten, a setup this deployment lacks, or an occurrence let go for coming too soon after the last (`too_soon`,
 * a line in the log only: the routine runs at its next time as it should, and an entry each half hour flooded the person's Activity).
 */
export function skipReason(code: string, detail?: string): string | undefined {
  switch (code) {
    case "inactive":
      return "none of your devices was used for three days";
    case "too_late":
      return "it was too late to start";
    case "declined":
      return "you said no";
    case "unconfirmed":
      return "no answer came";
    case "unavailable":
      return "I couldn't reach what it needed in time";
    case "day_limit":
      return "your routines had used their share for today";
    case "sparks_out":
      return "this week's Sparks were used up";
    case "own_model_down":
      return "your own model wasn't answering";
    case "intent_refused":
      // A routine forgotten while it was due is gone, and says nothing.
      if (detail === "cancelled") {
        return undefined;
      }
      return detail === "expired" ? "its permission ran out" : "its permission was refused";
    case "budget_exhausted":
      return "its permission was used up";
    case "occurrence_spent":
      return "it was cut off too often to finish today, so it will try again at its next time";
    case "release_refused":
    case "failed":
      return "something went wrong while it ran, so it will try again at its next time";
    case "no_deposit":
    case "deposit_refused":
    case "nothing_released":
    case "rotated_epoch":
    case "chain_refused":
      return "it needs a device of yours to set it up again";
    default:
      return undefined;
  }
}

function text(value: ActionValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function texts(value: ActionValue | undefined): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function recipients(to: ActionValue | undefined, words: ActionPhrases = noticeWords(undefined).action): string {
  const [first = words.someone, ...rest] = texts(to);
  return rest.length === 0 ? first : words.more(first, rest.length);
}

function things(items: ActionValue | undefined, what: string | undefined, words: ActionPhrases = noticeWords(undefined).action): string {
  return words.things(texts(items).length, what ?? words.item);
}

/** An amount in the currency's minor units, written in that currency; two decimals where the platform doesn't know it. */
function amount(value: ActionValue | undefined, currency: string | undefined): string {
  const minor = typeof value === "number" ? value : 0;
  try {
    const format = new Intl.NumberFormat("en-US", { style: "currency", currency: currency ?? "USD" });
    const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
    return format.format(minor / 10 ** digits);
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency ?? ""}`.trim();
  }
}

/** When an event starts, in the person's zone (UTC until one is known): `Oct 16, 3:00 PM`. */
function when(start: ActionValue | undefined, zone: string | undefined): string | undefined {
  if (typeof start !== "number" || !Number.isFinite(start)) {
    return undefined;
  }
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone ?? "UTC", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(
      new Date(start),
    );
  } catch {
    return undefined;
  }
}
