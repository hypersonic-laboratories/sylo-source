/**
 * Links that wait for the navigator. expo-router queues every `router.push/replace/navigate` and runs the queue from the navigation container's
 * mount effect. Android mounts the screens again when the text size changes, the JS side staying as it was: the session is already loaded, so the entry's
 * redirect is queued in the container's very first commit, and the queue runs before the navigator is ready and throws "Attempted to navigate before
 * mounting the Root Layout component", which is a white screen. (A cold start loads the session first, so the redirect always came later.) So the queue
 * keeps what it holds until the navigator says it is ready, then runs it as it would have.
 */

/** The part of expo-router's routing queue this touches (expo-router/build/global-state/routingQueue). */
export interface LinkQueue {
  queue: unknown[];
  readonly subscribers: Set<() => void>;
  run(ref: { readonly current: unknown }): void;
}

/** How long to wait before looking at the navigator again. */
export const HELD_LINK_RETRY_MS = 32;

/**
 * Installs the wait on `queue`, once: `run` does nothing while links are queued, its container is mounted and `isReady()` says the navigator is not (the very
 * check that throws), and looks again soon. A container that is gone is left to expo-router, which drops what is queued for it. An empty queue runs as it did:
 * `run` is what gives the queue a new identity, which is how the next link wakes the container's effect.
 */
export function holdLinksUntilReady(queue: LinkQueue, isReady: () => boolean, retryMs = HELD_LINK_RETRY_MS): void {
  const run = queue.run.bind(queue);
  let waiting: ReturnType<typeof setTimeout> | undefined;
  queue.run = (ref) => {
    // an empty queue always runs: that is what gives the queue a new identity, which is how the next link wakes the container's effect
    if (queue.queue.length === 0 || ref.current === null || ref.current === undefined || isReady()) {
      run(ref);
      return;
    }
    if (waiting !== undefined) {
      return;
    }
    waiting = setTimeout(() => {
      waiting = undefined;
      // a new array wakes the container's effect (it runs when the queue's identity changes); with the container ready by now it runs what waited
      queue.queue = [...queue.queue];
      for (const wake of [...queue.subscribers]) {
        wake();
      }
    }, retryMs);
  };
}
