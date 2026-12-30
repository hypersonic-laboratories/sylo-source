// The boundary between JavaScript and an instance, in whichever runtime imports this: what a caller's input can't reach, what ends an
// instance and what that leaves, the size of a call, the environment an instance serves, and the build it takes.

import { encodeBase64url } from "@sylo/protocol/base64url";
import { parseVectorFile, type VectorFields } from "@sylo/vectors/vectors";
import { describe, expect, test } from "vitest";
import {
  BundleChain,
  CallTooLong,
  type ChainInput,
  type CompiledModule,
  type DepositInput,
  type DevDevice,
  type DigestedRequest,
  type InstanceOptions,
  type KeyRelease,
  type LogEvent,
  type LogItem,
  type Pin,
  type ReceivedServiceRequest,
  type Result,
  type ServiceRequest,
  SyloCrypto,
  SyloCryptoError,
} from "../../ts/index.ts";
import { wasm } from "../../ts/runtime.ts";
import { readTape, type TapeMap, type TapeValue, withTape } from "../../ts/tape.ts";
import { contains, realRandom, type Watched, watched, withFixedOffset, withRandomness, zeroed } from "./instance.ts";

/** The modules and vector file the tests read, as each runtime reaches them. */
export interface BoundaryFixtures {
  /** The Workers' release module (sylo_crypto.wasm). */
  readonly release: () => Promise<CompiledModule>;
  /** The key page's release module (sylo_crypto_key_page.wasm). */
  readonly keyPage: () => Promise<CompiledModule>;
  readonly vectors: () => Promise<CompiledModule>;
  /** The crypto objects vector file's parts, in order. */
  readonly cryptoObjects: readonly string[];
}

const T0 = 1_790_000_000_000;
const encoder = new TextEncoder();
const CTX = { use: "record", scope: "core", kind: "k", id: "i", version: 1 };
// A context as large as rule 35 lets one be (1,508 of its 1,536 bytes encoded), which an envelope's header carries as well as the open call.
const WIDE_CTX = { use: "record", pad: new Uint8Array(1024), a: "a".repeat(256), b: "b".repeat(200) };
// Numbers no handle of these instances has: handles start below 2^31, and these instances make only a few.
const SMUGGLED = { chain: 3_000_000_000, handle: 3_000_000_001 };
// The default limit on a call's arguments, and the largest plaintext a seal with a record's context takes under it and its envelope, which the
// package's documentation states.
const DEFAULT_MAX_CALL_BYTES = 2_162_688;
const LARGEST_SEAL = 2_159_906;
const LARGEST_SEAL_ENVELOPE = 2_160_675;
const EXACTLY_ONE = "a request carries its body or the body's SHA-256 (bodyDigest), exactly one";
const PINNED = "pinned is the verifier's pin, or null when it holds none: every caller says which";
const HALF_PIN = "a pin holds its head's seq and id, both or neither";
const STALE_PRODUCTION = "a chain's input has no production member: the instance checks every chain as its own environment's verifier";
const INHERITED = /^\w+ comes from a prototype or a class's getter, not the object itself: give it as the object's own member$/;
const SEAL_TOO_LONG = /^a seal's arguments take more than \d+ bytes, which leaves room to open its envelope in a call of maxCallBytes, \d+$/;

type Approval = Parameters<BundleChain["verifyApproval"]>[0];

/** The calls a key page makes with a web device's talk handle (crypto objects rule 390; client protocol rule 1176): the key page's module has
 * them, and the Workers' release module leaves them out. */
export const WEB_TALK = [
  "talk.open_key_set",
  "talk.make_key_set",
  "talk.open_invite",
  "talk.open_message",
  "talk.seal_message",
  "talk.open_group_name",
  "talk.open_member_name",
  "talk.make_removal",
  "talk.make_entries",
  "talk.make_alert",
  "talk.make_group_alert",
] as const;
/** A browser's store of chats sealed and opened (crypto objects rule 199; client protocol rule 1176): the key page's module's, likewise. */
export const WEB_CHATS = ["web_device.seal_chats", "web_device.open_chats"] as const;

/** What a call throws for a member the caller's object holds only through a prototype or a class's getter. */
function inherited(name: string): SyloCryptoError {
  return new SyloCryptoError(`${name} comes from a prototype or a class's getter, not the object itself: give it as the object's own member`);
}

/** `object` with `name` given by a getter of its class instead of as its own member, as an instance of a class that computes it gives it. */
function fromGetter<T extends object>(object: T, name: keyof T & string): T {
  const value = object[name];
  class Computed {
    get [name](): T[keyof T & string] {
      return value;
    }
  }
  return Object.assign(new Computed(), Object.fromEntries(Object.entries(object).filter(([member]) => member !== name))) as unknown as T;
}

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

/** What `run` throws. */
function thrown(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("nothing was thrown");
}

/** Runs `run` with `members` on Object.prototype, as a polluted prototype holds them, and takes them off again whatever happens. Nothing in
 * `run` may assert: the test runner itself reads objects while they're there. */
function withPrototype<T>(members: Readonly<Record<string, unknown>>, run: () => T): T {
  const prototype = Object.prototype as Record<string, unknown>;
  for (const [name, value] of Object.entries(members)) {
    prototype[name] = value;
  }
  try {
    return run();
  } finally {
    for (const name of Object.keys(members)) {
      Reflect.deleteProperty(prototype, name);
    }
  }
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new Uint8Array(data)));
}

/** Calls the module's own exports with a tape the package would never send: what the core alone does with it. */
function rawCall(w: Watched, operation: string, args: TapeMap): { status: number; value: TapeValue } {
  return withTape([operation, args], 1 << 20, (tape) => {
    const pointer = w.raw.input(tape.length) >>> 0;
    new Uint8Array(w.raw.memory.buffer, pointer, tape.length).set(tape);
    const status = w.raw.call();
    const output = new Uint8Array(w.raw.memory.buffer, w.raw.output() >>> 0, w.raw.outputLength() >>> 0).slice();
    return { status, value: readTape(output) };
  });
}

/** The largest size `seal` takes, searched up to `high`: a seal past its limit throws before it reaches the instance; one within it seals. */
function largestTaken(seal: (size: number) => unknown, high: number): number {
  let [low, top] = [0, high];
  while (low < top) {
    const middle = Math.ceil((low + top) / 2);
    const error = attempted(() => seal(middle));
    if (error instanceof SyloCryptoError && SEAL_TOO_LONG.test(error.message)) {
      top = middle - 1;
    } else {
      low = middle;
    }
  }
  return low;
}

/** What `run` throws, or undefined. */
function attempted(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

/** Runs `run`, whatever it throws: the tape it sent is what counts. */
function attempt(run: () => unknown): void {
  try {
    run();
  } catch {
    // A refusal or a broken contract either way; the call's tape was recorded first.
  }
}

function account(crypto: SyloCrypto): { device: DevDevice; head: Uint8Array; chain: BundleChain; id: Uint8Array } {
  const device = crypto.createDevDevice();
  const epochs = ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: T0 }));
  const { head } = ok(device.genesis({ at: T0, epochs }));
  const opened = ok(crypto.openChain({ heads: [head], pinned: null }));
  return { device, head, chain: opened.chain, id: opened.account };
}

/** A head after the chain's last, signed by the device, listing it alone with the epochs the last head lists. */
function laterHead(device: DevDevice, chain: BundleChain): Uint8Array {
  const last = chain.last();
  const scopes = last.scopes.map((entry) => device.epochEntry({ scope: entry.scope, epoch: entry.epoch, from: entry.from }));
  return ok(device.signHead({ seq: last.seq + 1, account: last.account, prev: last.head, at: last.at + 1, devices: [device.deviceEntry()], scopes })).head;
}

function heads(fields: VectorFields): Uint8Array[] {
  return (fields.array("heads") as readonly unknown[]).map((head) => {
    if (!(head instanceof Uint8Array)) {
      throw new Error("a head that isn't bytes");
    }
    return head;
  });
}

/** Adds the two members to an input that has none of that name: a chain object the method takes stays as given. */
function smuggled<T extends object>(input: T): T {
  return { ...SMUGGLED, ...input };
}

/** Every method that takes an object, called with `chain` and `handle` members it has no use for, which name no object of the instance. */
function smugglingCalls(crypto: SyloCrypto): [string, () => unknown][] {
  const { device, chain, id, head } = account(crypto);
  const activation = crypto.createActivation();
  const worker = crypto.importKeyRelease(new Uint8Array(32).fill(7));
  const key = crypto.importServiceKey(new Uint8Array(32).fill(3));
  const b = new Uint8Array(32).fill(1);
  const request = { key: "edge", method: "GET", target: "/v1/bundle", account: "AAAA", time: "1", nonce: "AAAA", body: b };
  const entry = { seq: 1, at: T0, writer: "edge", prev: null, envelope: b };
  const handoff = smuggled({ request: b, records: [], blobs: [], sig: b });
  return [
    ["service.verify", () => crypto.verifyRequest(smuggled({ keys: {}, now: T0, method: "GET", target: "/", headers: {}, body: b, seen: [] }))],
    ["request.digest", () => crypto.requestDigest(smuggled({ method: "GET", target: "/", body: b }))],
    ["bundle.verify", () => crypto.verifyBundle(smuggled({ heads: [head], pinned: null }))],
    ["chain.open", () => crypto.openChain(smuggled({ heads: [head], pinned: null }))],
    ["dev.recover", () => crypto.recoverDevDevice(smuggled({ chain, words: "abandon", wrap: b }))],
    ["log.hash", () => crypto.logHash(smuggled({ account: id, ...entry }))],
    ["log.verify", () => crypto.verifyLog(smuggled({ account: id, kept: [], entries: [smuggled(entry)] }))],
    ["handoff.verify", () => crypto.verifyHandoff(smuggled({ keys: [], account: id, pending: null, handoff, now: T0 }))],
    ["service_key.sign", () => key.sign(smuggled(request))],
    ["chain.check_pin", () => chain.checkPin(smuggled({ account: id }))],
    ["request_proof.verify", () => chain.verifyRequestProof(smuggled({ proof: b, request: b, presence: false }))],
    ["connection.verify", () => chain.verifyConnection(smuggled({ proof: b, activation: b, challenge: b }))],
    ["intent.verify", () => chain.verifyIntent(smuggled({ intent: b, now: T0, as: "reader" as const, cancelled: [] }))],
    ["activation_request.verify", () => chain.verifyActivationRequest(smuggled({ intent: b, activation: b, proof: b, request: b }))],
    ["approval.verify", () => chain.verifyApproval(smuggled({ approval: b, action: b, kind: "k", connection: "c", run: "r", now: T0, used: 0, since: null }))],
    ["receipt.verify", () => chain.verifyReceipt(smuggled({ keyreleasePk: b, receipt: b }))],
    ["chain.log_pin_signed", () => chain.logPinSigned(smuggled({ seq: 1, hash: b, by: b, sig: b }))],
    ["log.seal_entry", () => chain.sealLogEntry(smuggled({ entry: smuggled({ event: "release" as const, receipt: b }), at: T0, now: T0 }))],
    ["envelope.seal_to_current", () => chain.sealToCurrent(smuggled({ scope: "core", ctx: CTX, plaintext: b, now: T0 }))],
    ["activation.sign_request", () => activation.signRequest(smuggled({ account: id, intent: b, request: b, at: T0, nonce: b.subarray(0, 16) }))],
    ["activation.open_intent_keys", () => activation.openIntentKeys(smuggled({ chain, intent: b, now: T0, sealed: b }))],
    ["activation.open_release", () => activation.openRelease(smuggled({ chain, keyreleasePk: b, receipt: b, intent: b, release: b }))],
    ["activation.open", () => activation.open(smuggled({ chain, scope: "core", ctx: CTX, envelope: b, now: T0 }))],
    ["activation.forget", () => activation.forget(smuggled({ chain, now: T0 }))],
    ["activation.seal", () => activation.seal(smuggled({ chain, scope: "core", ctx: CTX, plaintext: b, now: T0 }))],
    ["activation.rewrap", () => activation.rewrap(smuggled({ chain, scope: "core", ctx: CTX, envelope: b, now: T0 }))],
    ["activation.seal_waiting", () => activation.sealWaiting(smuggled({ chain, scope: "core", ctx: CTX, envelope: b, now: T0 }))],
    ["dev.genesis", () => device.genesis(smuggled({ at: T0, epochs: [smuggled({ scope: "core", epoch: 1, from: T0 })] }))],
    ["dev.epoch_entry", () => device.epochEntry(smuggled({ scope: "core", epoch: 1, from: T0 }))],
    ["dev.seal_intent_keys", () => device.sealIntentKeys(smuggled({ activationKey: activation.keyObject, intent: b }))],
    ["dev.open", () => device.open(smuggled({ chain, scope: "core", ctx: CTX, envelope: b, authenticated: true }))],
    ["dev.seal", () => device.seal(smuggled({ chain, scope: "core", ctx: CTX, plaintext: b, now: T0 }))],
    ["dev.deposit", () => device.deposit(smuggled({ keyreleasePk: worker.recipientPk, intent: b }))],
    ["dev.log_entry", () => device.logEntry(smuggled({ chain, intent: b, at: T0, now: T0 }))],
    ["keyrelease.open_deposit", () => worker.openDeposit(smuggled({ chain, intent: b, now: T0, deposit: b, cancelled: [] }))],
    ["keyrelease.redeem", () => worker.redeem(smuggled({ chain, intent: b, now: T0, deposit: b, cancelled: [] }))],
    [
      "keyrelease.release",
      () => worker.release(smuggled({ chain, intent: b, now: T0, deposit: b, cancelled: [], activationKey: b, seq: 1, scopes: [], due: T0 })),
    ],
  ];
}

/** An instance whose randomness fails, or calls back into it, once `arm` is called. */
function rigged(module: CompiledModule, misbehave: (w: Watched) => void): { w: Watched; arm: () => void } {
  let armed = false;
  let made: Watched | undefined;
  const w = withRandomness(
    (array) => {
      if (armed && made !== undefined) {
        armed = false;
        misbehave(made);
      }
      return realRandom(array);
    },
    () => watched(module, { environment: "staging" }),
  );
  made = w;
  return {
    w,
    arm: () => {
      armed = true;
    },
  };
}

/** A service key and a sealed plaintext live in `w`'s instance, both found in its memory. */
function holdSecrets(w: Watched): { secret: Uint8Array; plaintext: Uint8Array; seal: () => unknown } {
  const secret = realRandom(new Uint8Array(32));
  w.crypto.importServiceKey(secret.slice());
  const { device, chain } = account(w.crypto);
  const plaintext = realRandom(new Uint8Array(4096));
  const seal = () => device.seal({ chain, scope: "core", ctx: CTX, plaintext, now: T0 + 1 });
  expect(contains(w.memory(), secret)).toBe(true);
  return { secret, plaintext, seal };
}

/** What an ended instance must show: nothing left in its memory, and a refusal for every call, `dropAll` included. */
function expectEnded(w: Watched): void {
  expect(zeroed(w.memory())).toBe(true);
  expect(() => w.crypto.dropAll()).toThrow(SyloCryptoError);
  expect(() => w.crypto.createDevDevice()).toThrow(SyloCryptoError);
  expect(() => w.crypto.requestDigest({ method: "GET", target: "/", body: new Uint8Array() })).toThrow(SyloCryptoError);
}

export function defineBoundaryTests(runtime: string, fixtures: BoundaryFixtures): void {
  const objects = parseVectorFile(fixtures.cryptoObjects, "crypto-objects", 1).cases;
  const vector = (id: string): VectorFields => {
    const found = objects.find((entry) => entry.id === id);
    if (found === undefined) {
      throw new Error(`no vector case ${id}`);
    }
    return found.inputs;
  };

  describe(`a caller's input and an instance's handles, in ${runtime}`, () => {
    test("no member of a caller's input reaches the tape whole: every method builds its arguments itself, its own handle last", async () => {
      const w = watched(await fixtures.release(), { environment: "staging" });
      for (const [operation, run] of smugglingCalls(w.crypto)) {
        w.calls.length = 0;
        attempt(run);
        const sent = w.calls.at(-1);
        expect(sent?.[0], operation).toBe(operation);
        expect(sent?.[1].chain, operation).not.toBe(SMUGGLED.chain);
        expect(sent?.[1].handle, operation).not.toBe(SMUGGLED.handle);
      }
    });

    test("a chain or handle member naming another object of the instance steers nothing, and destroys nothing", async () => {
      const module = await fixtures.release();
      // Handles numbered from 1, as before random offsets: device A 1, chain A 2, device B 3, chain B 4, then the activation 5.
      const crypto = withFixedOffset(() => SyloCrypto.instantiate(module, { environment: "staging" }));
      const a = account(crypto);
      const b = account(crypto);
      const digest = crypto.requestDigest({ method: "POST", target: "/v1/x", body: encoder.encode("{}") });
      const proof = ok(b.device.sign("request-proof", { account: b.id, bundle: b.chain.last().head, request: digest, at: T0 }, "background")).signed;
      const input = { proof, request: digest, presence: false };
      expect(b.chain.verifyRequestProof(input)).toMatchObject({ ok: true });
      expect(a.chain.verifyRequestProof(input)).toEqual({ ok: false, code: "wrong_account" });
      expect(a.chain.verifyRequestProof({ ...input, chain: 4 } as typeof input)).toEqual({ ok: false, code: "wrong_account" });

      const activation = crypto.createActivation();
      const release = { chain: a.chain, keyreleasePk: new Uint8Array(32), receipt: new Uint8Array(1), intent: new Uint8Array(1), release: new Uint8Array(1) };
      expect(activation.openRelease({ ...release, handle: 2 } as typeof release).ok).toBe(false);
      expect(a.chain.last().seq).toBe(0);
      expect(activation.scopes()).toEqual([]);
    });

    test("handles start at a random offset, so two instances number their objects apart", async () => {
      const module = await fixtures.release();
      const numbers = [0, 1, 2].map(() => {
        const w = watched(module, { environment: "staging" });
        account(w.crypto).chain.last();
        return w.calls.at(-1)?.[1].chain;
      });
      expect(new Set(numbers).size).toBe(3);
    });

    test("one instance's object passed to another's throws the owner check's error, even when their handle numbers are the same", async () => {
      const module = await fixtures.release();
      const one = withFixedOffset(() => watched(module, { environment: "staging" }));
      const other = withFixedOffset(() => watched(module, { environment: "staging" }));
      const a = account(one.crypto);
      const b = account(other.crypto);
      a.chain.last();
      b.chain.last();
      // Laid out alike, the two chains have one number: only the owner check tells them apart.
      expect(one.calls.at(-1)?.[1].chain).toBe(other.calls.at(-1)?.[1].chain);
      const seal = (chain: BundleChain) => b.device.seal({ chain, scope: "core", ctx: CTX, plaintext: new Uint8Array(3), now: T0 + 1 });
      expect(() => seal(a.chain)).toThrow(new SyloCryptoError("a handle of another instance"));
      expect(ok(seal(b.chain)).envelope.length).toBeGreaterThan(0);
    });

    test("a held object shows no way into its instance: no link, handle or call to steer another object with", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const a = account(crypto);
      const b = account(crypto);
      const worker = crypto.importKeyRelease(new Uint8Array(32).fill(7));
      for (const held of [b.chain, b.device, crypto.createActivation(), crypto.importServiceKey(new Uint8Array(32).fill(3)), worker]) {
        const reach = held as unknown as Record<string, unknown>;
        for (const name of ["link", "handle", "call", "must", "chainHandle", "chained", "depositArguments"]) {
          expect(reach[name], name).toBeUndefined();
        }
      }
      // What every held object shares holds nothing but `drop`: no helper of the package's is a member anyone can call.
      expect(Object.getOwnPropertyNames(Object.getPrototypeOf(BundleChain.prototype)).sort()).toEqual(["constructor", "drop"]);
      // B's chain's link once ran any operation on any handle: A's chain read through it, A's device dropped through it.
      const linked = b.chain as unknown as { link: { call: (operation: string, args: object) => unknown } };
      expect(() => linked.link.call("chain.last", { chain: 1 })).toThrow(TypeError);
      expect(() => linked.link.call("drop", { handle: 1 })).toThrow(TypeError);
      expect(a.chain.last().seq).toBe(0);
      expect(a.device.info().id).toHaveLength(16);
    });

    test("what an instance and its objects show can't be changed: public bytes are copies, and no member can be set, added or replaced", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const { device, chain } = account(crypto);
      const activation = crypto.createActivation();
      const worker = crypto.importKeyRelease(new Uint8Array(32).fill(7));
      const key = crypto.importServiceKey(new Uint8Array(32).fill(3));
      const shown: [object, string][] = [
        [activation, "keyObject"],
        [activation, "id"],
        [worker, "signPk"],
        [worker, "recipientPk"],
      ];
      for (const [held, name] of shown) {
        const reach = held as Record<string, Uint8Array>;
        const before = reach[name]?.slice();
        const read = reach[name] ?? new Uint8Array();
        read.fill(0xff);
        expect(reach[name], name).toEqual(before);
        expect(() => {
          reach[name] = new Uint8Array(32);
        }, name).toThrow(TypeError);
        expect(() => Object.defineProperty(held, name, { value: new Uint8Array(32) }), name).toThrow(TypeError);
        expect(reach[name], name).toEqual(before);
      }
      expect(() => Object.defineProperty(crypto, "environment", { value: "production" })).toThrow(TypeError);
      expect(crypto.environment).toBe("staging");
      for (const held of [crypto, device, chain, activation, worker, key]) {
        expect(Object.isSealed(held)).toBe(true);
        expect(() => Object.defineProperty(held, "added", { value: 1 })).toThrow(TypeError);
        expect(() => {
          (held as unknown as Record<string, unknown>).added = 1;
        }).toThrow(TypeError);
        expect(Object.hasOwn(held, "added")).toBe(false);
      }
      expect(crypto.decodeObject("activation-key", activation.keyObject)).toMatchObject({ ok: true, id: activation.id });
    });

    test("drop after dropAll does nothing, so a cleanup can't hide the error before it; the core still refuses another kind or no object", async () => {
      const w = watched(await fixtures.release(), { environment: "staging" });
      const { crypto } = w;
      const key = crypto.importServiceKey(new Uint8Array(32).fill(7));
      const { device, chain } = account(crypto);
      crypto.dropAll();
      const error = attempted(() => {
        try {
          throw new Error("the error that ended the work");
        } finally {
          chain.drop();
          device.drop();
          key.drop();
        }
      });
      expect(error).toEqual(new Error("the error that ended the work"));
      expect(w.calls.at(-1)?.[0]).toBe("drop_all");
      expect(() => key.publicKey()).toThrow(SyloCryptoError);
      // What the instance gives out after dropAll is dropped as before: the call reaches the core, and the object refuses from then on.
      const later = crypto.importServiceKey(new Uint8Array(32).fill(8));
      later.drop();
      expect(w.calls.at(-1)?.[0]).toBe("drop");
      expect(() => later.publicKey()).toThrow(new SyloCryptoError("this handle was dropped"));
      later.drop();
      // Another instance's dropAll drops nothing of this one's.
      const other = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const kept = crypto.importServiceKey(new Uint8Array(32).fill(9));
      other.dropAll();
      kept.drop();
      expect(w.calls.at(-1)?.[0]).toBe("drop");
      // The core drops only the kind named, and only an object it holds.
      const { chain: held } = account(crypto);
      held.last();
      const handle = w.calls.at(-1)?.[1].chain ?? null;
      expect(rawCall(w, "drop", { handle, kind: "service_key" })).toEqual({ status: 2, value: "not a service key" });
      expect(rawCall(w, "drop", { handle: SMUGGLED.handle, kind: "chain" })).toEqual({ status: 2, value: "no such handle; dropped, or another instance's" });
      expect(held.last().seq).toBe(0);
      expect(() => Reflect.apply(BundleChain.prototype.drop, {}, [])).toThrow(new SyloCryptoError("not an object an instance gave out"));
      // An instance that ended refuses a drop as it refuses every call.
      const renewed = crypto.renew();
      expect(() => held.drop()).toThrow(SyloCryptoError);
      expect(renewed.environment).toBe("staging");
    });

    test("the module has no call of a platform's background key alone: those are a native instance's (crypto objects rule 297)", async () => {
      const w = watched(await fixtures.release(), { environment: "staging" });
      for (const operation of ["background.prepare", "background.finish"]) {
        expect(rawCall(w, operation, { pk: new Uint8Array(65), type: "home-ticket" })).toEqual({ status: 2, value: `no operation \`${operation}\`` });
      }
    });

    test("the module has none of the native-only calls for a line, a card or a rotation (crypto objects rule 357)", async () => {
      // `device.prepare` and `device.finish` stay in the module, and take the type `peer-line` for a `biometric` key: what is absent is
      // the first statement's members, the statements the words or the identity key sign, a head held for its statement, and a card.
      const w = watched(await fixtures.release(), { environment: "staging" });
      const { device } = account(w.crypto);
      device.deviceEntry();
      const handle = w.calls.at(-1)?.[1].handle ?? null;
      expect(handle).not.toBeNull();
      for (const operation of [
        "line.first_members",
        "line.sign",
        "line.act_finish",
        "line.act_words",
        "device.sign_head_on_line",
        "device.sign_change_head_on_line",
        "device.peer_card",
        "dev.peer_card",
        "device.rotate_begin",
        "device.rotate_finish",
        "device.rotate_handoff",
      ]) {
        expect(rawCall(w, operation, { handle }), operation).toEqual({ status: 2, value: `no operation \`${operation}\`` });
      }
    });

    test("the module checks an account's own talk card and has no call that makes or opens a full device's talk keys (crypto objects rules 373 to 391)", async () => {
      const w = watched(await fixtures.release(), { environment: "staging" });
      const { device, chain } = account(w.crypto);
      expect(chain.verifyOwnTalkCard(new Uint8Array(1))).toEqual({ ok: false, code: "malformed" });
      device.deviceEntry();
      const handle = w.calls.at(-1)?.[1].handle ?? null;
      expect(handle).not.toBeNull();
      for (const operation of [
        "dev.make_talk",
        "device.make_talk",
        "dev.open_talk",
        "device.open_talk",
        "device.rotated_talk",
        "device.talk_stored",
        "talk_card.verify",
        "talk_card.turn_owed",
        "talk.seal_wrap",
        "talk.seal_alert_keys",
        "talk.make_group",
        "talk.make_member_entry",
        "alert.request",
        "alert.open",
        "chat.card_good",
      ]) {
        expect(rawCall(w, operation, { handle }), operation).toEqual({ status: 2, value: `no operation \`${operation}\`` });
      }
    });

    test("the key page's module has the calls a key page makes with a web device's talk handle and its store of chats, and the Workers' module none of them (crypto objects rules 199 and 390, client protocol rule 1176)", async () => {
      // A web device's handle comes only from a talk wrap or the key page's own storage: no handle of another kind is taken for it.
      const keyPage = watched(await fixtures.keyPage(), { environment: "staging" });
      const workers = watched(await fixtures.release(), { environment: "staging" });
      const handleIn = (w: Watched): TapeValue => {
        account(w.crypto).device.deviceEntry();
        return w.calls.at(-1)?.[1].handle ?? null;
      };
      const [keyPageHandle, workersHandle] = [handleIn(keyPage), handleIn(workers)];
      for (const operation of WEB_TALK) {
        expect(rawCall(keyPage, operation, { handle: keyPageHandle }), operation).toEqual({ status: 2, value: "not talk keys" });
        expect(rawCall(workers, operation, { handle: workersHandle }), operation).toEqual({ status: 2, value: `no operation \`${operation}\`` });
      }
      for (const operation of WEB_CHATS) {
        expect(rawCall(keyPage, operation, { handle: keyPageHandle }), operation).toEqual({ status: 2, value: "not a web device" });
        expect(rawCall(workers, operation, { handle: workersHandle }), operation).toEqual({ status: 2, value: `no operation \`${operation}\`` });
      }
      // A talk wrap opened, and the talk secret behind a web device's handle sealed and opened again, stay in both.
      for (const operation of ["web_device.open_talk_wrap", "web_device.seal_talk_rest", "web_device.open_talk_rest"]) {
        expect(rawCall(keyPage, operation, { handle: keyPageHandle }), operation).toEqual({ status: 2, value: "not a web device" });
        expect(rawCall(workers, operation, { handle: workersHandle }), operation).toEqual({ status: 2, value: "not a web device" });
      }
    });

    test("the test build signs a dev account's first line statement with its identity key", async () => {
      // A dev chain has no trusted signer, so its first statement is the identity key's (crypto objects rule 357): the test build makes it
      // for the tools that stand in for a phone, as a native instance does.
      const w = watched(await fixtures.vectors(), { environment: "staging", allowTestInputs: true });
      const { device, chain, id } = account(w.crypto);
      const { members } = ok(w.crypto.firstLineMembers({ chain, at: T0 + 1 }));
      expect(members).toMatchObject({ account: id, n: 0, step: "first" });
      const { statement } = ok(w.crypto.signLineStatement({ members, identity: device }));
      expect(ok(chain.verifyOwnLine({ held: [], statements: [statement], now: T0 + 2 }))).toMatchObject({ n: 0, replaced: false });
      // Words and an identity both, or neither, are a misuse, as on a native instance.
      expect(() => w.crypto.signLineStatement({ members })).toThrow(SyloCryptoError);
    });

    test("what only a full device does is in the test build, for the app's own tests of a phone's part, and in neither release module", async () => {
      for (const operation of [
        "background.prepare",
        "contact_card.seal",
        "contact_photo.clean",
        "line.act_finish",
        "line.act_words",
        "device.sign_head_on_line",
        "device.sign_change_head_on_line",
        "device.peer_card",
        "dev.peer_card",
        "device.rotate_begin",
        "device.rotate_finish",
        "device.rotate_handoff",
        "device.rotated_talk",
        "device.talk_stored",
        "device.make_talk",
        "device.open_talk",
        "talk_card.verify",
        "talk_card.turn_owed",
        "talk.seal_wrap",
        "talk.seal_alert_keys",
        "talk.make_group",
        "talk.make_member_entry",
        "alert.request",
        "alert.open",
        "chat.card_good",
      ]) {
        const missing = { status: 2, value: `no operation \`${operation}\`` };
        const phone = watched(await fixtures.vectors(), { environment: "staging", allowTestInputs: true });
        expect(rawCall(phone, operation, {}), operation).not.toEqual(missing);
        expect(rawCall(watched(await fixtures.release(), { environment: "staging" }), operation, {}), operation).toEqual(missing);
        expect(rawCall(watched(await fixtures.keyPage(), { environment: "staging" }), operation, {}), operation).toEqual(missing);
      }
    });

    test("the core refuses a request carrying both its body and the body's SHA-256, or neither, whatever the package lets through", async () => {
      const w = watched(await fixtures.release(), { environment: "staging" });
      const key = w.crypto.importServiceKey(new Uint8Array(32).fill(3));
      key.publicKey();
      const handle = w.calls.at(-1)?.[1].handle ?? null;
      const b = new Uint8Array(32).fill(1);
      const fields = { key: "edge", method: "GET", target: "/", account: "AAAA", time: "1", nonce: "AAAA" };
      const received = { keys: {}, now: T0, method: "GET", target: "/", headers: {}, seen: [] };
      const refused = { status: 2, value: "a request carries its body or the body's SHA-256, exactly one" };
      for (const body of [{ body: b, bodyDigest: b }, {}]) {
        expect(rawCall(w, "service.verify", { ...received, ...body })).toEqual(refused);
        expect(rawCall(w, "service_key.sign", { ...fields, handle, ...body })).toEqual(refused);
        expect(rawCall(w, "request.digest", { method: "GET", target: "/", ...body })).toEqual(refused);
      }
      expect(rawCall(w, "request.digest", { method: "GET", target: "/", bodyDigest: b }).status).toBe(0);
    });

    test("the core requires the cancel records, the nonces seen and since, whatever the package lets through: left out is misuse, not none", async () => {
      const w = watched(await fixtures.release(), { environment: "staging" });
      const { chain } = account(w.crypto);
      const worker = w.crypto.importKeyRelease(new Uint8Array(32).fill(7));
      const b = new Uint8Array(32).fill(1);
      const redemption = { chain, intent: b, now: T0, deposit: b, cancelled: [] };
      const calls: [string, () => unknown][] = [
        ["seen", () => w.crypto.verifyRequest({ keys: {}, now: T0, method: "GET", target: "/", headers: {}, body: b, seen: [] })],
        ["cancelled", () => chain.verifyIntent({ intent: b, now: T0, as: "reader", cancelled: [] })],
        ["since", () => chain.verifyApproval({ approval: b, action: b, kind: "k", connection: "c", run: "r", now: T0, used: 0, since: null })],
        ["cancelled", () => worker.openDeposit(redemption)],
        ["cancelled", () => worker.redeem(redemption)],
        ["cancelled", () => worker.release({ ...redemption, activationKey: b, seq: 1, scopes: [{ scope: "core", epoch: 1 }], due: T0 })],
      ];
      for (const [member, call] of calls) {
        call();
        const [operation, args] = w.calls.at(-1) ?? ["", {}];
        expect(rawCall(w, operation, args).value, operation).not.toBe(`argument \`${member}\` is missing`);
        const { [member]: _, ...without } = args;
        expect(rawCall(w, operation, without), operation).toEqual({ status: 2, value: `argument \`${member}\` is missing` });
      }
    });
  });

  describe(`what a caller's object says, and what it can't, in ${runtime}`, () => {
    test("a request's body or its SHA-256, exactly one, each the caller's own: a spread carrying both throws, and so does a prototype's", async () => {
      const w = watched(await fixtures.release(), { environment: "staging" });
      const { crypto } = w;
      const key = crypto.importServiceKey(new Uint8Array(32).fill(9));
      const signedBody = encoder.encode('{"op":"delete-nothing"}');
      const otherBody = encoder.encode('{"op":"delete-everything"}');
      const signedDigest = await sha256(signedBody);
      const request = {
        key: "edge-1",
        method: "POST",
        target: "/v1/changesets",
        account: encodeBase64url(new Uint8Array(32).fill(1)),
        time: "1790000000000",
        nonce: encodeBase64url(new Uint8Array(16).fill(5)),
      };
      const signature = key.sign({ ...request, body: signedBody });
      const headers = {
        "sylo-key": [request.key],
        "sylo-account": [request.account],
        "sylo-time": [request.time],
        "sylo-nonce": [request.nonce],
        "sylo-signature": [encodeBase64url(signature)],
      };
      const base = { keys: { "edge-1": key.publicKey() }, now: 1_790_000_000_500, method: "POST", target: request.target, headers, seen: [] };
      expect(crypto.verifyRequest({ ...base, body: signedBody })).toMatchObject({ ok: true });
      expect(crypto.verifyRequest({ ...base, body: otherBody })).toEqual({ ok: false, code: "bad_signature" });

      // A spread of a parsed object carrying the signed body's SHA-256, over the body the backend holds: refused, not checked by the digest.
      const digested = { method: "POST", target: request.target };
      expect(() => crypto.verifyRequest({ ...base, bodyDigest: signedDigest, body: otherBody })).toThrow(new SyloCryptoError(EXACTLY_ONE));
      expect(() => key.sign({ ...request, bodyDigest: signedDigest, body: otherBody })).toThrow(new SyloCryptoError(EXACTLY_ONE));
      expect(() => crypto.requestDigest({ ...digested, bodyDigest: signedDigest, body: otherBody })).toThrow(new SyloCryptoError(EXACTLY_ONE));
      expect(() => crypto.verifyRequest(base as unknown as ReceivedServiceRequest)).toThrow(new SyloCryptoError(EXACTLY_ONE));
      expect(() => key.sign(request as unknown as ServiceRequest)).toThrow(new SyloCryptoError(EXACTLY_ONE));
      expect(() => crypto.requestDigest(digested as unknown as DigestedRequest)).toThrow(new SyloCryptoError(EXACTLY_ONE));

      // The same through Object.prototype: what only a prototype holds is no member of the caller's, and the call throws before the instance.
      const calls = w.calls.length;
      const polluted = withPrototype({ bodyDigest: signedDigest }, () => [
        attempted(() => crypto.verifyRequest({ ...base, body: otherBody })),
        attempted(() => key.sign({ ...request, body: otherBody })),
        attempted(() => crypto.requestDigest({ ...digested, body: otherBody })),
      ]);
      expect(polluted).toEqual([inherited("bodyDigest"), inherited("bodyDigest"), inherited("bodyDigest")]);
      expect(w.calls.length).toBe(calls);
    });

    test("a log item names a record version or a blob by its own members: a prototype's blob throws, never turning a record into a blob", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const { device, chain, id } = account(crypto);
      const read = { event: "read" as const, intent: new Uint8Array(32).fill(4), items: [{ scope: "core", kind: "memory", id: "m1", version: 3 }] };
      expect(withPrototype({ blob: "b1" }, () => attempted(() => chain.sealLogEntry({ entry: read, at: T0, now: T0 + 1 })))).toEqual(inherited("blob"));
      const sealed = chain.sealLogEntry({ entry: read, at: T0, now: T0 + 1 });
      const log = { chain, scope: "core", ctx: { use: "unlock-log", account: id }, envelope: ok(sealed).envelope, authenticated: false };
      const body = crypto.decodeObject("unlock-log-entry", ok(device.open(log)).plaintext);
      expect(body).toMatchObject({ ok: true, object: { event: "read", items: [{ scope: "core", kind: "memory", id: "m1", version: 3 }] } });
      const both = { ...read, items: [{ scope: "core", blob: "b1", kind: "memory" }] } as unknown as typeof read;
      expect(() => chain.sealLogEntry({ entry: both, at: T0, now: T0 + 1 })).toThrow(
        new SyloCryptoError("a log item names a blob or a record version, not both"),
      );
    });

    test("instantiate reads its options as the caller's own: a prototype's test build, environment or cap throws", async () => {
      const [release, vectors] = [await fixtures.release(), await fixtures.vectors()];
      const outcomes = withPrototype({ allowTestInputs: true, environment: "staging", maxCallBytes: 64 }, () => [
        attempted(() => SyloCrypto.instantiate(vectors, { environment: "local", maxCallBytes: 65_536 })),
        attempted(() => SyloCrypto.instantiate(release, {} as InstanceOptions)),
        attempted(() => SyloCrypto.instantiate(release, { environment: "staging" })),
      ]);
      expect(outcomes).toEqual([inherited("allowTestInputs"), inherited("environment"), inherited("maxCallBytes")]);
      const capped = SyloCrypto.instantiate(release, { environment: "staging" });
      expect(capped.requestDigest({ method: "POST", target: "/", body: new Uint8Array(1024) })).toHaveLength(32);
    });

    test("a member only Object.prototype holds throws, naming it, and none of the call reaches the instance", async () => {
      const w = watched(await fixtures.release(), { environment: "staging" });
      const { crypto } = w;
      const { device, chain, id, head } = account(crypto);
      const key = crypto.importServiceKey(new Uint8Array(32).fill(3));
      const worker = crypto.importKeyRelease(new Uint8Array(32).fill(7));
      const b = new Uint8Array(32).fill(1);
      const marker = new Uint8Array(32).fill(0xee);
      const pollution = {
        seen: [marker.subarray(0, 16)],
        intent: "polluted",
        parent: marker,
        cancelled: [{ routine: "polluted" }],
        routine: "polluted",
        task: "polluted",
        receipt: { receipt: marker, keyreleasePk: marker },
        since: 7,
        previous: { id: marker, seq: 7 },
        pin: { seq: 7, hash: marker },
        head: { seq: 7, hash: marker },
        dismissed: [marker],
        pinSigned: true,
        pinSigner: { by: marker, current: true },
        seq: 7,
        prev: marker,
        pinned: { account: marker },
      };
      const entry = { seq: 1, at: T0, writer: "edge", prev: null, envelope: b };
      const calls: [string, () => unknown][] = [
        [
          "service.verify",
          () => crypto.verifyRequest({ keys: {}, now: T0, method: "GET", target: "/", headers: {}, body: b } as unknown as ReceivedServiceRequest),
        ],
        ["service_key.sign", () => key.sign({ key: "edge", method: "GET", target: "/", account: "AAAA", time: "1", nonce: "AAAA", body: b })],
        ["intent.verify", () => chain.verifyIntent({ intent: b, now: T0, as: "reader", cancelled: [] })],
        ["intent.verify", () => chain.verifyIntent({ intent: b, now: T0, as: "reader", cancelled: [{ intent: b }] })],
        ["activation_request.verify", () => chain.verifyActivationRequest({ intent: b, activation: b, proof: b, request: b })],
        [
          "approval.verify",
          () => chain.verifyApproval({ approval: b, action: b, kind: "k", connection: "c", run: "r", now: T0, used: 0 } as unknown as Approval),
        ],
        ["receipt.verify", () => chain.verifyReceipt({ keyreleasePk: b, receipt: b })],
        ["log.verify", () => crypto.verifyLog({ account: id, kept: [], entries: [entry] })],
        ["dev.log_entry", () => device.logEntry({ chain, intent: b, at: T0, now: T0 + 1 })],
        ["chain.check_pin", () => chain.checkPin({ account: id })],
        ["bundle.verify", () => crypto.verifyBundle({ heads: [head], pinned: { account: id } })],
        ["chain.open", () => crypto.openChain({ heads: [head] } as unknown as ChainInput)],
        ["keyrelease.open_deposit", () => worker.openDeposit({ chain, intent: b, now: T0, deposit: b, cancelled: [] })],
        ["keyrelease.release", () => worker.release({ chain, intent: b, now: T0, deposit: b, cancelled: [], activationKey: b, seq: 1, scopes: [], due: T0 })],
      ];
      // Own members still count while the prototype holds the same names: the caller's pin is read, and the call goes ahead.
      const control = () => crypto.verifyBundle({ heads: [head], pinned: { account: id, seq: 0, head: chain.last().head } });
      const before = w.calls.length;
      const outcomes = withPrototype(pollution, () => [...calls.map(([, run]) => attempted(run)), control()]);
      for (const [index, [operation]] of calls.entries()) {
        expect(outcomes[index], operation).toBeInstanceOf(SyloCryptoError);
        expect((outcomes[index] as Error).message, operation).toMatch(INHERITED);
      }
      expect(outcomes.at(-1)).toMatchObject({ ok: true, seq: 0 });
      // chain.last() and the control are the only calls that reached the instance.
      expect(w.calls.slice(before).map(([operation]) => operation)).toEqual(["chain.last", "bundle.verify"]);
    });

    test("the members that narrow a check are given by every caller: cancel records, seen nonces and the storage's start, or it throws", async () => {
      const w = watched(await fixtures.release(), { environment: "staging" });
      const { crypto } = w;
      const { chain } = account(crypto);
      const worker = crypto.importKeyRelease(new Uint8Array(32).fill(7));
      const b = new Uint8Array(32).fill(1);
      const deposit = { chain, intent: b, now: T0, deposit: b } as unknown as DepositInput;
      const release = { ...deposit, activationKey: b, seq: 1, scopes: [], due: T0 } as Parameters<KeyRelease["release"]>[0];
      const cancelled = new SyloCryptoError("cancelled is the verifier's cancel records, or an empty list when it holds none: every caller gives them");
      const seen = new SyloCryptoError("seen is the nonces already accepted, or an empty list for a caller whose own store checks them");
      const since = new SyloCryptoError("since is when the handler's storage began, or null for a handler that keeps none: every caller says which");
      const omitted: [SyloCryptoError, () => unknown][] = [
        [cancelled, () => worker.openDeposit(deposit)],
        [cancelled, () => worker.redeem(deposit)],
        [cancelled, () => worker.release(release)],
        [cancelled, () => chain.verifyIntent({ intent: b, now: T0, as: "reader" } as Parameters<BundleChain["verifyIntent"]>[0])],
        [
          cancelled,
          () => chain.verifyIntent({ intent: b, now: T0, as: "reader", cancelled: undefined } as unknown as Parameters<BundleChain["verifyIntent"]>[0]),
        ],
        [seen, () => crypto.verifyRequest({ keys: {}, now: T0, method: "GET", target: "/", headers: {}, body: b } as unknown as ReceivedServiceRequest)],
        [since, () => chain.verifyApproval({ approval: b, action: b, kind: "k", connection: "c", run: "r", now: T0, used: 0 } as unknown as Approval)],
      ];
      const before = w.calls.length;
      for (const [error, run] of omitted) {
        expect(thrown(run)).toEqual(error);
      }
      expect(w.calls.length).toBe(before);
      // Given, even empty or null, each goes ahead to the core.
      expect(worker.openDeposit({ ...deposit, cancelled: [] }).ok).toBe(false);
      expect(chain.verifyApproval({ approval: b, action: b, kind: "k", connection: "c", run: "r", now: T0, used: 0, since: null }).ok).toBe(false);
      expect(w.calls.slice(before).map(([operation]) => operation)).toEqual(["keyrelease.open_deposit", "approval.verify"]);
    });

    test("a member a class's getter gives throws, naming it, for every member a call reads only as the caller's own", async () => {
      const module = await fixtures.release();
      const w = watched(module, { environment: "staging" });
      const { crypto } = w;
      const { device, chain, id, head } = account(crypto);
      const key = crypto.importServiceKey(new Uint8Array(32).fill(3));
      const worker = crypto.importKeyRelease(new Uint8Array(32).fill(7));
      const activation = crypto.createActivation();
      const b = new Uint8Array(32).fill(1);
      const signed = { key: "edge", method: "GET", target: "/", account: "AAAA", time: "1", nonce: "AAAA", body: b };
      const received = { keys: {}, now: T0, method: "GET", target: "/", headers: {}, body: b, seen: [b.subarray(0, 16)] };
      const deposit = { chain, intent: b, parent: b, now: T0, deposit: b, cancelled: [{ routine: "r" }] };
      const release = { ...deposit, activationKey: b, seq: 2, prev: b, scopes: [], due: T0 };
      const intent = { intent: b, now: T0, as: "reader" as const, parent: b, cancelled: [] };
      const approval = { approval: b, action: b, kind: "k", connection: "c", run: "r", now: T0, used: 0, since: T0 };
      const log = { head: { seq: 1, hash: b }, pin: { seq: 1, hash: b }, dismissed: [b] };
      const served = {
        seq: 1,
        at: T0,
        writer: "edge",
        prev: null,
        envelope: b,
        pin: { seq: 1, hash: b },
        pinSigned: true,
        pinSigner: { by: b, current: true },
      };
      const pin = { account: id, seq: 0, head: chain.last().head };
      const opening = { chain, keyreleasePk: b, receipt: b, intent: b, parent: b, release: b };
      const read = (item: LogItem) => ({ entry: { event: "read" as const, intent: b, items: [item] }, at: T0, now: T0 + 1 });
      const getters: [string, () => unknown][] = [
        ["seen", () => crypto.verifyRequest(fromGetter(received, "seen"))],
        ["bodyDigest", () => crypto.verifyRequest(fromGetter({ ...received, bodyDigest: b }, "bodyDigest"))],
        ["body", () => crypto.requestDigest(fromGetter({ method: "GET", target: "/", body: b }, "body"))],
        ["env", () => crypto.verifyRequest(fromGetter({ ...received, env: "staging" }, "env"))],
        ["environment", () => crypto.requestDigest(fromGetter({ method: "GET", target: "/", body: b, environment: "staging" }, "environment"))],
        ["intent", () => key.sign(fromGetter({ ...signed, intent: "AAAA" }, "intent"))],
        ["pinned", () => crypto.openChain(fromGetter({ heads: [head], pinned: null }, "pinned"))],
        ["seq", () => crypto.verifyBundle({ heads: [head], pinned: fromGetter(pin, "seq") })],
        ["head", () => chain.checkPin(fromGetter(pin, "head"))],
        ["cancelled", () => chain.verifyIntent(fromGetter(intent, "cancelled"))],
        ["parent", () => chain.verifyIntent(fromGetter(intent, "parent"))],
        ["routine", () => chain.verifyIntent({ ...intent, cancelled: [fromGetter({ routine: "r" }, "routine")] })],
        [
          "receipt",
          () =>
            chain.verifyActivationRequest(fromGetter({ intent: b, activation: b, proof: b, request: b, receipt: { receipt: b, keyreleasePk: b } }, "receipt")),
        ],
        ["since", () => chain.verifyApproval(fromGetter(approval, "since"))],
        ["previous", () => chain.verifyReceipt(fromGetter({ keyreleasePk: b, receipt: b, previous: { id: b, seq: 1 } }, "previous"))],
        ["head", () => crypto.verifyLog(fromGetter({ account: id, kept: [], entries: [], ...log }, "head"))],
        ["pin", () => crypto.verifyLog(fromGetter({ account: id, kept: [], entries: [], ...log }, "pin"))],
        ["dismissed", () => crypto.verifyLog(fromGetter({ account: id, kept: [], entries: [], ...log }, "dismissed"))],
        ["pinSigner", () => crypto.verifyLog({ account: id, kept: [], entries: [fromGetter(served, "pinSigner")] })],
        ["pinSigned", () => crypto.verifyLog({ account: id, kept: [], entries: [fromGetter(served, "pinSigned")] })],
        ["blob", () => chain.sealLogEntry(read(fromGetter({ scope: "core", blob: "b1" }, "blob")))],
        ["pin", () => device.logEntry(fromGetter({ chain, intent: b, at: T0, now: T0 + 1, pin: { seq: 1, hash: b } }, "pin"))],
        ["cancelled", () => worker.openDeposit(fromGetter(deposit, "cancelled"))],
        ["cancelled", () => worker.redeem(fromGetter(deposit, "cancelled"))],
        ["cancelled", () => worker.release(fromGetter(release, "cancelled"))],
        ["parent", () => worker.redeem(fromGetter(deposit, "parent"))],
        ["prev", () => worker.release(fromGetter(release, "prev"))],
        ["parent", () => activation.openRelease(fromGetter(opening, "parent"))],
      ];
      const before = w.calls.length;
      for (const [name, run] of getters) {
        expect(thrown(run), name).toEqual(inherited(name));
      }
      expect(w.calls.length).toBe(before);
      for (const name of ["environment", "maxCallBytes", "allowTestInputs"] as const) {
        const options = { environment: "local" as const, maxCallBytes: 65_536, allowTestInputs: false };
        expect(
          thrown(() => SyloCrypto.instantiate(module, fromGetter(options, name))),
          name,
        ).toEqual(inherited(name));
      }
    });

    test("a log entry's event and an intent's role are read once: a getter answering differently each time can't send one and build by another", async () => {
      const w = watched(await fixtures.release(), { environment: "staging" });
      const { chain } = account(w.crypto);
      const b = new Uint8Array(32).fill(1);
      let reads = 0;
      const entry = {
        get event(): string {
          reads += 1;
          return reads === 1 ? "release" : "read";
        },
        receipt: b,
        intent: b,
        items: [],
      };
      w.calls.length = 0;
      attempt(() => chain.sealLogEntry({ entry: entry as unknown as LogEvent, at: T0, now: T0 + 1 }));
      expect(reads).toBe(1);
      expect(w.calls.at(-1)?.[1]).toMatchObject({ event: "release", receipt: b });
      expect(w.calls.at(-1)?.[1]).not.toHaveProperty("items");

      let roles = 0;
      const intent = {
        intent: b,
        now: T0,
        cancelled: [],
        activation: b,
        get as(): string {
          roles += 1;
          return roles === 1 ? "activation" : "reader";
        },
      };
      w.calls.length = 0;
      attempt(() => chain.verifyIntent(intent as unknown as Parameters<BundleChain["verifyIntent"]>[0]));
      expect(roles).toBe(1);
      expect(w.calls.at(-1)?.[1]).toMatchObject({ as: "activation", activation: b });
    });

    test("an instance signs and checks only as its own environment: a call that names another throws, and the instance's is used", async () => {
      const module = await fixtures.release();
      const staging = SyloCrypto.instantiate(module, { environment: "staging" });
      const production = SyloCrypto.instantiate(module, { environment: "production" });
      const { id } = account(staging);
      const key = staging.importServiceKey(new Uint8Array(32).fill(3));
      const b = new Uint8Array(32).fill(1);
      const fields = { key: "edge", method: "GET", target: "/v1/bundle", account: "AAAA", time: "1", nonce: "AAAA", body: b };
      const received = { keys: {}, now: T0, method: "GET", target: "/", headers: {}, body: b, seen: [] };
      const digested = { method: "GET", target: "/", body: b };
      const handoff = { keys: [], account: id, pending: null, handoff: { request: b, records: [], blobs: [], sig: b }, now: T0 };
      const signature = key.sign(fields);
      expect(key.sign({ ...fields, env: "staging" } as ServiceRequest)).toEqual(signature);
      expect(staging.requestDigest({ ...digested, environment: "staging" } as DigestedRequest)).toEqual(staging.requestDigest(digested));
      const another = new SyloCryptoError("this instance serves staging and signs and checks only as it: the call names another environment");
      for (const named of [{ env: "production" }, { environment: "production" }, { env: "prod" }]) {
        expect(() => key.sign({ ...fields, ...named } as ServiceRequest)).toThrow(another);
        expect(() => staging.verifyRequest({ ...received, ...named } as ReceivedServiceRequest)).toThrow(another);
        expect(() => staging.requestDigest({ ...digested, ...named } as DigestedRequest)).toThrow(another);
        expect(() => staging.verifyHandoff({ ...handoff, ...named })).toThrow(another);
      }
      // Each instance signs and digests as its own environment: one key, two environments, two signatures; two digests.
      expect(production.importServiceKey(new Uint8Array(32).fill(3)).sign(fields)).not.toEqual(signature);
      expect(production.requestDigest(digested)).not.toEqual(staging.requestDigest(digested));
    });

    test("a chain opens or verifies only when its caller says whether it holds a pin: a pin, or null for none", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const { head, id } = account(crypto);
      const unsaid = { heads: [head] } as unknown as { heads: Uint8Array[]; pinned: null };
      expect(() => crypto.openChain(unsaid)).toThrow(new SyloCryptoError(PINNED));
      expect(() => crypto.verifyBundle(unsaid)).toThrow(new SyloCryptoError(PINNED));
      expect(() => crypto.verifyBundle({ heads: [head], pinned: undefined } as unknown as typeof unsaid)).toThrow(new SyloCryptoError(PINNED));
      expect(crypto.verifyBundle({ heads: [head], pinned: null })).toMatchObject({ ok: true, seq: 0 });
      expect(crypto.verifyBundle({ heads: [head], pinned: { account: id } })).toMatchObject({ ok: true, seq: 0 });
      expect(crypto.openChain({ heads: [head], pinned: { account: new Uint8Array(32) } })).toEqual({ ok: false, code: "wrong_account" });
    });

    test("a pin holds its head's seq and id, both or neither: half of one throws, never pinning the account alone and opening a stale chain", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const { device, chain, head: genesis, id } = account(crypto);
      const newest = ok(crypto.openChain({ heads: [genesis, laterHead(device, chain)], pinned: null }));
      const pin = { account: id, seq: newest.seq, head: newest.head };
      expect(crypto.openChain({ heads: [genesis], pinned: pin })).toEqual({ ok: false, code: "stale_bundle" });
      expect(crypto.verifyBundle({ heads: [genesis], pinned: pin })).toEqual({ ok: false, code: "stale_bundle" });
      expect(newest.chain.checkPin(pin)).toEqual({ ok: true });
      // @ts-expect-error: a pin's head without its seq is no Pin.
      const headOnly: Pin = { account: id, head: newest.head };
      // @ts-expect-error: a pin's seq without its head is no Pin.
      const seqOnly: Pin = { account: id, seq: newest.seq };
      for (const half of [headOnly, seqOnly, { account: id, head: new Uint8Array(32) } as unknown as Pin]) {
        expect(() => crypto.openChain({ heads: [genesis], pinned: half })).toThrow(new SyloCryptoError(HALF_PIN));
        expect(() => crypto.verifyBundle({ heads: [genesis], pinned: half })).toThrow(new SyloCryptoError(HALF_PIN));
        expect(() => newest.chain.checkPin(half)).toThrow(new SyloCryptoError(HALF_PIN));
      }
      // A pin a class keeps, its head's seq and id from getters: the call throws, as a stale chain behind it would otherwise open.
      class StoredPin {
        readonly account: Uint8Array;
        readonly #seq: number;
        readonly #head: Uint8Array;
        constructor(owner: Uint8Array, seq: number, head: Uint8Array) {
          [this.account, this.#seq, this.#head] = [owner, seq, head];
        }
        get seq(): number {
          return this.#seq;
        }
        get head(): Uint8Array {
          return this.#head;
        }
      }
      const stored = new StoredPin(id, newest.seq, newest.head) as unknown as Pin;
      expect(() => crypto.openChain({ heads: [genesis], pinned: stored })).toThrow(inherited("seq"));
      expect(() => newest.chain.checkPin(stored)).toThrow(inherited("seq"));
    });

    test("a chain's input with the production member an older surface had throws: the instance's environment decides, and nothing else", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const { head } = account(crypto);
      for (const production of [true, false]) {
        const input = { heads: [head], pinned: null, production } as ChainInput;
        expect(() => crypto.verifyBundle(input)).toThrow(new SyloCryptoError(STALE_PRODUCTION));
        expect(() => crypto.openChain(input)).toThrow(new SyloCryptoError(STALE_PRODUCTION));
      }
      expect(crypto.verifyBundle({ heads: [head], pinned: null })).toMatchObject({ ok: true });
    });
  });

  describe(`what ends an instance, and what it leaves, in ${runtime}`, () => {
    test("an exception from the randomness import ends the instance: its whole memory zeroed, every later call refused", async () => {
      const { w, arm } = rigged(await fixtures.release(), () => {
        throw new TypeError("randomness unavailable");
      });
      const { seal } = holdSecrets(w);
      arm();
      const error = thrown(seal);
      expect(error).toBeInstanceOf(SyloCryptoError);
      expect((error as Error).cause).toBeInstanceOf(TypeError);
      expectEnded(w);
    });

    test("a trap inside a call ends the instance the same way", async () => {
      // The module's own export, called from inside a running call, finds its state borrowed and traps: a real trap, mid-call.
      const { w, arm } = rigged(await fixtures.release(), (made) => {
        made.raw.call();
      });
      const { seal } = holdSecrets(w);
      arm();
      const error = thrown(seal);
      expect(error).toBeInstanceOf(SyloCryptoError);
      expect((error as Error).cause).toBeInstanceOf(wasm.RuntimeError as unknown as new () => Error);
      expectEnded(w);
    });

    test("a call back into the instance while one runs never starts, and ends the instance once the running call returns", async () => {
      const module = await fixtures.release();
      let inner: unknown;
      const digest = (made: Watched) => made.crypto.requestDigest({ method: "GET", target: "/", body: new Uint8Array() });
      // The callback lets the refusal through: the running call fails with it.
      const through = rigged(module, (made) => {
        inner = thrown(() => digest(made));
        throw inner;
      });
      const first = holdSecrets(through.w);
      const before = through.w.inputs();
      through.arm();
      expect(thrown(first.seal)).toBeInstanceOf(SyloCryptoError);
      expect(inner).toBeInstanceOf(SyloCryptoError);
      // Only the running call reached the module: the one coming back in never touched it.
      expect(through.w.inputs()).toBe(before + 1);
      expectEnded(through.w);
      // The callback swallows the refusal: the running call completes inside the module, and the instance still ends.
      const swallowed = rigged(module, (made) => {
        inner = thrown(() => digest(made));
      });
      const second = holdSecrets(swallowed.w);
      const swallowedBefore = swallowed.w.inputs();
      swallowed.arm();
      inner = undefined;
      expect(thrown(second.seal)).toBeInstanceOf(SyloCryptoError);
      expect(inner).toBeInstanceOf(SyloCryptoError);
      expect(swallowed.w.inputs()).toBe(swallowedBefore + 1);
      expectEnded(swallowed.w);
    });

    test("renew, called back from inside a running call, renews nothing: it throws, and the instance ends once that call returns", async () => {
      let renewed: unknown;
      const { w, arm } = rigged(await fixtures.release(), (made) => {
        renewed = attempted(() => made.crypto.renew());
      });
      const { seal } = holdSecrets(w);
      arm();
      expect(thrown(seal)).toBeInstanceOf(SyloCryptoError);
      expect(renewed).toEqual(new SyloCryptoError("a call came in while another was running; the instance ends with that call"));
      expectEnded(w);
    });

    test("an instance keeps the randomness it was made with, whatever later replaces the global's", async () => {
      const crypto = SyloCrypto.instantiate(await fixtures.release(), { environment: "staging" });
      const device = withRandomness(
        () => {
          throw new TypeError("a replacement after the instance was made");
        },
        () => crypto.createDevDevice(),
      );
      expect(device.info().id).toHaveLength(16);
    });

    test("renew zeroes the whole memory and gives a new instance of the same module and environment, small again", async () => {
      const w = watched(await fixtures.release(), { environment: "staging" });
      const { device, chain } = account(w.crypto);
      ok(device.seal({ chain, scope: "core", ctx: CTX, plaintext: new Uint8Array(1_048_576), now: T0 + 1 }));
      expect(w.crypto.memoryBytes).toBeGreaterThan(4 * 1_048_576);
      w.crypto.dropAll();
      const renewed = w.crypto.renew();
      expectEnded(w);
      expect(renewed.memoryBytes).toBeLessThanOrEqual(448 * 1024);
      expect(renewed.environment).toBe("staging");
      expect(account(renewed).chain.last().seq).toBe(0);
      expect(() => device.info()).toThrow(SyloCryptoError);
    });

    test("a caller's getter that renews the instance while the call's arguments are written stops that call before the module runs it", async () => {
      const w = watched(await fixtures.release(), { environment: "staging" });
      const { device, id } = account(w.crypto);
      let renewed: SyloCrypto | undefined;
      const members = {
        kind: "session",
        get account(): Uint8Array {
          renewed = w.crypto.renew();
          return id;
        },
      };
      const before = w.inputs();
      const error = thrown(() => device.sign("intent", members as unknown as TapeMap, "background"));
      expect(error).toBeInstanceOf(SyloCryptoError);
      expect((error as Error).message).toBe("this instance can't be used any more: this instance was renewed");
      expect(w.inputs()).toBe(before);
      expectEnded(w);
      expect(renewed?.createDevDevice().info().id).toHaveLength(16);
    });
  });

  describe(`the size of a call, in ${runtime}`, () => {
    test("a call past the cap is refused before any of it reaches the instance, and the instance goes on", async () => {
      const w = watched(await fixtures.release(), { environment: "staging" });
      const { device, chain } = account(w.crypto);
      const before = w.memory().slice();
      const calls = w.calls.length;
      // A seal of 1,200 MB used to trap the instance and leave every key in its memory; whatever the size past the cap, it now stops here.
      const error = thrown(() => device.seal({ chain, scope: "core", ctx: CTX, plaintext: new Uint8Array(DEFAULT_MAX_CALL_BYTES), now: T0 + 1 }));
      expect(error).toBeInstanceOf(SyloCryptoError);
      expect(w.calls.length).toBe(calls);
      expect(w.memory()).toEqual(before);
      expect(ok(device.seal({ chain, scope: "core", ctx: CTX, plaintext: new Uint8Array(1_048_576), now: T0 + 1 })).envelope.length).toBeGreaterThan(0);
    });

    test("an instance may take a cap of its own", async () => {
      const module = await fixtures.release();
      const crypto = SyloCrypto.instantiate(module, { environment: "staging", maxCallBytes: 4096 });
      const { device, chain } = account(crypto);
      expect(() => device.seal({ chain, scope: "core", ctx: CTX, plaintext: new Uint8Array(4096), now: T0 + 1 })).toThrow(SyloCryptoError);
      expect(device.seal({ chain, scope: "core", ctx: CTX, plaintext: new Uint8Array(1024), now: T0 + 1 }).ok).toBe(true);
      for (const maxCallBytes of [0, -1, 1, 1.5, 2064, 4095, 2 ** 32]) {
        expect(() => SyloCrypto.instantiate(module, { environment: "staging", maxCallBytes })).toThrow(
          new SyloCryptoError("maxCallBytes is a whole number of bytes, from 4096 to 2^32 - 1"),
        );
      }
    });

    test("at the smallest cap a seal still has room of its own, and its refusal names it", async () => {
      const w = watched(await fixtures.release(), { environment: "staging", maxCallBytes: 4096 });
      const { device, chain } = account(w.crypto);
      const seal = (size: number) => device.seal({ chain, scope: "core", ctx: CTX, plaintext: new Uint8Array(size), now: T0 + 1 });
      const largest = largestTaken(seal, 4096);
      expect(largest).toBeGreaterThan(1024);
      expect(thrown(() => seal(largest + 1))).toEqual(
        new SyloCryptoError("a seal's arguments take more than 2032 bytes, which leaves room to open its envelope in a call of maxCallBytes, 4096"),
      );
      const { envelope } = ok(seal(largest));
      expect(ok(device.open({ chain, scope: "core", ctx: CTX, envelope, authenticated: true })).plaintext).toHaveLength(largest);
    });

    test("at the default cap a record's plaintext of 2,159,906 bytes seals and opens, and one byte more throws before the module", async () => {
      const w = watched(await fixtures.release(), { environment: "staging" });
      const { device, chain } = account(w.crypto);
      const seal = (size: number) => device.seal({ chain, scope: "core", ctx: CTX, plaintext: new Uint8Array(size).fill(0x5a), now: T0 + 1 });
      const [before, inputs] = [w.memory().slice(), w.inputs()];
      expect((thrown(() => seal(LARGEST_SEAL + 1)) as Error).message).toMatch(SEAL_TOO_LONG);
      expect(thrown(() => seal(LARGEST_SEAL + 1))).toBeInstanceOf(CallTooLong);
      expect(w.inputs()).toBe(inputs);
      expect(w.memory()).toEqual(before);
      const { envelope } = ok(seal(LARGEST_SEAL));
      expect(envelope).toHaveLength(LARGEST_SEAL_ENVELOPE);
      const { plaintext } = ok(device.open({ chain, scope: "core", ctx: CTX, envelope, authenticated: true }));
      expect(plaintext).toHaveLength(LARGEST_SEAL);
      expect(plaintext.every((byte) => byte === 0x5a)).toBe(true);
    });

    test("an instance opens whatever it seals: the largest seal's envelope opens at the default cap, and a byte more is refused before the call", async () => {
      const w = watched(await fixtures.release(), { environment: "staging" });
      const { device, chain } = account(w.crypto);
      for (const ctx of [CTX, WIDE_CTX]) {
        const seal = (size: number) => device.seal({ chain, scope: "core", ctx, plaintext: new Uint8Array(size), now: T0 + 1 });
        const largest = largestTaken(seal, DEFAULT_MAX_CALL_BYTES);
        // The room an open call needs is about 2.5 KiB of the cap, whatever the plaintext; the seal's own other arguments take the rest.
        expect(largest).toBeGreaterThan(DEFAULT_MAX_CALL_BYTES - 8192);
        const before = w.inputs();
        expect((thrown(() => seal(largest + 1)) as Error).message).toMatch(SEAL_TOO_LONG);
        expect(w.inputs()).toBe(before);
        const { envelope } = ok(seal(largest));
        expect(envelope.length).toBeGreaterThan(largest);
        expect(ok(device.open({ chain, scope: "core", ctx, envelope, authenticated: true })).plaintext).toHaveLength(largest);
      }
    });

    test("every seal leaves room to open its envelope: at a small cap, each one's largest opens, and a byte more is refused before the call", async () => {
      const cap = 12_288;
      const w = watched(await fixtures.release(), { environment: "staging", maxCallBytes: cap });
      const { device, chain, id } = account(w.crypto);
      const activation = w.crypto.createActivation();
      const scopes = [{ scope: "core", epoch: 1 }];
      const session = { kind: "session", account: id, bundle: chain.last().head, scopes, nbf: T0, exp: T0 + 3_600_000, reads: 10, aud: activation.id };
      const intent = ok(device.sign("intent", session, "background")).signed;
      const sealed = ok(device.sealIntentKeys({ activationKey: activation.keyObject, intent })).sealed;
      ok(activation.openIntentKeys({ chain, intent, now: T0 + 1, sealed }));
      const log = { use: "unlock-log", account: id };
      const opened = { ok: true };
      const record = (ctx: typeof CTX | typeof WIDE_CTX, size: number) => ({ chain, scope: "core", ctx, plaintext: new Uint8Array(size), now: T0 + 1 });
      const read = (size: number) => ({
        event: "read" as const,
        intent: new Uint8Array(32).fill(4),
        items: [{ scope: "core", kind: "k", id: "m".repeat(size), version: 1 }],
      });
      // No operation here opens an unauthenticated envelope but a log entry: one sealed to the current epoch is refused for that alone, once the
      // instance has its whole open call.
      const unauthenticated = { ok: false, code: "not_authenticated" };
      const seals: [string, (size: number) => Result<{ envelope: Uint8Array }>, (envelope: Uint8Array) => Result<{ plaintext: Uint8Array }>, object][] = [
        [
          "dev.seal",
          (size) => device.seal(record(CTX, size)),
          (envelope) => device.open({ chain, scope: "core", ctx: CTX, envelope, authenticated: true }),
          opened,
        ],
        [
          "dev.seal, the widest context",
          (size) => device.seal(record(WIDE_CTX, size)),
          (envelope) => device.open({ chain, scope: "core", ctx: WIDE_CTX, envelope, authenticated: true }),
          opened,
        ],
        [
          "activation.seal",
          (size) => activation.seal(record(CTX, size)),
          (envelope) => activation.open({ chain, scope: "core", ctx: CTX, envelope, now: T0 + 2 }),
          opened,
        ],
        [
          "envelope.seal_to_current",
          (size) => chain.sealToCurrent({ scope: "core", ctx: CTX, plaintext: new Uint8Array(size), now: T0 + 1 }),
          (envelope) => activation.open({ chain, scope: "core", ctx: CTX, envelope, now: T0 + 2 }),
          unauthenticated,
        ],
        [
          "log.seal_entry",
          (size) => chain.sealLogEntry({ entry: read(size), at: T0, now: T0 + 1 }),
          (envelope) => device.open({ chain, scope: "core", ctx: log, envelope, authenticated: false }),
          opened,
        ],
        [
          "dev.log_entry",
          (size) => device.logEntry({ chain, intent: new Uint8Array(size), at: T0, now: T0 + 1, pin: { seq: 1, hash: new Uint8Array(32) } }),
          (envelope) => device.open({ chain, scope: "core", ctx: log, envelope, authenticated: false }),
          opened,
        ],
      ];
      for (const [name, seal, open, expected] of seals) {
        const largest = largestTaken(seal, cap);
        expect(largest, name).toBeGreaterThan(0);
        const before = w.inputs();
        expect((thrown(() => seal(largest + 1)) as Error).message, name).toMatch(SEAL_TOO_LONG);
        expect(w.inputs(), name).toBe(before);
        const { envelope } = ok(seal(largest));
        expect(open(envelope), name).toMatchObject(expected);
      }
    });
  });

  describe(`the environment an instance serves, in ${runtime}`, () => {
    test("production refuses a dev device's chain however it reaches the instance: opened, verified or extended", async () => {
      const module = await fixtures.release();
      const production = SyloCrypto.instantiate(module, { environment: "production" });
      const staging = SyloCrypto.instantiate(module, { environment: "staging" });
      const genesis = heads(vector("chain-dev-production"));
      expect(production.openChain({ heads: genesis, pinned: null })).toEqual({ ok: false, code: "dev_device" });
      expect(production.verifyBundle({ heads: genesis, pinned: null })).toEqual({ ok: false, code: "dev_device" });
      expect(staging.openChain({ heads: genesis, pinned: null }).ok).toBe(true);
      const middle = heads(vector("chain-dev-middle-production"));
      expect(production.verifyBundle({ heads: middle, pinned: null })).toEqual({ ok: false, code: "dev_device" });
      expect(staging.verifyBundle({ heads: middle, pinned: null }).ok).toBe(true);
      const [first, later] = heads(vector("chain-dev-later-production"));
      if (first === undefined || later === undefined) {
        throw new Error("the case has two heads");
      }
      const opened = ok(production.openChain({ heads: [first], pinned: null }));
      expect(opened.chain.extend(later)).toEqual({ ok: false, code: "dev_device" });
      expect(opened.chain.last().seq).toBe(0);
      expect(ok(staging.openChain({ heads: [first], pinned: null })).chain.extend(later).ok).toBe(true);
      expect(production.environment).toBe("production");
    });

    test("an instance names one of the four environments", async () => {
      const module = await fixtures.release();
      for (const environment of ["local", "preview", "staging", "production"] as const) {
        expect(SyloCrypto.instantiate(module, { environment }).environment).toBe(environment);
      }
      expect(() => SyloCrypto.instantiate(module, { environment: "prod" as "production" })).toThrow(SyloCryptoError);
      expect(() => SyloCrypto.instantiate(module, {} as { environment: "local" })).toThrow(SyloCryptoError);
    });

    test("the test build is refused unless the caller takes it, and never for production", async () => {
      const module = await fixtures.vectors();
      expect(() => SyloCrypto.instantiate(module, { environment: "local" })).toThrow(SyloCryptoError);
      expect(() => SyloCrypto.instantiate(module, { environment: "production", allowTestInputs: true })).toThrow(SyloCryptoError);
      // Only true takes it: no other value a caller's settings hold, however truthy.
      for (const allowTestInputs of ["yes", "true", 1, {}, [true]]) {
        expect(() => SyloCrypto.instantiate(module, { environment: "local", allowTestInputs } as unknown as InstanceOptions)).toThrow(
          new SyloCryptoError(
            "this is the test build, with its test-only inputs; only tests and the tools that stand in for a phone take it, and never for production",
          ),
        );
      }
      expect(SyloCrypto.instantiate(module, { environment: "local", allowTestInputs: true }).testInputs).toBe(true);
      expect(SyloCrypto.instantiate(await fixtures.release(), { environment: "production", allowTestInputs: true }).testInputs).toBe(false);
    });
  });
}
