import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { afterSyncWait, CONNECT_WAIT_MS, type OpenWatch, waitForOpen } from "./open-message-wait";

function fake(open: boolean): OpenWatch & { set: (open: boolean) => void; listeners: number } {
  let isOpen = open;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => ({ isOpen }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set: (next) => {
      isOpen = next;
      for (const listener of [...listeners]) listener();
    },
    get listeners() {
      return listeners.size;
    },
  };
}

describe("waitForOpen", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("answers at once for a connection that is open", async () => {
    const chat = fake(true);
    await expect(waitForOpen(chat, 1000)).resolves.toBe(true);
    expect(chat.listeners).toBe(0);
  });

  it("waits for a connection being made, and lets go of the chat after", async () => {
    const chat = fake(false);
    const waiting = waitForOpen(chat, 1000);
    chat.set(false);
    vi.advanceTimersByTime(500);
    chat.set(true);
    await expect(waiting).resolves.toBe(true);
    expect(chat.listeners).toBe(0);
  });

  it("gives up after the wait and lets go of the chat", async () => {
    const chat = fake(false);
    const waiting = waitForOpen(chat, 1000);
    vi.advanceTimersByTime(1000);
    await expect(waiting).resolves.toBe(false);
    expect(chat.listeners).toBe(0);
  });
});

describe("afterSyncWait", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("counts the wait from the open connection, not from the tap", () => {
    const chat = fake(false);
    const done = vi.fn();
    afterSyncWait(chat, 3000, done);
    vi.advanceTimersByTime(10_000);
    expect(done).not.toHaveBeenCalled();
    chat.set(true);
    vi.advanceTimersByTime(2999);
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(done).toHaveBeenCalledTimes(1);
    expect(chat.listeners).toBe(0);
  });

  it("waits the plain time when the connection is already open", () => {
    const done = vi.fn();
    afterSyncWait(fake(true), 3000, done);
    vi.advanceTimersByTime(3000);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("gives up on a connection that never opens", () => {
    const chat = fake(false);
    const done = vi.fn();
    afterSyncWait(chat, 3000, done);
    vi.advanceTimersByTime(CONNECT_WAIT_MS + 3000);
    expect(done).toHaveBeenCalledTimes(1);
    expect(chat.listeners).toBe(0);
  });

  it("does nothing once stopped", () => {
    const chat = fake(false);
    const done = vi.fn();
    const stop = afterSyncWait(chat, 3000, done);
    stop();
    chat.set(true);
    vi.advanceTimersByTime(CONNECT_WAIT_MS * 2);
    expect(done).not.toHaveBeenCalled();
    expect(chat.listeners).toBe(0);
  });
});
