/**
 * The waiting page's ear for the computer signing in: while the page is open, it asks the backend for the newest join notice
 * now and every 20 seconds after (backend API spec, rules 154 and 156; core/pairing/join-notice.ts `JoinAskWatch`), as the desktop app does,
 * so the page can say the computer signed in and is asking to join. A phone hears the same ask as a push too, but a push doesn't reach a page
 * that is open, and a browser has no push.
 *
 * What it tells is only that a device signed in to the account and showed its code: the notice names no device, no pairing and no place, and
 * approving still takes the code the computer shows and the person's presence here (Approve.tsx). An ask counts when it was made no earlier
 * than five minutes before the person said they set the computer up ("I did it"): the computer may sign in just before they come back to say
 * so. Once heard, the page keeps saying it for as long as it is open, since the computer stays signed in; nothing of it is kept on the device.
 */
import { JOIN_NOTICE_MS } from "@sylo/protocol/api/routes";
import { JoinAskWatch, type NewestAsk } from "../../../core/pairing/join-notice.ts";

/** How long before "I did it" an ask still reads as the computer's: an ask's own life (rule 156). */
export const SIGNED_IN_EARLY_MS = JOIN_NOTICE_MS;

/** Whether an ask made at `at` (the backend's clock) reads as the computer the person set up at `setUpAt` signing in; null: any ask. */
export function askCounts(at: number, setUpAt: number | null): boolean {
  return setUpAt === null || at >= setUpAt - SIGNED_IN_EARLY_MS;
}

export interface SignInWatchInput {
  /** `get_join_notice`: the newest ask the backend answers. */
  readonly newest: () => Promise<NewestAsk>;
  readonly setUpAt: number | null;
  /** Told once, with the ask's time, when the computer signed in. */
  readonly signedIn: (at: number) => void;
  readonly now?: () => number;
  readonly every?: number;
  readonly later?: (act: () => void, ms: number) => () => void;
}

/** Listens until the computer signs in, or until stopped (the page closed); answers what stops it. Tells `signedIn` at most once. */
export function watchSignIn(input: SignInWatchInput): () => void {
  let told = false;
  const watch = new JoinAskWatch({
    newest: input.newest,
    heard: (at) => {
      if (told || !askCounts(at, input.setUpAt)) return;
      told = true;
      // stopped once this look has scheduled its next, so that one is cancelled too
      queueMicrotask(() => watch.stop());
      input.signedIn(at);
    },
    ...(input.now === undefined ? {} : { now: input.now }),
    ...(input.every === undefined ? {} : { every: input.every }),
    ...(input.later === undefined ? {} : { later: input.later }),
  });
  watch.start();
  return () => watch.stop();
}
