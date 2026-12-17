// One key in the device's store whose writes and deletes keep the order they were asked in, whichever store object asks (the sign-in page
// and the session each open the device's one store). Each namespace (`DeviceStore.space`) has an order of its own: the install may move to
// another server's, and neither's sign-in or sign-out may land in the other. Each write takes its turn after the one before it, but holds the next for at most
// TURN_MS: a secure store that never answers one write must not keep a sign-out from happening for the rest of the app's run. A write that
// lands after a later one was asked for (its turn ran out, or it ran long) puts back what was asked for last, and does again while more is
// asked meanwhile, so it can neither bring back a value deleted after it nor write over a newer one.
import type { DeviceStore } from "./device-store.ts";

/** How long one write holds the next: above the sign-in's own wait for its keep (signin/flow.ts, KEEP_MS). */
export const TURN_MS = 5000;

export type OrderedKey = {
  /** Writes `value`, or deletes the key for `undefined`, in its turn. Settles as the store's own write does, however long that takes. */
  write(store: DeviceStore, value: string | undefined): Promise<void>;
};

type Order = { queue: Promise<void>; asked: number; latest: string | undefined };

export function orderedKey(key: string): OrderedKey {
  const orders = new Map<string | undefined, Order>();
  const apply = (store: DeviceStore, value: string | undefined) => (value === undefined ? store.delete(key) : store.set(key, value));
  return {
    write(store, value) {
      const order = orders.get(store.space) ?? { queue: Promise.resolve(), asked: 0, latest: undefined };
      orders.set(store.space, order);
      order.asked += 1;
      const mine = order.asked;
      order.latest = value;
      const turn = order.queue.then(async () => {
        try {
          await apply(store, value);
        } finally {
          // asked for since: what was asked for last goes back, until nothing more is asked while it's written
          for (let seen = mine; seen !== order.asked; ) {
            seen = order.asked;
            await apply(store, order.latest).catch(() => undefined);
          }
        }
      });
      order.queue = heldAtMost(turn, TURN_MS);
      return turn;
    },
  };
}

/** Settles when `work` does or after `ms`, whichever is first; never rejects. */
function heldAtMost(work: Promise<void>, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    work.then(done, done);
  });
}
