// `node:timers/promises` for the driver in a service worker: the one function it takes from it.
export function setTimeout<T = void>(ms: number, value?: T): Promise<T> {
  return new Promise((resolve) => globalThis.setTimeout(() => resolve(value as T), ms));
}
