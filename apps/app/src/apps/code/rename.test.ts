// A session renamed outside Remote (in the program, or in Sylo RS) shows its new name in the list and in the thread's header within the list's normal pace, with nobody
// restarting the app: the list's answer replaces the name the cache and the earlier list held, and a kept row of a computer that is away keeps the name it had.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useListKept } from "./listKept";
import type { Session } from "./model";
import { mergeSessions } from "./presence";
import type { CodeSource, Snapshot } from "./source";
import { LIST_SEEN_MS, resetCode, setListSeen, useCode } from "./store";

vi.mock("@/core/platform/random", () => ({ newId: () => "id" }));

const KEY = "11111111-1111-4111-8111-111111111111";
const named = (title: string): Session => ({
  key: KEY,
  hostId: "h1",
  run: undefined,
  session: KEY,
  folder: "~/a",
  title,
  state: "waiting",
  at: 1,
  harness: "claude",
});

/** A live computer whose one session is renamed after the first ask. */
function renamingHost() {
  let snap: Snapshot = { hosts: [], sessions: [named("Generated title")], asks: [], loaded: true, unavailable: false };
  const listeners = new Set<() => void>();
  let onHost = named("Generated title");
  const source = {
    kind: "live",
    snapshot: () => snap,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh: () => {
      snap = { ...snap, sessions: [onHost] };
      for (const l of listeners) l();
      return Promise.resolve();
    },
    dispose: () => {},
    models: () => Promise.resolve(undefined),
  } as unknown as CodeSource;
  return { source, rename: (title: string) => (onHost = named(title)) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  resetCode();
  useListKept.getState().clear();
  vi.useRealTimers();
});

describe("a session renamed outside Remote", () => {
  it("shows its new name in the list within one pace, with nobody restarting the app", async () => {
    const host = renamingHost();
    useCode.getState().attach(host.source);
    setListSeen(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(useCode.getState().snapshot.sessions[0]?.title).toBe("Generated title");
    host.rename("Renamed in Sylo RS");
    await vi.advanceTimersByTimeAsync(LIST_SEEN_MS + 10);
    expect(useCode.getState().snapshot.sessions[0]?.title).toBe("Renamed in Sylo RS");
  });

  it("is the name of the newest list, not of the one a listing from before the rename left", () => {
    const merged = mergeSessions(
      [named("Generated title")],
      [named("Renamed in Sylo RS")],
      () => true,
      () => true,
    );
    expect(merged.map((s) => s.title)).toEqual(["Renamed in Sylo RS"]);
  });
});
