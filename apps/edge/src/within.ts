// A wait with an end, for a call into something that may never answer: what awaits it then fails, instead of waiting with it forever.
import { STORAGE_SYNC_MS } from "./object-limits.ts";

/**
 * `work`, or a rejection once it has waited `ms`: for a call into something that may never answer (a phone call's object, a storage write's
 * confirmation), so what awaits it ends, and fails, instead of waiting with it.
 */
export function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new TimedOut(what, ms)), ms);
  });
  return Promise.race([work, late]).finally(() => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  });
}

/** A wait `within` gave up on: what it was and how long it waited, never anything it carried. */
export class TimedOut extends Error {
  readonly what: string;
  readonly ms: number;

  constructor(what: string, ms: number) {
    super(`${what} did not answer within ${ms} ms`);
    this.name = "TimedOut";
    this.what = what;
    this.ms = ms;
  }
}

/** `storage.sync()`, failing once it has waited `STORAGE_SYNC_MS`: a write whose confirmation never comes holds up nothing after it. */
export function synced(storage: Pick<DurableObjectStorage, "sync">): Promise<void> {
  return within(storage.sync(), STORAGE_SYNC_MS, "storage.sync");
}

/**
 * `target` with each of its calls that answers later held to `ms`: for a stub of another object (a phone call's), whose calls otherwise wait
 * as long as that object does. Its other properties are its own.
 */
export function answering<T extends object>(target: T, ms: number, what: string): T {
  return new Proxy(target, {
    get(object, key) {
      const value: unknown = Reflect.get(object, key);
      if (typeof value !== "function" || typeof key !== "string") {
        return value;
      }
      return (...args: unknown[]): unknown => {
        const result: unknown = Reflect.apply(value, object, args);
        return isThenable(result) ? within(Promise.resolve(result), ms, `${what}.${key}`) : result;
      };
    },
  });
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (typeof value === "object" || typeof value === "function") && value !== null && typeof (value as { then?: unknown }).then === "function";
}
