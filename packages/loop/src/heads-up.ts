/**
 * The lab Heads-up's decisions, all of them code's: whether a run happens at all, which things are items, their order and number, how many reach the chat
 * and which of those push, what a "Not now" remembers, and the card (`HeadsUp`) written from them. The model only says what a thing is (its kind, its
 * deadline, its one act); nothing here reads its words as an order. Pure: the host keeps `HeadsUpState` sealed in its own storage.
 */
import type { BriefKind, BriefSource, UiHeadsUpItem } from "@sylo/protocol/client/ui";
import { headsUpBlock } from "@sylo/protocol/client/ui";
import { HEADS_UP_ACTS, type HeadsUpAct, type HeadsUpWords, headsUpWords, voiceOf } from "./proactive-words.ts";

/** What one card carries: the wire's own bound (`UI_LIMITS.headsUpItems`), so the rest wait for the next card. */
export const HEADS_UP_ITEMS_MOST = 3;
/** An item is time-bound when its deadline is this near. */
export const HEADS_UP_WINDOW_MS = 48 * 60 * 60_000;
/** The lead item pushes when it is due this soon, or needs an answer today. */
export const HEADS_UP_PUSH_WITHIN_MS = 3 * 60 * 60_000;
// Sizes of the sealed record, not of the work: what is longer than these has long since passed its 48 hours.
const PENDING_MOST = 12;
const MUTED_MOST = 200;
const HOUR_MS = 60 * 60_000;

/** What a heads-up item is, from what the model said and the source the run read; every field the model gave is checked here, never trusted. */
export interface Candidate {
  /** The id of the mail or event the item is about, as the run read it. */
  readonly id: string;
  readonly kind: BriefKind;
  readonly source: BriefSource;
  readonly title: string;
  readonly detail?: string;
  /** The deadline, milliseconds since the epoch; none when the item has no time but needs an answer. */
  readonly when?: number;
  /** Whether the item asks for an answer, a payment or a confirmation today. */
  readonly decision: boolean;
  readonly act: HeadsUpAct;
  readonly who?: string;
  readonly amount?: string;
  /** The time a remind act names, as the person reads it. */
  readonly at?: string;
  /** The sender's address, which "Not now" counts. */
  readonly sender?: string;
  /** The facts the item states now: what would make a muted item news again. */
  readonly facts: readonly string[];
}

/** What the host keeps between runs. */
export interface HeadsUpState {
  readonly v: 1;
  /** When each heads-up reached the chat, and when each pushed: the last day's are enough. */
  readonly sent: readonly number[];
  readonly pushed: readonly number[];
  /** Items that qualified but did not fit (the day's cap, or past three): they lead the next heads-up. */
  readonly pending: readonly Candidate[];
  /** What the person let go with "Not now", with the facts it stated then; it comes back only with a fact not among them. */
  readonly muted: readonly { readonly id: string; readonly facts: readonly string[] }[];
  /** When the last heads-up was decided (sent or not): "new" is measured from here. */
  readonly checked: number;
  /** The "Not now" words each heads-up's items would be answered with, by message seq, so a reply is read as the item it let go. */
  readonly offered: readonly {
    readonly seq: number;
    readonly text: string;
    readonly id: string;
    readonly facts: readonly string[];
    readonly sender?: string;
  }[];
}

export const EMPTY_HEADS_UP: HeadsUpState = Object.freeze({ v: 1, sent: [], pushed: [], pending: [], muted: [], checked: 0, offered: [] });

/** What the host's probe found since the last check, counts alone: mail that came in, an event added or moved in the next 24 h, a to-do or reminder that falls due before the next run. */
export interface Delta {
  readonly mail: number;
  readonly events: number;
  readonly due: number;
  /** The to-dos and reminders behind `due`, as the person wrote them: code words them, and they are the only things of the person's own that are ever items. */
  readonly reminders?: readonly { readonly id: string; readonly text: string; readonly at: number }[];
}

/** A title fits the card's line with "Not now: " before it in any language. */
export const TITLE_CHARS = 60;
export const titleOf = (text: string): string => {
  const chars = Array.from(text.replaceAll(/\s+/gu, " ").trim());
  return chars.length <= TITLE_CHARS
    ? chars.join("")
    : `${chars
        .slice(0, TITLE_CHARS - 1)
        .join("")
        .trimEnd()}…`;
};

/** A to-do or reminder falling due before the next run, as an item in the person's own words. */
export const dueCandidate = (each: { readonly id: string; readonly text: string; readonly at: number }): Candidate => ({
  id: `own:${each.id}`,
  kind: "other",
  source: "tracking",
  title: titleOf(each.text),
  when: each.at,
  decision: false,
  act: "remind",
  facts: [`due:${each.at}`],
});

/** Whether anything is new: with none, the run ends silent and no model starts. A probe that could not answer (`undefined`) counts as new, so a broken probe never silences the Heads-up. */
export const hasDelta = (delta: Delta | undefined, pending: HeadsUpState["pending"] = []): boolean =>
  delta === undefined || delta.mail > 0 || delta.events > 0 || delta.due > 0 || pending.length > 0;

/** The order things take when their deadlines tie: what costs the person most first. */
const KIND_ORDER: readonly BriefKind[] = ["bill", "waiting", "calendar", "booking", "travel", "package", "other"];

/** Whether a thing is an item: time-bound within 48 h, or in need of a decision. */
export function qualifies(item: Candidate, now: number): boolean {
  return item.when === undefined ? item.decision : item.when <= now + HEADS_UP_WINDOW_MS && item.when >= now - HOUR_MS;
}

/** Soonest deadline first (one with none last), then by kind. */
export function rank(items: readonly Candidate[]): Candidate[] {
  return [...items].sort(
    (a, b) => (a.when ?? Number.POSITIVE_INFINITY) - (b.when ?? Number.POSITIVE_INFINITY) || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind),
  );
}

/** The few that are shown and the rest, which stay pending; an item already pending is not counted twice. */
export function select(items: readonly Candidate[]): { readonly shown: Candidate[]; readonly rest: Candidate[] } {
  const seen = new Set<string>();
  const unique = items.filter((item) => !seen.has(item.id) && seen.add(item.id));
  const ranked = rank(unique);
  return { shown: ranked.slice(0, HEADS_UP_ITEMS_MOST), rest: ranked.slice(HEADS_UP_ITEMS_MOST) };
}

/** Whether the heads-up led by `top` pushes: it is due within 3 h or asks for an answer today. */
export function pushes(top: Candidate | undefined, now: number): boolean {
  if (top === undefined) {
    return false;
  }
  return top.when === undefined ? top.decision : top.when <= now + HEADS_UP_PUSH_WITHIN_MS || top.decision;
}

/** Whether an item is let go: the person said "Not now" and nothing it states is new. */
export function held(state: HeadsUpState, item: Pick<Candidate, "id" | "facts">): boolean {
  const gone = state.muted.find((each) => each.id === item.id);
  return gone !== undefined && item.facts.every((fact) => gone.facts.includes(fact));
}

/** The state after a heads-up is decided at `now`: the shown ones are offered their "Not now", the rest wait, and the day's counts move. */
export function afterSend(
  state: HeadsUpState,
  now: number,
  seq: number,
  shown: readonly Candidate[],
  rest: readonly Candidate[],
  pushed: boolean,
  words: HeadsUpWords,
): HeadsUpState {
  const day = now - 36 * HOUR_MS;
  return {
    ...state,
    sent: [...state.sent.filter((at) => at > day), now],
    pushed: [...state.pushed.filter((at) => at > day), ...(pushed ? [now] : [])],
    pending: rest.slice(0, PENDING_MOST),
    checked: now,
    offered: [
      ...state.offered.slice(-40),
      ...shown.map((item) => ({
        seq,
        text: words.laterSent(item.title),
        id: item.id,
        facts: item.facts,
        ...(item.sender === undefined ? {} : { sender: item.sender }),
      })),
    ],
  };
}

/** The state after a run that found nothing to say (or nothing allowed): what qualified waits, and the check is noted. */
export const afterQuiet = (state: HeadsUpState, now: number, rest: readonly Candidate[]): HeadsUpState => ({
  ...state,
  pending: rest.slice(0, PENDING_MOST),
  checked: now,
});

/** The state after the person's replies are read: each reply that is exactly an offered "Not now" lets its item go. */
export function afterReplies(state: HeadsUpState, replies: readonly string[]): HeadsUpState {
  const said = new Set(replies);
  const letGo = state.offered.filter((each) => said.has(each.text));
  if (letGo.length === 0) {
    return state;
  }
  const ids = new Set(letGo.map((each) => each.id));
  return {
    ...state,
    muted: [...state.muted.filter((each) => !ids.has(each.id)), ...letGo.map(({ id, facts }) => ({ id, facts }))].slice(-MUTED_MOST),
    offered: state.offered.filter((each) => !said.has(each.text)),
    pending: state.pending.filter((each) => !ids.has(each.id)),
  };
}

// --- What the model says, checked ------------------------------------------------------------------------------------------------------

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const KINDS: ReadonlySet<string> = new Set(KIND_ORDER);
const short = (value: unknown, max: number): string | undefined =>
  typeof value === "string" &&
  value.trim() !== "" &&
  value.length <= max &&
  !Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
    ? value.trim()
    : undefined;

/** What an item of the model's input says of itself: its kind, its deadline (an ISO time), whether it needs an answer today, and its one act. A field that is not one of these is none. */
export interface Said {
  readonly kind: BriefKind;
  readonly when?: number;
  readonly decision: boolean;
  readonly act: HeadsUpAct;
  readonly detail?: string;
  readonly who?: string;
  readonly amount?: string;
  readonly at?: string;
}

/** The kinds that have a time another side could move: only for these may the card offer to ask for another time. */
const MOVABLE: ReadonlySet<BriefKind> = new Set<BriefKind>(["calendar", "booking", "travel"]);

/**
 * The act the card offers for what the model named: asking for another time only for a thing that has a time to move (a meeting, a booking, a trip),
 * paying only for a bill or a thing with an amount, and a reminder for any other, or for an act that is none of ours. So a notice from a service
 * ("your plan is used up") or a thing to do ("two assessments") is never answered with "Ask them for another time" or "Pay it".
 */
export function fittingAct(named: HeadsUpAct | undefined, kind: BriefKind, amount: unknown): HeadsUpAct {
  if (named === undefined) {
    return "remind";
  }
  if (named === "ask" && !MOVABLE.has(kind)) {
    return "remind";
  }
  if (named === "pay" && kind !== "bill" && short(amount, 20) === undefined) {
    return "remind";
  }
  return named;
}

export function saidOf(value: unknown): Said | undefined {
  if (!isObject(value)) {
    return undefined;
  }
  const kind = typeof value.kind === "string" && KINDS.has(value.kind) ? (value.kind as BriefKind) : "other";
  const act = fittingAct(
    HEADS_UP_ACTS.find((each) => each === value.act),
    kind,
    value.amount,
  );
  const when = typeof value.when === "string" ? Date.parse(value.when) : Number.NaN;
  const [who, amount, at, detail] = [short(value.who, 40), short(value.amount, 20), short(value.at, 20), short(value.detail, 100)];
  return {
    kind,
    ...(Number.isFinite(when) ? { when } : {}),
    decision: value.decision === true,
    act,
    ...(detail === undefined ? {} : { detail }),
    ...(who === undefined ? {} : { who }),
    ...(amount === undefined ? {} : { amount }),
    ...(at === undefined ? {} : { at }),
  };
}

// --- The card ----------------------------------------------------------------------------------------------------------------------------

/** A deadline as the person reads it: the time of day, and the weekday when it is not today. */
export function clockOf(at: number, now: number, zone: string, language: string | undefined): string {
  const tag = voiceOf(language);
  const day = (time: number): string => new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(time);
  const clock = new Intl.DateTimeFormat(tag, { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(at);
  return day(at) === day(now) ? clock : `${new Intl.DateTimeFormat(tag, { timeZone: zone, weekday: "short" }).format(at)} ${clock}`;
}

/** The longest label a button carries (`UI_LIMITS.headsUpAct`): a long name in an act is cut, never the whole card refused. */
const ACT_LABEL_MOST = 60;

/** The card's items, in code's words: the deadline, the suggested act and Not now. */
export function itemsOf(shown: readonly Candidate[], now: number, zone: string, language: string | undefined): UiHeadsUpItem[] {
  const words = headsUpWords(language);
  return shown.map((item) => {
    const act = words.act[item.act]({
      ...(item.who === undefined ? {} : { who: item.who }),
      ...(item.amount === undefined ? {} : { amount: item.amount }),
      ...(item.at === undefined ? {} : { at: item.at }),
    });
    return {
      kind: item.kind,
      title: item.title,
      ...(item.detail === undefined ? {} : { detail: item.detail }),
      source: item.source,
      ...(item.when === undefined ? {} : { time: words.by(clockOf(item.when, now, zone, language)) }),
      act: { label: act.length > ACT_LABEL_MOST ? `${act.slice(0, ACT_LABEL_MOST - 1)}…` : act, action: { kind: "reply", text: act } },
      later: { label: words.later, action: { kind: "reply", text: words.laterSent(item.title) } },
    };
  });
}

/** The message: the card in a fenced block, which a connection without the capability reads as one plain line a thing. */
export const headsUpText = (items: readonly UiHeadsUpItem[]): string => `\`\`\`sylo-ui\n${headsUpBlock(items)}\n\`\`\``;

/**
 * How the lab Heads-up's run is told to answer: items keyed to what it read, each with its kind, deadline and one act, and a lone period for nothing. Code decides
 * what shows, in what order, and what is said around it.
 */
export const HEADS_UP_ITEMS =
  // biome-ignore lint/security/noSecrets: the words a run is told, which only look random.
  'First read what is new in their mail and calendar since the last message: not their notes, to-dos or reminders. To tell them something, reply with only a fenced block named sylo-items: {"items": [{"key": "a-short-slug", "text": "what it is, at most 60 characters", "detail": "one fact under it, at most 100 characters: the amount, the date or time", "src": ["id"], "kind": "bill|waiting|calendar|booking|travel|package|other", "when": "ISO 8601 deadline or event time, when it has one", "decision": true, "act": "draft|pay|remind|keep|ask", "who": "the person or company, short", "amount": "the amount, when it is a payment", "at": "the time to remind them, when act is remind"}]}. "act" is the one thing they would most likely do about it: "draft" a reply to a person who wrote and waits for their answer; "pay" a bill; "ask" the other side to move a meeting, an appointment or a booking to another time, and nothing else; "keep" an event or booking as it stands; "remind" for anything else, such as a thing to do, a form to fill in, or a notice from a service or an account. An item is a thing with a deadline in the next 48 hours, or one that needs their answer, a payment or a confirmation today ("decision": true); nothing else is one: no newsletter, receipt or promotion. "src" is the id of the one mail or event it is about, as the read printed it, on every item. Code shows at most three, in its own order, with buttons from your "act"; only what is inside the block is ever shown, so the facts go in the text and the detail. Never say that mail or a calendar is missing. With nothing new that needs them, your whole reply is ".".';
