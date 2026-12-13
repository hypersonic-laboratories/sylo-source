import { afterEach, describe, expect, it, vi } from "vitest";
import { FORGET_WITHIN_MS, releaseHostSession, setSessionForgetter } from "./host-session.ts";

afterEach(() => {
  setSessionForgetter(undefined);
  vi.useRealTimers();
});

describe("forgetting the host's session at sign-out", () => {
  it("does nothing where there is no host", async () => {
    await expect(releaseHostSession()).resolves.toBeUndefined();
  });

  it("waits for the host to forget it", async () => {
    const order: string[] = [];
    setSessionForgetter(() => Promise.resolve().then(() => order.push("forgotten")));
    await releaseHostSession();
    order.push("revoked");
    expect(order).toEqual(["forgotten", "revoked"]);
  });

  it("waits no longer than 5 s for a host that doesn't answer, and never rejects", async () => {
    vi.useFakeTimers();
    setSessionForgetter(() => new Promise(() => undefined));
    let done = false;
    const waiting = releaseHostSession().then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(FORGET_WITHIN_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await waiting;
    expect(done).toBe(true);
    setSessionForgetter(() => Promise.reject(new Error("host gone")));
    await expect(releaseHostSession()).resolves.toBeUndefined();
  });
});
