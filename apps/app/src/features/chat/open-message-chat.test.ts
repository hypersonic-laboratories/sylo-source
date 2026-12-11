import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CHAT_WAIT_MS, type ChatPlacer, chatWaitMs, LISTED_GRACE_MS, placeChat } from "./open-message-chat";

/** A side chats store as a cold start has it: the list is empty until the first sync lists the chats. */
const openedInsideNotify: (string | null)[] = [];
function coldStart() {
  const listed = new Set<string>();
  const listeners = new Set<() => void>();
  let current: string | null = null;
  let notifying = false;
  const store: ChatPlacer = {
    getState: () => ({
      open: (id) => {
        if (notifying) openedInsideNotify.push(id);
        if (id !== null && !listed.has(id)) return false;
        current = id;
        return true;
      },
    }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    store,
    shown: () => current,
    sync: (...ids: string[]) => {
      for (const id of ids) listed.add(id);
      notifying = true;
      for (const listener of [...listeners]) listener();
      notifying = false;
    },
  };
}

const card = { seq: 0, thread: "side1", card: { id: "card1" } };

describe("a tap on a notification before the first sync has listed its chat", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("waits for the chat and opens it when it arrives after the tap, never falling back", async () => {
    const app = coldStart();
    const placing = placeChat(app.store, card);
    expect(placing.now).toBe("wait");
    await vi.advanceTimersByTimeAsync(4000);
    app.sync("side1");
    await expect(placing.later).resolves.toBe("side");
    expect(app.shown()).toBe("side1");
  });

  it("puts the chat on screen after the sync's pass, not from inside the list's change", async () => {
    openedInsideNotify.length = 0;
    const app = coldStart();
    const placing = placeChat(app.store, card);
    app.sync("side1");
    expect(openedInsideNotify).toEqual([]);
    await expect(placing.later).resolves.toBe("side");
  });

  it("opens at once a chat that is already listed", () => {
    const app = coldStart();
    app.sync("side1");
    expect(placeChat(app.store, card).now).toBe("side");
    expect(app.shown()).toBe("side1");
  });

  it("falls back to the main chat for a card whose chat never arrives, not a dead end", async () => {
    const app = coldStart();
    const placing = placeChat(app.store, card);
    await vi.advanceTimersByTimeAsync(CHAT_WAIT_MS);
    await expect(placing.later).resolves.toBe("main");
    expect(app.shown()).toBeNull();
  });

  it("leaves a message of an unknown chat to be read in place", async () => {
    const app = coldStart();
    const placing = placeChat(app.store, { seq: 41, thread: "side1" });
    await vi.advanceTimersByTimeAsync(CHAT_WAIT_MS);
    await expect(placing.later).resolves.toBe("none");
  });

  it("gives a message of a chat that is gone only a short grace once the list has synced, not the whole wait", async () => {
    const app = coldStart();
    const message = { seq: 41, thread: "gone" };
    expect(chatWaitMs(false)).toBe(CHAT_WAIT_MS);
    const placing = placeChat(app.store, message, chatWaitMs(true));
    await vi.advanceTimersByTimeAsync(LISTED_GRACE_MS);
    await expect(placing.later).resolves.toBe("none");
  });

  it("opens the main chat at once for a tap that names no chat", () => {
    expect(placeChat(coldStart().store, { seq: 0, card: {} }).now).toBe("side");
  });

  it("lets go of a wait that was cancelled by a newer tap", async () => {
    const app = coldStart();
    const settled = vi.fn();
    const placing = placeChat(app.store, card);
    void placing.later.then(settled);
    placing.cancel();
    app.sync("side1");
    await vi.advanceTimersByTimeAsync(CHAT_WAIT_MS);
    expect(settled).not.toHaveBeenCalled();
    expect(app.shown()).toBeNull();
  });
});
