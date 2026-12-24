// A device whose keys the platform holds, through the package's API, in whichever runtime imports this. WebCrypto's P-256 keys stand in for
// the phone's hardware: they sign outside the core and give r and s with any s, which the tests hand back as DER as hardware gives it, and
// an ECDH key stands in for the vault key. The core builds what each key signs, checks what comes back and finishes the object.

import { describe, expect, test } from "vitest";
import {
  type BundleChain,
  type CompiledModule,
  type KeyRole,
  type PlatformDevice,
  type PlatformKey,
  type Result,
  SyloCrypto,
  SyloCryptoError,
} from "../../ts/index.ts";

const T0 = 1_790_000_000_000;
/** A hands grant marked `!lasting`: 3650 days (crypto objects rule 264). */
const LASTING_GRANT = 315_360_000_000;
const HOUR = 3_600_000;
const subtle = globalThis.crypto.subtle;

type KeyPair = { readonly privateKey: CryptoKey; readonly publicKey: CryptoKey };

function hex(text: string): Uint8Array {
  return Uint8Array.from({ length: text.length / 2 }, (_, at) => Number.parseInt(text.slice(2 * at, 2 * at + 2), 16));
}

/** P-256's group order n, and (n - 1) / 2, the largest s rule 15 allows. */
const ORDER = hex("ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
const HALF = hex("7fffffff800000007fffffffffffffffde737d56d38bcf4279dce5617e3192a8");

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

function compare(left: Uint8Array, right: Uint8Array): number {
  const at = left.findIndex((byte, index) => byte !== right[index]);
  return at < 0 ? 0 : (left[at] ?? 0) - (right[at] ?? 0);
}

/** `left - right` for 32-byte big-endian numbers, `left` the larger. */
function minus(left: Uint8Array, right: Uint8Array): Uint8Array {
  const out = new Uint8Array(32);
  let borrow = 0;
  for (let at = 31; at >= 0; at -= 1) {
    const difference = (left[at] ?? 0) - (right[at] ?? 0) - borrow;
    borrow = difference < 0 ? 1 : 0;
    out[at] = difference + 256 * borrow;
  }
  return out;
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

/** The DER `ECDSA-Sig-Value` of r and s, as hardware gives a signature. */
function der(r: Uint8Array, s: Uint8Array): Uint8Array {
  const body = Uint8Array.of(...derInteger(r), ...derInteger(s));
  return Uint8Array.of(0x30, body.length, ...body);
}

/** One platform key per role: WebCrypto ECDSA keys whose private halves stay with WebCrypto. */
class Platform {
  readonly #keys = new Map<KeyRole, KeyPair>();
  readonly #public = new Map<KeyRole, Uint8Array>();

  static async make(roles: readonly KeyRole[]): Promise<Platform> {
    const platform = new Platform();
    for (const role of roles) {
      const pair = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as KeyPair;
      platform.#keys.set(role, pair);
      platform.#public.set(role, new Uint8Array(await subtle.exportKey("raw", pair.publicKey)));
    }
    return platform;
  }

  keys(): PlatformKey[] {
    return [...this.#public].map(([role, pk]) => ({ role, pk }));
  }

  /** r and s over the message hashed once with SHA-256, as `SHA256withECDSA` signs, with whatever s WebCrypto gave. */
  async raw(role: KeyRole, message: Uint8Array): Promise<{ readonly r: Uint8Array; readonly s: Uint8Array }> {
    const pair = this.#keys.get(role);
    if (pair === undefined) {
      throw new Error(`no ${role} key`);
    }
    const signature = new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, message.slice()));
    return { r: signature.slice(0, 32), s: signature.slice(32) };
  }

  async sign(role: KeyRole, message: Uint8Array): Promise<Uint8Array> {
    const { r, s } = await this.raw(role, message);
    return der(r, s);
  }
}

/** A vault key: a WebCrypto ECDH key, whose answer to a point is the x-coordinate of their product. */
class VaultKey {
  readonly pair: KeyPair;
  readonly pk: Uint8Array;

  private constructor(pair: KeyPair, pk: Uint8Array) {
    this.pair = pair;
    this.pk = pk;
  }

  static async make(): Promise<VaultKey> {
    const pair = (await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as KeyPair;
    return new VaultKey(pair, new Uint8Array(await subtle.exportKey("raw", pair.publicKey)));
  }

  async agree(point: Uint8Array): Promise<Uint8Array> {
    const peer = await subtle.importKey("raw", point.slice(), { name: "ECDH", namedCurve: "P-256" }, false, []);
    return new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: peer }, this.pair.privateKey, 256));
  }
}

async function signed(platform: Platform, device: PlatformDevice, type: "intent" | "approval" | "request-proof", members: object, role: KeyRole) {
  const prepared = ok(device.prepare(type, members as never, role));
  return ok(device.finish({ type, role, body: prepared.body, signature: await platform.sign(role, prepared.message) })).signed;
}

function epochs(at: number) {
  return ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: at }));
}

async function account(crypto: SyloCrypto, roles: readonly KeyRole[] = ["background", "biometric", "passcode"]) {
  const platform = await Platform.make(roles);
  const device = ok(crypto.createDevice({ keys: platform.keys() })).device;
  const { head } = ok(device.genesis({ at: T0, epochs: epochs(T0) }));
  const opened = ok(crypto.openChain({ heads: [head], pinned: null }));
  return { platform, device, head, chain: opened.chain, account: opened.account };
}

function sessionMembers(chain: BundleChain, id: Uint8Array, activation: Uint8Array) {
  const scopes = [{ scope: "core", epoch: 1 }];
  return { kind: "session", account: id, bundle: chain.last().head, scopes, nbf: T0, exp: T0 + HOUR, reads: 10, aud: activation };
}

export function definePlatformTests(runtime: string, release: () => Promise<CompiledModule>): void {
  describe(`a device whose keys the platform holds, in ${runtime}`, () => {
    test("objects signed outside the core verify as the device's, under the role that signed, on a chain production takes", async () => {
      const module = await release();
      const phone = SyloCrypto.instantiate(module, { environment: "staging" });
      const { platform, device, head, chain, account: id } = await account(phone);
      const production = SyloCrypto.instantiate(module, { environment: "production" });
      expect(production.openChain({ heads: [head], pinned: null }).ok).toBe(true);

      const sylo = SyloCrypto.instantiate(module, { environment: "staging" });
      const syloChain = ok(sylo.openChain({ heads: [head], pinned: null })).chain;
      const activation = sylo.createActivation();
      const intent = await signed(platform, device, "intent", sessionMembers(chain, id, activation.id), "background");
      const sealed = ok(device.sealIntentKeys({ activationKey: activation.keyObject, intent })).sealed;
      expect(ok(activation.openIntentKeys({ chain: syloChain, intent, now: T0 + 1, sealed }))).toMatchObject({ role: "background" });

      const action = ok(
        sylo.encodeObject("action", { kind: "send", account: id, run: "r1", idem: new Uint8Array(16), connection: "c1", to: ["ana@example.com"], text: "hi" }),
      );
      for (const role of ["biometric", "passcode"] as const) {
        const members = { account: id, bundle: chain.last().head, action: action.id, count: 1, nbf: T0, exp: T0 + HOUR };
        const approval = await signed(platform, device, "approval", members, role);
        const checked = syloChain.verifyApproval({
          approval,
          action: action.bytes,
          kind: "send",
          connection: "c1",
          run: "r1",
          now: T0 + 1,
          used: 0,
          since: null,
        });
        expect(ok(checked).role).toBe(role);
      }
      const approval = { account: id, bundle: chain.last().head, action: action.id, count: 1, nbf: T0, exp: T0 + HOUR };
      expect(device.prepare("approval", approval, "background")).toEqual({ ok: false, code: "wrong_key_role" });
    });

    test("a high s from the platform is made low, and a signature by another key or not in DER is refused", async () => {
      const module = await release();
      const phone = SyloCrypto.instantiate(module, { environment: "staging" });
      const { platform, device, chain, account: id } = await account(phone);
      const activation = phone.createActivation();
      const prepared = ok(device.prepare("intent", sessionMembers(chain, id, activation.id), "background"));
      const { r, s } = await platform.raw("background", prepared.message);
      const low = compare(s, HALF) > 0 ? minus(ORDER, s) : s;
      const high = minus(ORDER, low);
      const finished = ok(device.finish({ type: "intent", role: "background", body: prepared.body, signature: der(r, high) })).signed;
      expect(ok(phone.decodeObject("intent", finished)).sig).toEqual(Uint8Array.of(...r, ...low));
      expect(chain.verifyIntent({ intent: finished, now: T0 + 1, cancelled: [], as: "activation", activation: activation.id }).ok).toBe(true);

      const byPasscode = await platform.sign("passcode", prepared.message);
      expect(device.finish({ type: "intent", role: "background", body: prepared.body, signature: byPasscode })).toEqual({ ok: false, code: "bad_signature" });
      const raw = Uint8Array.of(...r, ...s);
      expect(device.finish({ type: "intent", role: "background", body: prepared.body, signature: raw })).toEqual({ ok: false, code: "bad_signature" });
      const fine = await platform.sign("background", prepared.message);
      expect(device.finish({ type: "intent", role: "passcode", body: prepared.body, signature: fine })).toEqual({ ok: false, code: "unknown_key" });
    });

    test("an Unlock Log entry carries the log pin the background key signed, and a signature by another key or over another pin makes none", async () => {
      const phone = SyloCrypto.instantiate(await release(), { environment: "staging" });
      const { platform, device, chain, account: id } = await account(phone);
      const pin = { seq: 3, hash: new Uint8Array(32).fill(9) };
      const input = { chain, intent: new Uint8Array([1]), at: T0, now: T0 };
      const signature = await platform.sign("background", chain.logPinMessage(pin));
      const { envelope } = ok(device.logEntry({ ...input, pin: { ...pin, signature } }));
      const opened = ok(device.open({ chain, scope: "core", ctx: { use: "unlock-log", account: id }, envelope, authenticated: true }));
      const carried = ok(phone.decodeObject("unlock-log-entry", opened.plaintext)).object.pin as unknown as Parameters<BundleChain["logPinSigned"]>[0];
      expect({ seq: carried.seq, hash: carried.hash }).toEqual(pin);
      expect(chain.logPinSigned(carried)).toMatchObject({ signed: true, current: true, device: device.info().id });

      const refused = { ok: false, code: "bad_signature" };
      const byPasscode = await platform.sign("passcode", chain.logPinMessage(pin));
      expect(device.logEntry({ ...input, pin: { ...pin, signature: byPasscode } })).toEqual(refused);
      expect(device.logEntry({ ...input, pin: { seq: 4, hash: pin.hash, signature } })).toEqual(refused);
    });

    test("the device comes back from its vault in a new instance, with the vault key's answer to a point blinded afresh", async () => {
      const module = await release();
      const phone = SyloCrypto.instantiate(module, { environment: "staging" });
      const { platform, device, head } = await account(phone, ["background", "passcode"]);
      const vaultKey = await VaultKey.make();
      const { vault } = ok(device.sealVault(vaultKey.pk));
      expect(ok(phone.vaultKey(vault)).vaultPk).toEqual(vaultKey.pk);

      const relaunched = SyloCrypto.instantiate(module, { environment: "staging" });
      const first = ok(relaunched.requestVault(vault));
      const second = ok(relaunched.requestVault(vault));
      expect(first.point).not.toEqual(second.point);
      const restored = ok(relaunched.openVault({ request: first.request, vault, shared: await vaultKey.agree(first.point) })).device;
      expect(restored.info()).toEqual(device.info());
      expect(() => relaunched.openVault({ request: first.request, vault, shared: new Uint8Array(32) })).toThrow(SyloCryptoError);
      const stranger = await VaultKey.make();
      expect(relaunched.openVault({ request: second.request, vault, shared: await stranger.agree(second.point) })).toEqual({ ok: false, code: "open_failed" });

      // It signs as the device that went in, under the chain its genesis started.
      const chain = ok(relaunched.openChain({ heads: [head], pinned: null }));
      const activation = relaunched.createActivation();
      const intent = await signed(platform, restored, "intent", sessionMembers(chain.chain, chain.account, activation.id), "background");
      expect(chain.chain.verifyIntent({ intent, now: T0 + 1, cancelled: [], as: "activation", activation: activation.id }).ok).toBe(true);
    });

    test("a second phone joins with the recovery words and signs with its own keys; a dev device hands its account over", async () => {
      const module = await release();
      const firstPhone = SyloCrypto.instantiate(module, { environment: "staging" });
      const first = await account(firstPhone);
      const { words, wrap } = first.device.recovery(first.chain);
      const secondPhone = SyloCrypto.instantiate(module, { environment: "staging" });
      const chain = ok(secondPhone.openChain({ heads: [first.head], pinned: null })).chain;
      const platform = await Platform.make(["background", "biometric"]);
      const joined = ok(secondPhone.recoverDevice({ chain, words, wrap, keys: platform.keys() })).device;
      expect(joined.info().identity).toEqual(first.device.info().identity);

      const dev = secondPhone.createDevDevice();
      const moved = ok(secondPhone.deviceFromDev({ dev, keys: (await Platform.make(["background", "passcode"])).keys() })).device;
      expect(moved.info().identity).toEqual(dev.info().identity);

      // A platform device with software keys hands its account to another platform device with new keys, inside the core.
      const software = ok(
        secondPhone.deviceFromPlatform({ device: moved, keys: (await Platform.make(["background", "biometric", "passcode"])).keys() }),
      ).device;
      expect(software.info().identity).toEqual(moved.info().identity);
      expect(software.info().id).not.toEqual(moved.info().id);
      expect(software.info().keys.map((key) => key.role)).toEqual(["background", "biometric", "passcode"]);
      expect(secondPhone.createDevice({ keys: platform.keys().filter((key) => key.role === "background") })).toEqual({ ok: false, code: "invalid_object" });
    });

    test("a new phone joins through a phone of the account: the handshake, its offer, the presence key's statement, the head and the transfer", async () => {
      const module = await release();
      const approverPhone = SyloCrypto.instantiate(module, { environment: "staging" });
      const approver = await account(approverPhone);
      const joinerPhone = SyloCrypto.instantiate(module, { environment: "staging" });
      // The new phone shows its code; the phone of the account scans it.
      const exp = T0 + 60_000;
      const made = joinerPhone.createPairing({ kind: "device", me: "joiner", exp });
      expect(made.secret).toMatch(/^[2-9A-HJKMNP-Z]{5}$/);
      const scanned = approverPhone.joinPairing({ kind: "device", initiator: "joiner", exp, pairing: made.id, secret: made.secret });
      ok(made.pairing.finish({ peer: scanned.share, now: T0 }));
      ok(scanned.pairing.finish({ peer: made.share, now: T0 }));
      const newPhone = await Platform.make(["background", "biometric"]);
      const offered = ok(made.pairing.offerDevice({ label: "Pixel 9 on Android 17", keys: newPhone.keys() }));
      const opened = ok(scanned.pairing.openOffer({ chain: approver.chain, box: offered.box }));
      expect(opened).toEqual({
        ok: true,
        label: "Pixel 9 on Android 17",
        device: offered.entry,
        browser: null,
        hands: false,
        lasting: false,
        background: false,
        web: null,
      });

      // The person approves with the biometric key: the statement adding the entry, then the head carrying it and the transfer.
      const members = ok(approver.chain.changeMembers({ add: opened.device ?? {}, at: T0 + 1 })).members;
      const prepared = ok(approver.device.prepare("device-change", members, "biometric"));
      const signature = await approver.platform.sign("biometric", prepared.message);
      const statement = ok(approver.device.finish({ type: "device-change", role: "biometric", body: prepared.body, signature })).signed;
      expect(approver.device.prepare("device-change", members, "background")).toEqual({ ok: false, code: "wrong_key_role" });
      const { head } = ok(approver.device.signChangeHead({ chain: approver.chain, statement, entry: opened.device ?? {}, at: T0 + 1 }));
      const transfer = ok(scanned.pairing.transferDevice({ chain: approver.chain, head, device: approver.device })).box;

      const joined = ok(made.pairing.openTransfer({ box: transfer, heads: [approver.head] }));
      if (joined.joined !== "device") {
        throw new Error("a device's transfer gives a device");
      }
      expect(joined.summary).toMatchObject({ account: approver.account, seq: 1 });
      // The head's bytes as the approver signed them, which the new phone posts; their id is the pin it took.
      expect(joined.head).toEqual(head);
      expect(joinerPhone.decodeObject("bundle", joined.head)).toMatchObject({ ok: true, id: joined.summary.head });
      expect(joined.device.info().identity).toEqual(approver.device.info().identity);
      // The new phone signs with its own keys, as a device the head lists; the pairing is spent.
      const activation = joinerPhone.createActivation();
      const members2 = sessionMembers(joined.chain, approver.account, activation.id);
      const intent = await signed(newPhone, joined.device as PlatformDevice, "intent", members2, "background");
      expect(joined.chain.verifyIntent({ intent, now: T0 + 1, cancelled: [], as: "activation", activation: activation.id })).toMatchObject({ ok: true });
      expect(() => made.pairing.openTransfer({ box: transfer, heads: [approver.head] })).toThrow(SyloCryptoError);
      expect(approver.chain.extend(head)).toMatchObject({ ok: true, seq: 1 });
    });

    test("a browser joins with its session key and proves itself on a connection with the grant", async () => {
      const module = await release();
      const phone = SyloCrypto.instantiate(module, { environment: "staging" });
      const approver = await account(phone);
      const browser = SyloCrypto.instantiate(module, { environment: "staging" });
      const exp = T0 + 60_000;
      const made = browser.createPairing({ kind: "browser", me: "joiner", exp });
      const typed = phone.joinPairing({ kind: "browser", initiator: "joiner", exp, pairing: made.id, secret: made.secret });
      ok(made.pairing.finish({ peer: typed.share, now: T0 }));
      ok(typed.pairing.finish({ peer: made.share, now: T0 }));
      const session = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])) as KeyPair;
      const sessionPk = new Uint8Array(await subtle.exportKey("raw", session.publicKey));
      const { box } = ok(made.pairing.offerBrowser({ label: "Chrome on macOS", browser: sessionPk }));
      const opened = ok(typed.pairing.openOffer({ chain: approver.chain, box }));
      expect(opened.browser).toEqual(sessionPk);

      const scopes = [
        { scope: "conversation", epoch: 1 },
        { scope: "core", epoch: 1 },
      ];
      const grantMembers = { kind: "web", account: approver.account, bundle: approver.chain.last().head, scopes, nbf: T0, exp: T0 + 43_200_000 };
      const budgets = { reads: 1_000_000, releases: 100_000, browser: sessionPk };
      const grant = await signed(approver.platform, approver.device, "intent", { ...grantMembers, ...budgets }, "biometric");
      // from crypto objects 1.33 a web grant's transfer carries the account's head too, which the browser pins (rule 285)
      const transfer = ok(typed.pairing.transferBrowser({ chain: approver.chain, grant, head: approver.head })).box;
      const joined = ok(made.pairing.openTransfer({ box: transfer }));
      if (joined.joined !== "browser") {
        throw new Error("a browser's transfer gives a grant");
      }
      expect(joined).toMatchObject({ account: approver.account, grant, exp: T0 + 43_200_000, head: approver.head });
      expect(joined.pin).toMatchObject({ account: approver.account, seq: 0 });

      // A connection's welcome: the activation and its challenge. The browser's WebCrypto signs the core's message, with whatever s it gives.
      const sylo = SyloCrypto.instantiate(module, { environment: "staging" });
      const syloChain = ok(sylo.openChain({ heads: [approver.head], pinned: null })).chain;
      const activation = sylo.createActivation();
      const challenge = new Uint8Array(32).fill(7);
      const body = { account: joined.account, grant: joined.id, browser: sessionPk, aud: activation.id, challenge };
      const prepared = ok(browser.prepareCompanion(body));
      const raw = new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, session.privateKey, prepared.message.slice()));
      const { proof } = ok(browser.finishCompanion({ body: prepared.body, browser: sessionPk, signature: raw }));
      const verified = syloChain.verifyCompanion({ intent: grant, now: T0 + 1, cancelled: [], proof, activation: activation.id, challenge });
      expect(verified).toMatchObject({ ok: true, kind: "web", id: joined.id, browser: sessionPk, role: "biometric" });
      expect(syloChain.verifyCompanion({ intent: grant, now: T0 + 1, cancelled: [], proof, activation: activation.id })).toMatchObject({ ok: true });
      expect(syloChain.verifyCompanion({ intent: grant, now: T0 + 1, cancelled: [{ intent: joined.id }], proof, activation: activation.id })).toEqual({
        ok: false,
        code: "cancelled",
      });
      const other = new Uint8Array(32).fill(8);
      expect(syloChain.verifyCompanion({ intent: grant, now: T0 + 1, cancelled: [], proof, activation: activation.id, challenge: other })).toEqual({
        ok: false,
        code: "wrong_challenge",
      });

      // A home channel's proof under the grant: the core's body and message, WebCrypto's signature, as the computer's runtime checks it.
      const hash = new Uint8Array(32).fill(6);
      const channelBody = { account: joined.account, bundle: approver.chain.last().head, hash, grant: joined.id, browser: sessionPk };
      const channel = ok(browser.prepareChannelProof(channelBody));
      const signedChannel = new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, session.privateKey, channel.message.slice()));
      const channelProof = ok(browser.finishChannelProof({ body: channel.body, browser: sessionPk, signature: signedChannel })).proof;
      expect(syloChain.verifyChannelProof({ proof: channelProof, hash, now: T0 + 1, intent: grant, cancelled: [] })).toMatchObject({
        ok: true,
        grant: joined.id,
        kind: "web",
      });
      expect(browser.finishChannelProof({ body: channel.body, browser: sessionPk, signature: raw })).toEqual({ ok: false, code: "bad_signature" });
    });

    test("an extension joins for hands: a grant with no scope and the signed head, and its own proof on a connection", async () => {
      const module = await release();
      const phone = SyloCrypto.instantiate(module, { environment: "staging" });
      const approver = await account(phone);
      const extension = SyloCrypto.instantiate(module, { environment: "staging" });
      const exp = T0 + 60_000;
      const made = extension.createPairing({ kind: "browser", me: "joiner", exp });
      const typed = phone.joinPairing({ kind: "browser", initiator: "joiner", exp, pairing: made.id, secret: made.secret });
      ok(made.pairing.finish({ peer: typed.share, now: T0 }));
      ok(typed.pairing.finish({ peer: made.share, now: T0 }));
      const session = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])) as KeyPair;
      const sessionPk = new Uint8Array(await subtle.exportKey("raw", session.publicKey));
      const { box } = ok(made.pairing.offerBrowser({ label: "Work laptop", browser: sessionPk, hands: true, lasting: true }));
      const opened = ok(typed.pairing.openOffer({ chain: approver.chain, box }));
      expect(opened).toMatchObject({ label: "Work laptop", browser: sessionPk, hands: true, lasting: true, background: true });

      const members = {
        kind: "hands",
        account: approver.account,
        bundle: approver.chain.last().head,
        scopes: [],
        nbf: T0,
        exp: T0 + LASTING_GRANT,
        browser: sessionPk,
        ext: { label: "Work laptop", "!lasting": true },
      };
      const grant = await signed(approver.platform, approver.device, "intent", members, "biometric");
      // The head is required for a hands grant, and the offer asked for hands: a web grant is not taken in its place.
      expect(typed.pairing.transferBrowser({ chain: approver.chain, grant })).toEqual({ ok: false, code: "invalid_object" });
      const transfer = ok(typed.pairing.transferBrowser({ chain: approver.chain, grant, head: approver.head })).box;
      const joined = ok(made.pairing.openTransfer({ box: transfer }));
      if (joined.joined !== "browser") {
        throw new Error("a browser's transfer gives a grant");
      }
      expect(joined).toMatchObject({ account: approver.account, grant, exp: T0 + LASTING_GRANT, kind: "hands", head: approver.head, label: "Work laptop" });

      // The extension keeps the pin of the head it was given and checks every later head from the genesis against it itself (rules 66 and 203).
      const sylo = SyloCrypto.instantiate(module, { environment: "staging" });
      const chainOpened = ok(sylo.openChain({ heads: [approver.head], pinned: null }));
      const syloChain = chainOpened.chain;
      expect(joined.pin).toEqual({ account: approver.account, seq: 0, head: chainOpened.head });
      expect(sylo.openChain({ heads: [approver.head], pinned: joined.pin }).ok).toBe(true);
      expect(sylo.openChain({ heads: [approver.head], pinned: { account: approver.account, seq: 0, head: new Uint8Array(32).fill(1) } }).ok).toBe(false);
      const activation = sylo.createActivation();
      const challenge = new Uint8Array(32).fill(7);
      const body = { account: joined.account, grant: joined.id, browser: sessionPk, aud: activation.id, challenge };
      const prepared = ok(extension.prepareHands(body));
      const raw = new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, session.privateKey, prepared.message.slice()));
      const { proof } = ok(extension.finishHands({ body: prepared.body, browser: sessionPk, signature: raw }));
      const check = { intent: grant, now: T0 + 1, cancelled: [], proof, activation: activation.id, challenge };
      expect(syloChain.verifyHands(check)).toMatchObject({
        ok: true,
        kind: "hands",
        id: joined.id,
        browser: sessionPk,
        role: "biometric",
        scopes: [],
        label: "Work laptop",
      });
      expect(syloChain.verifyHands({ ...check, cancelled: [{ intent: joined.id }] })).toEqual({ ok: false, code: "cancelled" });
      // The challenge is required (rule 202): a proof checked without one is a misuse, never a pass.
      expect(() => syloChain.verifyHands({ ...check, challenge: undefined } as never)).toThrow();
      expect(syloChain.verifyHands({ ...check, challenge: new Uint8Array(32).fill(8) })).toEqual({ ok: false, code: "wrong_challenge" });
      // A hands proof never stands for a companion proof, nor the reverse; and the activation role takes no hands grant.
      expect(syloChain.verifyCompanion(check)).toEqual({ ok: false, code: "wrong_audience" });
      expect(syloChain.verifyIntent({ intent: grant, now: T0 + 1, cancelled: [], as: "activation", activation: activation.id })).toEqual({
        ok: false,
        code: "wrong_audience",
      });
      const companion = ok(extension.prepareCompanion(body));
      const rawCompanion = new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, session.privateKey, companion.message.slice()));
      const finished = ok(extension.finishCompanion({ body: companion.body, browser: sessionPk, signature: rawCompanion }));
      expect(syloChain.verifyHands({ ...check, proof: finished.proof })).toEqual({ ok: false, code: "wrong_type" });

      // The extension signs its filler's one-time key with the session key, and the phone seals a login only to a key it verified (rule 205, 206).
      const filler = ok(extension.createFillKey({ run: "run-7", start: "box-start".padEnd(22, "0") })).fillKey;
      const hostKeyExp = T0 + 600_000;
      const preparedKey = ok(filler.prepareHostKey({ account: joined.account, grant: joined.id, browser: sessionPk, exp: hostKeyExp }));
      const rawKey = new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, session.privateKey, preparedKey.message.slice()));
      const { signed: signedKey } = ok(extension.finishHostFillKey({ body: preparedKey.body, browser: sessionPk, signature: rawKey }));
      const hostCheck = { intent: grant, now: T0 + 1, cancelled: [], signed: signedKey, run: "run-7" };
      const verifiedKey = ok(syloChain.verifyHostFillKey(hostCheck));
      expect(verifiedKey).toMatchObject({ key: filler.key, id: filler.id, kid: filler.kid, run: "run-7", keyExp: hostKeyExp });
      expect(verifiedKey.grant).toMatchObject({ id: joined.id, kind: "hands", role: "biometric", label: "Work laptop" });
      // What a device then seals to the key it verified, the extension's filler opens.
      const fillId = new Uint8Array(16).fill(5);
      const contents = {
        kind: "login" as const,
        origins: ["https://login.example.com"],
        top: "https://www.example.com",
        exp: T0 + 60_000,
        username: "ana",
        password: "pw",
      };
      const sealed = ok(phone.sealFill({ key: verifiedKey.key, run: "run-7", fill: fillId, contents, now: T0 })).sealed;
      const typedFill = ok(
        filler.openFill({ fill: fillId, field: "password", origin: "https://login.example.com", top: "https://www.example.com", now: T0, sealed }),
      );
      expect(typedFill).toMatchObject({ kind: "login", username: "ana", password: "pw" });
      // A fill key the cloud made, signed by no session key of this grant, is refused; so is a signed key for another run, grant or time.
      const cloudKey = ok(phone.createFillKey({ run: "run-7", start: "box-start".padEnd(22, "0") })).fillKey;
      const forged = ok(cloudKey.prepareHostKey({ account: joined.account, grant: joined.id, browser: sessionPk, exp: hostKeyExp }));
      const cloud = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])) as KeyPair;
      const cloudRaw = new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, cloud.privateKey, forged.message.slice()));
      expect(phone.finishHostFillKey({ body: forged.body, browser: sessionPk, signature: cloudRaw })).toEqual({ ok: false, code: "bad_signature" });
      expect(syloChain.verifyHostFillKey({ ...hostCheck, run: "run-8" })).toEqual({ ok: false, code: "wrong_run" });
      expect(syloChain.verifyHostFillKey({ ...hostCheck, now: hostKeyExp })).toEqual({ ok: false, code: "expired" });
      expect(syloChain.verifyHostFillKey({ ...hostCheck, cancelled: [{ intent: joined.id }] })).toEqual({ ok: false, code: "cancelled" });
      expect(syloChain.verifyHostFillKey({ ...hostCheck, signed: filler.key })).toMatchObject({ ok: false });
    });
  });
}
