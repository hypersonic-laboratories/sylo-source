import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionStatus } from "./connection.ts";
import { OfflineWatch, STALL_MS, type Stall } from "./offline-watch.ts";

const CONNECTING: ConnectionStatus = { kind: "connecting", attempt: 1 };
const RETRYING: ConnectionStatus = { kind: "retrying", attempt: 1, delayMs: 10_000, wasOpened: true };

function setup(reachable: () => boolean) {
  const stalls: Stall[] = [];
  const back: number[] = [];
  const watch = new OfflineWatch({
    probe: () => Promise.resolve(reachable()),
    stalled: (stall) => void stalls.push(stall),
    recovered: (ms) => void back.push(ms),
    now: () => Date.now(),
  });
  /** The connection trying again and again for `ms`: connecting, failing, waiting, every ten seconds. */
  const failFor = async (ms: number) => {
    for (let at = 0; at < ms; at += 10_000) {
      watch.watch(false, CONNECTING);
      watch.watch(false, RETRYING);
      await vi.advanceTimersByTimeAsync(10_000);
    }
  };
  return { watch, stalls, back, failFor };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
});
afterEach(() => vi.useRealTimers());

describe("a chat without your Sylo while the network is up", () => {
  it("is said once, after three minutes, with how long and how many attempts, and its end too", async () => {
    const t = setup(() => true);
    await t.failFor(STALL_MS - 30_000);
    expect(t.stalls).toEqual([]);
    await t.failFor(60_000);
    expect(t.stalls).toHaveLength(1);
    expect(t.stalls[0]?.offlineMs).toBeGreaterThanOrEqual(STALL_MS);
    expect(t.stalls[0]?.attempts).toBeGreaterThanOrEqual(18);
    expect(t.stalls[0]?.status).toBe("retrying");
    await t.failFor(5 * 60_000);
    expect(t.stalls).toHaveLength(1);
    t.watch.watch(true, RETRYING);
    expect(t.back).toHaveLength(1);
    expect(t.back[0]).toBeGreaterThanOrEqual(STALL_MS + 5 * 60_000);
    t.watch.stop();
  });

  it("says nothing when the network itself is down", async () => {
    const t = setup(() => false);
    await t.failFor(10 * 60_000);
    expect(t.stalls).toEqual([]);
    t.watch.watch(true, RETRYING);
    expect(t.back).toEqual([]);
  });

  it("starts over when the app goes to the background or the chat opens", async () => {
    const t = setup(() => true);
    await t.failFor(STALL_MS - 30_000);
    t.watch.watch(false, { kind: "stopped" });
    await t.failFor(STALL_MS - 30_000);
    t.watch.watch(true, RETRYING);
    await t.failFor(STALL_MS - 30_000);
    expect(t.stalls).toEqual([]);
    expect(t.back).toEqual([]);
    t.watch.stop();
  });
});
