// The relay end to end in workerd, through the edge Worker's own route and the person's Durable Object with the production configuration's
// code paths: a person whose last head names their computer as the home, a runtime opening its tunnel with the keeper's ticket and proof, and
// devices connecting to a relay that holds no key of theirs.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "../sylo.ts";
import { TEST_BACKEND_URL, TestBackend } from "../test-backend.ts";
import { connect, type Device } from "../test-device.ts";
import { ASIDE_MINOR, DATA_CHANNEL, dataMessage, encodeRelayFrame, type ToHomeFrame, type ToRelayFrame } from "./frames.ts";
import { HOME_TAG, RELAY_MINOR } from "./relay.ts";
import { acceptedTunnel, HomePerson, openTunnel, type Runtime, seedRelay } from "./test-home.ts";

const woken = new Set<string>();

afterEach(async () => {
  for (const name of woken) {
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      await state.storage.deleteAlarm();
      state.abort("test over");
    }).catch(() => undefined);
  }
  woken.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/**
 * The relay's clock, held still until a test moves it. The limits count a second's messages and refill a channel's bytes by the clock, so a
 * test that sends its messages against the wall clock passes or fails by how long the machine takes to read them. Call it before the test's
 * first `relayFor`: the relay reads `Date.now` when its object starts, and an object that began before the hold keeps the real one.
 */
function holdClock(): { readonly advance: (ms: number) => void } {
  // Half a second into a second, so a test that moves the clock by under half a second stays in it.
  let at = Math.floor(Date.now() / 1000) * 1000 + 500;
  vi.spyOn(Date, "now").mockImplementation(() => at);
  return {
    advance: (ms) => {
      at += ms;
    },
  };
}

/** A home person whose Sylo is a relay, with the backend that serves their heads. */
async function relayFor(): Promise<{ readonly person: HomePerson; readonly backend: TestBackend }> {
  const person = new HomePerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
  woken.add(person.name);
  await seedRelay(person);
  return { person, backend };
}

/** A device's connection to the relay, its hello said at the home's minor and the relay's welcome read. */
async function device(person: HomePerson, minor = 111): Promise<{ readonly device: Device; readonly welcome: ServerFrame }> {
  const opened = await connect(person.name);
  opened.send({ type: "hello", minor, afterSeq: 0, client: "test/1.0" });
  const [welcome] = await opened.take(1);
  if (welcome === undefined) {
    throw new Error("no welcome");
  }
  return { device: opened, welcome };
}

/** A `home_hello` with `ticket` and `proof` as given, for the hellos a keeper would never sign. */
function helloWith(ticket: Uint8Array, proof: Uint8Array): ToRelayFrame {
  return { type: "home_hello", minor: 1, proof: encodeBase64url(proof), ticket: encodeBase64url(ticket), runtime: "1.0.0", storage: 1, state: "ready" };
}

/** The log lines written for `event`, as an operator reads them. */
function logLines(spy: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } }, event: string): Record<string, unknown>[] {
  return spy.mock.calls.flatMap(([line]) => {
    try {
      const parsed = JSON.parse(String(line)) as Record<string, unknown>;
      return parsed.event === event ? [parsed] : [];
    } catch {
      return [];
    }
  });
}

describe("the tunnel", { timeout: 30_000 }, () => {
  it("is taken from the home device with its ticket and proof, and the relay welcomes it", async () => {
    const { person } = await relayFor();
    const runtime = await openTunnel(person);
    expect(runtime.subprotocol).toBe("sylo.home");
    const ticket = await runtime.hello(person);
    const welcome = await runtime.next("relay_welcome");
    const id = await runInDurableObject(syloStub(env, person.name), async (_instance, state) => state.id.toString());
    expect(welcome).toMatchObject({ type: "relay_welcome", minor: 1, state: "online", mailbox: 0, route: id });
    // A device connecting now reads the home, its state and the ticket, and no activation key: the relay has none.
    const { welcome: told } = await device(person);
    expect(told).toEqual({
      type: "welcome",
      minor: 111,
      serverMinor: RELAY_MINOR,
      home: { device: encodeBase64url(person.homeId), state: "online", since: expect.any(Number), ticket: encodeBase64url(ticket) },
    });
  });

  it("refuses in rule 5's order: a ticket past its time, a device that isn't the home, a proof over another challenge", async () => {
    const { person } = await relayFor();
    const expired = await openTunnel(person);
    await expired.hello(person, { ticket: person.ticket({ at: Date.now() - 3 * 60 * 60_000, exp: Date.now() - 60_000 }) });
    expect(await expired.next("relay_error")).toEqual({ type: "relay_error", code: "ticket_refused", detail: "expired" });
    expect(await expired.closedWith()).toBe(1008);
    // Another device of the account, listed but not the home: its ticket names it, and the relay says so apart from a bad ticket.
    const other = person.other;
    const stranger = await openTunnel(person);
    await stranger.hello(person, { ticket: person.ticket({ by: other }) });
    expect(await stranger.next("relay_error")).toEqual({ type: "relay_error", code: "not_the_home" });
    expect(await stranger.closedWith()).toBe(1008);
    // A proof copied from another tunnel carries that tunnel's challenge.
    const copied = await openTunnel(person);
    await copied.next("relay_hello");
    const ticket = person.ticket();
    copied.send({
      type: "home_hello",
      minor: 1,
      proof: encodeBase64url(person.proof(encodeBase64url(new Uint8Array(32).fill(9)), ticket)),
      ticket: encodeBase64url(ticket),
      runtime: "1.0.0",
      storage: 1,
      state: "ready",
    });
    expect(await copied.next("relay_error")).toEqual({ type: "relay_error", code: "proof_refused", detail: "wrong_challenge" });
  });

  it("takes only a hello or a ping before the hello, and closes a tunnel that says none within 10 seconds", async () => {
    const { person } = await relayFor();
    const early = await openTunnel(person);
    await early.next("relay_hello");
    early.send({ type: "home_state_set", state: "ready" });
    expect(await early.next("relay_error")).toEqual({ type: "relay_error", code: "hello_required" });
    expect(await early.closedWith()).toBe(1002);
    const silent = await openTunnel(person);
    await silent.next("relay_hello");
    silent.send({ type: "ping", at: Date.now() });
    expect(await silent.next("pong")).toMatchObject({ type: "pong" });
    // The relay's alarm is the timer that outlives hibernation: past the hello's time it closes the tunnel.
    await runInDurableObject(syloStub(env, person.name), async (instance, state) => {
      for (const socket of state.getWebSockets(HOME_TAG)) {
        socket.serializeAttachment({ ...(socket.deserializeAttachment() as object), helloBy: 0 });
      }
      await instance.alarm();
    });
    expect(await silent.next("relay_error")).toEqual({ type: "relay_error", code: "hello_timeout" });
    expect(await silent.closedWith()).toBe(1008);
  });

  it("takes a hello with the open tunnel's own ticket at once, ending the tunnel its runtime gave up as one gone quiet", async () => {
    const { person } = await relayFor();
    const logged = vi.spyOn(console, "log");
    const first = await openTunnel(person);
    const ticket = await first.hello(person, { ticket: person.ticket({ at: Date.now() - 5000 }) });
    await first.next("relay_welcome");
    const { device: phone } = await device(person);
    phone.send({ type: "channel_open", handshake: encodeBase64url(new Uint8Array(96).fill(1)) });
    await first.next("channel_open");
    // The runtime saw its tunnel close and opened another with the ticket it holds, while the relay never heard the old one go.
    const again = await openTunnel(person);
    await again.hello(person, { ticket });
    expect(await again.next("relay_welcome")).toMatchObject({ state: "online" });
    expect(await first.closedWith()).toBe(1001);
    expect(first.frames.filter((frame) => frame.type === "relay_error")).toEqual([]);
    // Devices hear the home went and came back; it didn't start again, so the ticket they hold still opens a channel, on the new tunnel.
    expect(await phone.take(3)).toEqual([
      { type: "channel_closed", reason: "home_offline" },
      { type: "home_state", state: "offline", since: expect.any(Number) },
      { type: "home_state", state: "online", since: expect.any(Number) },
    ]);
    phone.send({ type: "channel_open", handshake: encodeBase64url(new Uint8Array(96).fill(2)) });
    expect(await again.next("channel_open")).toMatchObject({ channel: 1 });
    // Content-free lines say how long nothing came on the old tunnel, how it ended, and how long the home was away.
    expect(logLines(logged, "home.tunnel")).toEqual(
      expect.arrayContaining([
        { event: "home.tunnel", step: "closed", how: "gone", silent_ms: expect.any(Number) },
        expect.objectContaining({ event: "home.tunnel", step: "open", after: "gone", down_ms: expect.any(Number) }),
      ]),
    );
  });

  it("ignores what comes on the tunnel it ended for a hello with its own ticket: nothing reaches a device, a channel or the state", async () => {
    const { person } = await relayFor();
    const first = await openTunnel(person);
    const ticket = await first.hello(person, { ticket: person.ticket({ at: Date.now() - 5000 }) });
    await first.next("relay_welcome");
    const { device: phone } = await device(person);
    phone.send({ type: "channel_open", handshake: encodeBase64url(new Uint8Array(96).fill(1)) });
    await first.next("channel_open");
    // The relay's own end of the old tunnel, held so its frames can be handed to the object after it took the new hello, as a race delivers them.
    const old = await runInDurableObject(syloStub(env, person.name), async (_instance, state) => state.getWebSockets(HOME_TAG)[0]);
    const again = await openTunnel(person);
    await again.hello(person, { ticket });
    await again.next("relay_welcome");
    expect(await phone.take(3)).toEqual([
      { type: "channel_closed", reason: "home_offline" },
      { type: "home_state", state: "offline", since: expect.any(Number) },
      { type: "home_state", state: "online", since: expect.any(Number) },
    ]);
    // The device's next channel is number 1 again, now on the new tunnel: a late message for the old one's channel 1 must not reach it.
    phone.send({ type: "channel_open", handshake: encodeBase64url(new Uint8Array(96).fill(2)) });
    expect(await again.next("channel_open")).toMatchObject({ channel: 1 });
    await runInDurableObject(syloStub(env, person.name), async (instance) => {
      if (old === undefined) {
        throw new Error("no tunnel was open");
      }
      await instance.webSocketMessage(old, dataMessage(DATA_CHANNEL, 1, new Uint8Array([1, 2, 3])).slice().buffer);
      await instance.webSocketMessage(old, encodeRelayFrame("to_relay", { type: "channel_close", channel: 1, reason: "ended" }));
      await instance.webSocketMessage(old, encodeRelayFrame("to_relay", { type: "home_state_set", state: "asleep" }));
      await instance.webSocketMessage(old, encodeRelayFrame("to_relay", { type: "ping", at: 1 }));
      await instance.webSocketClose(old, 1006);
    });
    expect(await phone.drain()).toEqual([]);
    expect(again.frames.filter((frame) => frame.type === "channel_close")).toEqual([]);
    // The new tunnel's channel still carries, and a close of the new tunnel says offline, not the asleep the old one tried to say.
    again.sendBytes(dataMessage(DATA_CHANNEL, 1, new Uint8Array([9])));
    expect(await phone.take(1)).toEqual([{ type: "channel_data", data: encodeBase64url(new Uint8Array([9])) }]);
    again.close(1000);
    expect(await phone.take(2)).toEqual([
      { type: "channel_closed", reason: "home_offline" },
      { type: "home_state", state: "offline", since: expect.any(Number) },
    ]);
  });

  it("says failing, not offline, when the tunnel its runtime gave up is the fifth closed with no word in ten minutes, then online", async () => {
    const { person } = await relayFor();
    const { device: phone } = await device(person);
    for (let count = 0; count < 4; count++) {
      const { runtime } = await acceptedTunnel(person);
      runtime.close(1000);
      await runtime.closed;
    }
    const first = await openTunnel(person);
    const ticket = await first.hello(person);
    await first.next("relay_welcome");
    await vi.waitFor(async () => expect((await phone.drain()).filter((frame) => frame.type === "home_state").at(-1)).toMatchObject({ state: "online" }));
    const again = await openTunnel(person);
    await again.hello(person, { ticket });
    await again.next("relay_welcome");
    expect((await phone.drain()).filter((frame) => frame.type === "home_state")).toEqual([
      { type: "home_state", state: "failing", since: expect.any(Number) },
      { type: "home_state", state: "online", since: expect.any(Number) },
    ]);
  });

  it("never ends the open tunnel for an older ticket, a hello that fails a check, or a proof older than the open tunnel's", async () => {
    const { person } = await relayFor();
    const first = await openTunnel(person);
    const ticket = await first.hello(person, { ticket: person.ticket({ at: Date.now() - 5000 }) });
    await first.next("relay_welcome");
    const { device: phone } = await device(person);
    // Another start's older ticket is stale (crypto objects rule 269).
    const older = await openTunnel(person);
    await older.hello(person, { ticket: person.ticket({ at: Date.now() - 60_000 }) });
    expect(await older.next("relay_error")).toEqual({ type: "relay_error", code: "ticket_refused", detail: "old_ticket" });
    // The open tunnel's own ticket, with a proof over another tunnel's challenge: whoever sends it holds no background key.
    const copied = await openTunnel(person);
    await copied.next("relay_hello");
    copied.send(helloWith(ticket, person.proof(encodeBase64url(new Uint8Array(32).fill(9)), ticket)));
    expect(await copied.next("relay_error")).toEqual({ type: "relay_error", code: "proof_refused", detail: "wrong_challenge" });
    // A hello made before the open tunnel's and come late: its proof is no later than the one the open tunnel was taken with.
    const late = await openTunnel(person);
    const { challenge } = await late.next("relay_hello");
    late.send(helloWith(ticket, person.proof(challenge, ticket, { at: Date.now() - 30_000 })));
    expect(await late.next("relay_error")).toEqual({ type: "relay_error", code: "proof_refused", detail: "expired" });
    for (const refused of [older, copied, late]) {
      expect(await refused.closedWith()).toBe(1008);
    }
    // The open tunnel carries on, and devices heard nothing of the hellos refused.
    first.send({ type: "ping", at: 1 });
    expect(await first.next("pong")).toMatchObject({ type: "pong" });
    phone.send({ type: "channel_open", handshake: encodeBase64url(new Uint8Array(96).fill(1)) });
    expect(await first.next("channel_open")).toMatchObject({ channel: 1 });
    expect((await phone.drain()).filter((frame) => frame.type === "home_state" || frame.type === "channel_closed")).toEqual([]);
  });

  it("replaces the open tunnel for a newer ticket, as a runtime that started again, and devices hear of the ticket", async () => {
    const { person } = await relayFor();
    const first = await openTunnel(person);
    await first.hello(person, { ticket: person.ticket({ at: Date.now() - 5000 }) });
    await first.next("relay_welcome");
    const { device: phone } = await device(person);
    phone.send({ type: "channel_open", handshake: encodeBase64url(new Uint8Array(96).fill(1)) });
    await first.next("channel_open");
    const newer = await openTunnel(person);
    const renewed = await newer.hello(person, { ticket: person.ticket() });
    expect(await newer.next("relay_welcome")).toMatchObject({ state: "online" });
    expect(await first.next("relay_error")).toEqual({ type: "relay_error", code: "replaced" });
    expect(await first.closedWith()).toBe(1000);
    // The old tunnel's channel ends as a restart's, and devices hear of the newer ticket.
    const told = await phone.take(2);
    expect(told).toEqual(
      expect.arrayContaining([
        { type: "channel_closed", reason: "home_restarted" },
        { type: "home_ticket", ticket: encodeBase64url(renewed) },
      ]),
    );
  });

  it("refuses an older ticket on renewal, and passes a newer one on to devices", async () => {
    const { person } = await relayFor();
    const { runtime } = await acceptedTunnel(person);
    const { device: phone } = await device(person);
    const newer = person.ticket({ at: Date.now() });
    runtime.send({ type: "ticket_renew", ticket: encodeBase64url(newer) });
    expect(await phone.take(1)).toEqual([{ type: "home_ticket", ticket: encodeBase64url(newer) }]);
    runtime.send({ type: "ticket_renew", ticket: encodeBase64url(person.ticket({ at: Date.now() - 60_000 })) });
    expect(await runtime.next("relay_error")).toEqual({ type: "relay_error", code: "ticket_refused", detail: "old_ticket" });
    expect(await runtime.closedWith()).toBe(1008);
  });

  it("answers pings, and closes a tunnel gone quiet for 75 seconds with 1001", async () => {
    const { person } = await relayFor();
    const logged = vi.spyOn(console, "log");
    const { runtime } = await acceptedTunnel(person);
    const { device: phone } = await device(person);
    runtime.send({ type: "ping", at: 5 });
    expect(await runtime.next("pong")).toMatchObject({ type: "pong", at: expect.any(Number) });
    await runInDurableObject(syloStub(env, person.name), async (instance, state) => {
      for (const socket of state.getWebSockets(HOME_TAG)) {
        socket.serializeAttachment({ ...(socket.deserializeAttachment() as object), heard: Date.now() - 76_000 });
      }
      await instance.alarm();
    });
    expect(await runtime.closedWith()).toBe(1001);
    expect(await phone.take(1)).toEqual([{ type: "home_state", state: "offline", since: expect.any(Number) }]);
    // The next tunnel's line says the home was away from the last word on the quiet one, at least the 75 seconds.
    await acceptedTunnel(person);
    const opened = logLines(logged, "home.tunnel").filter((line) => line.step === "open");
    expect(opened.at(-1)).toMatchObject({ after: "quiet", down_ms: expect.any(Number) });
    expect(Number(opened.at(-1)?.down_ms)).toBeGreaterThanOrEqual(76_000);
    expect(opened[0]).not.toHaveProperty("after");
  });
});

describe("channels", { timeout: 30_000 }, () => {
  it("are forwarded byte for byte both ways, numbered on the tunnel, and closed from either side", async () => {
    const { person } = await relayFor();
    const { runtime } = await acceptedTunnel(person);
    const { device: phone } = await device(person);
    const handshake = crypto.getRandomValues(new Uint8Array(96));
    phone.send({ type: "channel_open", handshake: encodeBase64url(handshake) });
    expect(await runtime.next("channel_open")).toEqual({ type: "channel_open", channel: 1, from: "client" });
    expect(await runtime.nextData()).toMatchObject({ kind: DATA_CHANNEL, number: 1, payload: handshake });
    // The computer's answer and a transport message of 65535 bytes, the most one carries, come to the device unchanged.
    const answer = crypto.getRandomValues(new Uint8Array(48));
    const largest = crypto.getRandomValues(new Uint8Array(65_535));
    runtime.sendBytes(dataMessage(DATA_CHANNEL, 1, answer));
    runtime.sendBytes(dataMessage(DATA_CHANNEL, 1, largest));
    const carried = await phone.take(2);
    expect(carried.map((frame) => (frame.type === "channel_data" ? decodeBase64url(frame.data) : frame))).toEqual([answer, largest]);
    const proof = crypto.getRandomValues(new Uint8Array(300));
    phone.send({ type: "channel_data", data: encodeBase64url(proof) });
    expect(await runtime.nextData()).toMatchObject({ number: 1, payload: proof });
    // A message for a channel no connection holds is dropped without an answer.
    runtime.sendBytes(dataMessage(DATA_CHANNEL, 9, answer));
    runtime.send({ type: "channel_close", channel: 1, reason: "ended" });
    expect(await phone.take(1)).toEqual([{ type: "channel_closed", reason: "ended" }]);
    // A second channel takes the next number, never one used while the tunnel lives; the device's going ends it.
    const { device: laptop } = await device(person);
    laptop.send({ type: "channel_open", handshake: encodeBase64url(handshake) });
    expect(await runtime.next("channel_open")).toEqual({ type: "channel_open", channel: 2, from: "client" });
    laptop.close(1000);
    expect(await runtime.next("channel_close")).toEqual({ type: "channel_close", channel: 2, reason: "client_gone" });
  });

  it("are told home_offline with no tunnel, and when the tunnel goes", async () => {
    const { person } = await relayFor();
    const { device: phone } = await device(person);
    phone.send({ type: "channel_open", handshake: encodeBase64url(new Uint8Array(96)) });
    expect(await phone.take(1)).toEqual([{ type: "channel_closed", reason: "home_offline" }]);
    const { runtime } = await acceptedTunnel(person);
    expect(await phone.take(2)).toEqual([
      { type: "home_ticket", ticket: expect.any(String) },
      { type: "home_state", state: "online", since: expect.any(Number) },
    ]);
    phone.send({ type: "channel_open", handshake: encodeBase64url(new Uint8Array(96)) });
    await runtime.next("channel_open");
    runtime.close(1000);
    expect(await phone.take(2)).toEqual([
      { type: "channel_closed", reason: "home_offline" },
      { type: "home_state", state: "offline", since: expect.any(Number) },
    ]);
  });

  it("refuse past 64 open for the account", async () => {
    const { person } = await relayFor();
    const { runtime } = await acceptedTunnel(person);
    const devices = await Promise.all(Array.from({ length: 64 }, async () => (await device(person)).device));
    for (const opened of devices) {
      opened.send({ type: "channel_open", handshake: encodeBase64url(new Uint8Array(96)) });
    }
    await vi.waitFor(() => expect(runtime.frames.filter((frame) => frame.type === "channel_open")).toHaveLength(64), { timeout: 20_000 });
    const { device: late } = await device(person);
    late.send({ type: "channel_open", handshake: encodeBase64url(new Uint8Array(96)) });
    expect((await late.until((frame) => frame.type === "channel_closed", 20_000)).frame).toEqual({ type: "channel_closed", reason: "too_many_channels" });
  });

  it("drop a runtime's message past 200 a second with no word to the device, which is why a runtime keeps to the limit itself", async () => {
    holdClock();
    const { person } = await relayFor();
    const { runtime } = await acceptedTunnel(person);
    const { device: phone } = await device(person);
    phone.send({ type: "channel_open", handshake: encodeBase64url(new Uint8Array(96)) });
    const { channel } = await runtime.next("channel_open");
    await runtime.nextData();
    for (let count = 0; count < 234; count++) {
      runtime.sendBytes(dataMessage(DATA_CHANNEL, channel, new Uint8Array([count % 251, 1, 2, 3])));
    }
    expect(await runtime.next("relay_error", 20_000)).toEqual({ type: "relay_error", code: "over_limit" });
    const carried = () => phone.arrivals.filter(({ frame }) => frame.type === "channel_data").length;
    await vi.waitFor(() => expect(carried()).toBe(200), { timeout: 20_000 });
    expect(phone.arrivals.filter(({ frame }) => frame.type === "channel_closed")).toEqual([]);
  });

  it("close one past its megabyte a second, and the runtime hears the client went", async () => {
    const clock = holdClock();
    const { person } = await relayFor();
    const { runtime } = await acceptedTunnel(person);
    const { device: phone } = await device(person);
    phone.send({ type: "channel_open", handshake: encodeBase64url(new Uint8Array(96)) });
    await runtime.next("channel_open");
    await runtime.nextData();
    const message = () => phone.send({ type: "channel_data", data: encodeBase64url(new Uint8Array(65_535)) });
    const closed = () => phone.arrivals.filter(({ frame }) => frame.type === "channel_closed");
    // The handshake's 96 bytes count, so 15 full messages are the most a first second takes (16 would be 1048656 bytes of 1048576)...
    for (let count = 0; count < 15; count++) {
      message();
      await runtime.nextData();
    }
    expect(closed()).toEqual([]);
    // ...and a second later the channel is full again: sixteen messages, 1048560 bytes, all go through.
    clock.advance(1000);
    for (let count = 0; count < 16; count++) {
      message();
      await runtime.nextData();
    }
    expect(closed()).toEqual([]);
    // The seventeenth in that second is past it.
    message();
    expect((await phone.until((frame) => frame.type === "channel_closed", 20_000)).frame).toEqual({ type: "channel_closed", reason: "over_limit" });
    expect(await runtime.next("channel_close", 20_000)).toEqual({ type: "channel_close", channel: 1, reason: "client_gone" });
  });
});

/** A mailbox put of `id`, its item, intent and keys made of `size` bytes each. */
function put(id: string, size = 32): { type: "mailbox_put"; clientMessageId: string; item: string; intent: string; keys: string } {
  const bytes = encodeBase64url(new Uint8Array(size).fill(7));
  return { type: "mailbox_put", clientMessageId: id, item: bytes, intent: bytes, keys: bytes };
}

describe("the mailbox", { timeout: 30_000 }, () => {
  it("holds a full device's messages while the computer is away and delivers them in order, at most 16 unanswered", async () => {
    const { person } = await relayFor();
    const { device: phone } = await device(person);
    const { device: laptop } = await device(person);
    for (let index = 0; index < 20; index++) {
      phone.send(put(`msg-${index}`));
    }
    const held = await phone.take(20);
    expect(held).toEqual(Array.from({ length: 20 }, (_, index) => ({ type: "mailbox_held", clientMessageId: `msg-${index}` })));
    // The same message again keeps the first, answered held again.
    phone.send(put("msg-0", 8));
    expect(await phone.take(1)).toEqual([{ type: "mailbox_held", clientMessageId: "msg-0" }]);
    const { runtime, welcome } = await acceptedTunnel(person);
    expect(welcome.mailbox).toBe(20);
    await vi.waitFor(() => expect(runtime.frames.filter((frame) => frame.type === "mailbox_item")).toHaveLength(16));
    const first = await runtime.next("mailbox_item");
    expect(first).toMatchObject({ clientMessageId: "msg-0", item: encodeBase64url(new Uint8Array(32).fill(7)) });
    runtime.send({ type: "mailbox_ack", clientMessageId: "msg-0" });
    runtime.send({ type: "mailbox_ack", clientMessageId: "msg-1", refused: "invalid_item" });
    // Every connection is told; the room the answers made goes to the next items, in order.
    for (const connection of [phone, laptop]) {
      const told = (await connection.take(4)).filter((frame) => frame.type === "delivered" || frame.type === "mailbox_refused");
      expect(told).toEqual([
        { type: "delivered", clientMessageId: "msg-0" },
        { type: "mailbox_refused", clientMessageId: "msg-1", code: "invalid_item" },
      ]);
    }
    await vi.waitFor(() =>
      expect(runtime.frames.filter((frame) => frame.type === "mailbox_item").map((frame) => frame.type === "mailbox_item" && frame.clientMessageId)).toContain(
        "msg-17",
      ),
    );
  });

  it("refuses past 500 items and past 50 MB, and drops what is older than seven days", async () => {
    const { person } = await relayFor();
    const { device: phone } = await device(person);
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      for (let index = 0; index < 500; index++) {
        state.storage.sql.exec(
          "INSERT INTO relay_mailbox (client_message_id, at, size, item, intent, keys) VALUES (?, ?, 3, 'AAAA', 'AAAA', 'AAAA')",
          `old-${index}`,
          Date.now(),
        );
      }
    });
    phone.send(put("msg-full"));
    expect(await phone.take(1)).toEqual([{ type: "mailbox_refused", clientMessageId: "msg-full", code: "mailbox_full" }]);
    await runInDurableObject(syloStub(env, person.name), async (instance, state) => {
      state.storage.sql.exec("DELETE FROM relay_mailbox");
      state.storage.sql.exec(
        "INSERT INTO relay_mailbox (client_message_id, at, size, item, intent, keys) VALUES ('big', ?, ?, 'AAAA', 'AAAA', 'AAAA')",
        Date.now(),
        50 * 1024 * 1024 - 64,
      );
      state.storage.sql.exec(
        "INSERT INTO relay_mailbox (client_message_id, at, size, item, intent, keys) VALUES ('stale', ?, 3, 'AAAA', 'AAAA', 'AAAA')",
        Date.now() - 7 * 24 * 60 * 60_000 - 1,
      );
      await instance.alarm();
      const left = state.storage.sql.exec("SELECT client_message_id FROM relay_mailbox").toArray();
      expect(left.map((row) => row.client_message_id)).toEqual(["big"]);
    });
    phone.send(put("msg-big", 64));
    expect(await phone.take(1)).toEqual([{ type: "mailbox_refused", clientMessageId: "msg-big", code: "mailbox_full" }]);
  });

  it("takes nothing from a companion, which signs no intent", async () => {
    const { person } = await relayFor();
    const { connectCompanion } = await import("../test-device.ts");
    const browser = await connectCompanion(person.name, encodeBase64url(new Uint8Array(32).fill(5)));
    browser.send({ type: "hello", minor: 111, afterSeq: 0, client: "test/1.0" });
    expect((await browser.take(1))[0]).toMatchObject({ type: "welcome", minor: 111 });
    browser.send(put("msg-1"));
    expect(await browser.take(1)).toEqual([{ type: "error", code: "device_required", version: "1.111", clientMessageId: "msg-1" }]);
  });
});

/** A mailbox put of `id` under a real one-turn `intent`, its item and keys made of filler bytes. */
function putUnder(id: string, intent: Uint8Array): ReturnType<typeof put> {
  return { ...put(id), intent: encodeBase64url(intent) };
}

/** A tunnel accepted with the runtime speaking `minor`. */
async function tunnelAt(person: HomePerson, minor: number, ticket?: Uint8Array): Promise<Runtime> {
  const runtime = await openTunnel(person);
  await runtime.hello(person, { minor, ...(ticket === undefined ? {} : { ticket }) });
  await runtime.next("relay_welcome");
  return runtime;
}

/** The ids of the mailbox items sent to the runtime so far, in the line of items aside or the other, in order. */
function sent(runtime: Runtime, aside: boolean): string[] {
  return runtime.frames
    .filter((frame): frame is Extract<ToHomeFrame, { type: "mailbox_item" }> => frame.type === "mailbox_item" && (frame.aside === true) === aside)
    .map((frame) => frame.clientMessageId);
}

/** What every device was told of the mailbox's items once the runtime answered: `delivered` and `mailbox_refused`, in order. */
function toldOf(phone: Device): ServerFrame[] {
  return phone.arrivals.map((arrival) => arrival.frame).filter((frame) => frame.type === "delivered" || frame.type === "mailbox_refused");
}

function ids(prefix: string, from: number, to: number): string[] {
  return Array.from({ length: to - from }, (_, index) => `${prefix}-${from + index}`);
}

/** The relay has dealt with every frame the runtime sent before this. */
async function settled(runtime: Runtime): Promise<void> {
  runtime.send({ type: "ping", at: 1 });
  await runtime.next("pong");
}

/** The person's own Chrome's connection, as the edge Worker opens one for a paired extension whose token names `grant`, or names none. */
async function connectChrome(person: HomePerson, grant?: string): Promise<{ readonly device: Device; readonly subprotocol: string | null }> {
  const { GRANT_HEADER, ROLE_HEADER, USER_ID_HEADER } = await import("../connect.ts");
  const headers = { upgrade: "websocket", [USER_ID_HEADER]: person.name, [ROLE_HEADER]: "box", ...(grant === undefined ? {} : { [GRANT_HEADER]: grant }) };
  const response = await syloStub(env, person.name).fetch("https://sylo.invalid/connect", { headers });
  const { Device: Connection } = await import("../test-device.ts");
  return { device: new Connection(response.webSocket as WebSocket), subprotocol: response.headers.get("sec-websocket-protocol") };
}

describe("the person's own Chrome (from 1.12)", { timeout: 30_000 }, () => {
  const grant = encodeBase64url(new Uint8Array(32).fill(7));

  it("is answered sylo and welcomed as a device, its channel marked box with the token's grant for a runtime of 1.12", async () => {
    const { person } = await relayFor();
    const runtime = await tunnelAt(person, 12);
    const { device: chrome, subprotocol } = await connectChrome(person, grant);
    // The answer a relay gives every device, which tells the extension it reached no Sylo of its own (client protocol, rule 998).
    expect(subprotocol).toBe("sylo");
    chrome.send({ type: "hello", minor: 114, afterSeq: 0, client: "test-chrome/1.0" });
    expect((await chrome.take(1))[0]).toMatchObject({ type: "welcome", minor: 114, home: { state: "online", ticket: expect.any(String) } });
    chrome.send({ type: "heads_get", requestId: "h1", from: 0 });
    expect((await chrome.take(1))[0]).toMatchObject({ type: "heads", requestId: "h1" });
    const handshake = crypto.getRandomValues(new Uint8Array(96));
    chrome.send({ type: "channel_open", handshake: encodeBase64url(handshake) });
    expect(await runtime.next("channel_open")).toEqual({ type: "channel_open", channel: 1, from: "box", grant });
    expect(await runtime.nextData()).toMatchObject({ kind: DATA_CHANNEL, number: 1, payload: handshake });
    // The runtime's word that the grant is over reaches the extension as it is (the home spec, rule 71).
    runtime.send({ type: "channel_close", channel: 1, reason: "grant_ended" });
    expect(await chrome.take(1)).toEqual([{ type: "channel_closed", reason: "grant_ended" }]);
    // It signs no intent, so it leaves nothing in the mailbox.
    chrome.send(put("msg-1"));
    expect(await chrome.take(1)).toEqual([{ type: "error", code: "device_required", version: "1.114", clientMessageId: "msg-1" }]);
  });

  it("passes a companion's token grant with its channel too, for a runtime of 1.12", async () => {
    const { person } = await relayFor();
    const runtime = await tunnelAt(person, 12);
    const { connectCompanion } = await import("../test-device.ts");
    const browser = await connectCompanion(person.name, grant);
    browser.send({ type: "hello", minor: 114, afterSeq: 0, client: "test/1.0" });
    await browser.take(1);
    browser.send({ type: "channel_open", handshake: encodeBase64url(new Uint8Array(96)) });
    expect(await runtime.next("channel_open")).toEqual({ type: "channel_open", channel: 1, from: "companion", grant });
  });

  it("opens no channel to a runtime below 1.12, and passes it no grant", async () => {
    const { person } = await relayFor();
    const runtime = await tunnelAt(person, 11);
    const { device: chrome } = await connectChrome(person, grant);
    chrome.send({ type: "hello", minor: 114, afterSeq: 0, client: "test-chrome/1.0" });
    await chrome.take(1);
    chrome.send({ type: "channel_open", handshake: encodeBase64url(new Uint8Array(96)) });
    expect(await chrome.take(1)).toEqual([{ type: "channel_closed", reason: "ended" }]);
    const { connectCompanion } = await import("../test-device.ts");
    const browser = await connectCompanion(person.name, grant);
    browser.send({ type: "hello", minor: 114, afterSeq: 0, client: "test/1.0" });
    await browser.take(1);
    browser.send({ type: "channel_open", handshake: encodeBase64url(new Uint8Array(96)) });
    expect(await runtime.next("channel_open")).toEqual({ type: "channel_open", channel: 1, from: "companion" });
  });

  it("refuses a Chrome whose token names no grant as it refuses a host", async () => {
    const { person } = await relayFor();
    const { device: chrome } = await connectChrome(person);
    chrome.send({ type: "hello", minor: 114, afterSeq: 0, client: "test-chrome/1.0" });
    expect(await chrome.take(1)).toEqual([{ type: "error", code: "home_update_needed", version: "1.111" }]);
    expect((await chrome.closed).code).toBe(1008);
  });
});

describe("items the runtime can't open for its activation (from 1.11)", { timeout: 30_000 }, () => {
  it("moves aside the items for an earlier start, so one for the current start is answered at home, and sends the old ones after, in order", async () => {
    const { person } = await relayFor();
    const { device: phone } = await device(person);
    const earlier = person.crypto.createActivation();
    for (const id of ids("old", 0, 20)) {
      phone.send(putUnder(id, person.oneTurn(earlier)));
    }
    phone.send(putUnder("now", person.oneTurn()));
    await phone.take(21);
    const runtime = await tunnelAt(person, ASIDE_MINOR);
    await vi.waitFor(() => expect(sent(runtime, false)).toHaveLength(16));
    expect(sent(runtime, false)).toEqual(ids("old", 0, 16));
    // None opens for the runtime's activation: each goes back as `stale_intent`, and the first line goes on to the newer items.
    for (const id of ids("old", 0, 16)) {
      runtime.send({ type: "mailbox_ack", clientMessageId: id, refused: "stale_intent" });
    }
    await vi.waitFor(() => expect(sent(runtime, false)).toContain("now"));
    expect(sent(runtime, false).slice(16)).toEqual([...ids("old", 16, 20), "now"]);
    for (const id of ids("old", 16, 20)) {
      runtime.send({ type: "mailbox_ack", clientMessageId: id, refused: "stale_intent" });
    }
    runtime.send({ type: "mailbox_ack", clientMessageId: "now" });
    await phone.until((frame) => frame.type === "delivered" && frame.clientMessageId === "now");
    // An item moved aside is still held for the device: nobody is told it went.
    expect(toldOf(phone)).toEqual([{ type: "delivered", clientMessageId: "now" }]);
    // The items aside are a second line of 16, in the order taken, which the runtime answers once a device's session stores them.
    await vi.waitFor(() => expect(sent(runtime, true)).toHaveLength(16));
    expect(sent(runtime, true)).toEqual(ids("old", 0, 16));
    for (const id of ids("old", 0, 16)) {
      runtime.send({ type: "mailbox_ack", clientMessageId: id });
    }
    await vi.waitFor(() => expect(sent(runtime, true)).toHaveLength(20));
    expect(sent(runtime, true)).toEqual(ids("old", 0, 20));
    for (const id of ids("old", 16, 20)) {
      runtime.send({ type: "mailbox_ack", clientMessageId: id });
    }
    await phone.until((frame) => frame.type === "delivered" && frame.clientMessageId === "old-19");
    expect(toldOf(phone)).toEqual(["now", ...ids("old", 0, 20)].map((clientMessageId) => ({ type: "delivered", clientMessageId })));
    const left = await runInDurableObject(syloStub(env, person.name), async (_instance, state) =>
      state.storage.sql.exec("SELECT COUNT(*) AS count FROM relay_mailbox").one(),
    );
    expect(left.count).toBe(0);
  });

  it("moves aside the items whose intent ran out while the computer slept, and one sent since is still answered at home", async () => {
    const { person } = await relayFor();
    const { device: phone } = await device(person);
    const slept = Date.now() - 13 * 60 * 60_000;
    for (const id of ids("slept", 0, 18)) {
      phone.send(putUnder(id, person.oneTurn(person.runtime, { nbf: slept, exp: slept + 12 * 60 * 60_000 })));
    }
    phone.send(putUnder("now", person.oneTurn()));
    await phone.take(19);
    const runtime = await tunnelAt(person, ASIDE_MINOR);
    await vi.waitFor(() => expect(sent(runtime, false)).toHaveLength(16));
    for (const id of ids("slept", 0, 16)) {
      runtime.send({ type: "mailbox_ack", clientMessageId: id, refused: "stale_intent" });
    }
    await vi.waitFor(() => expect(sent(runtime, false)).toContain("now"));
    expect(sent(runtime, false).slice(16)).toEqual([...ids("slept", 16, 18), "now"]);
    runtime.send({ type: "mailbox_ack", clientMessageId: "now" });
    await phone.until((frame) => frame.type === "delivered" && frame.clientMessageId === "now");
    await vi.waitFor(() => expect(sent(runtime, true)).toEqual(ids("slept", 0, 16)));
    expect(toldOf(phone)).toEqual([{ type: "delivered", clientMessageId: "now" }]);
  });

  it("keeps an item called stale whose intent the relay finds good for the current start, or can't read, and never deletes on that word", async () => {
    const { person } = await relayFor();
    const { device: phone } = await device(person);
    phone.send(putUnder("now", person.oneTurn()));
    phone.send(put("junk"));
    await phone.take(2);
    const runtime = await tunnelAt(person, ASIDE_MINOR, person.ticket({ at: Date.now() - 5000 }));
    await vi.waitFor(() => expect(sent(runtime, false)).toEqual(["now", "junk"]));
    runtime.send({ type: "mailbox_ack", clientMessageId: "now", refused: "stale_intent" });
    runtime.send({ type: "mailbox_ack", clientMessageId: "junk", refused: "stale_intent" });
    await settled(runtime);
    expect(sent(runtime, true)).toEqual([]);
    expect(toldOf(phone)).toEqual([]);
    const rows = await runInDurableObject(syloStub(env, person.name), async (_instance, state) =>
      state.storage.sql.exec("SELECT client_message_id, aside FROM relay_mailbox ORDER BY seq").toArray(),
    );
    expect(rows).toEqual([
      { client_message_id: "now", aside: 0 },
      { client_message_id: "junk", aside: 0 },
    ]);
    // Still in the first line: the next tunnel sends both again.
    const next = await tunnelAt(person, ASIDE_MINOR, person.ticket());
    await vi.waitFor(() => expect(sent(next, false)).toEqual(["now", "junk"]));
  });

  it("keeps today's single line for a runtime below 1.11, which holds what it can't open", async () => {
    const { person } = await relayFor();
    const { device: phone } = await device(person);
    const earlier = person.crypto.createActivation();
    for (const id of ids("old", 0, 20)) {
      phone.send(putUnder(id, person.oneTurn(earlier)));
    }
    await phone.take(20);
    const runtime = await tunnelAt(person, ASIDE_MINOR - 1);
    await vi.waitFor(() => expect(sent(runtime, false)).toHaveLength(16));
    await settled(runtime);
    expect(sent(runtime, false)).toEqual(ids("old", 0, 16));
    expect(sent(runtime, true)).toEqual([]);
    // The code is 1.11's, but even sent below it the relay deletes nothing on it and tells nobody.
    runtime.send({ type: "mailbox_ack", clientMessageId: "old-0", refused: "stale_intent" });
    await settled(runtime);
    expect(toldOf(phone)).toEqual([]);
    const left = await runInDurableObject(syloStub(env, person.name), async (_instance, state) =>
      state.storage.sql.exec("SELECT COUNT(*) AS count FROM relay_mailbox").one(),
    );
    expect(left.count).toBe(20);
    expect(runtime.frames.filter((frame) => frame.type === "mailbox_item" && frame.aside !== undefined)).toEqual([]);
  });

  it("adds the aside column to a mailbox made before 1.11, keeping what it held", async () => {
    const { person } = await relayFor();
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      state.storage.sql.exec("DROP TABLE relay_mailbox");
      state.storage.sql.exec(
        "CREATE TABLE relay_mailbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, client_message_id TEXT NOT NULL UNIQUE, at INTEGER NOT NULL, size INTEGER NOT NULL, item TEXT NOT NULL, intent TEXT NOT NULL, keys TEXT NOT NULL, sent_to TEXT)",
      );
      state.storage.sql.exec(
        "INSERT INTO relay_mailbox (client_message_id, at, size, item, intent, keys) VALUES ('before', ?, 3, 'AAAA', 'AAAA', 'AAAA')",
        Date.now(),
      );
      await state.storage.sync();
      state.abort("restart");
    }).catch(() => undefined);
    const runtime = await tunnelAt(person, ASIDE_MINOR);
    await vi.waitFor(() => expect(sent(runtime, false)).toEqual(["before"]));
    const rows = await runInDurableObject(syloStub(env, person.name), async (_instance, state) =>
      state.storage.sql.exec("SELECT client_message_id, aside FROM relay_mailbox").toArray(),
    );
    expect(rows).toEqual([{ client_message_id: "before", aside: 0 }]);
  });
});

describe("the online state", { timeout: 30_000 }, () => {
  it("goes starting, online, asleep and updating as the relay sees the tunnel and the runtime's word", async () => {
    const { person } = await relayFor();
    const { device: phone, welcome } = await device(person);
    expect(welcome).toMatchObject({ home: { state: "offline", since: 0 } });
    const { runtime } = await acceptedTunnel(person, "starting");
    expect((await phone.take(2))[1]).toEqual({ type: "home_state", state: "starting", since: expect.any(Number) });
    runtime.send({ type: "home_state_set", state: "ready" });
    expect(await phone.take(1)).toEqual([{ type: "home_state", state: "online", since: expect.any(Number) }]);
    // Asleep is told only once the tunnel closes after the word.
    runtime.send({ type: "home_state_set", state: "asleep" });
    runtime.close(1000);
    expect(await phone.take(1)).toEqual([{ type: "home_state", state: "asleep", since: expect.any(Number) }]);
    const { runtime: back } = await acceptedTunnel(person);
    // The newer tunnel's ticket comes before its state: a device told online opens a channel at once, with the ticket it holds.
    expect(await phone.take(2)).toEqual([
      { type: "home_ticket", ticket: expect.any(String) },
      { type: "home_state", state: "online", since: expect.any(Number) },
    ]);
    back.send({ type: "home_state_set", state: "updating" });
    back.close(1000);
    const [updating] = await phone.take(1);
    expect(updating).toEqual({ type: "home_state", state: "updating", since: expect.any(Number) });
    // Ten minutes on, updating with no tunnel is offline since the moment it passed.
    await runInDurableObject(syloStub(env, person.name), async (instance, state) => {
      const record = state.storage.kv.get<{ since: number }>("relay.state");
      state.storage.kv.put("relay.state", { ...record, since: (record?.since ?? 0) - 10 * 60_000 - 1 });
      await instance.alarm();
    });
    expect(await phone.take(1)).toEqual([{ type: "home_state", state: "offline", since: expect.any(Number) }]);
  });

  it("is failing after five tunnels closed with no word within ten minutes, until one is accepted", async () => {
    const { person } = await relayFor();
    const { device: phone } = await device(person);
    for (let count = 0; count < 5; count++) {
      const { runtime } = await acceptedTunnel(person, "starting");
      runtime.close(1000);
      await runtime.closed;
    }
    await vi.waitFor(async () => {
      const states = (await phone.drain()).filter((frame) => frame.type === "home_state");
      expect(states.at(-1)).toEqual({ type: "home_state", state: "failing", since: expect.any(Number) });
    });
    await acceptedTunnel(person);
    await vi.waitFor(async () => expect((await phone.drain()).filter((frame) => frame.type === "home_state").at(-1)).toMatchObject({ state: "online" }));
  });
});

describe("relay mode", { timeout: 30_000 }, () => {
  it("answers another person's Sylo with the route's store-time checks, keeps nothing it refuses, and says no `contacts` to a device (the people spec, rule 48)", async () => {
    const { person } = await relayFor();
    const from = new Uint8Array(32).fill(7);
    // A relay answers the route as a Sylo in the cloud does (the home spec, rule 77): bytes that are no envelope, and one past its size, are refused.
    expect(await syloStub(env, person.name).peerPut(from, new Uint8Array(300))).toEqual({ answer: "refused", code: "bad_envelope" });
    expect(await syloStub(env, person.name).peerPut(from, new Uint8Array(65_537))).toEqual({ answer: "refused", code: "too_large" });
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
      expect(state.storage.sql.exec("SELECT * FROM peer_items").toArray()).toEqual([]);
      expect(state.storage.sql.exec("SELECT * FROM peer_seen").toArray()).toEqual([]);
    });
    // And it says no `contacts` to a device: its devices tell the lists to the computer's Sylo through their channels.
    const { welcome } = await device(person);
    expect((welcome as { readonly caps?: readonly string[] }).caps ?? []).not.toContain("contacts");
  });

  it("makes no activation key, takes no intent, reads no record and starts no run", async () => {
    const { person, backend } = await relayFor();
    const activations = vi.spyOn(SyloCrypto.prototype, "createActivation");
    const logged = vi.spyOn(console, "log");
    const { runtime } = await acceptedTunnel(person);
    const { device: phone, welcome } = await device(person);
    expect(welcome).not.toHaveProperty("activationKey");
    // A session, a message and a routine's intent outside a channel are each refused, and the connection stays open.
    const { id: _, ...session } = person.session(encodeBase64url(person.runtime.keyObject));
    phone.send(session);
    phone.send({ type: "send", clientMessageId: "msg-1", text: "Dinner at eight?" });
    expect(await phone.take(2)).toEqual([
      { type: "error", code: "home_channel_required", version: "1.111" },
      { type: "error", code: "home_channel_required", version: "1.111", clientMessageId: "msg-1" },
    ]);
    phone.send({ type: "channel_open", handshake: encodeBase64url(new Uint8Array(96)) });
    await runtime.next("channel_open");
    await runInDurableObject(syloStub(env, person.name), async (instance) => {
      await instance.alarm();
    });
    expect(activations).not.toHaveBeenCalled();
    // The backend was asked for nothing of the person's: no intent registered, no record read or written, no one notified.
    expect(backend.registered).toEqual([]);
    expect(backend.reads).toEqual([]);
    expect(backend.notified).toEqual([]);
    expect(backend.answered.map((answered) => answered.target).filter((target) => !target.startsWith("/v1/bundle"))).toEqual([]);
    const events = logged.mock.calls.map(([line]) => String(line));
    expect(events.filter((line) => /"(turn|run|routine|reminder)\./.test(line))).toEqual([]);
  });

  it("is entered and left only from verified heads, which the tunnel is passed", async () => {
    const logged = vi.spyOn(console, "log");
    const person = new HomePerson({ inCloud: true });
    const backend = new TestBackend(person);
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const request = new Request(input, init);
      return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
    });
    woken.add(person.name);
    await seedRelay(person);
    // In the cloud: a device gets a Sylo's own welcome, with its activation key, and a tunnel is refused not_home.
    const cloud = await connect(person.name);
    const [cloudWelcome] = await cloud.open(0, 0);
    expect(cloudWelcome).toHaveProperty("activationKey");
    const refused = await openTunnel(person);
    await refused.hello(person, { ticket: person.ticket() });
    expect(await refused.next("relay_error")).toEqual({ type: "relay_error", code: "not_home" });
    // A head that isn't the next one, its signature broken, moves nothing.
    const head = person.homeOn(person.device);
    const forged = head.slice();
    forged[forged.length - 1] = (forged[forged.length - 1] as number) ^ 1;
    expect((await syloStub(env, person.name).edgeCancel({ head: forged })).head).not.toBe("taken");
    expect((await syloStub(env, person.name).edgeCancel({ head })).head).toBe("taken");
    expect((await cloud.closed).code).toBe(1001);
    // Started again as the relay: a device now reads the home.
    const relayed = await vi.waitFor(
      async () => {
        const { welcome } = await device(person);
        expect(welcome).toHaveProperty("home");
        return welcome;
      },
      { timeout: 10_000, interval: 200 },
    );
    expect(relayed).toMatchObject({ home: { device: encodeBase64url(person.homeId) } });
    const { runtime } = await acceptedTunnel(person);
    const { device: phone } = await device(person);
    // A head that drops the home: passed to the tunnel, which is told not_home; every device hears the move back, and the Sylo is in the cloud again.
    const back = person.homeOn(null);
    expect((await syloStub(env, person.name).edgeCancel({ head: back })).head).toBe("taken");
    expect(await runtime.next("head")).toEqual({ type: "head", head: encodeBase64url(back) });
    expect(await runtime.next("relay_error")).toEqual({ type: "relay_error", code: "not_home" });
    expect(await runtime.closedWith()).toBe(1008);
    expect(await phone.take(1)).toEqual([{ type: "home_moved" }]);
    // No package of the computer's own leave was told, the head still lists it and its tunnel was open: a drop, said content-free. This computer
    // never took a tail, so the cloud's copy is whole and nothing is waited for.
    const left = logged.mock.calls.map(([line]) => String(line)).find((line) => line.includes('"home.mode"') && line.includes('"left"'));
    expect(left).toMatch(/"by":2/);
    expect(left).toMatch(/"online":1/);
    expect(left).toMatch(/"listed":1/);
    const record = await vi.waitFor(
      async () => {
        const kept = await runInDurableObject(syloStub(env, person.name), async (_instance, state) =>
          state.storage.kv.get<Record<string, unknown>>("back.record"),
        );
        expect(kept).toBeDefined();
        return kept;
      },
      { timeout: 10_000, interval: 200 },
    );
    expect(record).toMatchObject({ whole: true });
    expect(record).not.toHaveProperty("drop");
    await vi.waitFor(
      async () => {
        const again = await connect(person.name);
        const [welcome] = await again.open(0, 0);
        expect(welcome).toHaveProperty("activationKey");
      },
      { timeout: 10_000, interval: 200 },
    );
  });

  it("refuses a client below the home's minor and any host, and tells the tunnel of the account's purge", async () => {
    const { person } = await relayFor();
    const old = await connect(person.name);
    old.send({ type: "hello", minor: 107, afterSeq: 0, client: "test/1.0" });
    expect(await old.take(1)).toEqual([{ type: "error", code: "home_update_needed", version: "1.107" }]);
    expect((await old.closed).code).toBe(1008);
    const { ROLE_HEADER, USER_ID_HEADER } = await import("../connect.ts");
    const response = await syloStub(env, person.name).fetch("https://sylo.invalid/connect", {
      headers: { upgrade: "websocket", [USER_ID_HEADER]: person.name, [ROLE_HEADER]: "host" },
    });
    const { Device: Connection } = await import("../test-device.ts");
    const host = new Connection(response.webSocket as WebSocket);
    host.send({ type: "hello", minor: 111, afterSeq: 0 });
    expect(await host.take(1)).toEqual([{ type: "error", code: "home_update_needed", version: "1.111" }]);
    const { runtime } = await acceptedTunnel(person);
    await syloStub(env, person.name).purgeAccount();
    expect(await runtime.next("relay_error")).toEqual({ type: "relay_error", code: "account_gone" });
    expect(await runtime.closedWith()).toBe(1008);
  });

  it("keeps the newest manifest of each purpose the home signed, and hands a move's tail on until the computer took it", async () => {
    const { person } = await relayFor();
    const pkg = new Uint8Array(16).fill(6);
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      state.storage.kv.put("relay.tail", { manifest: encodeBase64url(person.manifest(pkg, 1, "move")), package: encodeBase64url(pkg) });
      state.storage.sql.exec("CREATE TABLE messages (seq INTEGER PRIMARY KEY, envelope BLOB)");
      state.storage.kv.put("freshStart", true);
    });
    const { runtime } = await acceptedTunnel(person);
    expect(await runtime.next("move_tail")).toMatchObject({ type: "move_tail" });
    runtime.send({ type: "package_ready", manifest: encodeBase64url(person.manifest(new Uint8Array(16).fill(1), 2)) });
    runtime.send({ type: "package_ready", manifest: encodeBase64url(person.manifest(new Uint8Array(16).fill(2), 1)) });
    const tampered = person.manifest(new Uint8Array(16).fill(3), 3);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] as number) ^ 1;
    runtime.send({ type: "package_ready", manifest: encodeBase64url(tampered) });
    runtime.send({ type: "move_ack", package: encodeBase64url(pkg), refused: "newer_storage" });
    runtime.send({ type: "ping", at: 1 });
    await runtime.next("pong");
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      const kept = state.storage.kv.get<{ backup?: { package: string; seq: number } }>("relay.packages");
      expect(kept?.backup).toMatchObject({ package: encodeBase64url(new Uint8Array(16).fill(1)), seq: 2 });
      expect(state.storage.kv.get("relay.tail")).toBeDefined();
    });
    runtime.send({ type: "move_ack", package: encodeBase64url(pkg) });
    runtime.send({ type: "ping", at: 2 });
    await runtime.next("pong");
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      const tables = state.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table'")
        .toArray()
        .map((row) => row.name);
      expect(tables).not.toContain("messages");
      expect(tables).toEqual(expect.arrayContaining(["chain_heads", "relay_mailbox"]));
      expect(state.storage.kv.get("relay.tail")).toBeUndefined();
      expect(state.storage.kv.get("freshStart")).toBeUndefined();
      expect(state.storage.kv.get("relay.state")).toBeDefined();
    });
  });
});

describe("the tunnel's limits", { timeout: 30_000 }, () => {
  it("drops past 200 messages a second, telling the runtime over_limit once, and counts again in the next second", async () => {
    const clock = holdClock();
    const { person } = await relayFor();
    const logged = vi.spyOn(console, "log");
    const { runtime } = await acceptedTunnel(person);
    const pongs = () => runtime.frames.filter((frame) => frame.type === "pong").length;
    // One second, however long the machine takes to read them all.
    for (let count = 0; count < 260; count++) {
      runtime.send({ type: "ping", at: count });
    }
    expect(await runtime.next("relay_error", 20_000)).toEqual({ type: "relay_error", code: "over_limit" });
    await vi.waitFor(() => expect(pongs()).toBe(200), { timeout: 20_000 });
    expect(runtime.frames.filter((frame) => frame.type === "relay_error")).toEqual([]);
    // The next second takes another two hundred, past which it drops again.
    clock.advance(1000);
    const before = pongs();
    for (let count = 0; count < 210; count++) {
      runtime.send({ type: "ping", at: count });
    }
    await vi.waitFor(() => expect(pongs() - before).toBe(200), { timeout: 20_000 });
    // Said once a minute at most, so not again for this second's drops; the log line says which way they went.
    expect(runtime.frames.filter((frame) => frame.type === "relay_error")).toEqual([]);
    expect(logLines(logged, "home.dropped")).toEqual([{ event: "home.dropped", kind: "rate", dir: "in", count: 1 }]);
  });

  it("counts a device's drops apart from the runtime's, and logs once a minute how many device messages it passed and the longest wait", async () => {
    const clock = holdClock();
    const { person } = await relayFor();
    const logged = vi.spyOn(console, "log");
    const { runtime } = await acceptedTunnel(person);
    const { device: phone } = await device(person);
    phone.send({ type: "channel_open", handshake: encodeBase64url(new Uint8Array(96)) });
    await runtime.next("channel_open");
    for (let count = 0; count < 210; count++) {
      phone.send({ type: "channel_data", data: encodeBase64url(new Uint8Array([count % 251, 1, 2, 3])) });
    }
    // The handshake and 199 messages fit the second; the rest are dropped on their way to the runtime.
    await vi.waitFor(() => expect(logLines(logged, "home.dropped")).toEqual([{ event: "home.dropped", kind: "rate", dir: "out", count: 1 }]), {
      timeout: 20_000,
    });
    await vi.waitFor(() => expect(runtime.data).toHaveLength(200), { timeout: 20_000 });
    expect(logLines(logged, "home.channel").filter((line) => line.step === "passed")).toEqual([]);
    clock.advance(61_000);
    phone.send({ type: "channel_data", data: encodeBase64url(new Uint8Array([7])) });
    await vi.waitFor(() =>
      expect(logLines(logged, "home.channel").filter((line) => line.step === "passed")).toEqual([
        { event: "home.channel", step: "passed", count: 200, longest_ms: 0 },
      ]),
    );
  });

  it("closes a runtime that goes on past the day's 2 GB, and takes none again that day", async () => {
    // One read of the clock for the whole test: the day seeded below is the day the relay keeps, whenever the test runs.
    vi.useFakeTimers({ toFake: ["Date"] });
    const { person } = await relayFor();
    await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      state.storage.kv.put("relay.day", { day: new Date().toISOString().slice(0, 10), bytes: 2 * 1024 * 1024 * 1024 - 10 });
    });
    const { runtime } = await acceptedTunnel(person);
    runtime.sendBytes(dataMessage(DATA_CHANNEL, 1, new Uint8Array(100)));
    expect(await runtime.next("relay_error")).toEqual({ type: "relay_error", code: "over_limit" });
    runtime.send({ type: "ping", at: 1 });
    expect(await runtime.next("relay_error")).toEqual({ type: "relay_error", code: "over_limit" });
    expect(await runtime.closedWith()).toBe(1008);
    const later = await openTunnel(person);
    await later.hello(person);
    expect(await later.next("relay_error")).toEqual({ type: "relay_error", code: "over_limit" });
  });

  it("refuses a relay frame it can't read and stays open, but closes on another version", async () => {
    const { person } = await relayFor();
    const { runtime } = await acceptedTunnel(person);
    runtime.sendText('{"v":1,"type":"ping","at":1,"device":"x"}');
    expect(await runtime.next("relay_error")).toEqual({ type: "relay_error", code: "invalid_frame" });
    runtime.sendBytes(new Uint8Array([5, 0, 0, 0, 1, 0]));
    expect(await runtime.next("relay_error")).toEqual({ type: "relay_error", code: "unknown_data" });
    runtime.send({ type: "ping", at: 2 });
    await runtime.next("pong");
    runtime.sendText('{"v":2,"type":"ping","at":1}');
    expect(await runtime.next("relay_error")).toEqual({ type: "relay_error", code: "unsupported_version" });
    expect(await runtime.closedWith()).toBe(1002);
  });
});

describe("the relay's own latency", { timeout: 30_000 }, () => {
  // The hook for the first-token target (p50 under 120 ms added, for a home on a home connection): here the relay's own leg alone, a device's
  // message to the runtime and the echo back on loopback, printed as p50 and p95. Staging with a real home measures the rest.
  it("is measured round trip through the relay", async () => {
    const { person } = await relayFor();
    const { runtime } = await acceptedTunnel(person);
    runtime.echo = true;
    // The device's side read straight off its socket, so no polling adds to what is measured.
    const response = await syloStub(env, person.name).fetch("https://sylo.invalid/connect", { headers: { upgrade: "websocket", "sylo-user-id": person.name } });
    const socket = response.webSocket as WebSocket;
    socket.accept();
    let arrived: (() => void) | undefined;
    socket.addEventListener("message", (event) => {
      if (typeof event.data === "string" && event.data.includes('"channel_data"')) {
        arrived?.();
      }
    });
    socket.send(JSON.stringify({ v: 1, type: "hello", minor: 111, afterSeq: 0 }));
    socket.send(JSON.stringify({ v: 1, type: "channel_open", handshake: encodeBase64url(new Uint8Array(96)) }));
    await new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const times: number[] = [];
    for (let round = 0; round < 50; round++) {
      const started = performance.now();
      const back = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      socket.send(JSON.stringify({ v: 1, type: "channel_data", data: encodeBase64url(crypto.getRandomValues(new Uint8Array(1024))) }));
      await back;
      times.push(performance.now() - started);
    }
    times.sort((a, b) => a - b);
    const p50 = times[Math.floor(times.length / 2)] ?? 0;
    const p95 = times[Math.floor(times.length * 0.95)] ?? 0;
    // biome-ignore lint/suspicious/noConsole: the measurement is what this hook is for, read off the run's output.
    console.log(`relay round trip on loopback: p50 ${p50.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms`);
    expect(p50).toBeLessThan(1000);
    socket.close(1000);
  });
});
