// What the routine card and Tasks' Routines show, as plain data: the one interface the designed card and list draw from. A signed-in
// build fills it from the routines core's hooks (`cardFace`, `dockEntries`, `liveRoutinesView`); the sample-data build fills the same shapes
// from its sample stores (./sample.ts). Nothing here reads a store or a screen, so it is tested without the app.
//
// The words about when a routine runs and what it may read are the ones this device wrote from the schedule and the scopes
// (core/routines/words.ts), shown whole. What is added here is only what became of an answer, a routine's state, and what the person can do.

import { t } from "@lingui/core/macro";
import type { Schedule } from "@sylo/protocol/client/frames";
import type { Href } from "expo-router";
import type { RoutineReceipt } from "@/core/chat/store";
import type { RoutineCardShown, RoutineShown, RoutinesState, RunNowView } from "@/core/routines/use-routines";
import type { KindGlyphId } from "@/design/glyphs/sylo-kinds";
import { i18n } from "@/i18n";
import { allowNote, allowReading, allowUnreadable, firstRoutineNote } from "../../core/routines/words";
import { washedTitle } from "../../fx/plain-title";
import type { DrawnCard, PressRest } from "../chat/cards/rest";
import { defaultTitle, defaultWords } from "./default-words";

/** What became of a routine card: signed, declined, expired, or withdrawn (`closed`). */
export type CardOutcome = RoutineReceipt["state"];

/** A line under the card's answers: an answer on its way (`quiet`), or why one didn't go through (`problem`). */
export type CardLine = { readonly tone: "quiet" | "problem"; readonly text: string };

/** A routine card as the designed card draws it. */
export interface RoutineCardFace {
  readonly cardId: string;
  /** The head: what your Sylo calls the routine when the card carries it (its word), else a plain sentence of the device's. */
  readonly title: string;
  /** Under the title, the device's own sentence about what your Sylo asks; absent when the title is already that sentence. */
  readonly lead?: string;
  /** The days and times, as this device wrote them. */
  readonly when: string;
  /** The zone those times are in, and whether it's this device's. */
  readonly zone: string;
  /** How the routine tells the person what it found. */
  readonly tells: string;
  /** What the yes is called: it signs the routine on this device. */
  readonly signLabel: string;
  /** Each part of the person's data it may read, in their words, every one of them. */
  readonly reads: readonly string[];
  /** What it may do without asking, a line for each, and what that means; absent on a card that carries none (client protocol, rule 794). */
  readonly allow?: { readonly lines: readonly string[]; readonly note: string };
  /** That it runs while their devices sleep, until they stop it, and for how long at most. */
  readonly lasts: string;
  /** Who holds a routine's keys, the first time the person signs one on this device. */
  readonly firstNote?: string;
  /** Until when your Sylo waits for an answer. */
  readonly waits: string;
  /** Whether this device can answer it: false where this build or device has no routines core. */
  readonly canAnswer: boolean;
  /** On a card that only asks to sign the routine again, one line of why: its permission ends on a date, or what kept it from running. */
  readonly reason?: string;
  /** Whether Sign is offered beside Not now: never on a card that changed while it waited, which takes the no alone. */
  readonly canSign: boolean;
  /**
   * Names the card these words were written from (the routines core's `reading`): Sign hands it back, so a press signs the card as it was
   * drawn, or nothing. Absent on a card that changed.
   */
  readonly reading?: string;
  /**
   * Your Sylo sent this card again changed while it waited: the card says only this, under its title. Nothing of the routine is on the
   * face (`when`, `zone`, `lasts` and `waits` are empty, `reads` has none), and nothing on it signs.
   */
  readonly changed?: string;
  /** The answer on its way from this device. */
  readonly busy: "sign" | "decline" | null;
  readonly line?: CardLine;
  readonly outcome: CardOutcome | null;
  /** What each outcome leaves in the card's place. */
  readonly receipts: Readonly<Record<CardOutcome, string>>;
  /** What "Not now" leaves as it was, for its hint. */
  readonly keeps: string;
  /** What a screen reader hears when the card arrives. */
  readonly arrival: string;
}

/** The card's face, from what the core's hook gives; `outcome` once the card has settled. */
export function cardFace(card: RoutineCardShown, name: string, canAnswer: boolean, outcome: CardOutcome | null = null): RoutineCardFace {
  if (card.isChanged) {
    return changedFace(card, canAnswer, outcome);
  }
  // A card that only asks to sign again changes nothing, and is worded as the keep-running ask it is (capability `routine_resign`).
  const resign = card.isChange ? card.resign : undefined;
  const sentence = resign
    ? t`${name} needs your OK to keep this running`
    : card.isChange
      ? t`${name} wants to change this on its schedule`
      : t`${name} wants to do this for you on a schedule`;
  // Your Sylo's own word for the routine is quoted as theirs, with the device's sentence under it saying who asks (client protocol, rule 873)
  const title =
    card.title === undefined
      ? resign
        ? sentence
        : card.isChange
          ? t`${name} wants to change a routine`
          : t`${name} wants to run a routine`
      : `“${card.title}”`;
  const line = cardLine(card, canAnswer);
  // A card whose allowances aren't read yet, or can't be, takes no signature here: this device signs only what it showed (rule 794).
  const allowRead = card.allow === undefined || Array.isArray(card.allow);
  const allow = card.allow === undefined ? undefined : allowFace(card.allow);
  return {
    cardId: card.cardId,
    title,
    ...(card.title === undefined ? {} : { lead: sentence }),
    ...(resign === undefined ? {} : { reason: resignReason(resign) }),
    when: card.words.when,
    zone: zoneWords(card.words.zoneName, card.words.isDeviceZone),
    tells: card.words.tells,
    signLabel: resign ? t`Keep it running` : card.isChange ? t`Save the change` : t`Set it up`,
    reads: card.words.reads,
    ...(allow === undefined ? {} : { allow }),
    lasts: card.words.lasts,
    ...(card.isFirst ? { firstNote: firstRoutineNote() } : {}),
    waits: waitsUntil(momentOf(card.expires)),
    canAnswer,
    canSign: canAnswer && allowRead,
    ...(card.reading === undefined ? {} : { reading: card.reading }),
    busy: cardBusy(card),
    ...(line === undefined ? {} : { line }),
    outcome,
    receipts: resign ? resignReceipts() : card.isChange ? changeReceipts() : newReceipts(),
    keeps: resign ? resignKeeps(resign) : card.isChange ? t`It keeps running as it does now.` : t`No routine is made.`,
    arrival: card.title === undefined ? arrivalOf(title, card.words.when) : arrivalWithLead(sentence, title, card.words.when),
  };
}

/** Why a card asks to sign again, in plain words: the date its permission ends, or what kept the routine from running (capability `routine_resign`). */
function resignReason(resign: NonNullable<RoutineCardShown["resign"]>): string {
  const date = resign.ends === undefined ? "" : i18n.date(resign.ends, { weekday: "short", day: "numeric", month: "short" });
  switch (resign.why) {
    case "ends":
      return t`Its permission ends ${date}.`;
    case "expired":
      return t`It couldn't run last time: its permission had ended.`;
    case "budget":
      return t`It couldn't run last time: its permission for that run was already used up.`;
  }
}

const resignKeeps = (resign: NonNullable<RoutineCardShown["resign"]>): string =>
  resign.why === "ends" ? t`It keeps running until its permission ends.` : t`It doesn't run until you say yes.`;

/** What a card that only asked to sign again leaves in its place: the routine is the same either way. */
const resignReceipts = (): Readonly<Record<CardOutcome, string>> => ({
  signed: t`Done. It keeps running.`,
  declined: t`You said not now. Nothing changed.`,
  expired: t`This waited too long, so nothing changed.`,
  closed: t`No longer needed. Nothing was signed.`,
});

/** The card's allowances as it shows them: each line and what they mean, or why there are none to sign yet. */
function allowFace(allow: NonNullable<RoutineCardShown["allow"]>): NonNullable<RoutineCardFace["allow"]> {
  if (allow === "reading") {
    return { lines: [], note: allowReading() };
  }
  return allow === "unreadable" ? { lines: [], note: allowUnreadable() } : { lines: allow, note: allowNote() };
}

/** What a card says once your Sylo sent it again changed while it waited: only that, and why nothing is signed for it here. */
export const changedTitle = (): string => t`This routine request changed while it waited`;
export const changedNote = (): string => t`This device only signs what it showed you. If you still want it, ask again.`;

/**
 * The face of a card that changed while it waited (client protocol, rule 113). It is built from none of the card's schedule or scopes:
 * what this device read first is no longer what is asked, and it never kept what came after. It takes the no alone, which only takes away.
 */
function changedFace(card: RoutineCardShown, canAnswer: boolean, outcome: CardOutcome | null): RoutineCardFace {
  const isDeclining = card.answer.kind === "sending" && card.answer.decision === "decline";
  return {
    cardId: card.cardId,
    title: changedTitle(),
    changed: changedNote(),
    when: "",
    zone: "",
    tells: "",
    signLabel: "",
    reads: [],
    lasts: "",
    waits: "",
    canAnswer,
    canSign: false,
    busy: isDeclining ? "decline" : null,
    ...(isDeclining ? { line: { tone: "quiet", text: t`Saying no…` } } : {}),
    outcome,
    receipts: changedReceipts(),
    keeps: t`Nothing is signed.`,
    arrival: arrivalChanged(changedTitle(), changedNote()),
  };
}

const waitsUntil = (when: string): string => t`It waits for your answer until ${when}.`;
const arrivalOf = (title: string, when: string): string => t`${title}: ${when}.`;
const arrivalWithLead = (sentence: string, title: string, when: string): string => t`${sentence}: ${title}. ${when}.`;
const arrivalChanged = (title: string, note: string): string => t`${title}. ${note}`;

const newReceipts = (): Readonly<Record<CardOutcome, string>> => ({
  signed: t`Done. It runs from its next time.`,
  declined: t`You said not now. No routine was made.`,
  expired: t`This waited too long, so no routine was made.`,
  closed: t`No longer needed. Nothing was signed.`,
});

const changeReceipts = (): Readonly<Record<CardOutcome, string>> => ({
  signed: t`Done. It runs this way from its next time.`,
  declined: t`You said not now. It runs as before.`,
  expired: t`This waited too long, so nothing changed.`,
  closed: t`No longer needed. Nothing was signed.`,
});

/** What became of a card that changed. The routine isn't named: this device can't say which of what it was sent the answer was to. */
const changedReceipts = (): Readonly<Record<CardOutcome, string>> => ({
  signed: t`Done. View your routines to see what runs.`,
  declined: t`You said not now. Nothing was signed.`,
  expired: t`This waited too long. Nothing was signed.`,
  closed: t`No longer needed. Nothing was signed.`,
});

/** The zone a routine's times are in, said every time in the person's words and named so they can check it: their own time, or another zone, which says it isn't this device's. */
export function zoneWords(zoneName: string, isDeviceZone: boolean): string {
  return isDeviceZone ? t`Your time, ${zoneName}` : t`${zoneName}, not this device's zone`;
}

function cardBusy(card: RoutineCardShown): "sign" | "decline" | null {
  if (card.isSigning) {
    return "sign";
  }
  return card.answer.kind === "sending" ? card.answer.decision : null;
}

/** What the card says under its answers about this device's answer, if anything. Codes stay out of it. */
function cardLine(card: RoutineCardShown, canAnswer: boolean): CardLine | undefined {
  if (!canAnswer) {
    return { tone: "quiet", text: t`This device can't sign routines. Answer it on one of your devices that can.` };
  }
  if (card.failure === "card_changed") {
    // a yes given to a card that reads otherwise by now: the routines core signed nothing for it
    return { tone: "problem", text: t`This changed after your yes, so nothing was set up. Read it again, then answer.` };
  }
  if (card.failure !== undefined) {
    return {
      tone: "problem",
      text:
        card.failure === "no_current_epoch"
          ? t`This device can't sign that yet: it reads data your keys don't cover yet. Say not now and ask again later.`
          : t`This device couldn't sign that. Try again in a moment.`,
    };
  }
  if (card.isSigning) {
    return { tone: "quiet", text: t`Checking it's you on this device…` };
  }
  switch (card.answer.kind) {
    case "none":
      return undefined;
    case "sending":
      return { tone: "quiet", text: card.answer.decision === "sign" ? t`Approved. Sending it…` : t`Saying no…` };
    case "refused":
      return {
        tone: "problem",
        text:
          card.answer.code === "expired" || card.answer.code === "not_yet_valid"
            ? t`That didn't go through: check this device's clock, then try again.`
            : t`That didn't go through. Try again in a moment.`,
      };
  }
}

/** A card in the dock above the composer: waiting, or just settled and showing what became of it. */
export interface DockEntry {
  readonly card: RoutineCardShown;
  readonly outcome: CardOutcome | null;
  /** When this device saw it settle. */
  readonly settledAt?: number;
  /** It arrived while the dock was up, so it appears; one already waiting when the chat opened sits still. */
  readonly isFresh: boolean;
}

/**
 * The dock after the core's cards and receipts change. A waiting card stays, with its newest answer; one that left the waiting cards stays
 * as what became of it, from its receipt, and goes without one; a new card joins at the end. `before` is null the first time.
 */
export function dockEntries(
  before: readonly DockEntry[] | null,
  cards: readonly RoutineCardShown[],
  receipts: readonly RoutineReceipt[],
  now: number,
): readonly DockEntry[] {
  const waiting = new Map(cards.map((card) => [card.cardId, card]));
  const kept: DockEntry[] = [];
  for (const entry of before ?? []) {
    const card = waiting.get(entry.card.cardId);
    if (card !== undefined) {
      waiting.delete(card.cardId);
      kept.push({ card, outcome: null, isFresh: entry.isFresh });
    } else if (entry.outcome !== null) {
      kept.push(entry);
    } else {
      const receipt = receipts.find((each) => each.cardId === entry.card.cardId);
      if (receipt !== undefined) {
        kept.push({ ...entry, outcome: receipt.state, settledAt: now });
      }
    }
  }
  return [...kept, ...[...waiting.values()].map((card): DockEntry => ({ card, outcome: null, isFresh: before !== null }))];
}

/** The entries still shown at `now`: every waiting card, and each settled one for `life` ms after it settled. */
export function shownEntries(entries: readonly DockEntry[], now: number, life: number): readonly DockEntry[] {
  return entries.filter((entry) => entry.outcome === null || now - (entry.settledAt ?? now) < life);
}

/** When the next settled entry leaves, or undefined while none will. */
export function nextLeaving(entries: readonly DockEntry[], life: number): number | undefined {
  const times = entries.flatMap((entry) => (entry.settledAt === undefined ? [] : [entry.settledAt + life]));
  return times.length === 0 ? undefined : Math.min(...times);
}

/** What the dock last said of a card: what had become of it, and whether it had changed. */
export type Said = { readonly outcome: CardOutcome | null; readonly isChanged: boolean };

/** What the dock has now said of each card it holds, to tell the next change from. */
export function saidOf(entries: readonly DockEntry[]): ReadonlyMap<string, Said> {
  return new Map(entries.map((entry) => [entry.card.cardId, { outcome: entry.outcome, isChanged: entry.card.isChanged }]));
}

/**
 * What a screen reader hears as the dock goes from what it last said (`before`) to `entries`: a card that arrived while the dock was up,
 * what became of one, and a waiting card that changed, which now says something else entirely and is said as an arrival is.
 */
export function dockSays(before: ReadonlyMap<string, Said>, entries: readonly DockEntry[], name: string, canAnswer: boolean): string[] {
  const lines: string[] = [];
  for (const entry of entries) {
    const face = cardFace(entry.card, name, canAnswer, entry.outcome);
    const was = before.get(entry.card.cardId);
    if (was === undefined) {
      if (entry.isFresh && entry.outcome === null) {
        lines.push(face.arrival);
      }
    } else if (was.outcome === null && entry.outcome !== null) {
      lines.push(face.receipts[entry.outcome]);
    } else if (entry.outcome === null && entry.card.isChanged && !was.isChanged) {
      lines.push(face.arrival);
    }
  }
  return lines;
}

/**
 * How long Sign and Not now rest, and when (../chat/cards/rest.ts, which the approval dock shares). After the cards in the dock move: a
 * card that arrives, becomes its receipt or leaves shifts the others, so the button under a finger already on its way may no longer be the
 * one it aimed at. And after what a card says first shows or changes: a routine asked again under a card's id, or a new card where another
 * was, is not signed by a press that was on its way to the one before.
 */
export { REST_MS, takesPress } from "../chat/cards/rest";

/** A waiting routine card as the dock's rest knows it: its id and the reading it shows, or a word of its own once it changed and has none. */
export function drawnRoutine(card: RoutineCardShown): DrawnCard {
  return { cardId: card.cardId, reading: card.reading ?? "changed" };
}

/** The waiting cards of a dock, as its rest knows them: a card that settled has no answers left to rest. */
export function drawnRoutines(entries: readonly DockEntry[]): DrawnCard[] {
  return entries.filter((entry) => entry.outcome === null).map((entry) => drawnRoutine(entry.card));
}

/**
 * An answer of the card drawn as `drawn`, as the dock hands it to the card: it reaches `answer` only once that card has rested, and only
 * while the dock still shows it as it was drawn.
 */
export function restedAnswer(
  rest: PressRest,
  drawn: DrawnCard,
  clock: () => number,
  answer: (cardId: string, reading: string | undefined) => void,
): (cardId: string, reading?: string) => void {
  return (cardId, reading) => {
    if (rest.takes(drawn, clock())) {
      answer(cardId, reading);
    }
  };
}

/** The glyph on a row's disc: a routine's state when it is a signed routine, the sample's kinds otherwise. */
export type RowGlyph = "on" | "paused" | "stopping" | "check" | "chore" | "reminder" | "kept";

/** What a signed routine's row opens in place: its words in full and what the person can do. */
/** How a routine stands, in a headline and, under it, a line: "Next run in 16 min" over the moment, "Paused" over what resuming does. */
export interface DetailStatus {
  readonly tone: "success" | "warning" | "danger";
  readonly headline: string;
  readonly line?: string;
}

export interface RoutineDetail {
  /** Its title as your Sylo lists it, for the edit page's field. */
  readonly title: string;
  /** Its times and days: what the edit page changes. */
  readonly schedule: Schedule;
  /** The root the routine is under now: the page names the one it started from when it saves (client protocol, rule 992). */
  readonly root: string;
  /** What it does, in the person's words, while your Sylo can read them. */
  readonly instructions?: string;
  /** Whether this device can sign a change of it (a routine that names skills is changed in Chat). */
  readonly canEdit: boolean;
  /** Its page is read-only because only Chat can change it (it names skills), which the page says. */
  readonly changeInChat?: true;
  /** It came with Sylo, so the page says so. */
  readonly origin?: "default";
  /** When its last run now ended `done`, as your Sylo lists it: the Last run tile shows the later of this and its newest receipt's run. */
  readonly ranNowAt?: number;
  readonly when: string;
  /** The same in two parts for a card: the days ("Every day"), and what follows them ("at 7:30 AM", or "every 2 hours, 10:11 AM to 8:11 PM"). */
  readonly days: string;
  readonly rest: string;
  /** Its zone, said only when it is not this device's own. */
  readonly elsewhere?: string;
  readonly zone: string;
  readonly reads: readonly string[];
  /** Its next time in full, while it has one to give. */
  readonly next?: string;
  /** How it stands, as the page's headline: when it runs next, that it's paused, or that it's changing. */
  readonly status: DetailStatus;
  /** How it stands, as a note: that it runs while devices sleep, that it's paused, or that it's stopping. */
  readonly note: string;
  /** The one of pause and resume the person can ask for now; null while it's stopping. */
  readonly action: "pause" | "resume" | null;
  /** Whether it can be stopped from here now. */
  readonly canStop: boolean;
  /** Whether this device can run it now from its page (client protocol, rule 132): it has a core to ask with, and the routine is not stopping, being deleted or the inbox watch. */
  readonly canRun: boolean;
  /** Where the run now this device asked for stands, while it has something to say. */
  readonly run?: RunNowView;
}

/** How a routine repeats, for the group it sits in. `interval` and `once` are the sample schedule's: a signed routine runs at times of day. */
export type Cadence = "daily" | "weekdays" | "weekly" | "monthly" | "interval" | "once";

/** A group's heading, and the order the groups come in. */
export const cadenceTitles = (): Readonly<Record<Cadence, string>> => ({
  daily: t`Daily`,
  weekdays: t`Weekdays`,
  weekly: t`Weekly`,
  monthly: t`Monthly`,
  interval: t`Interval`,
  once: t`Once`,
});
const CADENCE_ORDER: readonly Cadence[] = ["daily", "weekdays", "weekly", "monthly", "interval", "once"];

/** A routine's next time at the row's right edge: the time of day over the day, which is left out when it is today. */
export interface RowNext {
  readonly time: string;
  readonly day?: string;
}

export interface RoutineRow {
  readonly id: string;
  readonly title: string;
  /** Which group it sits in. */
  readonly cadence: Cadence;
  /** Under the title: when it runs. */
  readonly line?: string;
  /** Its state, or its next time while it runs. */
  readonly status: string;
  /** Its next time while it runs with one ahead: the row says it at its right edge, and `status` is then only for a screen reader. */
  readonly next?: RowNext;
  /** The same time said from now: "in 3 h", "tomorrow 7:30 AM" (the Tasks section's right edge). */
  readonly soon?: string;
  /** It came with Sylo rather than from the person: its caption says so (client protocol, rule 989). */
  readonly origin?: "default";
  /** The same instant, to put the soonest first within a group. */
  readonly at?: number;
  readonly statusTone: "quiet" | "problem";
  /** What it waits on a device for, and what the person should do, if anything. */
  readonly needs?: string;
  readonly glyph: RowGlyph;
  /** Sample rows only: the glyph of its kind, or the site its disc shows. */
  readonly kind?: KindGlyphId;
  readonly site?: string;
  /** A signed routine opens its own detail in place. */
  readonly detail?: RoutineDetail;
  /** Sample rows only: the thing or page the row opens. A signed routine has none. */
  readonly target?: string;
  readonly targetHint?: string;
  /**
   * A routine your Sylo asked for that waits for the person's signature: no routine yet, so no page and nothing to pause or stop. The row opens its card,
   * which is where it is signed or declined.
   */
  readonly waiting?: { readonly cardId: string; readonly canOpen: boolean };
}

export interface RoutinesView {
  /** `unavailable`: no routines core on this build or device. `unlisted`: your Sylo hasn't listed routines on this connection. */
  readonly status: "unavailable" | "unlisted" | "ready";
  /** The account-wide pause since no device was used. */
  readonly notice?: string;
  /** Grouped by cadence, the soonest first in each. */
  readonly groups: readonly { readonly title?: string; readonly rows: readonly RoutineRow[] }[];
  /** What the place says when there's nothing to list. */
  readonly empty?: { readonly title: string; readonly line: string };
  /** Whether a new routine can be started from here. */
  readonly canStart: boolean;
}

/** How long after a stop was asked, with nothing on its way any more, a routine still listed says the stop didn't go through. */
export const STOP_GRACE_MS = 15_000;

export interface LiveOptions {
  /** Whether this build and device have a chat: where there is none there is nothing to list. */
  readonly isAvailable: boolean;
  /**
   * Whether this device has a routines core, which signs, pauses, stops and edits. Where it has none (the web page) the list is the same one, read-only:
   * every routine is shown as your Sylo lists it, with nothing to press that would not work. Defaults to true.
   */
  readonly canAct?: boolean;
  readonly now: number;
  /** Your Sylo's name. */
  readonly name: string;
  /** When the person asked this device to stop each routine, by the real clock. */
  readonly stops?: ReadonlyMap<string, number>;
  /** The real clock those are read against; `now` when absent (a dev build may pin `now`). */
  readonly clock?: number;
  /** The new routines asked for and waiting for the person's signature, oldest first: listed first, as waiting for it. */
  readonly waiting?: readonly RoutineCardShown[];
}

/** Tasks' Routines for a signed-in person, from what the core's hook gives. */
export function liveRoutinesView(state: Pick<RoutinesState, "isListed" | "routines" | "pausedSince">, options: LiveOptions): RoutinesView {
  const { name, now } = options;
  if (!options.isAvailable) {
    return {
      status: "unavailable",
      groups: [],
      empty: { title: t`Not on this device yet`, line: t`Routines can't be signed, paused or stopped from this build or device.` },
      canStart: false,
    };
  }
  if (!state.isListed) {
    return {
      status: "unlisted",
      groups: [],
      empty: { title: t`Can't show your routines yet`, line: t`They appear here once ${name} lists them.` },
      canStart: true,
    };
  }
  const isHeld = state.pausedSince !== undefined;
  const clock = options.clock ?? now;
  const stopFor = (routine: RoutineShown) => stopOf(options.stops?.get(routine.id), clock);
  const canAct = options.canAct ?? true;
  const rows = [
    ...(options.waiting ?? []).map((card) => waitingRow(card, canAct)),
    ...state.routines.map((routine) => liveRow(routine, now, isHeld, stopFor(routine), canAct)),
  ];
  return {
    status: "ready",
    ...(state.pausedSince === undefined ? {} : { notice: heldWords(state.pausedSince) }),
    groups: groupByCadence(rows),
    ...(rows.length === 0
      ? {
          empty: {
            title: t`No routines yet`,
            line: t`Ask ${name} in Chat to do something at set times. You sign each one before it runs.`,
          },
        }
      : {}),
    canStart: true,
  };
}

/** What a row says of a routine that is asked for and not yet signed: the person's signature is what is missing. */
export const waitingWords = (): string => t`Waiting for your signature`;

/**
 * A request that waits for the person's signature, as a row of Routines: your Sylo's word for it and when it would run, marked as waiting. It is no routine
 * yet, so it has no page (`detail`) and no next time; a press on it opens its card (the dock above the composer in Chat).
 */
function waitingRow(card: RoutineCardShown, canOpen: boolean): RoutineRow {
  const { words } = card;
  return {
    id: `waiting:${card.cardId}`,
    // a request that changed while it waited shows none of its words (client protocol, rule 113)
    title: card.isChanged ? t`A routine request` : washedTitle(card.title ?? "") || t`A new routine`,
    cadence: cadenceOf(words.days),
    ...(card.isChanged ? {} : { line: words.isDeviceZone ? words.brief : `${words.brief}, ${words.zoneName}` }),
    status: "",
    statusTone: "quiet",
    needs: waitingWords(),
    glyph: "on",
    waiting: { cardId: card.cardId, canOpen },
  };
}

/** The account-wide pause (client protocol, rule 118), said plainly: since when, why, what starts them again, and that missed times are skipped. */
function heldWords(since: number): string {
  const when = momentOf(since);
  return t`Paused since ${when}, after three days without your devices. Opening the app starts them again. Missed times are skipped.`;
}

type Standing = "stop-asked" | "stop-late" | "stopping" | "pausing" | "resuming" | "paused" | "on";

/** Where a stop asked from this device stands by the clock: still within its grace, or late. */
function stopOf(asked: number | undefined, clock: number): "asked" | "late" | undefined {
  if (asked === undefined) {
    return undefined;
  }
  return clock - asked < STOP_GRACE_MS ? "asked" : "late";
}

function standing(routine: RoutineShown, stop: "asked" | "late" | undefined): Standing {
  if (routine.state === "stopping") {
    return "stopping";
  }
  if (routine.isRemoving) {
    return "stop-asked";
  }
  if (stop !== undefined) {
    return stop === "asked" ? "stop-asked" : "stop-late";
  }
  if (routine.pausing !== undefined && routine.pausing !== (routine.state === "paused")) {
    return routine.pausing ? "pausing" : "resuming";
  }
  return routine.state === "paused" ? "paused" : "on";
}

const nextRun = (when: string): string => t`Next run ${when}`;
const nextLabel = (when: string): string => t`Next ${when}`;

const needsWords = (): Readonly<Record<NonNullable<RoutineShown["needs"]>, string>> => ({
  renewal: t`Waiting to renew its keys. This device does that on its own.`,
  // why not "the device you signed it on": the keys handed over are those of its newest signature, and a device renews a routine silently
  // when keys turn, so the one that can hand them over again may be any of the person's devices (key release spec, rules 38 and 40)
  deposit: t`Waiting on a device to hand its keys over again. If this stays, open the app on your other devices.`,
});

/** How a routine that runs stands, on its own page: the chat card says how long it lasts, where the person agrees to it. */
const runningNote = (): string => t`Runs on its own, even while your devices sleep, until you delete it.`;
const pausedNote = (): string => t`Paused. It stays signed, so you can resume it anytime.`;
/** Your Sylo lists it as stopping: it asks for no more of its times, and waits on a device's cancel to forget it. */
const stoppingNote = (): string => t`Deleted. It leaves this list in a moment.`;
/** The person asked this device to delete it, and the cancel hasn't been recorded yet: until it is, nothing has stopped. */
const stopAskedNote = (): string => t`Deleting. It's gone for good once that goes through.`;

function liveRow(routine: RoutineShown, now: number, isHeld: boolean, stop: "asked" | "late" | undefined, canAct: boolean): RoutineRow {
  const how = standing(routine, stop);
  const next = how === "on" && !isHeld && routine.next !== undefined && routine.next > now ? routine.next : undefined;
  const { words } = routine;
  // a stop that didn't go through leaves the routine as it stood: a paused one (or one pausing) is still paused, and offers Resume
  const isPausedSoon = how === "paused" || how === "pausing" || (how === "stop-late" && (routine.pausing ?? routine.state === "paused"));
  const isLeaving = how === "stopping" || how === "stop-asked";
  return {
    id: routine.id,
    title: washedTitle(defaultTitle(routine.title ?? "", routine.isDefault)) || "A routine",
    cadence: cadenceOf(words.days),
    line: words.isDeviceZone ? words.brief : `${words.brief}, ${words.zoneName}`,
    status: statusWords(how, next, now),
    ...(next === undefined ? {} : { next: rowNext(next, now), soon: soonWords(next, now), at: next }),
    ...(routine.isDefault === true ? { origin: "default" as const } : {}),
    statusTone: how === "stop-late" ? "problem" : "quiet",
    // what a device does for a routine on its own is not said where this one has no core to do it
    ...(routine.needs === undefined || isLeaving || !canAct ? {} : { needs: needsWords()[routine.needs] }),
    glyph: isLeaving ? "stopping" : isPausedSoon ? "paused" : "on",
    detail: {
      title: defaultTitle(routine.title ?? "A routine", routine.isDefault),
      schedule: routine.schedule,
      root: routine.root,
      ...(routine.instructions === undefined ? {} : { instructions: defaultWords(routine.instructions, routine.isDefault) }),
      canEdit: canAct && routine.canEdit && !isLeaving,
      ...(canAct && routine.canEdit ? {} : isLeaving ? {} : { changeInChat: true as const }),
      ...(routine.isDefault === true ? { origin: "default" as const } : {}),
      ...(routine.ranNowAt === undefined ? {} : { ranNowAt: routine.ranNowAt }),
      when: words.when,
      days: words.days,
      rest: words.rest,
      ...(words.isDeviceZone ? {} : { elsewhere: words.zoneName }),
      zone: zoneWords(words.zoneName, words.isDeviceZone),
      reads: words.reads,
      ...(next === undefined ? {} : { next: momentOf(next) }),
      status: detailStatus(how, next, now, isPausedSoon),
      note: how === "stopping" ? stoppingNote() : how === "stop-asked" ? stopAskedNote() : isPausedSoon ? pausedNote() : runningNote(),
      action: isLeaving || !canAct ? null : isPausedSoon ? "resume" : "pause",
      canStop: canAct && !isLeaving,
      canRun: canAct && !isLeaving && routine.isWatch !== true,
      ...(routine.run === undefined ? {} : { run: routine.run }),
    },
  };
}

/** The page's headline for how the routine stands, and the line under it. */
function detailStatus(how: Standing, next: number | undefined, now: number, isPausedSoon: boolean): DetailStatus {
  switch (how) {
    case "stopping":
    case "stop-asked":
      return { tone: "warning", headline: t`Deleting…` };
    case "stop-late":
      return isPausedSoon
        ? { tone: "warning", headline: t`Paused`, line: t`Deleting hasn't gone through yet. Try again.` }
        : { tone: "danger", headline: t`Deleting hasn't gone through yet`, line: t`Try again.` };
    case "pausing":
      return { tone: "warning", headline: t`Pausing…` };
    case "resuming":
      return { tone: "warning", headline: t`Resuming…` };
    case "paused":
      return { tone: "warning", headline: t`Paused`, line: t`Resume it to run at its next time.` };
    case "on":
      return next === undefined ? { tone: "success", headline: t`On` } : { tone: "success", headline: nextRun(soonWords(next, now)), line: momentOf(next) };
  }
}

function statusWords(how: Standing, next: number | undefined, now: number): string {
  switch (how) {
    case "stopping":
    case "stop-asked":
      return t`Deleting…`;
    case "stop-late":
      return t`Deleting hasn't gone through yet. Try again.`;
    case "pausing":
      return t`Pausing…`;
    case "resuming":
      return t`Resuming…`;
    case "paused":
      return t`Paused`;
    case "on":
      return next === undefined ? t`On` : nextLabel(nextWords(next, now));
  }
}

const DAY_MS = 86_400_000;

/** A time of day as this device's locale writes it, in its own zone: "7:00 AM", "07:00". */
function timeOf(at: number): string {
  return i18n.date(at, { hour: "numeric", minute: "2-digit" });
}

/** A moment in full as the person reads it on this device, in its own zone and locale: its weekday, date and time of day. */
export function momentOf(at: number): string {
  const date = i18n.date(at, { weekday: "short", day: "numeric", month: "short" });
  const time = timeOf(at);
  return t`${date} at ${time}`;
}

/** A time ahead, said the short way when it is near: "today at 7:00 AM", "tomorrow at 7:00 AM", else the moment in full. */
export function nextWords(at: number, now: number): string {
  const days = Math.round((startOfDay(at) - startOfDay(now)) / DAY_MS);
  if (days === 0) {
    const time = timeOf(at);
    return t`today at ${time}`;
  }
  if (days === 1) {
    const time = timeOf(at);
    return t`tomorrow at ${time}`;
  }
  return momentOf(at);
}

/**
 * A time ahead said from now, as a person says it: "in 25 min", "in 3 h" while it is within the half day, then "today 7:30 PM", "tomorrow 7:30 AM", and
 * a weekday and the time further out ("Sat 7:30 AM"). The time of day is this device's own way of writing it.
 */
export function soonWords(at: number, now: number): string {
  const minutes = Math.round((at - now) / 60_000);
  if (minutes < 1) {
    return t`now`;
  }
  if (minutes < 60) {
    return t`in ${minutes} min`;
  }
  const days = Math.round((startOfDay(at) - startOfDay(now)) / DAY_MS);
  if (minutes < 12 * 60 && days <= 1) {
    const hours = Math.round(minutes / 60);
    return t`in ${hours} h`;
  }
  if (days === 0) {
    const time = timeOf(at);
    return t`today ${time}`;
  }
  if (days === 1) {
    const time = timeOf(at);
    return t`tomorrow ${time}`;
  }
  const weekday = i18n.date(at, { weekday: "short" });
  const time = timeOf(at);
  return t`${weekday} ${time}`;
}

/** A time ahead for a row's right edge: "7:00 AM" over "Tomorrow", or over "Sat 17 Oct" further out; the day is left out for today. */
export function rowNext(at: number, now: number): RowNext {
  const days = Math.round((startOfDay(at) - startOfDay(now)) / DAY_MS);
  if (days === 0) {
    return { time: timeOf(at) };
  }
  return { time: timeOf(at), day: days === 1 ? t`Tomorrow` : i18n.date(at, { weekday: "short", day: "numeric", month: "short" }) };
}

/** A signed routine's group, from the days its words say: every day, weekdays, or the days named. */
export function cadenceOf(days: string): Cadence {
  return days === "Every day" ? "daily" : days === "Weekdays" ? "weekdays" : days.startsWith("Monthly") ? "monthly" : "weekly";
}

/**
 * Rows in groups by cadence, in the groups' order, each group's soonest first. A row with no next time (paused, stopping) goes last in its
 * group, and rows that tie keep the order they came in.
 */
export function groupByCadence(rows: readonly RoutineRow[]): RoutinesView["groups"] {
  return CADENCE_ORDER.flatMap((cadence) => {
    const inGroup = rows
      .filter((row) => row.cadence === cadence)
      .map((row, order) => ({ row, order }))
      .sort((a, b) => (a.row.at ?? Number.POSITIVE_INFINITY) - (b.row.at ?? Number.POSITIVE_INFINITY) || a.order - b.order);
    return inGroup.length === 0 ? [] : [{ title: cadenceTitles()[cadence], rows: inGroup.map((each) => each.row) }];
  });
}

/** A routine's page address: the dev state the list was opened under rides along, so the sample build keeps showing the same routines. */
export function routineHref(id: string, dev?: string): Href {
  return `/routine/${encodeURIComponent(id)}${dev ? `?routines=${encodeURIComponent(dev)}` : ""}` as Href;
}

/** What a new routine's row puts in the message box: the start of the person's own request. Never sent. */
export const newRoutineDraft = (): string => t`Set up a new routine: `;

/**
 * What a tap on Schedule puts in the message box: the start of the person's own sentence about when the routine runs, ending where their words begin
 * ("Change my Morning plan routine to run "). Never sent; your Sylo proposes the change as a card the person signs, and the routine itself is the reference over it.
 */
export function changeRoutineDraft(title: string): string {
  return t`Change my ${title} routine to run `;
}

function startOfDay(at: number): number {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

/**
 * What an opened routine shows under its words: the stop question, its controls, or neither. The question shows only while the routine can
 * still be stopped from here: one that began stopping while the question was up (stopped from another device, or by your Sylo at the
 * person's word) takes the question away, so a hold never signs a second cancel for it.
 */
export function detailFoot(detail: RoutineDetail, isAsking: boolean): "question" | "controls" | "none" {
  if (isAsking && detail.canStop) {
    return "question";
  }
  return detail.action !== null || detail.canStop ? "controls" : "none";
}

/**
 * The words of the Run now button and the line under it (client protocol, rules 132 to 136). Said plainly, with no em dash and none of the words the copy lint
 * bans: it is "your Sylo" that runs, and what it finds arrives in Chat, so the page never echoes it.
 */
export const RUN_NOW_WORDS = Object.freeze({
  get label() {
    return t`Run now`;
  },
  get hint() {
    return t`Runs it once now. Its times stay as they are.`;
  },
  get running() {
    return t`Running. What it finds arrives in Chat.`;
  },
  get started() {
    return t`Started. What it finds arrives in Chat.`;
  },
  get said() {
    return t`Done. It's in Chat.`;
  },
  get nothing() {
    return t`Nothing new right now.`;
  },
  get unfinished() {
    return t`It didn't finish. Try again later.`;
  },
  get already() {
    return t`It's already running.`;
  },
  get refused() {
    return t`It can't run right now. Try again later.`;
  },
  get offline() {
    return t`Your Sylo didn't answer, so it may not have started.`;
  },
});

/** The line under the button for where a run now stands; none while nothing has been asked. */
export function runNowLine(run: RunNowView | undefined): string | undefined {
  switch (run?.state) {
    case undefined:
      return undefined;
    case "asking":
    case "running":
      return RUN_NOW_WORDS.running;
    case "started":
      return RUN_NOW_WORDS.started;
    case "ended":
      return run.ended !== "done" ? RUN_NOW_WORDS.unfinished : run.said ? RUN_NOW_WORDS.said : RUN_NOW_WORDS.nothing;
    case "refused":
      return run.code === "running" ? RUN_NOW_WORDS.already : RUN_NOW_WORDS.refused;
    case "offline":
      return RUN_NOW_WORDS.offline;
  }
}

/** Whether the button is busy: label dim, a spinner, and a press ignored, while the run is asked for and while it runs. */
export function runNowBusy(run: RunNowView | undefined): boolean {
  return run?.state === "asking" || run?.state === "running";
}

/**
 * Whether a routine's page offers Run now: on its hub part only (not the words or the runs), while it can be run from here (`canRun`), and not under the delete
 * question, which stands in for the words above it.
 */
export function runNowShown(row: Pick<RoutineRow, "detail">, part: "hub" | "words" | "runs", foot: ReturnType<typeof detailFoot>): boolean {
  return row.detail?.canRun === true && part === "hub" && foot !== "question";
}

/** The captions under a routine's title: when it runs, and where it came from. */
export const defaultCaption = (): string => t`Comes with Sylo`;

/**
 * The routines as one list for Tasks, soonest first, with the ones that have no next time (paused, deleting) after those that do, and rows that tie keeping
 * the order they came in. The groups by how often (`groupByCadence`) are for a list that headed them; Tasks has one heading, Routines.
 */
export function inOrder(view: Pick<RoutinesView, "groups">): readonly RoutineRow[] {
  // a request waiting for the person's signature comes first, in the order it was asked: it is the one thing in the list that needs them
  const ahead = (row: RoutineRow) => (row.waiting === undefined ? 1 : 0);
  return view.groups
    .flatMap((group) => group.rows)
    .map((row, order) => ({ row, order }))
    .sort((a, b) => ahead(a.row) - ahead(b.row) || (a.row.at ?? Number.POSITIVE_INFINITY) - (b.row.at ?? Number.POSITIVE_INFINITY) || a.order - b.order)
    .map((each) => each.row);
}

/** The routines Today lists: the ones the person asked for. The ones that came with Sylo run through the day and would crowd it. */
export function askedRoutines<T extends { readonly isDefault?: boolean | undefined }>(routines: readonly T[]): T[] {
  return routines.filter((routine) => routine.isDefault !== true);
}

/** What a screen reader hears for a row: its title, when it runs, its state or next time, and what it waits on. */
export function rowLabel(row: RoutineRow): string {
  return [row.title, row.line, row.status, row.needs].filter((part) => part !== undefined && part !== "").join(". ");
}

/** What deleting a routine asks first: it can't be taken back. */
const deleteTitle = (title: string): string => t`Delete “${title}”?`;

export function stopQuestion(title: string): { readonly title: string; readonly line: string } {
  return {
    title: title === "A routine" ? t`Delete this routine?` : deleteTitle(title),
    line: t`It won't run again. This can't be undone.`,
  };
}
