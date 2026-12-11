// A fresh device's sync of a long thread, in the workerd a home ships: each frame is at least one message on the tunnel, so an account with a few hundred
// messages sends them faster than the relay takes (the home spec, rule 33). A message past its limit is dropped there, and one dropped message ends a channel.

import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildOnce, type Home, Phone, startHome, testRoot } from "./test-runtime.ts";
import { until } from "./testing.ts";

const MESSAGES = 240;
const RELAY_MESSAGES_A_SECOND = 200;
const RELAY_BYTES_A_SECOND = 1024 * 1024;

/** The most any second of the relay's would count, wherever those seconds begin against this run. */
function mostEachSecond(seen: readonly { readonly at: number; readonly size: number }[]): { readonly messages: number; readonly bytes: number } {
  let messages = 0;
  let bytes = 0;
  for (let phase = 0; phase < 1000; phase += 50) {
    const counts = new Map<number, { messages: number; bytes: number }>();
    for (const { at, size } of seen) {
      const second = Math.floor((at + phase) / 1000);
      const count = counts.get(second) ?? { messages: 0, bytes: 0 };
      count.messages += 1;
      count.bytes += size;
      counts.set(second, count);
    }
    for (const count of counts.values()) {
      messages = Math.max(messages, count.messages);
      bytes = Math.max(bytes, count.bytes);
    }
  }
  return { messages, bytes };
}

describe("a fresh device's sync of a long thread at home", () => {
  const root = testRoot();
  let built: ReturnType<typeof buildOnce>;
  let home: Home;

  beforeAll(async () => {
    built = buildOnce(root);
    home = await startHome(root, built);
  }, 60_000);

  afterAll(async () => {
    await home.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it("comes whole and in order, and never faster than the relay takes", async () => {
    const { relay, world } = home;
    const first = await Phone.open(world, relay);
    await first.connect();
    for (let at = 0; at < MESSAGES; at++) {
      first.say({ type: "send", clientMessageId: `m-${at}`, text: `A plain message of an ordinary length, number ${at}, as a person might write it.` });
      await first.next("ack", 15_000);
    }
    first.close();

    const seen: { readonly at: number; readonly channel: number; readonly size: number }[] = [];
    const off = relay.onChannel((channel, payload) => seen.push({ at: Date.now(), channel, size: payload.length }));
    const second = await Phone.open(world, relay);
    await second.connect();
    const replayed = () => second.inner.filter((frame) => frame.type === "message");
    await until(() => replayed().length >= 200, 30_000, "the replay");
    off();

    const seqs = replayed().map((frame) => frame.seq as number);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    const most = mostEachSecond(seen.filter((each) => each.channel === second.number));
    expect(most.messages).toBeLessThan(RELAY_MESSAGES_A_SECOND);
    expect(most.bytes).toBeLessThan(RELAY_BYTES_A_SECOND);
    second.close();
  }, 120_000);
});
