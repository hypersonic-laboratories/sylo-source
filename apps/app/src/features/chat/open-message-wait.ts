/**
 * Waits for the chat's connection to be open. A notification tapped as the app comes back to the front finds the connection still being made:
 * the read of the message it names is then made once the connection is up, not given up as offline at once.
 */

/** The part of the core chat this waits on: its snapshot and a way to hear it change. */
export type OpenWatch = {
  readonly getSnapshot: () => { readonly isOpen: boolean };
  readonly subscribe: (listener: () => void) => () => void;
};

/** How long a tap waits for the connection before the person is told the message can't be opened now. */
export const CONNECT_WAIT_MS = 30_000;

/** True once `chat`'s connection is open (at once when it is), false after `ms` without it. */
export function waitForOpen(chat: OpenWatch, ms: number = CONNECT_WAIT_MS): Promise<boolean> {
  if (chat.getSnapshot().isOpen) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    let stop = () => {};
    const timer = setTimeout(() => {
      stop();
      resolve(false);
    }, ms);
    stop = chat.subscribe(() => {
      if (!chat.getSnapshot().isOpen) return;
      clearTimeout(timer);
      stop();
      resolve(true);
    });
  });
}

/**
 * Calls `done` once the chat has had `ms` to catch up with its history, counted from when its connection is open: a tap that starts the app finds
 * the connection still being made, and the history cannot arrive before it. Gives up on the connection after `CONNECT_WAIT_MS`. Returns the way to stop.
 */
export function afterSyncWait(chat: OpenWatch | undefined, ms: number, done: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopListening = () => {};
  const start = () => {
    stopListening();
    clearTimeout(giveUp);
    clearTimeout(timer);
    timer = setTimeout(done, ms);
  };
  const giveUp = setTimeout(start, CONNECT_WAIT_MS);
  if (chat === undefined || chat.getSnapshot().isOpen) start();
  else {
    stopListening = chat.subscribe(() => {
      if (chat.getSnapshot().isOpen) start();
    });
  }
  return () => {
    stopListening();
    clearTimeout(giveUp);
    clearTimeout(timer);
  };
}
