// A code the Sylo extension on this Mac handed to the app's host (the host's `join` message) reaches the pairing screens here. The window asks the
// host for it about every 1.5 seconds while this device is signed in on the account, and hands what it takes over as a scanned QR's code is
// handed over (core/pairing/handoff.ts: memory only, never a route's address), marked as the extension's, and opens the pairing screen, whose
// sheet ("Use Chrome on this computer?") the person answers with their presence key. Nothing here approves anything.
//
// Asking the host is also the app's heartbeat (the host tells the extension whether the app is running by it), so it goes on while a sheet is up and
// only while this device is signed in: a window that can't approve is "not running" to the extension, which then shows its QR instead.
//
// One sheet at a time: a code taken while a pairing is under way or a sheet is up waits here (a newer code replaces it) and is handed over only
// after that pairing is over, a minute at most; a code is never handed over while another waits to be taken by a screen.
//
// The order of things never matters. A code handed over that no screen has taken yet is looked after: a screen that has opened since is told to take
// it, and where none has, the screen is opened again, until a screen takes it or it goes stale. The extension offers the same code again every few
// seconds while it lives (extension/src/pair-host.ts), so one that went stale unshown comes round again; a code a screen did take is remembered for
// two minutes, so its offers that are still on the way open nothing a second time. A host that does not answer is not waited for.
import { readCode } from "@sylo/protocol/pairing-code";

import type { Hands, Refused } from "./hands-commands.ts";

export const JOIN_EVERY_MS = 1500;
/** A code taken but not yet shown is dropped after this long: the extension's codes stop working in under a minute. */
export const JOIN_HOLD_MS = 45_000;
/** A code handed over that no screen took in this long is dropped, so a screen that never opened doesn't hold the next code back. */
export const HANDED_STALE_MS = 20_000;
/** A code handed over that no screen has taken opens the screen again after this long. */
export const REOPEN_MS = 4000;
/** A code a screen took is remembered this long, so the extension's repeats of it open nothing. */
export const CONSUMED_MS = 120_000;
/** A host that has not answered an ask in this long is asked again, on top of it. */
export const ASK_STUCK_MS = 60_000;
/** The host's answer is waited for this long; then the look is over and the next one goes on. */
export const TAKE_WAIT_MS = 5000;

export type JoinPlace = { readonly place: "busy" | "none" } | { readonly place: "screen"; readonly screen: { takeHanded(): void } };

export interface JoinPollOptions {
  readonly hands: Pick<Hands, "takeJoin">;
  /** Whether this device is signed in on the account (it can approve). */
  readonly signedIn: () => boolean;
  /** Where a code is to go now (core/pairing/open-approvers.ts). */
  readonly place: () => JoinPlace;
  /** Hands the code to the pairing screens, marked as the extension's. */
  readonly hand: (code: string, computer?: string) => void;
  /** Whether a handed code waits to be taken, and drops it. */
  readonly hasHanded: () => boolean;
  readonly dropHanded: () => void;
  /** Opens the pairing screen (the router's `/p`). */
  readonly open: () => void;
  /** The browser's host woke this running app (a sign-in waits on the Vault): the app connects to your Sylo now if it is not connected. */
  readonly wake?: () => void;
  readonly now?: () => number;
  /** Runs `act` after `ms`; the returned function cancels it. */
  readonly later?: (act: () => void, ms: number) => () => void;
}

/** What a look at the host comes to when it takes too long to answer: nothing this time, and the poll goes on. */
const NO_ANSWER: Refused = Object.freeze({ ok: false, code: "unavailable" });

export interface JoinPoll {
  stop(): void;
}

function laterByTimer(act: () => void, ms: number): () => void {
  const timer = setTimeout(act, ms);
  return () => clearTimeout(timer);
}

export function startJoinPoll(options: JoinPollOptions): JoinPoll {
  const now = options.now ?? Date.now;
  const later = options.later ?? laterByTimer;
  let stopped = false;
  let cancel: (() => void) | undefined;
  // a code taken and not shown yet
  let pending: { readonly code: string; readonly computer?: string; readonly at: number } | undefined;
  // since when a handed code has waited, ours or another's
  let handedSince: number | undefined;
  // the code we handed over, until a screen takes it or it goes stale, and when the screen was last opened for it
  let handedCode: string | undefined;
  let openedAt: number | undefined;
  // whether the screen was opened a second time for it: once is all, so a page that cannot take it is not gone back to for ever
  let reopened = false;
  // whether the last ask of the host has not answered yet: another is not started on top of it
  let askedAt: number | undefined;
  // the codes a screen took, with when
  const consumed = new Map<string, number>();

  // Hands `code` over and opens the screen; true once it did. Nothing opens while a pairing is under way (the code then waits), and a router
  // that isn't up yet leaves it for the next look.
  const deliver = (code: string, computer: string | undefined): boolean => {
    const where = options.place();
    if (where.place === "busy") {
      return false;
    }
    try {
      options.hand(code, computer);
      if (where.place === "screen") {
        where.screen.takeHanded();
      } else {
        options.open();
      }
      handedSince = now();
      handedCode = code;
      openedAt = where.place === "screen" ? undefined : now();
      reopened = false;
      return true;
    } catch {
      options.dropHanded();
      return false;
    }
  };

  // A code of ours that no screen has taken yet: a screen open now takes it, and with none open the screen is opened again after a while.
  const lookAfterHanded = (): void => {
    if (handedCode === undefined) {
      return;
    }
    try {
      const where = options.place();
      if (where.place === "screen") {
        where.screen.takeHanded();
      } else if (where.place === "none" && !reopened && (openedAt === undefined || now() - openedAt >= REOPEN_MS)) {
        openedAt = now();
        reopened = true;
        options.open();
      }
    } catch {
      // the router is not up: the next look tries again
    }
  };

  // Whether a handed code still waits for a screen to take it (a second would replace it, so it is not handed over now); one no screen took is dropped.
  // The code we handed is no longer waiting, because a screen took it or because none did in time: its repeats are the same code.
  const finishHanded = (): void => {
    if (handedCode !== undefined) {
      consumed.set(handedCode, now());
    }
    handedCode = undefined;
    handedSince = undefined;
    openedAt = undefined;
  };

  const handedWaits = (help: boolean): boolean => {
    if (!options.hasHanded()) {
      finishHanded();
      return false;
    }
    handedSince ??= now();
    if (now() - handedSince < HANDED_STALE_MS) {
      if (help) {
        lookAfterHanded();
      }
      return true;
    }
    options.dropHanded();
    finishHanded();
    return false;
  };

  const deliverPending = (): void => {
    if (pending !== undefined && !handedWaits(false) && deliver(pending.code, pending.computer)) {
      pending = undefined;
    }
  };

  const taken = async (): ReturnType<Hands["takeJoin"]> => {
    // a host that has not answered the last ask is not asked again on top of it (each ask is a call waiting in the host)
    if (askedAt !== undefined && now() - askedAt < ASK_STUCK_MS) {
      return NO_ANSWER;
    }
    const mine = now();
    askedAt = mine;
    const ask = options.hands.takeJoin();
    const answered = () => {
      if (askedAt === mine) {
        askedAt = undefined;
      }
    };
    void ask.then(answered, answered);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<Refused>((resolve) => {
      timer = setTimeout(() => resolve(NO_ANSWER), TAKE_WAIT_MS);
    });
    try {
      return await Promise.race([ask, late]);
    } finally {
      clearTimeout(timer);
    }
  };

  // Whether `code` is one a screen took lately, or the one that waits here already: the extension offers a code again every few seconds.
  const isRepeat = (code: string): boolean => {
    for (const [old, at] of consumed) {
      if (now() - at >= CONSUMED_MS) {
        consumed.delete(old);
      }
    }
    return consumed.has(code) || code === pending?.code || (code === handedCode && options.hasHanded());
  };

  // What the host gave: a code that reads and is not a repeat waits to be handed over.
  const accept = (answer: Awaited<ReturnType<Hands["takeJoin"]>>): void => {
    if (!answer.ok) {
      // a window with no hands never has a join
      stopped ||= answer.code === "unsupported";
      return;
    }
    if (answer.wake === true) {
      try {
        options.wake?.();
      } catch {
        // a wake that can't be acted on must not keep a code from being handed over
      }
    }
    if (answer.code === undefined || !readCode(answer.code).ok || !options.signedIn() || isRepeat(answer.code)) {
      return;
    }
    pending = { code: answer.code, ...(answer.computer === undefined ? {} : { computer: answer.computer }), at: now() };
    deliverPending();
  };

  const look = async (): Promise<void> => {
    if (!options.signedIn()) {
      pending = undefined;
      return;
    }
    if (pending !== undefined && now() - pending.at >= JOIN_HOLD_MS) {
      pending = undefined;
    }
    // a handed code is looked after first, on every look, with a code waiting or none; then a waiting one goes over
    handedWaits(true);
    deliverPending();
    accept(await taken());
  };

  const next = (): void => {
    if (stopped) {
      return;
    }
    cancel = later(() => {
      look()
        .catch(() => undefined)
        .finally(next);
    }, JOIN_EVERY_MS);
  };
  next();

  return {
    stop: () => {
      stopped = true;
      cancel?.();
    },
  };
}
