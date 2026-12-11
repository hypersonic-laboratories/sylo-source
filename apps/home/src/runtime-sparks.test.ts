// The Sparks meter at home, in the workerd a home ships: the week and its rows are the account's as the relay's ledger holds them, which the relay tells the
// runtime, and not what the computer's own object counted of its calls.

import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildOnce, type Home, Phone, startHome, testRoot } from "./test-runtime.ts";
import { until } from "./testing.ts";

const HOUR = 3_600_000;

describe("the Sparks meter at home", () => {
  const root = testRoot();
  let home: Home;

  beforeAll(async () => {
    home = await startHome(root, buildOnce(root), 2000, {}, { minor: 28 });
  }, 60_000);

  afterAll(async () => {
    await home.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it("answers with the relay's week and rows once the relay tells them, a phone call's time and the searches among them", async () => {
    const { relay, world } = home;
    const phone = await Phone.open(world, relay);
    await phone.connect();
    let asked = 0;
    const meter = async (): Promise<Record<string, unknown>> => {
      asked += 1;
      const requestId = `sparks-${asked}`;
      phone.say({ type: "sparks_get", requestId, breakdown: true });
      await until(() => phone.inner.some((frame) => frame.type === "sparks" && frame.requestId === requestId), 10_000, "the meter");
      return phone.inner.find((frame) => frame.type === "sparks" && frame.requestId === requestId) as Record<string, unknown>;
    };
    expect(await meter()).toMatchObject({ used: 0 });

    const start = Date.now() - HOUR;
    const by = { other: 76_000_000, chat: 37_500_000, images: 19_500_000, calls: 13_000_000 };
    relay.send({ type: "ledger", start, used: 146_000_000, by, day: new Date().toISOString().slice(0, 10), daySparks: 20_000_000, calls: 41 });
    // The frame and the question go by different ways to the runtime: asked again until the meter has heard.
    let told = await meter();
    for (const started = Date.now(); told.used !== 146_000_000 && Date.now() - started < 20_000; ) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      told = await meter();
    }
    expect(told).toMatchObject({
      used: 146_000_000,
      renews: start + 7 * 24 * HOUR,
      breakdown: [
        { category: "other", sparks: 76_000_000 },
        { category: "chat", sparks: 37_500_000 },
        { category: "images", sparks: 19_500_000 },
        { category: "calls", sparks: 13_000_000 },
      ],
    });
    phone.close();
  }, 60_000);

  it("shows the plan the relay tells with the ledger, Max and its week, though the computer has no plan of its own and the week is past Free's", async () => {
    const { relay, world } = home;
    const phone = await Phone.open(world, relay);
    await phone.connect();
    let asked = 0;
    const meter = async (): Promise<Record<string, unknown>> => {
      asked += 1;
      const requestId = `plan-${asked}`;
      phone.say({ type: "sparks_get", requestId });
      await until(() => phone.inner.some((frame) => frame.type === "sparks" && frame.requestId === requestId), 10_000, "the meter");
      return phone.inner.find((frame) => frame.type === "sparks" && frame.requestId === requestId) as Record<string, unknown>;
    };
    const MaxWeek = 10_000_000_000;
    relay.send({
      type: "ledger",
      start: Date.now() - HOUR,
      used: 391_987_999,
      by: { chat: 391_987_999 },
      day: new Date().toISOString().slice(0, 10),
      daySparks: 20_000_000,
      calls: 41,
      plan: "max",
      weekLimit: MaxWeek,
      dayLimit: 5_000_000_000,
      dayCalls: 20_000,
    });
    let told = await meter();
    for (const started = Date.now(); told.used !== 391_987_999 && Date.now() - started < 20_000; ) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      told = await meter();
    }
    expect(told).toMatchObject({ plan: "max", used: 391_987_999, limit: MaxWeek });
    phone.close();
  }, 60_000);
});
