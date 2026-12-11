/**
 * What the pay sheet (PaySheet.tsx) decides, with no screen in it: which card pays, whether the person has a choice, whether the code is ready,
 * what the sheet shows as a payment moves on, and the words each way a payment ends. The sheet and the payment's row in the chat read the same
 * lines, so the two never tell the person different things.
 *
 * The code is the one thing here that must not last. It is typed on the device for each purchase and kept nowhere (crypto objects spec, rules
 * 149 and 158): `Entry` is the sheet's own state, `press` hands it on once and returns it empty, and `leave` empties it when the sheet closes or the
 * app goes to the background. No other module here or in the store holds one.
 *
 * Relative imports, types only: the app's tests run this without the bundler.
 */
import { t } from "@lingui/core/macro";
import { create } from "zustand";

import { type PayCard, repeatWords } from "../../../../core/vault/pay-core";
import type { RequestAnswer, VaultCard } from "../../../../mock/cards/types";

/** What a phone with no card in its Vault says, on the sheet and on the row. */
export const NO_CARDS_LINE = () => t`No cards in your Vault yet. Add one, and it shows here.`;

/** A card's security code is 3 or 4 digits. */
export const CODE_MIN = 3;
export const CODE_MAX = 4;

/** What the field takes of what was typed: digits only, at most four. */
export function cleanCode(text: string): string {
  return text.replace(/\D/g, "").slice(0, CODE_MAX);
}

export function codeReady(code: string): boolean {
  return code.length >= CODE_MIN && code.length <= CODE_MAX;
}

/** What the person has typed, in the sheet's own state alone. */
export interface Entry {
  readonly code: string;
}

export const EMPTY: Entry = Object.freeze({ code: "" });

export function typed(_: Entry, text: string): Entry {
  return { code: cleanCode(text) };
}

/** The sheet closed, or the app left the foreground: nothing typed stays. */
export function leave(): Entry {
  return EMPTY;
}

/**
 * Which card pays: the only one the store offers is used with no step of its own, two or more are a choice, and none leaves nothing to pay with
 * (the sheet then does not open: the row says why).
 */
export type CardChoice =
  | { readonly step: "none" }
  | { readonly step: "one"; readonly card: VaultCard }
  | { readonly step: "pick"; readonly cards: readonly VaultCard[]; readonly chosen?: VaultCard };

export function choiceOf(cards: readonly VaultCard[], picked: string | undefined): CardChoice {
  const [only] = cards;
  if (only === undefined) return { step: "none" };
  if (cards.length === 1) return { step: "one", card: only };
  const chosen = cards.find((each) => each.id === picked);
  return chosen === undefined ? { step: "pick", cards } : { step: "pick", cards, chosen };
}

/** The card that would pay now: the only one, or the one chosen. */
export function payingCard(choice: CardChoice): VaultCard | undefined {
  if (choice.step === "one") return choice.card;
  return choice.step === "pick" ? choice.chosen : undefined;
}

/** Whether Pay can be pressed: a card to pay with, 3 or 4 digits, and the Chrome the purchase is in connected (a payment is paused while its link is away). */
export function payReady(choice: CardChoice, entry: Entry, link: PayCard["link"] = "up"): boolean {
  return link === "up" && payingCard(choice) !== undefined && codeReady(entry.code);
}

/** What the sheet and the row say while the Chrome the purchase is in is disconnected: Pay waits, and the request ends on its own if it does not come back. */
export const LINK_AWAY_LINE = () => t`Your Chrome disconnected. Pay waits for it, and this ends by itself if it doesn’t come back.`;

/**
 * What the sheet, the row and the approval card say when the person is asked to pay for a purchase they already ordered in the last day: when, and
 * that this is a second payment. The server holds a repeat back unless the person asked for another (or a routine's next day), and says so on the
 * request and the card (`repeat`, client protocol rule 1001), so every device says it, not only the one that saw the first. A purchase from an
 * earlier day says "yesterday". `locale` is for tests.
 */
export function repeatLine(card: Pick<PayCard, "repeat">, now: number = Date.now(), locale?: string | string[]): string | undefined {
  return card.repeat === undefined ? undefined : repeatWords(card.repeat, now, locale);
}

/**
 * Pay: hands the card and the code on once (to the approval, which raises the fingerprint) and returns the entry empty, in the same press. Not
 * ready: nothing is handed on, and the entry is as it was.
 */
export function press(choice: CardChoice, entry: Entry, pay: (cardId: string, code: string) => void): Entry {
  const card = payingCard(choice);
  if (card === undefined || !codeReady(entry.code)) return entry;
  pay(card.id, entry.code);
  return EMPTY;
}

/**
 * The longest the sheet holds on a payment being made before it lets the person close it. The approval and the payment wait on the edge and the
 * browser, which this device cannot bound; a spinner that could never end would trap the sheet. Closing then only puts the payment away: it
 * declines nothing, and the row in the chat still says how it ends.
 */
export const BUSY_LIMIT_MS = 90_000;

/** Whether the sheet may be closed: nothing is being made, or it has been for longer than `BUSY_LIMIT_MS`. */
export function canDismiss(busy: boolean, timedOut: boolean): boolean {
  return !busy || timedOut;
}

/**
 * Starts the clock on a payment being made: `onStuck` is called once after `BUSY_LIMIT_MS`, unless the payment moves on (the returned cancel) first.
 * Not busy starts nothing. `later` is the timer (`setTimeout`'s own, in the app).
 */
export function watchBusy(busy: boolean, onStuck: () => void, later: (ms: number, run: () => void) => () => void): () => void {
  return busy ? later(BUSY_LIMIT_MS, onStuck) : () => undefined;
}

/** What is typed when the sheet's view changes: nothing is kept once the sheet turns to how the payment ended. */
export function settle(view: Showing["view"], entry: Entry): Entry {
  return view === "end" ? EMPTY : entry;
}

/** The phases in which the approval is on its way: the sheet stays up and Pay is busy. */
const BUSY: ReadonlySet<PayCard["phase"]> = new Set(["checking", "sent", "approved", "paying"]);

export function isBusy(phase: PayCard["phase"]): boolean {
  return BUSY.has(phase);
}

/** Whether the person can pay this request with a card from this device: it waits on them, with a card to use and nothing withholding. */
export function payable(card: PayCard): boolean {
  return card.phase === "open" && card.withheld === undefined && card.cards.length > 0;
}

/** The request the sheet shows, and how: asking for the code, or telling how it ended. */
export interface Showing {
  readonly request: PayCard;
  readonly view: "ask" | "end";
}

/** What the sheet depends on besides the request: the app in front, and the keyboard settled (not up, not on its way up or down). */
export interface SheetEnv {
  readonly active: boolean;
  readonly keyboard: "settled" | "moving";
}

/** Where the person put a request away: the request, and how many times the task had asked when they did. */
export interface Deferral {
  readonly requestId: string;
  readonly asked: number;
}

/** Whether the person's put-away still holds for this request: the task has not asked again since (the edge's count has not moved past it). */
export function deferred(card: PayCard, deferrals: readonly Deferral[]): boolean {
  const at = deferrals.find((each) => each.requestId === card.requestId);
  return at !== undefined && card.asked <= at.asked;
}

/**
 * Whether the sheet should be up, and for which request: a pure function of the requests this device holds, what the person deferred, the one on show, and
 * the environment. The host evaluates it on every change of any of them (a new frame, the app coming forward, the keyboard hiding), so a sheet that should be
 * up is never left to one event that may be lost.
 *
 * A request waiting on the person opens it, unless they deferred it (swiped it down) and the task has not asked again since; "Review and pay" on its row
 * brings it back, and so does the task asking again. A new sheet waits for the app to be in front and the keyboard settled. The one on show stays until
 * they close it, whatever the environment does (a fingerprint prompt makes the app inactive): while it is being paid, and, once it ends, as the words of
 * how it ended, so a payment ending under the sheet never just vanishes. A request that ended without ever being on show opens nothing.
 */
export function wantsSheet(cards: readonly PayCard[], deferrals: readonly Deferral[], shown: string | undefined, env: SheetEnv): Showing | undefined {
  const on = shown === undefined ? undefined : cards.find((each) => each.requestId === shown);
  if (on !== undefined && !deferred(on, deferrals)) {
    return { request: on, view: on.phase === "open" || isBusy(on.phase) ? "ask" : "end" };
  }
  if (!env.active || env.keyboard !== "settled") return undefined;
  const next = cards.find((each) => payable(each) && !deferred(each, deferrals));
  return next === undefined ? undefined : { request: next, view: "ask" };
}

/**
 * Which payments the person deferred (swiped the sheet down, or closed what it said), and which one the sheet is on. Request ids with the ask count, in memory:
 * the row's "Review and pay" takes one back off the list, and so does the task asking again.
 */
export interface SheetMemory {
  readonly deferred: readonly Deferral[];
  readonly shown?: string | undefined;
  /** The payment whose sheet reported itself on screen (the Modal's `onShow`), until it goes: what the host checks a sheet it asked for against. */
  readonly up?: string | undefined;
}

export const usePaySheet = create<SheetMemory>()(() => ({ deferred: [] }));

export const paySheet = {
  /** Deferred: the sheet will not open for this payment again until the person asks for it, or the task asks again past `asked`. */
  defer(requestId: string, asked: number): void {
    usePaySheet.setState((s) => ({ deferred: [...s.deferred.filter((each) => each.requestId !== requestId), { requestId, asked }] }));
  },
  /** The row's "Review and pay": this payment's sheet opens now. */
  review(requestId: string): void {
    usePaySheet.setState((s) => ({ deferred: s.deferred.filter((each) => each.requestId !== requestId), shown: requestId }));
  },
  /** The sheet of this payment is on screen. */
  presented(requestId: string): void {
    usePaySheet.setState((s) => (s.up === requestId ? s : { up: requestId }));
  },
  /** The sheet of this payment went (closed, or unmounted to be asked for again). */
  hidden(requestId: string): void {
    usePaySheet.setState((s) => (s.up === requestId ? { up: undefined } : s));
  },
  /** What the sheet is on now, as `wantsSheet` decided. */
  show(requestId: string | undefined): void {
    usePaySheet.setState((s) => (s.shown === requestId ? s : { shown: requestId }));
  },
  /** Forget the payments this device no longer holds. */
  keep(requestIds: ReadonlySet<string>): void {
    usePaySheet.setState((s) =>
      s.deferred.every((each) => requestIds.has(each.requestId)) ? s : { deferred: s.deferred.filter((each) => requestIds.has(each.requestId)) },
    );
  },
};

/**
 * A payment waiting on the person is asked for on whatever screen they are on, the keyboard of a chat they were typing in included (owner-pay-5: one
 * purchase in 14 showed its card in the chat and no sheet for 100 s, until "Review and pay" was tapped). The sheet is a native Modal, which reports itself
 * on screen; a sheet that should be up and has not said so is asked for again every `PRESENT_EVERY_MS`, and on every change of what it depends on, for as
 * long as it should be up: no cap, because a payment that waits must never be left for a tap on its row. Nothing is typed in a sheet that never came up, so
 * raising it again loses nothing.
 */
export const PRESENT_EVERY_MS = 2500;

/** Whether a sheet that should be up (`wanted`) and has not said it is on screen is asked for again. */
export function raiseAgain(up: boolean, wanted: boolean): boolean {
  return wanted && !up;
}

/**
 * Starts the watch on a sheet that should be up: `onLate(n)` is called every `PRESENT_EVERY_MS`, counting from 1, until the returned cancel ends it (the sheet came
 * up, or should not be up any more). `every` is the repeating timer (`setInterval`'s own, in the app).
 */
export function watchPresented(onLate: (n: number) => void, every: (ms: number, run: () => void) => () => void): () => void {
  let n = 0;
  return every(PRESENT_EVERY_MS, () => {
    n += 1;
    onLate(n);
  });
}

/**
 * What the back key does on the sheet. A payment waiting on the person is not theirs to put away by a key that is also pressed to hide a keyboard, to leave a
 * screen or by habit: it stays up, and only "Not now", the swipe down and the grabber answer or defer it (owner-pay-7: Back put a live request away and nothing
 * brought it back). A sheet that tells how the payment ended is read, not a decision, so Back closes it as Done does. On the web the key is Escape, which nobody
 * presses to hide a keyboard: it closes the sheet as it always did.
 */
export function backCloses(view: Showing["view"], web = false): boolean {
  return web || view === "end";
}

/** How long the host waits for a keyboard it asked to hide before it opens the sheet over it anyway. */
export const KEYBOARD_CEILING_MS = 400;

/**
 * What the host does about the keyboard when a sheet should be up: with it up, hide it first and open on its hiding (the sheet then reads a settled keyboard
 * height, never a moving one), waiting no longer than the ceiling.
 */
export function keyboardPlan(visible: boolean, wanted: boolean): { readonly dismiss: boolean; readonly ceilingMs: number | undefined } {
  return visible && wanted ? { dismiss: true, ceilingMs: KEYBOARD_CEILING_MS } : { dismiss: false, ceilingMs: undefined };
}

/** How many live views of a task are up with a pay sheet host of their own (none or one). */
export const useViewerHosts = create<{ up: number }>(() => ({ up: 0 }));

/**
 * The live view of a task is up and draws the pay sheet itself: a sheet drawn from the root of the app cannot stand over a screen that was presented over the root (iOS
 * refuses a second presentation from the same controller), so the root's host stands aside while this one is up. Returns the release.
 */
export function viewerHostUp(): () => void {
  useViewerHosts.setState((s) => ({ up: s.up + 1 }));
  return () => useViewerHosts.setState((s) => ({ up: Math.max(0, s.up - 1) }));
}

export type Outcome = "done" | "submitted" | "declined" | "yourself" | "expired" | "refused" | "handed" | "failed" | "stopped" | "elsewhere" | "ended";

/** The words a payment that did not simply pay is answered with (items.ts `payAnswer` picks its phase); any other pick is the card that paid. */
const HOW: ReadonlySet<string> = new Set(["submitted", "refused", "handed", "failed", "stopped", "elsewhere", "ended"]);

/** The receipt an answer reads as: paid (with the card it names), or how the payment ended. Null while it waits. */
export function outcomeOf(answer: RequestAnswer | undefined): Outcome | null {
  if (!answer) return null;
  if (answer.outcome === "declined" || answer.outcome === "yourself" || answer.outcome === "expired") return answer.outcome;
  const how = answer.picked?.[0];
  if (how === undefined) return "done";
  return HOW.has(how) ? (how as Outcome) : "done";
}

/**
 * How long "Paid" shows on the sheet before it closes by itself. The chat already shows its own Paid card, so the sheet needs to be seen, not tapped:
 * long enough to read two words and the amount, short enough to be out of the way.
 */
export const PAID_SHOWN_MS = 1200;

/**
 * Whether the sheet closes by itself once the payment ended, and after how long. Only a payment the server told as paid does: every other ending says
 * something the person has to read ("Nothing was paid", "It may have gone through"), so it stays until Done. It reads the payment's own phase, so an
 * ending added later is never closed under the person by default.
 */
export function closesItself(phase: PayCard["phase"]): number | undefined {
  return phase === "paid" ? PAID_SHOWN_MS : undefined;
}

/** How long the sheet takes to fade out once "Paid" has been shown for `PAID_SHOWN_MS`. */
export const PAID_FADE_MS = 150;

/**
 * The close of a sheet that paid, as one sequence for the UI thread: wait `delay`, fade over `fade`, then put it away. It is started in the same commit that draws
 * "Paid", so a JS thread busy with the task's streaming reply can delay only the unmount of a sheet that is already gone from the screen (pay-diag-7, defect 2:
 * the close was a JS timer and a re-render, and "Paid" stayed 2.2 to 4.4 s).
 */
export function paidClosePlan(phase: PayCard["phase"]): { readonly delay: number; readonly fade: number } | undefined {
  const delay = closesItself(phase);
  return delay === undefined ? undefined : { delay, fade: PAID_FADE_MS };
}

/** What a receipt says of the payment: where, how much, and the card that paid when it is known. */
export interface Subject {
  readonly site: string;
  readonly amount: string;
  /** "Visa ···· 4242", once a card was used. */
  readonly card?: string;
}

/** The words each way a payment ends in, for the sheet and for its row. Every one that paid nothing says so. */
export function words(subject: Subject): Record<Outcome, { readonly mark: "lock" | "neutral" | "failed"; readonly text: string }> {
  const { site, amount, card } = subject;
  return {
    done: { mark: "lock", text: card === undefined ? t`Paid ${amount}. Your code was erased.` : t`Paid ${amount} with ${card}. Your code was erased.` },
    submitted: { mark: "lock", text: t`Your card went to ${site}. The shop charges it, and its page says if the order went through.` },
    declined: { mark: "neutral", text: t`You said not now. Nothing was paid.` },
    yourself: { mark: "lock", text: t`You took it from here in the browser. Nothing was paid here.` },
    expired: { mark: "neutral", text: t`This payment ran out. Nothing was paid.` },
    refused: { mark: "failed", text: t`${site} didn’t take the card. Your code was used once, then erased.` },
    handed: { mark: "neutral", text: t`Nothing was paid here. Your Sylo tells you what to do next.` },
    failed: { mark: "neutral", text: t`It may have gone through. Check with ${site} before paying again.` },
    stopped: { mark: "neutral", text: t`Paying is stopped. Nothing was paid.` },
    elsewhere: { mark: "neutral", text: t`Answered on another of your devices` },
    ended: { mark: "neutral", text: t`This payment ended. Nothing was paid.` },
  };
}
