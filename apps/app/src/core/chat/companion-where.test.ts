// A web page asks the Sylo extension which computer it runs on, once each time its companion connection opens (client protocol, rule 1103).
import { describe, expect, it, vi } from "vitest";
import { keepWhere, type WhereStore } from "./companion-where.ts";

function fakeStore(initial: { isOpen: boolean; isCompanion?: true }) {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  const companionWhere = vi.fn(() => true);
  const store: WhereStore = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    companionWhere,
  };
  return {
    store,
    companionWhere,
    set(next: { isOpen: boolean; isCompanion?: true }) {
      snapshot = next;
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("a browser telling which computer it runs on", () => {
  it("asks the extension once for each open of a companion connection and tells the edge what it says", async () => {
    const fake = fakeStore({ isOpen: false, isCompanion: true });
    const ask = vi.fn(() => Promise.resolve({ machine: "Mac_Bison-1", computer: "Bison" }));
    keepWhere(fake.store, ask);
    expect(ask).not.toHaveBeenCalled();
    fake.set({ isOpen: true, isCompanion: true });
    fake.set({ isOpen: true, isCompanion: true });
    await flush();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(fake.companionWhere).toHaveBeenCalledExactlyOnceWith("Mac_Bison-1", "Bison");
    fake.set({ isOpen: false, isCompanion: true });
    fake.set({ isOpen: true, isCompanion: true });
    await flush();
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("says nothing without an extension that answers, on a full device, or once stopped", async () => {
    const silent = fakeStore({ isOpen: true, isCompanion: true });
    keepWhere(silent.store, () => Promise.resolve(undefined));
    await flush();
    expect(silent.companionWhere).not.toHaveBeenCalled();

    const full = fakeStore({ isOpen: true });
    const ask = vi.fn(() => Promise.resolve({ machine: "Mac_Bison-1" }));
    keepWhere(full.store, ask);
    await flush();
    expect(ask).not.toHaveBeenCalled();

    const late = fakeStore({ isOpen: true, isCompanion: true });
    let answer: (value: { machine: string }) => void = () => undefined;
    const stop = keepWhere(late.store, () => new Promise((resolve) => (answer = resolve)));
    stop();
    answer({ machine: "Mac_Bison-1" });
    await flush();
    expect(late.companionWhere).not.toHaveBeenCalled();
  });
});
