// The person's week of Sparks as your Sylo's object wires it: every booking made on the account's ledger moves the meter a device reads, a spent
// week ends a turn in the Sylo's own words and keeps paid work from starting, and the next window brings it back.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { NOTICES } from "@sylo/loop/turns";
import { SPARKS_MINOR, type SparksFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import type { SpendGuard } from "./model/spend.ts";
import { PLANS, SPARKS_PER_USD, WEEK_MS } from "./sparks.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const seen = vi.hoisted(() => ({
  streamFn: undefined as StreamFn | undefined,
  // What the next model call books, as the model layer books a call that ended; and how many calls were made at all.
  book: 0,
  calls: 0,
  asked: [] as boolean[],
}));
vi.mock("./turn-host.ts", () => ({
  turnModel: (_env: unknown, _log: unknown, _purpose: unknown, guard: SpendGuard | undefined) => {
    const inner = seen.streamFn;
    return inner === undefined
      ? undefined
      : (...args: Parameters<StreamFn>) => {
          seen.calls += 1;
          seen.asked.push(guard?.allows() ?? false);
          guard?.record(seen.book, 1);
          return inner(...args);
        };
  },
  labelModel: () => undefined,
  toolModel: () => undefined,
}));

const FREE_USD = PLANS.free.sparksPerWeek / SPARKS_PER_USD;

function replies(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
}

let asks = 0;
async function meter(device: Device): Promise<SparksFrame> {
  asks += 1;
  const requestId = `sparks-${asks}`;
  device.send({ type: "sparks_get", requestId });
  const { frame } = await device.until((each) => each.type === "sparks" && each.requestId === requestId);
  if (frame.type !== "sparks") {
    throw new Error("not a sparks frame");
  }
  return frame;
}

describe("the person's week of Sparks as your Sylo's object wires it", () => {
  it("reads as the max plan's week and day for an account ADMIN_ACCOUNTS names, and as free for a person it does not", async () => {
    seen.streamFn = scriptedModel([{ text: ["One."] }, { text: ["Two."] }]).streamFn;
    // More than the free plan's whole week ($1) once the turn's calls are in: free would be stopped for the rest of the week; max, with a $20 day and $40 week, is not.
    seen.book = 1.5;
    seen.calls = 0;
    seen.asked.length = 0;
    const admin = await connect("sparks-admin-test");
    await admin.open(0, SPARKS_MINOR);
    expect(await meter(admin)).toMatchObject({ plan: "max", used: 0, limit: PLANS.max.sparksPerWeek });
    admin.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await vi.waitFor(() => expect(replies(admin)).toEqual(["One."]), { timeout: 5000 });
    const spent = await meter(admin);
    expect(spent).toMatchObject({ plan: "max", limit: PLANS.max.sparksPerWeek });
    expect(spent.used).toBeGreaterThanOrEqual(1.5 * SPARKS_PER_USD);
    admin.send({ type: "send", clientMessageId: "two", text: "Again" });
    await vi.waitFor(() => expect(replies(admin)).toEqual(["One.", "Two."]), { timeout: 5000 });
    // Every paid call the two messages made (the turn's, and the background passes it brings) asked first and was allowed.
    expect(seen.asked.length).toBeGreaterThanOrEqual(2);
    expect(seen.asked.every(Boolean)).toBe(true);

    // Any other account, whatever its name resembles, is on the free plan.
    const other = await connect("sparks-not-admin");
    await other.open(0, SPARKS_MINOR);
    expect(await meter(other)).toMatchObject({ plan: "free", limit: PLANS.free.sparksPerWeek });
  });

  it("gives a listed test account a $200 day and a $1,400 week, books against the same ledger, and leaves everyone else as they were", async () => {
    seen.streamFn = scriptedModel([{ text: ["One."] }, { text: ["Two."] }]).streamFn;
    // More than Max's whole day ($20) and week ($40): only the raised ceiling lets the second call ask and go.
    seen.book = 30;
    seen.calls = 0;
    seen.asked.length = 0;
    const tester = await connect("spend-test-account");
    await tester.open(0, SPARKS_MINOR);
    expect(await meter(tester)).toMatchObject({ plan: "free", used: 0, limit: 1400 * SPARKS_PER_USD });
    tester.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await vi.waitFor(() => expect(replies(tester)).toEqual(["One."]), { timeout: 5000 });
    tester.send({ type: "send", clientMessageId: "two", text: "Again" });
    await vi.waitFor(() => expect(replies(tester)).toEqual(["One.", "Two."]), { timeout: 5000 });
    expect(seen.asked.length).toBeGreaterThanOrEqual(2);
    expect(seen.asked.every(Boolean)).toBe(true);
    expect((await meter(tester)).used).toBeGreaterThanOrEqual(60 * SPARKS_PER_USD);

    const other = await connect("spend-test-not-listed");
    await other.open(0, SPARKS_MINOR);
    expect(await meter(other)).toMatchObject({ plan: "free", limit: PLANS.free.sparksPerWeek });
  });

  it("reads as the free plan's whole week and nothing used for a person who has done no paid work", async () => {
    const device = await connect("sparks-idle");
    await device.open(0, SPARKS_MINOR);
    const before = Date.now();
    const sparks = await meter(device);
    expect(sparks).toMatchObject({ plan: "free", used: 0, limit: PLANS.free.sparksPerWeek });
    expect(sparks.renews).toBeGreaterThanOrEqual(before + WEEK_MS);
    expect(sparks.renews).toBeLessThanOrEqual(Date.now() + WEEK_MS);
    // Asking is not spending, and it does not move the window.
    expect((await meter(device)).renews).toBe(sparks.renews);
  });

  it("moves with each booked call, which a turn makes, and counts calls that cost nothing as no Sparks", async () => {
    seen.streamFn = scriptedModel([{ text: ["One."] }, { text: ["Two."] }]).streamFn;
    seen.book = 0.0006;
    seen.calls = 0;
    const device = await connect("sparks-moves");
    await device.open(0, SPARKS_MINOR);
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await vi.waitFor(() => expect(replies(device)).toEqual(["One."]), { timeout: 5000 });
    const first = await meter(device);
    expect(first.used).toBeGreaterThanOrEqual(0.0006 * SPARKS_PER_USD);
    // Each paid call the message made, the turn's and its background passes', is booked once on the one ledger.
    expect(seen.calls).toBeGreaterThanOrEqual(1);
    expect(first.used).toBeLessThan(seen.calls * 0.0006 * SPARKS_PER_USD + 100);
    seen.book = 0;
    device.send({ type: "send", clientMessageId: "two", text: "Again" });
    await vi.waitFor(() => expect(replies(device)).toEqual(["One.", "Two."]), { timeout: 5000 });
    expect((await meter(device)).used).toBe(first.used);
  });

  it("stops at the week's cap with its own words, starts no paid work, and carries on in the next window", async () => {
    seen.streamFn = scriptedModel([{ text: ["Here you go."] }, { text: ["Back again."] }], { fail: true }).streamFn;
    // The calls of the first message book, together, more than the free plan's whole week but less than its day's ceiling (a turn makes three paid calls).
    seen.book = FREE_USD / 3 + 0.01;
    seen.calls = 0;
    seen.asked.length = 0;
    const device = await connect("sparks-cap");
    await device.open(0, SPARKS_MINOR);
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await vi.waitFor(() => expect(replies(device)).toEqual(["Here you go."]), { timeout: 5000 });
    await vi.waitFor(async () => expect((await meter(device)).used).toBeGreaterThanOrEqual(PLANS.free.sparksPerWeek), { timeout: 5000 });

    // The model layer asks first and is refused: the scripted model, which fails once its replies are used, stands in for that refusal.
    seen.book = 0;
    seen.streamFn = scriptedModel([], { fail: true }).streamFn;
    device.send({ type: "send", clientMessageId: "two", text: "Again please" });
    await vi.waitFor(() => expect(replies(device)).toEqual(["Here you go.", NOTICES.sparks_out]), { timeout: 5000 });
    expect(seen.asked.at(-1)).toBe(false);
    expect(NOTICES.sparks_out).toContain("Sparks");
    expect(NOTICES.sparks_out).not.toBe(NOTICES.day_limit);

    // The window ends: its seven days are over, so the Sparks are back and the same person is answered again.
    await runInDurableObject(syloStub(env, "sparks-cap"), async (_instance, state) => {
      const week = state.storage.kv.get<{ start: number; usd: number }>("sparks.week");
      state.storage.kv.put("sparks.week", { start: (week?.start ?? Date.now()) - WEEK_MS - 1000, usd: week?.usd ?? 0 });
    });
    const renewed = await meter(device);
    expect(renewed.used).toBe(0);
    expect(renewed.renews).toBeGreaterThan(Date.now());
    const asksBefore = seen.asked.length;
    seen.streamFn = scriptedModel([{ text: ["Back again."] }]).streamFn;
    device.send({ type: "send", clientMessageId: "three", text: "Is it back?" });
    await vi.waitFor(() => expect(replies(device)).toEqual(["Here you go.", NOTICES.sparks_out, "Back again."]), { timeout: 5000 });
    // The turn asked and was allowed (a background pass of the earlier, refused message may ask again after it, and be refused still).
    expect(seen.asked.slice(asksBefore)).toContain(true);
  });

  it("does no paid work for a person who does nothing: an alarm that comes to an object with no one connected books and asks for nothing", async () => {
    seen.streamFn = scriptedModel([{ text: ["Nobody asked."] }]).streamFn;
    seen.calls = 0;
    const stub = syloStub(env, "sparks-nobody");
    await runInDurableObject(stub, async (instance) => {
      await (instance as unknown as { alarm(): Promise<void> }).alarm();
    });
    expect(seen.calls).toBe(0);
    const device = await connect("sparks-nobody");
    await device.open(0, SPARKS_MINOR);
    expect((await meter(device)).used).toBe(0);
    expect(seen.calls).toBe(0);
  });

  it("answers a connection below minor 44 with nothing, as an unknown frame", async () => {
    const device = await connect("sparks-old");
    await device.open(0, SPARKS_MINOR - 1);
    device.send({ type: "sparks_get", requestId: "sparks-old-1" });
    const answered = await device.drain();
    expect(answered).toEqual([{ type: "error", code: "unknown_frame", version: expect.any(String) }]);
  });
});
