// A browser's chats end to end (crypto objects change `web-talk`, rules 389 and 390; the client protocol's rule 1176), in whichever runtime imports
// this: a phone in the test build, which holds what only a native instance makes, wraps its talk secret for a browser that joined its account;
// the browser, in the key page's module, opens the wrap to a web device's talk handle and with it makes a key set, seals a message and opens it;
// and another person's phone opens both. It also seals and opens the browser's store of chats under `vault` (rule 199), which the phone's core
// opens with the same context. The key page's module (sylo_crypto_key_page.wasm) is what a key page runs, so these are the calls it makes; the
// Workers' release module has none of them (boundary.ts).

import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, test } from "vitest";
import { type BundleChain, type CompiledModule, type Result, SyloCrypto, SyloCryptoError } from "../../ts/index.ts";
import { readTape, type TapeMap, type TapeValue, withTape } from "../../ts/tape.ts";
import { type Watched, watched } from "./instance.ts";

const T0 = 1_790_000_000_000;
const DAY = 86_400_000;
const NO_HASH = new Uint8Array(32);
const subtle = globalThis.crypto.subtle;
const encoder = new TextEncoder();

type KeyPair = { readonly privateKey: CryptoKey; readonly publicKey: CryptoKey };

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

async function p256(): Promise<{ readonly privateKey: CryptoKey; readonly pk: Uint8Array }> {
  const pair = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as KeyPair;
  return { privateKey: pair.privateKey, pk: new Uint8Array(await subtle.exportKey("raw", pair.publicKey)) };
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle.digest("SHA-256", data.slice()));
}

async function assertion(privateKey: CryptoKey, challenge: string) {
  const ad = Uint8Array.of(...(await sha256(encoder.encode("keys.staging.sylo.im"))), 0x05, 0, 0, 0, 0);
  const cd = encoder.encode(JSON.stringify({ type: "webauthn.get", challenge, origin: "https://keys.staging.sylo.im" }));
  const message = Uint8Array.of(...ad, ...(await sha256(cd)));
  return { sig: new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, message)), ad, cd };
}

/** Whether `bytes` holds `part` anywhere. */
function contains(bytes: Uint8Array, part: Uint8Array): boolean {
  return bytes.some((_, at) => part.every((byte, i) => bytes[at + i] === byte));
}

/** Calls the test build's own exports: what only a native instance makes has no call in the package for a dev device. */
function raw(w: Watched, operation: string, args: TapeMap): TapeMap {
  const { status, value } = withTape([operation, args], 1 << 20, (tape) => {
    const pointer = w.raw.input(tape.length) >>> 0;
    new Uint8Array(w.raw.memory.buffer, pointer, tape.length).set(tape);
    const done = w.raw.call();
    return { status: done, value: readTape(new Uint8Array(w.raw.memory.buffer, w.raw.output() >>> 0, w.raw.outputLength() >>> 0).slice()) };
  });
  if (status !== 0) {
    throw new Error(`${operation}: ${String(value)}`);
  }
  return value as TapeMap;
}

/** The handle of the last call's `name`. */
function handleOf(w: Watched, name: string): number {
  const value: TapeValue | undefined = w.calls.at(-1)?.[1][name];
  if (typeof value !== "number") {
    throw new Error(`no ${name} handle`);
  }
  return value;
}

/** A phone in the test build: an account that keeps a vault and lists epoch 1 of `talk-box`, and its talk keys of number 1. */
function talker(module: CompiledModule) {
  const w = watched(module, { environment: "staging", allowTestInputs: true });
  const device = w.crypto.createDevDevice();
  const epochs = ["conversation", "core", "talk-box", "vault"].map((scope) => ({ scope, epoch: 1, from: T0 }));
  const genesis = ok(device.genesis({ at: T0, epochs })).head;
  const { chain } = ok(w.crypto.openChain({ heads: [genesis], pinned: null }));
  device.deviceEntry();
  const dev = handleOf(w, "handle");
  return { w, device, genesis, chain, dev };
}

function makeTalk(w: Watched, dev: number, chain: BundleChain, now: number): { card: Uint8Array; talk: number; account: Uint8Array } {
  chain.last();
  const made = raw(w, "dev.make_talk", { handle: dev, chain: handleOf(w, "chain"), n: 1, now });
  const card = made.card as Uint8Array;
  return { card, talk: made.handle as number, account: ok(chain.verifyOwnTalkCard(card)).account };
}

/** A browser in the key page's module that joins `ana`'s account as a web device holding `core` and `vault`: the instance, what its transfer opened, and
 * the web entry's id. */
async function joinBrowser(ana: ReturnType<typeof talker>, keyPage: () => Promise<CompiledModule>) {
  const browser = SyloCrypto.instantiate(await keyPage(), { environment: "staging" });
  const exp = T0 + 60_000;
  const made = browser.createPairing({ kind: "device", me: "joiner", exp });
  const scanned = ana.w.crypto.joinPairing({ kind: "device", initiator: "joiner", exp, pairing: made.id, secret: made.secret });
  ok(made.pairing.finish({ peer: scanned.share, now: T0 }));
  ok(scanned.pairing.finish({ peer: made.share, now: T0 }));
  const [background, passkey] = [await p256(), await p256()];
  const join = ok(made.pairing.webJoin({ background: background.pk, passkey: passkey.pk, scopes: ["core", "vault"], until: T0 + DAY }));
  const offered = ok(made.pairing.webOffer({ label: "Firefox on Linux", signed: await assertion(passkey.privateKey, join.challenge) }));
  const opened = ok(scanned.pairing.openOffer({ chain: ana.chain, box: offered.box }));
  const members = ok(ana.chain.changeMembers({ add: opened.device ?? {}, at: T0 + 1 })).members;
  const statement = ok(ana.device.sign("device-change", members, "passcode")).signed;
  const { head } = ok(ana.device.signChangeHead({ chain: ana.chain, statement, entry: opened.device ?? {}, at: T0 + 1 }));
  const web = ok(made.pairing.openTransfer({ box: ok(scanned.pairing.transferWeb({ chain: ana.chain, head, device: ana.device })).box, heads: [ana.genesis] }));
  ok(ana.chain.extend(head));
  if (web.joined !== "web") {
    throw new Error("a web entry's transfer gives a web device");
  }
  const webId = web.chain.last().devices.find((entry) => entry.keys.some((key) => key.role === "passkey"))?.id ?? new Uint8Array(0);
  return { browser, web, webId };
}

export function defineWebTalkTests(runtime: string, keyPage: () => Promise<CompiledModule>, testBuild: () => Promise<CompiledModule>): void {
  describe(`a browser's chats in ${runtime}`, () => {
    test("a browser opens a talk wrap and makes a key set, seals a message and opens it, which another person's phone opens too", async () => {
      // Ana's phone, and the browser that joins her account as a web device.
      const ana = talker(await testBuild());
      const { browser, web, webId } = await joinBrowser(ana, keyPage);

      // Ana's phone makes her talk keys and wraps the talk secret for the browser, under her newest card.
      const keys = makeTalk(ana.w, ana.dev, ana.chain, T0 + 2);
      ana.chain.last();
      const wrap = raw(ana.w, "talk.seal_wrap", { handle: keys.talk, chain: handleOf(ana.w, "chain"), newest: keys.card, device: webId, now: T0 + 3 });
      const envelope = wrap.envelope as Uint8Array;

      // The browser opens it: a web device's handle, with pk and spk and no apk.
      const { keys: held, talk } = ok(web.webDevice.openTalkWrap({ rotations: 0, n: 1, envelope }));
      const card = ok(web.chain.verifyOwnTalkCard(keys.card));
      expect({ rotations: held.rotations, n: held.n, pk: held.pk, spk: held.spk }).toEqual({ rotations: 0, n: 1, pk: card.pk, spk: card.spk });
      expect(Object.keys(held)).not.toContain("apk");

      // Ben, another person, with talk keys of his own.
      const ben = talker(await testBuild());
      const his = makeTalk(ben.w, ben.dev, ben.chain, T0 + 2);
      const { chat } = ok(browser.directChat(keys.account, his.account));
      const newest = { chain: web.chain, newest: keys.card };
      // The chat's log as its two people's first entries leave it (rule 381): what a set and a message name, and no check of this test.
      const log = { n: 2, id: new Uint8Array(32).fill(2) };

      // The browser makes the chat's first key set and seals a message under it, and opens its own message.
      const { set } = ok(talk.makeKeySet({ ...newest, chat, epoch: 1, others: [his.card], log, at: T0 + 4 }));
      const words = "Written in a browser, read on a phone";
      const sealed = ok(
        talk.sealMessage({ ...newest, chat, epoch: 1, id: null, count: 1, prev: NO_HASH, words, seen: { seq: 0, run: NO_HASH }, log, at: T0 + 5 }),
      );
      const mine = ok(talk.openMessage({ chat, epoch: 1, from: keys.account, id: sealed.id, envelope: sealed.envelope, card: keys.card }));
      expect(mine.message.words).toBe(words);

      // Ben's phone opens the set and the message with his own handle: what the browser made is Ana's under her card.
      raw(ben.w, "talk.open_key_set", { handle: his.talk, chat, epoch: 1, set, card: keys.card, checks: [] });
      const read = raw(ben.w, "talk.open_message", {
        handle: his.talk,
        chat,
        epoch: 1,
        from: keys.account,
        id: sealed.id,
        envelope: sealed.envelope,
        card: keys.card,
      });
      expect((read.message as TapeMap).words).toBe(words);

      // What a web device's handle never does: the phone's alert keys, an entry of its own person's card.
      expect(() => talk.sealAlertKeys({ ...newest, alertPk: new Uint8Array(65), people: [] })).toThrow(SyloCryptoError);
      expect(() => talk.makeCardEntries({ ...newest, chat, log, brings: null, line: [], cut: { seq: 0, run: NO_HASH }, at: T0 + 6 })).toThrow(SyloCryptoError);
      // And under a card that isn't its own it signs nothing.
      expect(talk.makeRemoval({ chain: web.chain, newest: his.card, chat, id: sealed.id, at: T0 + 6 })).toMatchObject({ ok: false });

      // Kept in the key page's storage under the purpose `talk`, it opens again to the same keys.
      const rest = ok(browser.restKey({ prf: new Uint8Array(32).fill(7), id: webId, purpose: "talk" })).restKey;
      const { sealed: kept } = ok(web.webDevice.sealTalkRest({ talk, rest }));
      const again = ok(web.webDevice.openTalkRest({ rest, rotations: 0, n: 1, sealed: kept }));
      expect(again.keys).toEqual(held);
      expect(web.webDevice.openTalkRest({ rest, rotations: 0, n: 2, sealed: kept })).toEqual({ ok: false, code: "open_failed" });
    });

    test("a browser seals and opens its store of chats under vault, as a phone seals its own, and a slot opens only as itself", async () => {
      const ana = talker(await testBuild());
      const { web, webId } = await joinBrowser(ana, keyPage);
      const plaintext = encoder.encode("what waits to be sent");
      const at = { chain: web.chain, slot: "outbox:1" };
      const sealed = ok(web.webDevice.sealChats({ ...at, plaintext, now: T0 + 10 }));
      expect(Object.keys(sealed).sort()).toEqual(["ok", "sealed"]);
      expect(contains(sealed.sealed, plaintext)).toBe(false);
      expect(ok(web.webDevice.openChats({ ...at, envelope: sealed.sealed })).plaintext).toEqual(plaintext);

      // Another slot, or an envelope another device sealed with its own id, is refused by its context; a slot rule 199 doesn't take is malformed.
      expect(web.webDevice.openChats({ ...at, slot: "outbox:2", envelope: sealed.sealed })).toEqual({ ok: false, code: "wrong_context" });
      expect(web.webDevice.sealChats({ ...at, slot: "two words", plaintext, now: T0 + 10 })).toEqual({ ok: false, code: "malformed" });

      // The phone's core opens it as a device-cache envelope of `vault` with the browser's id and the slot (rule 199), and what it seals so opens here.
      const ctx = (device: Uint8Array, slot: string) => ({ use: "device-cache", device: encodeBase64url(device), slot });
      const read = ok(ana.device.open({ chain: ana.chain, scope: "vault", ctx: ctx(webId, "outbox:1"), envelope: sealed.sealed, authenticated: true }));
      expect(read).toEqual({ ok: true, plaintext, authenticated: true });
      const byPhone = ok(ana.device.seal({ chain: ana.chain, scope: "vault", ctx: ctx(webId, "#index"), plaintext: encoder.encode("index"), now: T0 + 10 }));
      expect(ok(web.webDevice.openChats({ chain: web.chain, slot: "#index", envelope: byPhone.envelope })).plaintext).toEqual(encoder.encode("index"));
      const phones = ok(ana.device.seal({ chain: ana.chain, scope: "vault", ctx: ctx(new Uint8Array(16), "outbox:1"), plaintext, now: T0 + 10 }));
      expect(web.webDevice.openChats({ ...at, envelope: phones.envelope })).toEqual({ ok: false, code: "wrong_context" });
    });
  });
}
