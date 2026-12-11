/**
 * A yes, held for a moment before it goes: the person pressed the card's own yes, and for the Undo window nothing has been signed or sent.
 * When the window closes this device signs and sends the approval, through the chat's own `approve`; Undo inside it means nothing was ever
 * sent. Only a press on a card's yes starts one, and only one per card.
 *
 *   heldFor(port);                                  // the chat on screen: another chat's held yeses are let go
 *   holdYes(port, cardId, undoWindowMs(), view);    // the card's yes, for the card as it was on screen
 *   undoYes(cardId);                                // Undo on its receipt
 *   sendHeldNow(port, cardId);                      // "Send now" on its receipt, when the window is a long one
 *   sendHeldOnLeaving();                            // the app is going to the background, where a timer may never run
 *   declineNow(port, cardId);                       // "Not now": at once, there is nothing to take back
 *   keepOnlyAsPressed(port);                        // the cards changed: a yes held for one that reads otherwise now is let go
 *   const held = useHeld((s) => s.held);            // which cards wait, and until when
 *
 * - A yes is for what the card said when it was pressed. One whose card reads otherwise when the window closes (other words, another
 *   account, another time limit) is never signed: the card comes back and says so (`dropped`: "changed"). What is compared here is what
 *   the chat gives a screen: the words this device read for the card.
 * - The yes also carries the card's `reading`, the chat's own name for the action those words were written from, and hands it back with
 *   `approve`. The chat signs that action or nothing, so two actions that read alike, or one swapped under the card's id, can't take a yes
 *   meant for the other: the chat refuses, not this file, and the card comes back saying it changed.
 * - A held yes whose card no longer reads as pressed is let go as soon as the screen sees it (`keepOnlyAsPressed`), not when the window
 *   closes: the card never goes on saying a yes is on its way that this device will not sign.
 * - The window never outlasts the ask: it closes early enough (SEND_BEFORE) for the approval to reach your Sylo before the card's time
 *   runs out, and an ask with less time left than that goes at once, with no Undo.
 * - Nothing goes for a card that is no longer open when the window closes (answered on another device, withdrawn, out of time), or once the
 *   chat it was pressed in is gone (signed out): the timer checks, it never assumes.
 * - The timers live here, apart from any screen: a yes pressed on the card still goes when the person leaves Chat inside the window.
 * - A timer that runs long after its time (the device slept, the page was frozen) signs nothing either: nobody was watching the window
 *   it promised (`dropped`: "late"). On a phone, leaving the app sends what is held at once, so a yes isn't left behind there.
 * - `notSigned`: this device couldn't sign for the card when the time came (its own clock says the ask's time has passed). The card says so.
 */
import { create } from "zustand";

import type { ApprovalWords, EmailParts } from "@/core/chat/approval";
import type { ApprovalView, ChatStore, ReviseOutcome } from "@/core/chat/store";

/** The chat's side of an approval: the card as it stands now, and the two answers. */
export interface ApprovalPort {
  /** The open card, or undefined once it's answered, withdrawn or out of time. */
  view(cardId: string): ApprovalView | undefined;
  /**
   * Signs and sends an approval of the card as `reading` names it: the one its view carried when the yes was pressed. False when none is on
   * its way after: this device couldn't sign one, or the card is no longer the one that reading names.
   */
  approve(cardId: string, reading: string | undefined): boolean;
  decline(cardId: string): void;
  /** Revises the email on the card (client protocol, rule 748); absent where the chat can't. */
  revise?(cardId: string, edit: EmailParts): Promise<ReviseOutcome>;
}

const ports = new WeakMap<ChatStore, ApprovalPort>();

/**
 * The chat with your Sylo as the port a card answers through: `approve` and `decline` are the chat's own. One port per chat, so the same
 * chat is always the same owner of what's held.
 *
 * - A chat that has been stopped (signed out of, replaced, or closed for good) sends nothing, so nothing is asked of this device's key
 *   for it: the yes isn't signed.
 * - Whether an approval went is read from the card itself, straight after the chat's `approve`: on its way, or not. So a yes this device
 *   couldn't sign, one the chat wouldn't send, and one that failed outright all bring the card back saying so; none is lost quietly.
 */
export function chatPort(chat: ChatStore): ApprovalPort {
  const known = ports.get(chat);
  if (known) return known;
  const view = (cardId: string) => chat.getSnapshot().approvals.find((approval) => approval.cardId === cardId);
  const port: ApprovalPort = {
    view,
    approve: (cardId, reading) => {
      if (chat.getSnapshot().status.kind === "stopped") return false;
      try {
        chat.approve(cardId, reading);
      } catch {
        // what failed may hold the card's words, so it's reported nowhere: the card says the yes didn't go
      }
      const after = view(cardId);
      return after === undefined || (after.answer.kind === "sending" && after.answer.decision === "approve");
    },
    decline: (cardId) => chat.decline(cardId),
    revise: (cardId, edit) => chat.revise(cardId, edit),
  };
  ports.set(chat, port);
  return port;
}

/** How long before the ask's time runs out a held yes goes, so it arrives in time. */
export const SEND_BEFORE = 2000;

/** How long after its time a window's timer may run and the yes still go: past that the device was asleep, and nobody saw the window out. */
export const LATE = 10_000;

export type HeldYes = { until: number; seconds: number };

/** Why a yes that was pressed never went: the card read otherwise by then, or its window closed long before anything could run. */
export type Dropped = "changed" | "late";

type HeldState = {
  held: Readonly<Record<string, HeldYes>>;
  notSigned: Readonly<Record<string, true>>;
  dropped: Readonly<Record<string, Dropped>>;
};

export const useHeld = create<HeldState>()(() => ({ held: {}, notSigned: {}, dropped: {} }));

let owner: ApprovalPort | null = null;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** What a card said when its yes was pressed: the words this device wrote for it, how long it stood, and the chat's name for that reading. */
type Pressed = { words: ApprovalWords | undefined; expires: number; reading: string | undefined };
const pressed = new Map<string, Pressed>();

function sameWords(a: ApprovalWords, b: ApprovalWords): boolean {
  if (a === b) return true;
  return (
    a.kind === b.kind &&
    a.ask === b.ask &&
    a.account === b.account &&
    a.body === b.body &&
    a.rows.length === b.rows.length &&
    a.rows.every((row, i) => row.label === b.rows[i]?.label && row.value === b.rows[i]?.value)
  );
}

/** Whether the card still says what it said when the yes was pressed, word for word, with the same time limit. */
function saysTheSame(was: Pick<Pressed, "words" | "expires">, view: ApprovalView): boolean {
  return was.words !== undefined && view.words !== undefined && was.expires === view.expires && sameWords(was.words, view.words);
}

function drop(cardId: string, why: Dropped) {
  useHeld.setState((s) => ({ dropped: { ...s.dropped, [cardId]: why } }));
}

function without<T>(record: Readonly<Record<string, T>>, key: string): Readonly<Record<string, T>> {
  if (!(key in record)) return record;
  const { [key]: _gone, ...rest } = record;
  return rest;
}

/** Lets every held yes go unsent: the chat they were pressed in is gone, or another has taken its place. */
export function dropHeld(port: ApprovalPort | null = null) {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  pressed.clear();
  owner = port;
  useHeld.setState({ held: {}, notSigned: {}, dropped: {} });
}

/**
 * Whose yeses these are from now on: the chat on screen. What was held for another (the one signed out of) is let go unsent; the same chat
 * coming back (Chat left and opened again inside a window) keeps what it holds.
 */
export function heldFor(port: ApprovalPort | null) {
  if (owner !== port) dropHeld(port);
}

/** The yes goes, for the reading it was given to. One the chat wouldn't sign because the card is no longer that reading's says it changed. */
function send(port: ApprovalPort, cardId: string, reading: string | undefined) {
  const signed = port.approve(cardId, reading);
  if (!signed && port.view(cardId)?.reading !== reading) {
    useHeld.setState((s) => ({ notSigned: without(s.notSigned, cardId) }));
    return drop(cardId, "changed");
  }
  useHeld.setState((s) => ({ notSigned: signed ? without(s.notSigned, cardId) : { ...s.notSigned, [cardId]: true } }));
}

/**
 * The window closed: the yes goes, if the card still waits for one in the chat it was pressed in, still says what it said when the yes
 * was pressed, and the window closed when it said it would. Otherwise nothing is signed.
 */
function release(port: ApprovalPort, cardId: string) {
  timers.delete(cardId);
  const held = useHeld.getState().held[cardId];
  const was = pressed.get(cardId);
  if (owner !== port || held === undefined) return;
  pressed.delete(cardId);
  useHeld.setState((s) => ({ held: without(s.held, cardId) }));
  const view = port.view(cardId);
  if (!view || view.answer.kind === "sending") return;
  if (was === undefined || !saysTheSame(was, view)) return drop(cardId, "changed");
  if (Date.now() - held.until > LATE) return drop(cardId, "late");
  send(port, cardId, was.reading);
}

/**
 * The card's yes was pressed: it goes after `windowMs`, unless Undo comes first. A card that isn't open, can't be read here, already has an
 * answer on its way, or already holds a yes takes no other. `seen` is the card as it was on screen when pressed: one that reads otherwise
 * by now (it changed in the moment before the press landed) takes no yes from that press.
 */
export function holdYes(port: ApprovalPort, cardId: string, windowMs: number, seen?: ApprovalView) {
  heldFor(port);
  const now = Date.now();
  const view = port.view(cardId);
  if (!view || view.words === undefined || view.answer.kind === "sending" || cardId in useHeld.getState().held) return;
  useHeld.setState((s) => ({ notSigned: without(s.notSigned, cardId), dropped: without(s.dropped, cardId) }));
  if (seen !== undefined && !saysTheSame(seen, view)) return drop(cardId, "changed");
  // the reading the press was given to: the drawn card's, which the chat checks against what it holds when the yes goes
  const reading = (seen ?? view).reading;
  const until = Math.min(now + windowMs, view.expires - SEND_BEFORE);
  if (until <= now) {
    send(port, cardId, reading);
    return;
  }
  pressed.set(cardId, { words: view.words, expires: view.expires, reading });
  useHeld.setState((s) => ({ held: { ...s.held, [cardId]: { until, seconds: Math.max(1, Math.round((until - now) / 1000)) } } }));
  timers.set(
    cardId,
    setTimeout(() => release(port, cardId), until - now),
  );
}

/** "Send now" on a held yes's receipt: the same yes, without the rest of the wait. Only a yes already held goes this way. */
export function sendHeldNow(port: ApprovalPort, cardId: string) {
  if (owner !== port || !(cardId in useHeld.getState().held)) return;
  const timer = timers.get(cardId);
  if (timer !== undefined) clearTimeout(timer);
  release(port, cardId);
}

/**
 * The app is going to the background, where this window's timer may not run until the person comes back, if ever: every yes held goes
 * now, the same way "Send now" sends one. The person pressed each of them; leaving only gives up the rest of the time to take it back.
 */
export function sendHeldOnLeaving() {
  const port = owner;
  if (port === null) return;
  for (const cardId of Object.keys(useHeld.getState().held)) sendHeldNow(port, cardId);
}

/** A window longer than this offers "Send now" beside Undo: the long one is there for a screen reader's pace, and nobody else should have to sit through it. */
export const LONG_WINDOW = 10_000;

/** Undo: the yes is taken back before anything was signed or sent, and the card waits again. */
export function undoYes(cardId: string) {
  const timer = timers.get(cardId);
  if (timer !== undefined) clearTimeout(timer);
  timers.delete(cardId);
  pressed.delete(cardId);
  useHeld.setState((s) => ({ held: without(s.held, cardId) }));
}

/** "Not now": the card is declined at once. One whose answer is already on its way takes no other, and a held yes for it never goes. */
export function declineNow(port: ApprovalPort, cardId: string) {
  heldFor(port);
  const view = port.view(cardId);
  if (!view || view.answer.kind === "sending") return;
  undoYes(cardId);
  useHeld.setState((s) => ({ notSigned: without(s.notSigned, cardId), dropped: without(s.dropped, cardId) }));
  port.decline(cardId);
}

/**
 * Lets go, at once, each yes held for a card that no longer reads as it did when pressed (it changed, another came under its id, or this
 * device can no longer read it). Such a yes is never signed when its window closes; let go now, the card says so now, instead of saying
 * for the rest of the window that a yes is on its way.
 */
export function keepOnlyAsPressed(port: ApprovalPort) {
  if (owner !== port) return;
  for (const cardId of Object.keys(useHeld.getState().held)) {
    const view = port.view(cardId);
    // one no longer open is forgotten by keepOnlyOpen, and one already answered takes nothing more when its window closes
    if (!view || view.answer.kind === "sending") continue;
    const was = pressed.get(cardId);
    if (was !== undefined && saysTheSame(was, view) && view.reading === was.reading) continue;
    undoYes(cardId);
    drop(cardId, "changed");
  }
}

/** Forgets what was kept for cards that are no longer open: a held yes for one never goes. */
export function keepOnlyOpen(open: ReadonlySet<string>) {
  const { held, notSigned, dropped } = useHeld.getState();
  for (const cardId of Object.keys(held)) if (!open.has(cardId)) undoYes(cardId);
  const stale = [...Object.keys(notSigned), ...Object.keys(dropped)].some((cardId) => !open.has(cardId));
  const kept = <T>(record: Readonly<Record<string, T>>) => Object.fromEntries(Object.entries(record).filter(([cardId]) => open.has(cardId)));
  if (stale) useHeld.setState((s) => ({ notSigned: kept(s.notSigned), dropped: kept(s.dropped) }));
}
