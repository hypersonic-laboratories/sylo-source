// The wait for Chat to be the focused tab before its composer is asked for focus (handoff.ts): a cold Chat mounts after the ask would be made.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { type TabStore, whenChatIsUp } from "./chat-up.ts";

function store(tab: string | null) {
  let state = { tab };
  const listeners = new Set<(s: { tab: string | null }) => void>();
  const shell: TabStore = {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    shell,
    listeners,
    go: (next: string | null) => {
      state = { tab: next };
      for (const l of [...listeners]) l(state);
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("whenChatIsUp", () => {
  test("asks at once when Chat is already the focused tab", () => {
    const ask = vi.fn();
    whenChatIsUp(store("chat").shell, ask);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  test("waits for Chat to come up, then asks once and stops listening", () => {
    const ask = vi.fn();
    const s = store("things");
    whenChatIsUp(s.shell, ask);
    expect(ask).not.toHaveBeenCalled();
    s.go("feed");
    expect(ask).not.toHaveBeenCalled();
    s.go("chat");
    s.go("things");
    s.go("chat");
    expect(ask).toHaveBeenCalledTimes(1);
    expect(s.listeners.size).toBe(0);
  });

  test("gives up after three seconds, so a later visit to Chat is not asked for focus", () => {
    const ask = vi.fn();
    const s = store("things");
    whenChatIsUp(s.shell, ask);
    vi.advanceTimersByTime(3001);
    s.go("chat");
    expect(ask).not.toHaveBeenCalled();
    expect(s.listeners.size).toBe(0);
  });
});
