// The card store through the package's API, in whichever runtime imports this: a phone keeping a card and listing it by its labels alone, the
// action object of a purchase made on the phone, the approval its presence key signs and your Sylo's check of it, and the code held behind
// a handle on a phone. The WebAssembly module has no HTTPS client and holds no code: it sends no card, which only a phone's instance does.

import { describe, expect, test } from "vitest";
import {
  type BundleChain,
  type CardCode,
  type CardContents,
  type CompiledModule,
  type KeyRole,
  type NativeInstance,
  type PaymentRequest,
  type PlatformDevice,
  type Result,
  SyloCrypto,
  SyloCryptoError,
} from "../../ts/index.ts";
import { readTape, type TapeMap, type TapeValue, withTape } from "../../ts/tape.ts";
import { contains, type RawExports, watched } from "./instance.ts";

const T0 = 1_790_000_000_000;
const MINUTE = 60_000;
const NUMBER = "5555555555554444";
const encoder = new TextEncoder();
const subtle = globalThis.crypto.subtle;

type KeyPair = { readonly privateKey: CryptoKey; readonly publicKey: CryptoKey };

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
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

/** A phone's keys, by role: WebCrypto ECDSA keys standing in for the hardware's, signing as `SHA256withECDSA` does, in DER. */
class Keys {
  readonly #pairs = new Map<KeyRole, KeyPair>();

  static async make(): Promise<Keys> {
    const keys = new Keys();
    for (const role of ["background", "biometric", "passcode"] as const) {
      keys.#pairs.set(role, (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as KeyPair);
    }
    return keys;
  }

  async public(): Promise<{ role: KeyRole; pk: Uint8Array }[]> {
    const out: { role: KeyRole; pk: Uint8Array }[] = [];
    for (const [role, pair] of this.#pairs) {
      out.push({ role, pk: new Uint8Array(await subtle.exportKey("raw", pair.publicKey)) });
    }
    return out;
  }

  async sign(role: KeyRole, message: Uint8Array): Promise<Uint8Array> {
    const pair = this.#pairs.get(role);
    if (pair === undefined) {
      throw new Error(`no ${role} key`);
    }
    const raw = new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, message.slice()));
    const body = Uint8Array.of(...derInteger(raw.slice(0, 32)), ...derInteger(raw.slice(32)));
    return Uint8Array.of(0x30, body.length, ...body);
  }
}

const card: CardContents = {
  number: NUMBER,
  month: 8,
  year: 2031,
  name: "Ana Lopez",
  address: { line1: "1 Main St", city: "Springfield", country: "US" },
  title: "Everyday",
};

const request: PaymentRequest = {
  id: "pay-1",
  run: "run-7",
  merchant: "shop.example.com",
  amount: 4599,
  currency: "USD",
  top: "https://shop.example.com",
  recogniser: "pay-example",
  host: "api.pay.example",
  expires: T0 + 10 * MINUTE,
};

interface Phone {
  readonly crypto: SyloCrypto;
  readonly device: PlatformDevice;
  readonly keys: Keys;
  readonly chain: BundleChain;
  readonly head: Uint8Array;
}

async function phone(crypto: SyloCrypto): Promise<Phone> {
  const keys = await Keys.make();
  const device = ok(crypto.createDevice({ keys: await keys.public() })).device;
  const epochs = ["connectors", "conversation", "core", "profile", "vault"].map((scope) => ({ scope, epoch: 1, from: T0 }));
  const head = ok(device.genesis({ at: T0, epochs })).head;
  return { crypto, device, keys, chain: ok(crypto.openChain({ heads: [head], pinned: null })).chain, head };
}

/** The approval the person's yes signs with the phone's key of `role`: one payment, until the action's own `exp` (a sign-in's, two minutes at most). */
async function approve(on: Phone, id: Uint8Array, role: KeyRole, lasts = 5 * MINUTE): Promise<Uint8Array> {
  const last = on.chain.last();
  const members = { account: last.account, bundle: last.head, action: id, count: 1, nbf: T0, exp: T0 + lasts };
  const prepared = ok(on.device.prepare("approval", members, role));
  const signature = await on.keys.sign(role, prepared.message);
  return ok(on.device.finish({ type: "approval", role, body: prepared.body, signature })).signed;
}

type Ran = { readonly status: number; readonly output: Uint8Array };

/** What a test holds of a send in flight: how to settle it, and the arguments it was given. */
interface Held {
  pay?: (ran: Ran) => void;
  fail?: (error: Error) => void;
  asked?: TapeMap;
}

function tapeOf(value: TapeValue): Ran {
  return { status: 0, output: withTape(value, 1 << 20, (tape) => tape.slice()) };
}

/** A phone's binding as the package sees one, over a WebAssembly instance of `module`: it holds a code at `card.code`, as only a phone's
 * build does, and its card send waits until the test settles it, as a send waits on the processor. */
function phoneBinding(module: CompiledModule, held: Held): NativeInstance {
  // biome-ignore lint/style/useNamingConvention: the WebAssembly API's own names.
  const api = (globalThis as unknown as { WebAssembly: { Instance: new (module: CompiledModule, imports: object) => { exports: object } } }).WebAssembly;
  let memory: RawExports["memory"] | undefined;
  const random = (pointer: number, length: number): void => {
    globalThis.crypto.getRandomValues(new Uint8Array(memory?.buffer ?? new ArrayBuffer(0), pointer, length));
  };
  const exports = new api.Instance(module, { sylo: { random } }).exports as RawExports & { clear(): void; dropAll(): void };
  memory = exports.memory;
  return {
    call(tape) {
      const [operation] = readTape(tape) as [string, TapeMap];
      if (operation === "card.code") {
        return tapeOf({ handle: 77 });
      }
      const pointer = exports.input(tape.length);
      new Uint8Array(exports.memory.buffer, pointer, tape.length).set(tape);
      const status = exports.call();
      const output = new Uint8Array(exports.memory.buffer, exports.output(), exports.outputLength()).slice();
      exports.clear();
      return { status, output };
    },
    cardPay(tape) {
      held.asked = (readTape(tape) as [string, TapeMap])[1];
      return new Promise((resolve, reject) => {
        held.pay = resolve;
        held.fail = reject;
      });
    },
    end() {
      exports.dropAll();
    },
  };
}

export function defineCardTests(runtime: string, load: () => Promise<CompiledModule>): void {
  describe(`the card store in ${runtime}`, () => {
    test("a phone keeps a card, lists it by its labels alone, and refuses one with its code", async () => {
      const seen = watched(await load(), { environment: "staging" });
      const { device, chain } = await phone(seen.crypto);
      const sealed = ok(device.sealCard({ chain, id: null, version: 1, contents: card, now: T0 }));
      const record = { chain, id: sealed.id, version: 1, seen: null, envelope: sealed.envelope };
      const calls = seen.calls.length;
      const { labels } = ok(device.openCardLabels(record));
      expect(labels).toEqual({
        item: sealed.id,
        version: 1,
        at: T0,
        brand: "mastercard",
        last4: "4444",
        month: 8,
        year: 2031,
        name: "Ana Lopez",
        title: "Everyday",
      });
      expect(JSON.stringify(seen.calls.slice(calls))).not.toContain(NUMBER);
      expect(contains(seen.memory(), encoder.encode(NUMBER))).toBe(false);
      const { item } = ok(device.openCard(record));
      expect(item).toMatchObject({ number: NUMBER, address: { line1: "1 Main St", city: "Springfield", country: "US" } });
      const withCode = { ...card, ext: { cvv: 737 } };
      expect(device.sealCard({ chain, id: null, version: 1, contents: withCode, now: T0 })).toEqual({ ok: false, code: "card_code" });
      const badNumber = { ...card, number: "5555555555554445" };
      expect(device.sealCard({ chain, id: null, version: 1, contents: badNumber, now: T0 })).toEqual({ ok: false, code: "invalid_object" });
    });

    test("a purchase from the store is made and approved on the phone, and your Sylo checks the approval against the payment request", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const me = await phone(crypto);
      const sealed = ok(me.device.sealCard({ chain: me.chain, id: null, version: 1, contents: card, now: T0 }));
      const made = ok(me.device.cardAction({ chain: me.chain, request, card: sealed.id, exp: T0 + 5 * MINUTE }));
      const decoded = ok(crypto.decodeObject("action", made.action)).object;
      expect(decoded).toMatchObject({ kind: "purchase", payment: "vault-card", amount: 4599, connection: "pay-1", run: "run-7" });
      expect(JSON.stringify(decoded)).not.toContain(sealed.id);
      expect(me.device.cardAction({ chain: me.chain, request, card: sealed.id, exp: T0 + 11 * MINUTE })).toEqual({ ok: false, code: "invalid_object" });

      const sylo = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const chain = ok(sylo.openChain({ heads: [me.head], pinned: null })).chain;
      const check = (approval: Uint8Array, asked: PaymentRequest) =>
        chain.verifyCardApproval({ approval, action: made.action, request: asked, now: T0 + MINUTE, used: 0, since: null });
      const biometric = await approve(me, made.id, "biometric");
      expect(check(biometric, request)).toMatchObject({ ok: true, role: "biometric", count: 1 });
      expect(check(biometric, { ...request, amount: 4600 })).toEqual({ ok: false, code: "wrong_action" });
      const passcode = await approve(me, made.id, "passcode");
      expect(check(passcode, request)).toMatchObject({ ok: true, role: "passcode", count: 1 });
      expect(check(passcode, { ...request, amount: 4600 })).toEqual({ ok: false, code: "wrong_action" });
      expect(chain.verifyCardApproval({ approval: passcode, action: made.action, request, now: T0 + 5 * MINUTE, used: 0, since: null })).toEqual({
        ok: false,
        code: "expired",
      });
    });

    test("a sign-in with another company's account is made and approved on the phone, and your Sylo checks the approval against the sign-in it saw", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const me = await phone(crypto);
      const signin = {
        id: "signin-1",
        run: "run-7",
        origin: "https://accounts.google.com",
        top: "https://www.linkedin.com",
        provider: "google",
        user: "me@example.com",
        expires: T0 + 10 * MINUTE,
      };
      const made = ok(me.device.ssoAction({ chain: me.chain, request: signin, exp: T0 + 5 * MINUTE }));
      expect(ok(crypto.decodeObject("action", made.action)).object).toMatchObject({ kind: "sso", provider: "google", user: "me@example.com" });
      expect(me.device.ssoAction({ chain: me.chain, request: signin, exp: T0 + 11 * MINUTE })).toEqual({ ok: false, code: "invalid_object" });

      const sylo = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const chain = ok(sylo.openChain({ heads: [me.head], pinned: null })).chain;
      const check = (approval: Uint8Array, asked: typeof signin) =>
        chain.verifySsoApproval({ approval, action: made.action, request: asked, now: T0 + MINUTE, used: 0, since: null });
      const biometric = await approve(me, made.id, "biometric", 2 * MINUTE);
      expect(check(biometric, signin)).toMatchObject({ ok: true, role: "biometric", count: 1 });
      expect(check(biometric, { ...signin, provider: "apple" })).toEqual({ ok: false, code: "wrong_action" });
      expect(check(biometric, { ...signin, top: "https://evil.example.net" })).toEqual({ ok: false, code: "wrong_action" });
      const passcode = await approve(me, made.id, "passcode", 2 * MINUTE);
      expect(check(passcode, signin)).toMatchObject({ ok: true, role: "passcode", count: 1 });
      expect(check(passcode, { ...signin, provider: "apple" })).toEqual({ ok: false, code: "wrong_action" });
    });

    test("on a phone the card's send runs off the JavaScript thread: other calls go on, the code goes with it, and a failed binding says sent", async () => {
      const module = await load();
      const held: Held = {};
      const crypto = SyloCrypto.fromNative(() => phoneBinding(module, held), { environment: "staging" });
      const me = await phone(crypto);
      const sealed = ok(me.device.sealCard({ chain: me.chain, id: null, version: 1, contents: card, now: T0 }));
      const paused = { method: "POST", url: "https://api.pay.example/v1/confirm", headers: [] as [string, string][], body: new Uint8Array() };
      const input = (hold: CardCode) => ({
        chain: me.chain,
        action: new Uint8Array([1]),
        approval: new Uint8Array([2]),
        code: hold,
        recogniser: {},
        request: paused,
        id: sealed.id,
        version: 1,
        seen: null,
        envelope: sealed.envelope,
        now: T0,
      });
      const code = crypto.holdCardCode("737");
      const paying = me.device.payWithCard(input(code));
      expect(held.asked).toMatchObject({ code: 77, id: sealed.id });
      expect(() => code.drop()).not.toThrow();
      expect(me.chain.last().head).toHaveLength(32);
      const body = encoder.encode('{"id":"pi_1"}');
      held.pay?.(tapeOf({ sent: true, answer: { status: 200, headers: [["content-type", "application/json"]], body } }));
      expect(await paying).toEqual({ ok: true, sent: true, answer: { status: 200, headers: [["content-type", "application/json"]], body } });

      const failing = me.device.payWithCard(input(crypto.holdCardCode("737")));
      held.fail?.(new Error("the binding broke"));
      expect(await failing).toEqual({ ok: true, sent: true });
      expect(() => me.chain.last()).toThrow(SyloCryptoError);
    });

    test("the module holds no card's code and sends no card: a phone's instance alone has the HTTPS client", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      expect(() => crypto.holdCardCode("737")).toThrow(SyloCryptoError);
      expect(() => crypto.holdCardCode("737")).toThrow(/sends no card/);
    });
  });
}
