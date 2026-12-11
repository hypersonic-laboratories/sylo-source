// Your Sylo at home across what happens to its computer, end to end in the workerd a home ships: the agent's notices and the hands' local
// socket refused without their secrets, a cancel statement taken by the keeper before your Sylo passes it on, the tunnel opened again after
// it drops with the mailbox drained and a held message answered under its one-turn intent, and on the computer's sleep the relay told, the
// keys dropped and the tunnel closed, until it wakes.

import { rmSync } from "node:fs";
import { request } from "node:http";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildOnce, type Home, Phone, startHome, testRoot } from "./test-runtime.ts";
import { until } from "./testing.ts";

/** A WebSocket key as a client makes one: 16 random bytes in base64. */
function socketKey(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
}

/** The status a WebSocket upgrade to the home's `/host` gets with `headers`. */
function upgrade(port: number, headers: readonly (readonly [string, string])[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const sent = Object.fromEntries([
      ["Connection", "Upgrade"],
      ["Upgrade", "websocket"],
      ["Sec-WebSocket-Version", "13"],
      ["Sec-WebSocket-Key", socketKey()],
      ...headers,
    ]);
    const asked = request({ host: "127.0.0.1", port, path: "/host", headers: sent });
    asked.on("upgrade", (response, socket) => {
      socket.destroy();
      resolve(response.statusCode ?? 0);
    });
    asked.on("response", (response) => {
      response.resume();
      resolve(response.statusCode ?? 0);
    });
    asked.on("error", reject);
    asked.end();
  });
}

describe("your Sylo at home, as its computer comes and goes", () => {
  const root = testRoot();
  let home: Home;

  beforeAll(async () => {
    home = await startHome(root, buildOnce(root));
    await home.relay.next("home_hello");
  }, 60_000);

  afterAll(async () => {
    await home.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it("refuses the agent's notice without the agent's secret, and the hands' socket without the per-boot one", async () => {
    expect((await home.notice("start", new Uint8Array(32).fill(1))).status).toBe(403);
    const port = home.workerd.port;
    const secret = encodeBase64url(home.keeper.secret);
    expect(await upgrade(port, [])).toBe(403);
    expect(await upgrade(port, [["Sylo-Local", encodeBase64url(new Uint8Array(32).fill(2))]])).toBe(403);
    expect(
      await upgrade(port, [
        ["Sylo-Local", secret],
        ["Origin", "https://example.com"],
      ]),
    ).toBe(403);
    // With the secret the socket opens; its host_hello must then carry this computer's host proof (device-host spec, rule 90).
    expect(await upgrade(port, [["Sylo-Local", secret]])).toBe(101);
  });

  it("passes a cancel statement the relay sends to the keeper before your Sylo takes it and passes it on", async () => {
    const { relay, keeper, world } = home;
    const statement = world.cancel({ intent: new Uint8Array(32).fill(5) });
    const before = keeper.calls.length;
    relay.send({ type: "cancel", cancel: encodeBase64url(statement) });
    await until(() => keeper.paths().slice(before).includes("/backend/v1/cancels"), 10_000, "the statement passed on");
    const after = keeper.paths().slice(before);
    expect(after.indexOf(`/release/v1/cancel/${world.accountText}`)).toBeGreaterThanOrEqual(0);
    expect(after.indexOf(`/release/v1/cancel/${world.accountText}`)).toBeLessThan(after.indexOf("/backend/v1/cancels"));
  });

  it("opens the tunnel again after it drops, takes the mailbox, and answers a held message under its one-turn intent", async () => {
    const { relay, world } = home;
    const ticket = relay.ticket ?? new Uint8Array();
    const hellos = relay.of("home_hello").length;
    relay.drop(1001);
    await until(() => relay.of("home_hello").length > hellos, 10_000, "a second hello");
    // A runtime that didn't start again says hello with the ticket it holds, which a relay still holding the old tunnel takes at once (rule 7).
    expect(relay.of("home_hello").at(-1)?.ticket).toBe(relay.of("home_hello")[hellos - 1]?.ticket);
    const held = world.mailboxItem(ticket, "held-1", "Are you there?");
    relay.send({ type: "mailbox_item", clientMessageId: "held-1", at: Date.now(), ...held });
    expect(await relay.next("mailbox_ack")).toEqual({ v: 1, type: "mailbox_ack", clientMessageId: "held-1" });
    await until(() => relay.gateway.some((call) => call.request.role === "turn"), 20_000, "the held message's turn");
    const turn = relay.gateway.find((call) => call.request.role === "turn");
    expect(turn?.request.authority).toEqual({ intent: held.intent });
    expect(new TextDecoder().decode(turn?.body)).toContain("Are you there?");
    await until(() => home.logs().some((line) => line.event === "keys.dropped" && line.reason === "one_turn"), 20_000, "the one turn's keys dropped");
  }, 60_000);

  it("on sleep tells the relay, drops the keys, closes the tunnel and opens none until it wakes", async () => {
    const { relay, world } = home;
    const phone = await Phone.open(world, relay);
    await phone.connect();
    await until(() => home.logs().some((line) => line.event === "session.opened" && line.kind === "session"), 10_000, "the session");
    const closes = relay.closed.length;
    const opens = relay.opened.length;
    expect((await home.notice("sleep")).status).toBe(200);
    await until(() => relay.of("home_state_set").at(-1)?.state === "asleep", 5000, "asleep said");
    await until(() => relay.closed.length > closes, 5000, "the tunnel's close");
    expect(relay.closed.at(-1)).toBe(1000);
    await until(() => home.logs().some((line) => line.event === "keys.dropped" && line.reason === "asleep"), 5000, "the keys dropped");
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(relay.opened.length).toBe(opens);
    expect((await home.notice("wake")).status).toBe(200);
    await until(() => relay.opened.length > opens, 3000, "the tunnel at once");
  }, 40_000);
});
