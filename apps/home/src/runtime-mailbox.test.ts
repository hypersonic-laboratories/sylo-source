// The mailbox at home, end to end in the workerd a home ships, for the items a runtime can't open for its activation (the home spec, rule
// 23): from 1.11 one whose one-turn intent is for an earlier start, or past its time, goes back to the relay as `stale_intent` so it never
// holds back newer ones; one the relay then sends marked `aside` is held for a device's session, which stores it; and on a tunnel below 1.11
// such an item is held as before, since an older relay would delete it on a code it doesn't know.

import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildOnce, HOUR, type Home, Phone, startHome, testRoot } from "./test-runtime.ts";
import { until } from "./testing.ts";

/** Long enough for a runtime that would answer to have answered. */
const QUIET_MS = 2000;

describe("items the runtime can't open for its activation", () => {
  const root = testRoot();
  let home: Home;

  beforeAll(async () => {
    home = await startHome(root, buildOnce(root), 2000, {}, { minor: 11 });
    await until(() => home.logs().some((line) => line.event === "home.tunnel" && line.step === "open" && line.minor === 11), 10_000, "the tunnel at 1.11");
  }, 60_000);

  afterAll(async () => {
    await home.stop();
    rmSync(root, { recursive: true, force: true });
  });

  /** The runtime's `mailbox_ack` for `id`, waited for. */
  async function ackOf(id: string, ms = 15_000): Promise<Record<string, unknown>> {
    await until(() => home.relay.of("mailbox_ack").some((frame) => frame.clientMessageId === id), ms, `the receipt of ${id}`);
    return home.relay.of("mailbox_ack").find((frame) => frame.clientMessageId === id) as Record<string, unknown>;
  }

  it("sends back as stale_intent an item for an earlier start and one past its time, and answers one for the current start", async () => {
    const { relay, world } = home;
    const ticket = relay.ticket ?? new Uint8Array();
    const earlier = world.mailboxItem(ticket, "earlier-1", "Sent before the restart", { activation: world.crypto.createActivation().keyObject });
    const slept = Date.now() - 13 * HOUR;
    const expired = world.mailboxItem(ticket, "slept-1", "Sent before the long sleep", { nbf: slept, exp: slept + 12 * HOUR });
    const current = world.mailboxItem(ticket, "now-1", "Sent since");
    relay.send({ type: "mailbox_item", clientMessageId: "earlier-1", at: Date.now() - 3000, ...earlier });
    relay.send({ type: "mailbox_item", clientMessageId: "slept-1", at: Date.now() - 2000, ...expired });
    relay.send({ type: "mailbox_item", clientMessageId: "now-1", at: Date.now() - 1000, ...current });
    expect(await ackOf("earlier-1")).toEqual({ v: 1, type: "mailbox_ack", clientMessageId: "earlier-1", refused: "stale_intent" });
    expect(await ackOf("slept-1")).toEqual({ v: 1, type: "mailbox_ack", clientMessageId: "slept-1", refused: "stale_intent" });
    expect(await ackOf("now-1")).toEqual({ v: 1, type: "mailbox_ack", clientMessageId: "now-1" });
    // Its one turn ends and its keys go, so nothing the runtime holds opens the next test's item.
    await until(() => home.logs().some((line) => line.event === "keys.dropped" && line.reason === "one_turn"), 20_000, "the one turn's keys dropped");
  }, 40_000);

  it("takes an item that says which words of a message it answers", async () => {
    const { relay, world } = home;
    const replyTo = { messageId: "msg-1", quote: "for 8", selected: "for 8" };
    const item = world.mailboxItem(relay.ticket ?? new Uint8Array(), "part-1", "> for 8\n\nmake it 9", { send: { replyTo } });
    relay.send({ type: "mailbox_item", clientMessageId: "part-1", at: Date.now(), ...item });
    expect(await ackOf("part-1")).toEqual({ v: 1, type: "mailbox_ack", clientMessageId: "part-1" });
    await until(
      () => home.logs().filter((line) => line.event === "keys.dropped" && line.reason === "one_turn").length > 1,
      20_000,
      "the one turn's keys dropped",
    );
  }, 40_000);

  it("holds an item sent aside until a device's session stores it", async () => {
    const { relay, world } = home;
    const ticket = relay.ticket ?? new Uint8Array();
    const aside = world.mailboxItem(ticket, "aside-1", "Waited for the phone", { activation: world.crypto.createActivation().keyObject });
    relay.send({ type: "mailbox_item", clientMessageId: "aside-1", at: Date.now(), ...aside, aside: true });
    await new Promise((resolve) => setTimeout(resolve, QUIET_MS));
    expect(relay.of("mailbox_ack").filter((frame) => frame.clientMessageId === "aside-1")).toEqual([]);
    const phone = await Phone.open(world, relay);
    await phone.connect();
    expect(await ackOf("aside-1")).toEqual({ v: 1, type: "mailbox_ack", clientMessageId: "aside-1" });
    const sealed = () => home.logs().filter((line) => line.event === "keys.dropped").length;
    const before = sealed();
    phone.close();
    // The session's keys go after the idle tail, so nothing the runtime holds opens the next test's item.
    await until(() => sealed() > before, 20_000, "the session's keys dropped");
  }, 40_000);

  it("holds such an item as before on a tunnel below 1.11", async () => {
    const { relay, world } = home;
    const hellos = relay.of("home_hello").length;
    relay.minor = 10;
    relay.drop(1001);
    await until(() => relay.of("home_hello").length > hellos, 10_000, "a second hello");
    await until(() => home.logs().some((line) => line.event === "home.tunnel" && line.step === "open" && line.minor === 10), 10_000, "the tunnel at 1.10");
    const ticket = relay.ticket ?? new Uint8Array();
    const earlier = world.mailboxItem(ticket, "older-1", "Sent before the restart", { activation: world.crypto.createActivation().keyObject });
    const waits = () => home.logs().filter((line) => line.event === "home.mailbox" && line.step === "waits" && line.code === "wrong_audience").length;
    const before = waits();
    relay.send({ type: "mailbox_item", clientMessageId: "older-1", at: Date.now(), ...earlier });
    await until(() => waits() > before, 10_000, "the item held");
    await new Promise((resolve) => setTimeout(resolve, QUIET_MS));
    expect(relay.of("mailbox_ack").filter((frame) => frame.clientMessageId === "older-1")).toEqual([]);
  }, 40_000);
});
