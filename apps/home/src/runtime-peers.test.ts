// The route between two people's Sylos at home, end to end in the workerd a home ships (the home spec, rules 77 and 78): the test plays the relay. What
// the relay read of the account's own reaches the phone through its channel; a block the phone makes over its channel is told the relay with `peer_list`;
// a `hello` the phone asks for is asked of the relay with `peer_ready` and ends with the relay's refusal; and an envelope that isn't one is answered nothing.
// The checks of pins, lines and cards, the opening and the seal are ../../edge/src/peers-home.test.ts's, over the same desk.

import { rmSync } from "node:fs";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildOnce, type Home, Phone, startHome, testRoot } from "./test-runtime.ts";
import { until } from "./testing.ts";

/** The minor that carries the route (the home spec, rules 77 and 78). */
const PEERS_MINOR = 29;
const OTHER = encodeBase64url(new Uint8Array(32).fill(9));

describe("the route between two people's Sylos at home", () => {
  const root = testRoot();
  let home: Home;

  beforeAll(async () => {
    home = await startHome(root, buildOnce(root), 2000, {}, { minor: PEERS_MINOR });
    await until(
      () => home.logs().some((line) => line.event === "home.tunnel" && line.step === "open" && line.minor === PEERS_MINOR),
      10_000,
      "the tunnel at 1.29",
    );
  }, 60_000);

  afterAll(async () => {
    await home.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it("tells the phone the relay's read, tells the relay the phone's block, and asks the relay before it sends", async () => {
    const { relay, world } = home;
    // At the tunnel's start the runtime told its lists whole: none yet, one part.
    expect(await relay.next("peer_snapshot")).toEqual({
      v: 1,
      type: "peer_snapshot",
      part: 0,
      last: true,
      contacts: [],
      pins: [],
      states: [],
      blocked: [],
      muted: [],
    });
    relay.send({ type: "peer_self", at: Date.now(), restricted: false, termsOk: true, testPeers: [OTHER] });
    const phone = await Phone.open(world, relay);
    phone.say({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps: ["contacts"] });
    const welcome = await phone.next("welcome");
    phone.say({ type: "session", ...world.session(String(welcome.activationKey)) });
    await until(
      () => phone.inner.some((frame) => frame.type === "contacts" && JSON.stringify(frame.testPeers) === JSON.stringify([OTHER])),
      15_000,
      "the test pairs",
    );

    phone.say({ type: "contacts_set", requestId: "b1", list: "blocked", op: "add", account: OTHER });
    expect(await relay.next("peer_list")).toEqual({ v: 1, type: "peer_list", list: "blocked", op: "add", account: OTHER });

    phone.say({ type: "peer_send", requestId: "s1", kind: "hello", to: OTHER });
    const ready = await relay.next("peer_ready");
    expect(ready).toMatchObject({ type: "peer_ready", to: OTHER });
    relay.send({ type: "peer_card", id: ready.id, code: "restricted" });
    await until(() => phone.inner.some((frame) => frame.type === "peer_result" && frame.requestId === "s1"), 15_000, "the send's result");
    expect(phone.inner.find((frame) => frame.type === "peer_result")).toMatchObject({ result: "restricted", to: OTHER });

    // Bytes that are no envelope are answered nothing: the relay keeps what it handed until an answer, and never hands such bytes.
    relay.send({ type: "peer_item", from: OTHER, at: Date.now(), item: "AAAA", pin: "AAAA", first: "AAAA", line: [], cards: [] });
    await until(() => home.logs().some((line) => line.event === "peers.item" && line.code === "unreadable"), 10_000, "the item read");
    expect(relay.of("peer_ack")).toEqual([]);
    phone.close();
  }, 60_000);
});
