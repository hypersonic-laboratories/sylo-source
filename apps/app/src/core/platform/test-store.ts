// For tests only: a device store as slow as a phone's Keychain, whose writes a test holds and releases, so a read finishing meanwhile
// writes after one already under way, as on a phone.
import { type DeviceStore, memoryStore } from "./device-store.ts";

export interface HeldStore {
  readonly store: DeviceStore;
  /** Holds every write from now on; resolves once the first of them waits. */
  hold(): Promise<void>;
  /** Lets the held writes land, in the order they came, and holds no more. */
  release(): void;
}

export function heldStore(): HeldStore {
  const inner = memoryStore();
  const waiting: (() => void)[] = [];
  const state: { holding: (() => void) | undefined } = { holding: undefined };
  return {
    store: {
      get: (key) => inner.get(key),
      delete: (key) => inner.delete(key),
      set: async (key, value) => {
        const told = state.holding;
        if (told !== undefined) {
          await new Promise<void>((resolve) => {
            waiting.push(resolve);
            told();
          });
        }
        await inner.set(key, value);
      },
    },
    hold: () =>
      new Promise<void>((resolve) => {
        state.holding = resolve;
      }),
    release: () => {
      state.holding = undefined;
      for (const write of waiting.splice(0)) {
        write();
      }
    },
  };
}
