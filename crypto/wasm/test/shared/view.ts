// The sealed view through the package's API, in whichever runtime imports this: a phone's offer signed with its background key, an extension's
// reply signed with its session key, and the frames and taps then sealed under keys neither the edge between them nor the test holds.

import { describe, expect, test } from "vitest";
import { type CompiledModule, type KeyRole, type PlatformDevice, type Result, SyloCrypto, type TapeMap } from "../../ts/index.ts";

const T0 = 1_790_000_000_000;
const VIEW = "view-1";
const RUN = "run-1";
const subtle = globalThis.crypto.subtle;

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

type KeyPair = { readonly privateKey: CryptoKey; readonly publicKey: CryptoKey };

async function keyPair(): Promise<{ readonly pair: KeyPair; readonly pk: Uint8Array }> {
  const pair = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as KeyPair;
  return { pair, pk: new Uint8Array(await subtle.exportKey("raw", pair.publicKey)) };
}

/** WebCrypto's ECDSA signature, r and s. */
async function sign(key: KeyPair, message: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.privateKey, message.slice()));
}

function derInteger(value: Uint8Array): Uint8Array {
  let start = 0;
  while (start < value.length - 1 && value[start] === 0) {
    start += 1;
  }
  const digits = value.subarray(start);
  const padded = (digits[0] ?? 0) & 0x80 ? Uint8Array.of(0, ...digits) : digits;
  return Uint8Array.of(0x02, padded.length, ...padded);
}

/** The DER `ECDSA-Sig-Value` of WebCrypto's r and s, as a phone's hardware key gives a signature. */
function der(raw: Uint8Array): Uint8Array {
  const body = Uint8Array.of(...derInteger(raw.slice(0, 32)), ...derInteger(raw.slice(32)));
  return Uint8Array.of(0x30, body.length, ...body);
}

async function setup(crypto: SyloCrypto) {
  const keys = { background: await keyPair(), biometric: await keyPair() };
  const device = ok(
    crypto.createDevice({
      keys: [
        { role: "background", pk: keys.background.pk },
        { role: "biometric", pk: keys.biometric.pk },
      ],
    }),
  ).device;
  const head = ok(device.genesis({ at: T0, epochs: ["core", "vault"].map((scope) => ({ scope, epoch: 1, from: T0 })) })).head;
  const opened = ok(crypto.openChain({ heads: [head], pinned: null }));
  return { device, head, account: opened.account, keys, session: await keyPair() };
}

type World = Awaited<ReturnType<typeof setup>>;

/** The phone's view and its signed offer, as the app makes them: the view's own key goes into the offer, which the background key signs. */
async function offer(crypto: SyloCrypto, world: World, role: KeyRole, over: { readonly view?: string; readonly exp?: number } = {}) {
  const begun = ok(crypto.beginView({ browser: world.session.pk }));
  const members = { account: world.account, view: over.view ?? VIEW, run: RUN, browser: begun.browser, pk: begun.pk, at: T0, exp: over.exp ?? T0 + 60_000 };
  const prepared = ok((world.device as PlatformDevice).prepare("view-offer", members, role));
  const key = role === "background" ? world.keys.background : world.keys.biometric;
  const signed = ok(world.device.finish({ type: "view-offer", role, body: prepared.body, signature: der(await sign(key.pair, prepared.message)) })).signed;
  ok(begun.sealedView.offered(signed));
  return { view: begun.sealedView, offer: signed };
}

/** A web grant (crypto objects spec, rule 116) the phone signs with its background key for a browser's session key, `ext` as given. */
async function webGrant(world: World, browser: Uint8Array, ext?: TapeMap): Promise<Uint8Array> {
  const members = {
    kind: "web",
    account: world.account,
    bundle: world.account,
    scopes: [{ scope: "core", epoch: 1 }],
    nbf: T0,
    exp: T0 + 43_200_000,
    reads: 1_000_000,
    releases: 100_000,
    browser,
    ...(ext === undefined ? {} : { ext }),
  };
  const prepared = ok((world.device as PlatformDevice).prepare("intent", members, "background"));
  return ok(
    world.device.finish({ type: "intent", role: "background", body: prepared.body, signature: der(await sign(world.keys.background.pair, prepared.message)) }),
  ).signed;
}

/** The web side's offer under a grant (rule 287): prepared by the core, signed by the web session key, finished. */
async function webOffer(
  crypto: SyloCrypto,
  world: World,
  web: { readonly pair: KeyPair; readonly pk: Uint8Array },
  grant: Uint8Array,
  over: { readonly at?: number } = {},
) {
  const begun = ok(crypto.beginView({ browser: world.session.pk }));
  const at = over.at ?? T0;
  const prepared = begun.sealedView.offerPrepare({ grant, session: web.pk, account: world.account, view: VIEW, run: RUN, at, exp: at + 60_000 });
  if (!prepared.ok) {
    return prepared;
  }
  const finished = ok(begun.sealedView.offerFinish(await sign(web.pair, prepared.message)));
  return { ok: true as const, view: begun.sealedView, offer: finished.offer };
}

export function defineViewTests(runtime: string, load: () => Promise<CompiledModule>): void {
  describe(`the sealed view in ${runtime}`, () => {
    test("a phone and an extension agree on keys through the edge's relay, and every message opens once and in order", async () => {
      const phone = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const extension = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const world = await setup(phone);
      const { head, session } = world;
      const { view: viewer, offer: signed } = await offer(phone, world, "background");

      // The extension is told the view's id and never the run, so it checks the view alone.
      const accepted = ok(extension.acceptView({ offer: signed, head, view: VIEW, browser: session.pk, now: T0 + 1000 }));
      const reply = ok(accepted.sealedView.finishReply(await sign(session.pair, accepted.message))).reply;
      ok(viewer.establish({ reply }));

      const frame = new TextEncoder().encode("a jpeg of the page");
      const sealed = ok(accepted.sealedView.seal(frame)).message;
      expect(new TextDecoder().decode(sealed)).not.toContain("jpeg");
      expect(ok(viewer.open(sealed)).payload).toEqual(frame);
      expect(viewer.open(sealed)).toEqual({ ok: false, code: "out_of_order" });

      const tap = new Uint8Array([1, 2, 3]);
      const tapped = ok(viewer.seal(tap)).message;
      expect(ok(accepted.sealedView.open(tapped)).payload).toEqual(tap);
      // The two ends' own directions don't open each other's messages.
      const again = ok(viewer.seal(tap)).message;
      expect(viewer.open(again)).toEqual({ ok: false, code: "open_failed" });
      for (const view of [viewer, accepted.sealedView]) {
        view.drop();
      }
    });

    test("an extension takes the background key's offer and an older app's biometric one, and refuses another account's, a lapsed one, another view's and a repeat", async () => {
      const phone = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const extension = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const world = await setup(phone);
      const { head, account, session } = world;
      const accept = (signed: Uint8Array, over: { now?: number; view?: string } = {}) =>
        extension.acceptView({ offer: signed, head, account, view: over.view ?? VIEW, run: RUN, browser: session.pk, now: over.now ?? T0 + 1000 });

      // The background key signs one, so watching asks the person nothing; an older app's biometric offer still opens a view.
      expect(accept((await offer(phone, world, "biometric")).offer).ok).toBe(true);
      const good = (await offer(phone, world, "background")).offer;
      expect(await accept(good, { now: T0 + 60_000 })).toEqual({ ok: false, code: "expired" });
      expect(await accept(good, { view: "view-2" })).toEqual({ ok: false, code: "wrong_context" });
      expect(extension.acceptView({ offer: good, head, account, view: VIEW, run: "run-2", browser: session.pk, now: T0 + 1000 })).toEqual({
        ok: false,
        code: "wrong_run",
      });
      expect(accept(good).ok).toBe(true);
      expect(await accept(good)).toEqual({ ok: false, code: "replayed_request" });

      const other = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const stranger = await setup(other);
      const strangers = (await offer(other, stranger, "background")).offer;
      expect(await accept(strangers)).toEqual({ ok: false, code: "wrong_account" });
      // An offer is for one extension's session key: another extension paired to the account refuses it.
      const another = await keyPair();
      const mine = (await offer(phone, world, "background")).offer;
      expect(extension.acceptView({ offer: mine, head, view: VIEW, run: RUN, browser: another.pk, now: T0 + 1000 })).toEqual({
        ok: false,
        code: "unknown_key",
      });
    });

    test("the account is the head's own, so a pinned head that is not the account's first still opens a view, and no other account's does", async () => {
      const phone = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const extension = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const world = await setup(phone);
      const { device, head: first, account, session } = world;
      const chain = ok(phone.openChain({ heads: [first], pinned: null })).chain;
      const scopes = chain.last().scopes.map((entry) => device.epochEntry({ scope: entry.scope, epoch: entry.epoch, from: entry.from }));
      const second = ok(
        device.signHead({ seq: 1, account, prev: chain.last().head, at: T0 + 500, devices: [device.deviceEntry()], scopes, ext: { vault: 1 } }),
      ).head;
      const signed = (await offer(phone, world, "background")).offer;
      // The extension is told no account: it reads it from the head it pinned, which names it in a member of its own and is not its id.
      const accepted = ok(extension.acceptView({ offer: signed, head: second, view: VIEW, run: RUN, browser: session.pk, now: T0 + 1000 }));
      accepted.sealedView.drop();
      // A head of another account does not open it, though it is as well formed.
      const other = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const stranger = await setup(other);
      const again = (await offer(phone, world, "background")).offer;
      expect(extension.acceptView({ offer: again, head: stranger.head, view: VIEW, run: RUN, browser: session.pk, now: T0 + 1000 })).toEqual({
        ok: false,
        code: "wrong_account",
      });
    });

    test("a web session's offer under a grant that says view opens a view, and no grant that doesn't, no other key and no lapsed one does", async () => {
      const phone = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const web = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const extension = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const world = await setup(phone);
      const { head, session } = world;
      const browser = await keyPair();
      const grant = await webGrant(world, browser.pk, { view: true });

      const made = await webOffer(web, world, browser, grant);
      if (!made.ok) {
        throw new Error(`refused: ${made.code}`);
      }
      const accepted = ok(extension.acceptView({ offer: made.offer, head, view: VIEW, run: RUN, browser: session.pk, now: T0 + 1000, grant }));
      // The view rests on the grant, the phone key that signed it and the grant's end: what the extension rechecks while the view is open.
      expect(accepted.delegation?.until).toBe(T0 + 43_200_000);
      expect(accepted.delegation?.signer).toHaveLength(32);
      const reply = ok(accepted.sealedView.finishReply(await sign(session.pair, accepted.message))).reply;
      ok(made.view.establish({ reply }));
      const tap = new Uint8Array([4, 5, 6]);
      expect(ok(accepted.sealedView.open(ok(made.view.seal(tap)).message)).payload).toEqual(tap);

      // Without the grant the session key is no key the extension knows; with a grant that doesn't say `view` nothing is built or taken.
      const again = await webOffer(web, world, browser, grant);
      if (!again.ok) {
        throw new Error(`refused: ${again.code}`);
      }
      expect(extension.acceptView({ offer: again.offer, head, view: VIEW, run: RUN, browser: session.pk, now: T0 + 1000 })).toEqual({
        ok: false,
        code: "unknown_key",
      });
      const plain = await webGrant(world, browser.pk);
      expect(await webOffer(web, world, browser, plain)).toEqual({ ok: false, code: "wrong_audience" });
      expect(extension.acceptView({ offer: again.offer, head, view: VIEW, run: RUN, browser: session.pk, now: T0 + 1000, grant: plain })).toEqual({
        ok: false,
        code: "wrong_audience",
      });
      // A grant at its end, and a grant for another session key than the one that signs.
      expect(extension.acceptView({ offer: again.offer, head, view: VIEW, run: RUN, browser: session.pk, now: T0 + 43_200_000, grant })).toEqual({
        ok: false,
        code: "expired",
      });
      const other = await keyPair();
      expect(await webOffer(web, world, other, grant)).toEqual({ ok: false, code: "unknown_key" });
      // A device's own offer is taken as ever, with or without a grant beside it.
      const device = (await offer(phone, world, "background")).offer;
      const taken = ok(extension.acceptView({ offer: device, head, view: VIEW, run: RUN, browser: session.pk, now: T0 + 1000, grant }));
      expect(taken.delegation).toBeUndefined();
    });

    test("a phone refuses a reply signed by any key but the session key its grant named, and a view is no use before it is open", async () => {
      const phone = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const extension = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const world = await setup(phone);
      const { head, account, session } = world;
      const { view: viewer, offer: signed } = await offer(phone, world, "background");
      expect(() => viewer.seal(new Uint8Array([1]))).toThrow();
      // The edge answers in the extension's place with a key of its own: the offer names the extension's key, so no extension of the edge's
      // making accepts it, and the device holds the key it began with, so a reply signed by another could not be named.
      const edge = await keyPair();
      expect(extension.acceptView({ offer: signed, head, account, view: VIEW, run: RUN, browser: edge.pk, now: T0 + 1000 })).toEqual({
        ok: false,
        code: "unknown_key",
      });
      const real = ok(extension.acceptView({ offer: signed, head, account, view: VIEW, run: RUN, browser: session.pk, now: T0 + 1000 }));
      expect(real.sealedView.finishReply(await sign(edge.pair, real.message))).toEqual({ ok: false, code: "bad_signature" });
    });
  });
}
