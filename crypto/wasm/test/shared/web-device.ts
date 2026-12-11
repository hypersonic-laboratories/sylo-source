// A web device's operations (crypto objects spec, rules 47, 51, 252, 256 and 258) through the package's API, in whichever runtime imports this: the key
// page's device sealed for its own storage and opened again in another instance, a scope wrap, the vault's labels and fills opened inside the core, and the
// proofs its background key signs. The phone seals the vault; WebCrypto's P-256 keys stand in for the browser's two keys, as in web-join.ts.

import { describe, expect, test } from "vitest";
import { type BundleChain, type CompiledModule, type Result, SyloCrypto, type WebDevice } from "../../ts/index.ts";

const T0 = 1_790_000_000_000;
const DAY = 86_400_000;
const FRAME = "https://login.example.com";
const PAGE = "https://www.example.com";
const START = "box-start".padEnd(22, "0");
const PASSWORD = "a password long enough to find in memory, 52 characters";
const NOTE = "a private note about this login";
const subtle = globalThis.crypto.subtle;
const encoder = new TextEncoder();
const PRF = Uint8Array.from({ length: 32 }, (_, index) => index + 1);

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

async function sign(privateKey: CryptoKey, message: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, message.slice()));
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

/** A phone with a vault and a login in it, and a web device that joined it for `core` and `vault`, in one instance. */
async function joined(module: CompiledModule) {
  const phone = SyloCrypto.instantiate(module, { environment: "staging" });
  const device = phone.createDevDevice();
  const epochs = ["conversation", "core", "vault"].map((scope) => ({ scope, epoch: 1, from: T0 }));
  const genesis = ok(device.genesis({ at: T0, epochs })).head;
  const { chain } = ok(phone.openChain({ heads: [genesis], pinned: null }));
  const browser = SyloCrypto.instantiate(module, { environment: "staging" });
  const exp = T0 + 60_000;
  const made = browser.createPairing({ kind: "device", me: "joiner", exp });
  const scanned = phone.joinPairing({ kind: "device", initiator: "joiner", exp, pairing: made.id, secret: made.secret });
  ok(made.pairing.finish({ peer: scanned.share, now: T0 }));
  ok(scanned.pairing.finish({ peer: made.share, now: T0 }));
  const [background, passkey] = [await p256(), await p256()];
  const join = ok(made.pairing.webJoin({ background: background.pk, passkey: passkey.pk, scopes: ["core", "vault"], until: T0 + DAY }));
  const signed = await assertion(passkey.privateKey, join.challenge);
  const offered = ok(made.pairing.webOffer({ label: "Firefox on Linux", signed }));
  const opened = ok(scanned.pairing.openOffer({ chain, box: offered.box }));
  const members = ok(chain.changeMembers({ add: opened.device ?? {}, at: T0 + 1 })).members;
  const statement = ok(device.sign("device-change", members, "passcode")).signed;
  const { head } = ok(device.signChangeHead({ chain, statement, entry: opened.device ?? {}, at: T0 + 1 }));
  const transfer = ok(scanned.pairing.transferWeb({ chain, head, device })).box;
  const web = ok(made.pairing.openTransfer({ box: transfer, heads: [genesis] }));
  ok(chain.extend(head));
  if (web.joined !== "web") {
    throw new Error("a web entry's transfer gives a web device");
  }
  const saved = ok(
    device.sealVaultItem({
      chain,
      id: null,
      version: 1,
      contents: { kind: "login", origins: [FRAME], username: "ana@example.com", password: PASSWORD, note: NOTE },
      now: T0 + 2,
    }),
  );
  const entry = web.chain.last().devices.find((candidate) => candidate.keys.some((key) => key.role === "passkey"));
  const kid = (role: string): Uint8Array => entry?.keys.find((key) => key.role === role)?.kid ?? new Uint8Array(0);
  return { browser, phone, device, genesis, head, chain, web, saved, background, backgroundKid: kid("background"), webId: entry?.id ?? new Uint8Array(0) };
}

function labelsOf(device: WebDevice, chain: BundleChain, saved: { readonly id: string; readonly envelope: Uint8Array }) {
  return device.openLoginLabels({ chain, kind: "login", id: saved.id, version: 1, seen: null, envelope: saved.envelope });
}

export function defineWebDeviceTests(runtime: string, load: () => Promise<CompiledModule>): void {
  describe(`a web device's operations in ${runtime}`, () => {
    test("the device is sealed for its key page's storage and opened again in another instance, and its vault reads are the same", async () => {
      const module = await load();
      const world = await joined(module);
      const { webDevice, chain } = world.web;
      const unlock = ok(world.browser.restKey({ prf: PRF, id: world.webId, purpose: "unlock" })).restKey;
      const vault = ok(world.browser.restKey({ prf: PRF, id: world.webId, purpose: "vault" })).restKey;
      const sealed = ok(webDevice.sealRest({ unlock, vault }));
      expect(sealed.scopes.map((each) => [each.scope, each.epoch])).toEqual([
        ["core", 1],
        ["vault", 1],
      ]);
      expect(webDevice.epochs()).toEqual([
        { scope: "core", epoch: 1 },
        { scope: "vault", epoch: 1 },
      ]);

      // A later load of the page: a new instance, the same passkey output, the chain fetched and checked again.
      const page = SyloCrypto.instantiate(module, { environment: "staging" });
      const again = {
        unlock: ok(page.restKey({ prf: PRF, id: world.webId, purpose: "unlock" })).restKey,
        vault: ok(page.restKey({ prf: PRF, id: world.webId, purpose: "vault" })).restKey,
      };
      const { webDevice: restored } = ok(
        page.openRest({ id: world.webId, account: world.web.summary.account, ...again, recipient: sealed.recipient, scopes: sealed.scopes }),
      );
      expect(restored.epochs()).toEqual(webDevice.epochs());
      const reopened = ok(page.openChain({ heads: [world.genesis, world.head], pinned: null })).chain;
      expect(chain.last().vault).toBe(1);
      expect(ok(labelsOf(restored, reopened, world.saved)).labels).toEqual(ok(labelsOf(webDevice, chain, world.saved)).labels);

      // The vault's secret sealed under the unlock key, or a seal for another scope, doesn't open.
      const held = (scope: string) => sealed.scopes.find((candidate) => candidate.scope === scope);
      const mixed = { scope: "vault", epoch: 1, sealed: held("core")?.sealed ?? new Uint8Array(0) };
      expect(page.openRest({ id: world.webId, account: world.web.summary.account, ...again, recipient: sealed.recipient, scopes: [mixed] })).toEqual({
        ok: false,
        code: "open_failed",
      });
      const moved = { scope: "conversation", epoch: 1, sealed: held("core")?.sealed ?? new Uint8Array(0) };
      expect(page.openRest({ id: world.webId, account: world.web.summary.account, ...again, recipient: sealed.recipient, scopes: [moved] })).toEqual({
        ok: false,
        code: "wrong_item",
      });
      // The generic `open` is the key page's for what it holds itself: it refuses the recipient and every scope secret `sealRest` made.
      expect(unlock.open(sealed.recipient)).toEqual({ ok: false, code: "open_failed" });
      for (const each of sealed.scopes) {
        expect((each.scope === "vault" ? vault : unlock).open(each.sealed)).toEqual({ ok: false, code: "open_failed" });
      }
      // The keys of another device, or in the wrong purposes, seal and open nothing.
      const other = ok(world.browser.restKey({ prf: PRF, id: new Uint8Array(16), purpose: "unlock" })).restKey;
      expect(webDevice.sealRest({ unlock: other, vault })).toEqual({ ok: false, code: "wrong_device" });
      expect(webDevice.sealRest({ unlock: vault, vault: unlock })).toEqual({ ok: false, code: "invalid_key" });
      // Nothing in what comes back is a plain secret.
      expect(JSON.stringify(sealed, (_, value) => (value instanceof Uint8Array ? Array.from(value) : value))).not.toContain(PASSWORD);
    });

    test("a lock item a full device sealed is opened inside the core, and no other kind of record is", async () => {
      const module = await load();
      const world = await joined(module);
      const { webDevice, chain } = world.web;
      const made = ok(world.phone.lockMake());
      const sealed = ok(
        world.device.sealVaultItem({
          chain: world.chain,
          id: null,
          version: 1,
          contents: { kind: "lock", lock: made.lock, kid: made.kid, ls: made.ls },
          now: T0 + 3,
        }),
      );
      const open = { chain, kind: "lock" as const, id: sealed.id, version: 1, seen: null, envelope: sealed.envelope };
      const opened = ok(webDevice.openLockItem(open));
      expect(opened.lock).toEqual(made.lock);
      expect(opened.kid).toEqual(made.kid);
      expect(opened.ls).toEqual(made.ls);
      expect([opened.lock.length, opened.kid.length, opened.ls.length]).toEqual([16, 16, 32]);
      expect(webDevice.openLockItem({ ...open, seen: 2 })).toEqual({ ok: false, code: "stale_item" });
      expect(webDevice.openLockItem({ ...open, id: "AAAAAAAAAAAAAAAAAAAAAA" })).toEqual({ ok: false, code: "wrong_context" });

      // Every other kind is refused before anything is opened, whether or not the record would open.
      const login = { chain, kind: "login" as const, id: world.saved.id, version: 1, seen: null, envelope: world.saved.envelope };
      for (const kind of ["login", "never-fill"] as const) {
        const refused = webDevice.openLockItem({ ...login, kind });
        expect(refused).toEqual({ ok: false, code: "invalid_object" });
        expect(JSON.stringify(refused)).not.toContain(PASSWORD);
        expect(webDevice.openLockItem({ ...login, kind, envelope: new Uint8Array(8) })).toEqual({ ok: false, code: "invalid_object" });
      }
      // A login's record placed as a lock fails the vault's own place check.
      expect(webDevice.openLockItem({ ...login, kind: "lock" })).toEqual({ ok: false, code: "wrong_context" });

      // Another account's chain opens nothing.
      const other = world.browser.createDevDevice();
      const otherChain = ok(
        world.browser.openChain({ heads: [ok(other.genesis({ at: T0, epochs: [{ scope: "vault", epoch: 1, from: T0 }] })).head], pinned: null }),
      ).chain;
      expect(webDevice.openLockItem({ ...open, chain: otherChain }).ok).toBe(false);
    });

    test("a scope wrap is opened inside the core and a wrap for another scope is refused", async () => {
      const module = await load();
      const world = await joined(module);
      const { webDevice, chain } = world.web;
      const wrap = ok(world.device.sealScopeWrap({ chain: world.chain, web: world.webId, scope: "vault", epoch: 1 })).envelope;
      expect(ok(webDevice.openScopeWrap({ chain, scope: "vault", epoch: 1, envelope: wrap }))).toMatchObject({ scope: "vault", epoch: 1 });
      expect(webDevice.openScopeWrap({ chain, scope: "core", epoch: 1, envelope: wrap })).toEqual({ ok: false, code: "wrong_context" });
      expect(webDevice.openScopeWrap({ chain, scope: "vault", epoch: 1, envelope: wrap.slice(0, 40) }).ok).toBe(false);
      // The wrap's own secret is not in the answer.
      expect(webDevice.epochs()).toEqual([
        { scope: "core", epoch: 1 },
        { scope: "vault", epoch: 1 },
      ]);
    });

    test("labels hold no password and a fill is sealed from the record inside the core, as the phone seals one", async () => {
      const module = await load();
      const world = await joined(module);
      const { webDevice, chain } = world.web;
      const { labels } = ok(labelsOf(webDevice, chain, world.saved));
      expect(labels).toMatchObject({ kind: "login", item: world.saved.id, version: 1, origins: [FRAME], username: "ana@example.com", hasPassword: true });
      const printed = JSON.stringify(labels);
      expect(printed).not.toContain(PASSWORD);
      expect(printed).not.toContain(NOTE);
      expect(labelsOf(webDevice, chain, { ...world.saved, id: "AAAAAAAAAAAAAAAAAAAAAA" })).toEqual({ ok: false, code: "wrong_context" });
      expect(webDevice.openLoginLabels({ chain, kind: "login", id: world.saved.id, version: 1, seen: 2, envelope: world.saved.envelope })).toEqual({
        ok: false,
        code: "stale_item",
      });

      const box = SyloCrypto.instantiate(module, { environment: "staging" });
      const { fillKey } = ok(box.createFillKey({ run: "run-7", start: START }));
      const fill = new Uint8Array(16).fill(5);
      const asked = {
        chain,
        id: world.saved.id,
        version: 1,
        seen: null,
        envelope: world.saved.envelope,
        key: fillKey.key,
        run: "run-7",
        fill,
        field: "password" as const,
        origin: FRAME,
        top: PAGE,
        exp: T0 + 300_000,
        now: T0 + 3,
      };
      const reading = { fill, field: "password" as const, origin: FRAME, top: PAGE, now: T0 + 4 };
      const fromWeb = ok(webDevice.sealLoginFill(asked)).sealed;
      expect(fillKey.openFill({ ...reading, sealed: fromWeb })).toEqual({
        ok: true,
        kind: "login",
        username: "ana@example.com",
        password: PASSWORD,
        item: world.saved.id,
      });
      // The origin must be one the login names; a fill key of another run is refused.
      expect(webDevice.sealLoginFill({ ...asked, origin: "https://accounts.example.com:8443" })).toEqual({ ok: false, code: "wrong_origin" });
      expect(webDevice.sealLoginFill({ ...asked, run: "run-8" })).toEqual({ ok: false, code: "wrong_run" });
    });

    test("a request, connection and retire proof are made by the background key, and the chain accepts them", async () => {
      const module = await load();
      const world = await joined(module);
      const { chain, summary } = world.web;
      const crypto = world.browser;
      const by = world.backgroundKid;
      const request = crypto.requestDigest({ method: "GET", target: "/v1/vault/records", body: new Uint8Array(0) });
      const prepared = ok(crypto.prepareWebRequestProof({ account: summary.account, bundle: summary.head, by, request, at: T0 + 5 }));
      const signature = await sign(world.background.privateKey, prepared.message);
      const { proof } = ok(crypto.finishWebProof({ type: "request", body: prepared.body, key: world.background.pk, signature }));
      expect(ok(chain.verifyRequestProof({ proof, request, presence: false, now: T0 + 6 }))).toMatchObject({ role: "background", at: T0 + 5 });
      // A signature of another key finishes nothing, and nor does a body of the other type.
      const stranger = await p256();
      expect(
        crypto.finishWebProof({ type: "request", body: prepared.body, key: world.background.pk, signature: await sign(stranger.privateKey, prepared.message) }),
      ).toEqual({
        ok: false,
        code: "bad_signature",
      });
      expect(crypto.finishWebProof({ type: "connection", body: prepared.body, key: world.background.pk, signature })).toEqual({
        ok: false,
        code: "wrong_type",
      });

      const aud = new Uint8Array(32).fill(3);
      const challenge = new Uint8Array(32).fill(4);
      const connection = ok(crypto.prepareWebConnectionProof({ account: summary.account, bundle: summary.head, by, aud, challenge }));
      const proved = ok(
        crypto.finishWebProof({
          type: "connection",
          body: connection.body,
          key: world.background.pk,
          signature: await sign(world.background.privateKey, connection.message),
        }),
      ).proof;
      expect(ok(chain.verifyConnection({ proof: proved, activation: aud, challenge, now: T0 + 6 })).role).toBe("background");

      const retire = ok(crypto.prepareRetire({ account: summary.account, bundle: summary.head, by, device: world.webId, at: T0 + 7 }));
      const { cancel } = ok(
        crypto.finishRetire({ body: retire.body, key: world.background.pk, signature: await sign(world.background.privateKey, retire.message) }),
      );
      expect(ok(chain.verifyCancel(cancel, T0 + 8)).role).toBe("background");
      expect(crypto.finishRetire({ body: retire.body, key: stranger.pk, signature: await sign(stranger.privateKey, retire.message) })).toEqual({
        ok: false,
        code: "unknown_key",
      });
    });
  });
}
