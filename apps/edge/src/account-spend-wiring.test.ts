// The account's day of paid work as your Sylo's object wires it: the one guard goes to the model every kind of turn uses, a spent day is told
// to the person in their Sylo's words, and nothing is asked of the model once it is spent.
import type { StreamFn } from "@sylo/loop/agent-run";
import { ACCOUNT_SPEND } from "@sylo/loop/extract";
import { scriptedModel } from "@sylo/loop/testing";
import { NOTICES } from "@sylo/loop/turns";
import { describe, expect, it, vi } from "vitest";
import type { SpendGuard } from "./model/spend.ts";
import { connect, type Device } from "./test-device.ts";

const seen = vi.hoisted(() => ({
  streamFn: undefined as StreamFn | undefined,
  guards: [] as (SpendGuard | undefined)[],
  // What the guard said, and a booking made from inside the object, as the model layer books a call: the guard's storage is the object's.
  asked: [] as boolean[],
  book: 0,
}));
vi.mock("./turn-host.ts", () => ({
  turnModel: (_env: unknown, _log: unknown, _purpose: unknown, guard: SpendGuard | undefined) => {
    seen.guards.push(guard);
    const inner = seen.streamFn;
    return inner === undefined
      ? undefined
      : (...args: Parameters<StreamFn>) => {
          seen.asked.push(guard?.allows() ?? false);
          guard?.record(seen.book, 1);
          return inner(...args);
        };
  },
  labelModel: () => undefined,
  toolModel: () => undefined,
}));

function replies(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
}

describe("the account's day as your Sylo's object wires it", () => {
  it("gives every turn the one guard, books against it, and says the week is spent when the model fails over the ceiling", async () => {
    const scripted = scriptedModel([{ text: ["Here you go."] }], { fail: true });
    seen.streamFn = scripted.streamFn;
    seen.guards.length = 0;
    seen.asked.length = 0;
    // The first call books more than the free plan's whole day, which is also far more than its week: the week is the one that stops the next turn
    // (the day only ever stops a plan whose week is bigger than its day, which account-spend.test.ts covers).
    seen.book = ACCOUNT_SPEND.free.usd + 1;
    const device = await connect("account-day");
    await device.open();
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await vi.waitFor(() => expect(replies(device)).toEqual(["Here you go."]), { timeout: 5000 });
    expect(seen.guards.at(-1)).toBeDefined();
    // The loop may ask the model more than once in a turn; the first ask was allowed, and every ask after the booking is refused.
    expect(seen.asked[0]).toBe(true);
    expect(seen.asked.slice(1).every((each) => !each)).toBe(true);
    // The week is now spent: the next turn's call fails (as the refusal makes it) and the person is told in plain words.
    seen.book = 0;
    device.send({ type: "send", clientMessageId: "two", text: "Again please" });
    await vi.waitFor(() => expect(replies(device)).toEqual(["Here you go.", NOTICES.sparks_out]), { timeout: 5000 });
    // Every turn took the same guard, and the second saw what the first booked.
    expect(new Set(seen.guards.filter((each) => each !== undefined)).size).toBe(1);
    expect(seen.asked[0]).toBe(true);
    expect(seen.asked.slice(1).every((each) => !each)).toBe(true);
  });

  it("says once, in the thread, what is left of the week and when it refills, as a booking takes it past its share; the turn goes on", async () => {
    seen.streamFn = scriptedModel([{ text: ["Here you go."] }, { text: ["And again."] }]).streamFn;
    seen.book = 0.85;
    const device = await connect("account-week-low");
    await device.open();
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await vi.waitFor(() => expect(replies(device)).toContain("Here you go."), { timeout: 5000 });
    await vi.waitFor(
      () => expect(replies(device).filter((text) => /^About 15% of this week's Sparks left\. They refill in about 7 days\.$/u.test(text))).toHaveLength(1),
      {
        timeout: 5000,
      },
    );
    // The week is past its share already: the next booking tells nothing again in this window.
    seen.book = 0.01;
    device.send({ type: "send", clientMessageId: "two", text: "Again please" });
    await vi.waitFor(() => expect(replies(device)).toContain("And again."), { timeout: 5000 });
    expect(replies(device).filter((text) => text.includes("of this week's Sparks left"))).toHaveLength(1);
  });
});
