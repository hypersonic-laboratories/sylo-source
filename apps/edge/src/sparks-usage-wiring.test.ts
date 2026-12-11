// What the week's Sparks went on, as your Sylo's object tells it: a turn's model work is booked as chat, a device that asks for the categories
// gets them beside the week, adding up to the Sparks used, and one that does not ask, or reads an older minor, is told the week as it always was.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { SPARKS_APPS_MINOR } from "@sylo/protocol/client/apps";
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import { SPARKS_BREAKDOWN_MINOR, SPARKS_MINOR, type SparksFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import type { SpendGuard } from "./model/spend.ts";
import { SPARKS_PER_USD } from "./sparks.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const seen = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined, book: 0, refuseBreakdown: false }));
vi.mock("@sylo/protocol/client/codec", async (original) => {
  const real = await original<typeof import("@sylo/protocol/client/codec")>();
  return {
    ...real,
    // As if the rows would not add up: the encoder refuses a `sparks` answer that carries a breakdown, while `seen.refuseBreakdown` is set.
    encodeServerFrame: (...args: Parameters<typeof real.encodeServerFrame>) => {
      if (seen.refuseBreakdown && args[0].type === "sparks" && "breakdown" in args[0]) {
        throw new Error("frame refused: invalid_frame");
      }
      return real.encodeServerFrame(...args);
    },
  };
});
vi.mock("./turn-host.ts", () => ({
  turnModel: (_env: unknown, _log: unknown, _purpose: unknown, guard: SpendGuard | undefined) => {
    const inner = seen.streamFn;
    return inner === undefined
      ? undefined
      : (...args: Parameters<StreamFn>) => {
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

let asks = 0;
async function meter(device: Device, breakdown: boolean): Promise<SparksFrame> {
  asks += 1;
  const requestId = `usage-${asks}`;
  device.send(breakdown ? { type: "sparks_get", requestId, breakdown: true } : { type: "sparks_get", requestId });
  const { frame } = await device.until((each) => each.type === "sparks" && each.requestId === requestId);
  if (frame.type !== "sparks") {
    throw new Error("not a sparks frame");
  }
  return frame;
}

describe("the week's Sparks by category as your Sylo's object tells it", () => {
  it("books a turn's model work as chat and tells it, adding up to the Sparks used", async () => {
    seen.streamFn = scriptedModel([{ text: ["One."] }]).streamFn;
    seen.book = 0.0123;
    const device = await connect("sparks-usage-chat");
    await device.open(0, SPARKS_BREAKDOWN_MINOR);
    expect((await meter(device, true)).breakdown).toEqual([]);
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await vi.waitFor(() => expect(replies(device)).toEqual(["One."]), { timeout: 5000 });
    const week = await meter(device, true);
    expect(week.breakdown).toHaveLength(1);
    expect(week.breakdown?.[0]?.category).toBe("chat");
    expect(week.breakdown?.reduce((sum, row) => sum + row.sparks, 0)).toBe(week.used);
    expect(week.used).toBeGreaterThanOrEqual(Math.floor(0.0123 * SPARKS_PER_USD));
  });

  it("tells no categories to a device that does not ask, and none to a connection below the minor that added them", async () => {
    seen.streamFn = scriptedModel([{ text: ["One."] }]).streamFn;
    seen.book = 0.01;
    const device = await connect("sparks-usage-plain");
    await device.open(0, SPARKS_BREAKDOWN_MINOR);
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await vi.waitFor(() => expect(replies(device)).toEqual(["One."]), { timeout: 5000 });
    expect("breakdown" in (await meter(device, false))).toBe(false);

    const older = await connect("sparks-usage-plain");
    await older.open(0, SPARKS_MINOR);
    const answer = await meter(older, false);
    expect(answer.used).toBeGreaterThan(0);
    expect("breakdown" in answer).toBe(false);
    // Whatever the server would say, a connection below the minor is never sent the member.
    const sent = JSON.parse(encodeServerFrame({ ...answer, breakdown: [{ category: "chat", sparks: answer.used }] }, SPARKS_BREAKDOWN_MINOR - 1)) as Record<
      string,
      unknown
    >;
    expect("breakdown" in sent).toBe(false);
  });

  it("still answers, with rows that add up, when the stored categories hold more than the week", async () => {
    seen.streamFn = scriptedModel([{ text: ["One."] }]).streamFn;
    seen.book = 0.01;
    const device = await connect("sparks-usage-damaged");
    await device.open(0, SPARKS_BREAKDOWN_MINOR);
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await vi.waitFor(() => expect(replies(device)).toEqual(["One."]), { timeout: 5000 });
    await runInDurableObject(syloStub(env, "sparks-usage-damaged"), async (_instance, state) => {
      const week = state.storage.kv.get<{ start: number; usd: number }>("sparks.week");
      state.storage.kv.put("sparks.week", { start: week?.start ?? Date.now(), usd: week?.usd ?? 0.01, by: { chat: 0.02, tasks: 0.5 } });
    });
    const answer = await meter(device, true);
    expect(answer.used).toBeGreaterThan(0);
    expect(answer.breakdown?.reduce((sum, row) => sum + row.sparks, 0)).toBe(answer.used);
  });

  it("answers with the plain meter, and no breakdown, when the breakdown will not encode", async () => {
    seen.streamFn = scriptedModel([{ text: ["One."] }]).streamFn;
    seen.book = 0.01;
    const device = await connect("sparks-usage-refused");
    await device.open(0, SPARKS_BREAKDOWN_MINOR);
    device.send({ type: "send", clientMessageId: "one", text: "Hello" });
    await vi.waitFor(() => expect(replies(device)).toEqual(["One."]), { timeout: 5000 });
    const before = await meter(device, true);
    expect(before.breakdown?.length).toBeGreaterThan(0);
    seen.refuseBreakdown = true;
    try {
      const answer = await meter(device, true);
      expect(answer.used).toBe(before.used);
      expect("breakdown" in answer).toBe(false);
    } finally {
      seen.refuseBreakdown = false;
    }
  });
  it("tells the Hub apps as a row made of its apps to a connection of the minor that added them, and as other to an older one, the week the same", async () => {
    const name = "sparks-usage-apps";
    seen.streamFn = scriptedModel([{ text: ["One."] }]).streamFn;
    seen.book = 0;
    const device = await connect(name);
    await device.open(0, SPARKS_APPS_MINOR);
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      state.storage.kv.put("sparks.week", { start: Date.now(), usd: 0.03, by: { chat: 0.02 }, apps: { "meeting-notes": 0.006, "receipt-box": 0.004 } });
    });
    const week = await meter(device, true);
    expect(week.used).toBe(Math.ceil(0.03 * SPARKS_PER_USD));
    expect(week.byApp?.map((each) => each.app)).toEqual(["meeting-notes", "receipt-box"]);
    const row = week.breakdown?.find((each) => each.category === "apps");
    expect(row?.sparks).toBe(week.byApp?.reduce((sum, each) => sum + each.sparks, 0));
    expect(week.breakdown?.reduce((sum, each) => sum + each.sparks, 0)).toBe(week.used);

    // Below the minor the same week is the same total, the apps' share told as other, and none of the apps.
    const older = await connect(name);
    await older.open(0, SPARKS_APPS_MINOR - 1);
    const before = await meter(older, true);
    expect(before.used).toBe(week.used);
    expect("byApp" in before).toBe(false);
    expect(before.breakdown?.map((each) => each.category).sort()).toEqual(["chat", "other"]);
    expect(before.breakdown?.find((each) => each.category === "other")?.sparks).toBe(row?.sparks);
    expect(before.breakdown?.reduce((sum, each) => sum + each.sparks, 0)).toBe(before.used);
  });
});
