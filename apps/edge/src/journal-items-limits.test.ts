// The Journal's model calls have their own deadlines (client protocol, rule 1050): the model route cuts a call at 180 seconds, and a busy day's pass streams
// for longer than that on some days, so the object asks for the Journal's calls alone with a longer total. Every other one-shot call keeps the route's.
import { describe, expect, it, vi } from "vitest";
import { JOURNAL_CALL_LIMITS } from "./journal-items-host.ts";
import { DEFAULT_LIMITS, type ModelLimits } from "./model/stream-fn.ts";
import { connect } from "./test-device.ts";

const asked = vi.hoisted(() => [] as { readonly purpose: string; readonly alone: unknown; readonly limits: Partial<ModelLimits> | undefined }[]);
vi.mock("./turn-host.ts", () => ({
  turnModel: () => undefined,
  labelModel: (_env: unknown, _log: unknown, purpose: string = "turn", _guard?: unknown, alone: unknown = false, limits?: Partial<ModelLimits>) => {
    asked.push({ purpose, alone, limits });
    return purpose === "background" ? async () => ({ costUsd: 0 }) : undefined;
  },
}));

describe("the Journal's own model deadlines", () => {
  it("are at least the route's total and inside the time an object is held for a call in flight", () => {
    expect(JOURNAL_CALL_LIMITS.totalMs).toBeGreaterThanOrEqual(DEFAULT_LIMITS.totalMs);
    expect(JOURNAL_CALL_LIMITS.totalMs).toBeLessThanOrEqual(15 * 60_000);
  });

  it("are the ones the object asks its Journal's model with, and no other model of the object gets them", async () => {
    const device = await connect("journal limits");
    device.send({ type: "hello", minor: 28, afterSeq: 0, client: "test/1.0" });
    await device.drain();
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "Please look at the gate" });
    await vi.waitFor(() => expect(asked.some((call) => call.limits !== undefined)).toBe(true), { timeout: 20_000 });
    const own = asked.filter((call) => call.limits !== undefined);
    expect(own.length).toBeGreaterThan(0);
    for (const call of own) {
      expect(call).toEqual({ purpose: "background", alone: false, limits: JOURNAL_CALL_LIMITS });
    }
    expect(asked.some((call) => call.limits === undefined)).toBe(true);
  });
});
