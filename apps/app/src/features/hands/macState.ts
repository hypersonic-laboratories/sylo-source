/**
 * The desktop window's own pieces of Computer use, decided here (pure: no React, no bridge, no storage).
 *
 *   offersSetup({ here, state, answered, progress, open, over })   whether setup opens by itself: once after sign-in, and again where it was left
 *   macRow(state, progress)                                        the sidebar's "This Mac" row: Set up · Ready · Needs permission · Paused
 *
 * Only a Mac has hands: on Windows and Linux the host answers that it has none (`state` null), as a phone and a browser tab do, so neither
 * shows anything there.
 */
import type { HandsState } from "@/core/desktop/hands-commands";

import { isSetUp, type Lack, lacks } from "./model";
import { inProgress, type SetupProgress } from "./setup-progress";

/**
 * The person's answer to the offer on this Mac: "later" (Not now, or setup closed before its end) or "setUp" (they went on, or came back to it).
 * Either way the first offer isn't made again; only "setUp" lets a page setup was left on reopen by itself.
 */
export type FirstRunAnswer = "later" | "setUp";

export function isFirstRunAnswer(value: unknown): value is FirstRunAnswer {
  return value === "later" || value === "setUp";
}

/**
 * Whether setup left part-way opens again by itself: when the app was quit, or macOS made it reopen for a permission, the person was still in
 * it ("setUp"). A person who closed it part-way ("later") is not pulled back at every launch; the sidebar row's Continue setup is the way in.
 */
export function comesBack(answered: FirstRunAnswer | undefined, progress: SetupProgress | undefined): boolean {
  return inProgress(progress) && answered !== "later";
}

/**
 * Whether setup opens by itself now. Once per Mac, after sign-in (`open`: the app is open to someone signed in and past onboarding), in a
 * window that may have Computer use (`here`: the build's flag and the desktop window) on a Mac whose host answered with hands, never set up
 * or linked, and only while nothing else is over the page (`over`: Settings or a dialog is open). Setup left part-way (`progress`: the
 * person quit, or macOS made Sylo reopen for a permission) comes back on its own, to the page it was left on (`comesBack`).
 */
export function offersSetup(input: {
  here: boolean;
  state: HandsState | null | undefined;
  answered: FirstRunAnswer | undefined;
  progress?: SetupProgress | undefined;
  open: boolean;
  over: boolean;
  /** Your Sylo's greeting is still to come (`greetingPending`): the first offer waits for it, so the app opens on Sylo, not on a dialog. */
  greeting?: boolean;
}): boolean {
  const { here, state, answered, progress, open, over, greeting = false } = input;
  if (!here || !open || over) return false;
  if (!state) return false;
  if (comesBack(answered, progress)) return true;
  if (answered !== undefined || greeting) return false;
  return !isSetUp(state) && !state.linked;
}

/** The longest the offer waits for a greeting that does not come (it was refused, or the connection is down): then the offer is made anyway. */
export const GREETING_WAIT_MAX_MS = 120_000;

/**
 * Whether the opening is still to play: the greeting is being asked for on this device (`due`, since `dueAt`) and your Sylo has said nothing in the
 * chat yet (`spoke`), for no longer than `GREETING_WAIT_MAX_MS`. A device that never hatched an egg (an existing tester's, a second device) has
 * no greeting due, so nothing waits there.
 */
export function greetingPending(input: { due: boolean; dueAt: number | null; spoke: boolean; now: number }): boolean {
  const { due, dueAt, spoke, now } = input;
  return due && !spoke && (dueAt === null || now - dueAt < GREETING_WAIT_MAX_MS);
}

/**
 * The row's state, where it goes, and what is missing: setup's dialog or Computer use in Settings (where
 * a fix is made). `lacks` is set for Needs permission and names what; `resumes` for Set up, when setup was left part-way.
 */
export type MacRow =
  | { kind: "setUp"; opens: "setup"; resumes: boolean }
  | { kind: "ready"; opens: "settings" }
  | { kind: "needsPermission"; opens: "settings"; lacks: readonly Lack[] }
  | { kind: "paused"; opens: "settings" };

/**
 * The sidebar's row, or null where this window has no hands (or hasn't heard from the Mac yet). Paused says so first: nothing else matters
 * until it resumes. Then a permission missing on a Mac that is set up and linked. Then not set up (nothing chosen and setup not finished, or not
 * linked: setup links it). Then a permission missing, as
 * macOS says right now (`lacks`: never a memory of an earlier reading, so a grant shows at once and the row never outlives it). Otherwise
 * ready, which opens Computer use too (its activity is on that page).
 */
export function macRow(state: HandsState | null | undefined, progress?: SetupProgress): MacRow | null {
  if (!state) return null;
  if (state.paused) return { kind: "paused", opens: "settings" };
  const resumes = inProgress(progress);
  const missing = lacks(state);
  // A Mac already set up and linked that lost a permission says so, even if the person reran setup and closed it part-way: a fix needed
  // now outranks Continue setup.
  if (state.linked && isSetUp(state) && missing.length) return { kind: "needsPermission", opens: "settings", lacks: missing };
  if (resumes || !state.linked || (!isSetUp(state) && progress !== "finished")) return { kind: "setUp", opens: "setup", resumes };
  if (missing.length) return { kind: "needsPermission", opens: "settings", lacks: missing };
  return { kind: "ready", opens: "settings" };
}

/** How the Mac stands with your Sylo, as the dot says it: connected, trying again by itself, or not connecting (the app needs an update). */
export type MacLink = "online" | "reconnecting" | "offline";

/**
 * The sidebar dot: null for a Mac that is not linked (the row says Set up; there is nothing to be online to). A linked Mac whose connection is
 * opening or waiting to try again reads "reconnecting", because it does so by itself and the person has nothing to do; only a Mac that will not
 * connect (an app that needs an update) reads offline.
 */
export function macLink(state: Pick<HandsState, "linked" | "connection"> | null | undefined): MacLink | null {
  if (!state?.linked) return null;
  switch (state.connection) {
    case "connected":
      return "online";
    case "outdated":
      return "offline";
    default:
      return "reconnecting";
  }
}

/** The name a Mac goes by in its own window: what the person named its device, else the name System Settings gives it, else "This Mac". */
export function macName(
  state: Pick<HandsState, "computerName" | "machine"> | null | undefined,
  names: ReadonlyMap<string, string> | undefined,
  fallback: string,
): string {
  const named = state?.machine === undefined ? undefined : names?.get(state.machine);
  return named ?? state?.computerName ?? fallback;
}

/** A link that is down for less than this isn't shown: a reconnect after a server restart or a blip takes well under it and needs no word. */
export const RECONNECT_GRACE_MS = 2000;

/**
 * The link as the row shows it: "reconnecting" only once the link has been down for RECONNECT_GRACE_MS; before that it still reads as it did
 * (online), so a 300 ms reconnect never flashes. Offline (an app that must update) and a Mac not linked show at once.
 */
export interface LinkGrace {
  set(link: MacLink | null): void;
  stop(): void;
}

export function watchLinkGrace(
  show: (link: MacLink | null) => void,
  timers: { after(fn: () => void, ms: number): unknown; cancel(handle: unknown): void } = {
    after: (fn, ms) => setTimeout(fn, ms),
    cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  },
  ms: number = RECONNECT_GRACE_MS,
): LinkGrace {
  let shown: MacLink | null | undefined;
  let held: unknown;
  const emit = (link: MacLink | null) => {
    if (link !== shown) {
      shown = link;
      show(link);
    }
  };
  const drop = () => {
    if (held !== undefined) timers.cancel(held);
    held = undefined;
  };
  return {
    set: (link) => {
      if (link !== "reconnecting" || shown === undefined || shown === null || shown === "offline") {
        drop();
        emit(link);
        return;
      }
      // Already showing reconnecting: it stays. Showing online: wait out the grace before saying so.
      if (shown === "online" && held === undefined) {
        held = timers.after(() => {
          held = undefined;
          emit("reconnecting");
        }, ms);
      }
    },
    stop: drop,
  };
}
