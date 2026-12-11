// A device's home channel through the relay end to end in workerd, as the app opens one (apps/app/src/core/home): the device checks the
// ticket from the relay's `welcome` against its own chain, opens the channel with the crypto core's initiator, proves itself first with its
// background key, then speaks the client protocol inside as fragments (`@sylo/protocol/client/home`); a stand-in runtime answers as the
// responder through the real tunnel. The relay carries every message byte for byte and reads none.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Result } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { encodeClientFrame } from "@sylo/protocol/client/codec";
import { cutFrame, FragmentReader, HOME_COMPANION_MINOR, HOME_MINOR } from "@sylo/protocol/client/home";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syloStub } from "../sylo.ts";
import { TEST_BACKEND_URL, TestBackend } from "../test-backend.ts";
import { connect } from "../test-device.ts";
import { DATA_CHANNEL, dataMessage } from "./frames.ts";
import { acceptedTunnel, HomePerson, seedRelay } from "./test-home.ts";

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
});

function ok<T>(result: Result<T>): T {
  if (!result.ok) {
    throw new Error(`refused: ${result.code}`);
  }
  return result;
}

describe("a device's channel through the relay", { timeout: 30_000 }, () => {
  it("opens with the core's initiator, carries the proof first, then the client protocol as fragments, both ways", async () => {
    const person = new HomePerson();
    const backend = new TestBackend(person);
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const request = new Request(input, init);
      return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
    });
    woken.add(person.name);
    await seedRelay(person);
    const { runtime } = await acceptedTunnel(person);
    // the phone is the account's other full device; the computer is the home its chain names
    const phone = await connect(person.name);
    phone.send({ type: "hello", minor: HOME_MINOR, afterSeq: 0, client: "test/1.0" });
    const [welcome] = await phone.take(1);
    if (welcome?.type !== "welcome" || welcome.home?.ticket === undefined) {
      throw new Error("no relay welcome with a ticket");
    }
    expect(welcome.home.device).toBe(encodeBase64url(person.homeId));
    const ticket = ok(person.chain.verifyHomeTicket({ ticket: decodeBase64url(welcome.home.ticket) ?? new Uint8Array(), now: Date.now(), last: null }));
    const started = ok(person.crypto.initiateHomeChannel({ account: person.account, ticket: ticket.id, key: ticket.key }));
    phone.send({ type: "channel_open", handshake: encodeBase64url(started.message) });
    const opened = await runtime.next("channel_open");
    const first = await runtime.nextData();
    const responded = ok(person.runtime.respondChannel({ account: person.account, ticket: ticket.id, message: first.payload }));
    runtime.sendBytes(dataMessage(DATA_CHANNEL, opened.channel, responded.message));
    const [second] = await phone.take(1);
    if (second?.type !== "channel_data") {
      throw new Error("no second handshake message");
    }
    const finished = ok(started.initiator.finish(decodeBase64url(second.data) ?? new Uint8Array()));
    expect(finished.hash).toEqual(responded.channel.hash);
    // the channel proof, alone and whole, before anything the channel carries (crypto objects rule 273)
    const proof = ok(
      person.other.sign("channel-proof", { account: person.account, bundle: person.chain.last().head, hash: finished.hash }, "background"),
    ).signed;
    phone.send({ type: "channel_data", data: encodeBase64url(ok(finished.channel.seal(proof)).message) });
    const proved = ok(responded.channel.open((await runtime.nextData()).payload)).plaintext;
    const opener = ok(person.chain.verifyChannelProof({ proof: proved, hash: responded.channel.hash, now: Date.now(), cancelled: [] }));
    expect("device" in opener && encodeBase64url(opener.device)).toBe(encodeBase64url(person.other.info().id));
    // the inner connection's hello, as fragments the runtime joins
    const hello = encodeClientFrame({ type: "hello", minor: HOME_MINOR, afterSeq: 0 });
    for (const plaintext of cutFrame(hello)) {
      phone.send({ type: "channel_data", data: encodeBase64url(ok(finished.channel.seal(plaintext)).message) });
    }
    const atHome = new FragmentReader();
    const heard = atHome.take(ok(responded.channel.open((await runtime.nextData()).payload)).plaintext);
    expect(heard).toEqual({ ok: true, frame: hello });
    // the runtime's answer, larger than one transport message carries, comes back in order and joins again on the phone
    const answer = JSON.stringify({
      v: 1,
      type: "welcome",
      minor: HOME_MINOR,
      latestSeq: 0,
      activationKey: encodeBase64url(ticket.activation),
      pad: "x".repeat(150_000),
    });
    const plaintexts = cutFrame(answer);
    expect(plaintexts.length).toBeGreaterThan(2);
    for (const plaintext of plaintexts) {
      runtime.sendBytes(dataMessage(DATA_CHANNEL, opened.channel, ok(responded.channel.seal(plaintext)).message));
    }
    const carried = await phone.take(plaintexts.length);
    const onPhone = new FragmentReader();
    const read = carried.map((frame) =>
      frame.type === "channel_data" ? onPhone.take(ok(finished.channel.open(decodeBase64url(frame.data) ?? new Uint8Array())).plaintext) : undefined,
    );
    expect(read.at(-1)).toEqual({ ok: true, frame: answer });
    phone.send({ type: "channel_close" });
    expect(await runtime.next("channel_close")).toEqual({ type: "channel_close", channel: opened.channel, reason: "client_gone" });
  });

  it("gives a browser of the companion's minor the account's chain, which it checks itself against its pin (rule 967)", async () => {
    const person = new HomePerson();
    const backend = new TestBackend(person);
    const real = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const request = new Request(input, init);
      return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
    });
    woken.add(person.name);
    await seedRelay(person);
    const browser = await connect(person.name);
    browser.send({ type: "hello", minor: HOME_COMPANION_MINOR, afterSeq: 0, client: "test/1.0" });
    const [welcome] = await browser.take(1);
    expect(welcome).toMatchObject({ type: "welcome", minor: HOME_COMPANION_MINOR, serverMinor: HOME_COMPANION_MINOR });
    browser.send({ type: "heads_get", requestId: "heads-1", from: 0 });
    const [answer] = await browser.take(1);
    expect(answer).toEqual({ type: "heads", requestId: "heads-1", heads: person.heads.map((head) => encodeBase64url(head)), more: false });
    browser.send({ type: "heads_get", requestId: "heads-2", from: person.heads.length - 1 });
    expect(await browser.take(1)).toEqual([
      { type: "heads", requestId: "heads-2", heads: [encodeBase64url(person.heads.at(-1) ?? new Uint8Array())], more: false },
    ]);
    // a connection of the home's first minor is refused it, the connection staying open
    const older = await connect(person.name);
    older.send({ type: "hello", minor: HOME_MINOR, afterSeq: 0, client: "test/1.0" });
    await older.take(1);
    older.send({ type: "heads_get", requestId: "heads-3", from: 0 });
    expect(await older.take(1)).toEqual([{ type: "error", code: "unknown_frame", version: `1.${HOME_MINOR}` }]);
  });
});
