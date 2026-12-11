/**
 * A read or an op asked while the connection is coming back waits for it (client protocol, rule 444). The phone lets go of its connection in the
 * background and reconnects on every return, and a screen drawn from what the device kept (the Library, a card) asks for bodies in that gap: refused
 * at once, a picture said "Couldn't load" though nothing was wrong, and nothing asked again. One rule for every read and op of documents and Files.
 *
 *   if (!(await untilOpen(chat, () => chat.takesDocuments))) return refused;   // open now, or once it is back; false when it isn't coming back
 *   const stop = onOpen(chat, () => chat.takesDocuments, retry);               // each time it opens again, from now on
 */
import type { ChatStore } from "./store.ts";

type Watched = Pick<ChatStore, "subscribe" | "getSnapshot">;

/** How long a read waits for a connection on its way back before it is refused as it would have been. */
export const REOPEN_MS = 20_000;

/** Whether the connection is on its way back: connecting, or waiting to try again. Stopped or signed out is not. */
function comingBack(chat: Watched): boolean {
  const { isOpen, status } = chat.getSnapshot();
  return !isOpen && (status.kind === "connecting" || status.kind === "retrying");
}

/**
 * True when `takes` holds now, or comes to hold within `waitMs` while the connection is on its way back; false at once for one that isn't
 * coming back, when the wait runs out, when it stops coming back, or when `signal` aborts.
 */
export function untilOpen(chat: Watched, takes: () => boolean, waitMs = REOPEN_MS, signal?: AbortSignal): Promise<boolean> {
  if (takes()) {
    return Promise.resolve(true);
  }
  if (signal?.aborted || !comingBack(chat)) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    let over = false;
    let unsubscribe = (): void => undefined;
    const finish = (open: boolean): void => {
      if (over) {
        return;
      }
      over = true;
      clearTimeout(timer);
      unsubscribe();
      signal?.removeEventListener("abort", abort);
      resolve(open);
    };
    const abort = (): void => finish(false);
    const timer = setTimeout(abort, waitMs);
    signal?.addEventListener("abort", abort);
    unsubscribe = chat.subscribe(() => {
      if (takes()) {
        finish(true);
      } else if (!comingBack(chat)) {
        finish(false);
      }
    });
  });
}

/** Calls `opened` each time `takes` comes to hold after not holding (the connection opened, or opened again), until the returned stop. */
export function onOpen(chat: Pick<ChatStore, "subscribe">, takes: () => boolean, opened: () => void): () => void {
  let was = takes();
  return chat.subscribe(() => {
    const now = takes();
    if (now && !was) {
      opened();
    }
    was = now;
  });
}
