// The adapter over a stand-in for the generated class: the WebAssembly module, which takes the same calls as the native instance and
// answers with the same tapes. What the native side does with them runs in Rust's tests, natively and on phones.

import { readFile } from "node:fs/promises";
import { type CompiledModule, type Result, SyloCrypto, SyloCryptoError } from "@sylo/crypto";
import { describe, expect, test } from "vitest";
import { type GeneratedInstance, nativeInstance, overNative } from "./adapter.ts";

const T0 = 1_790_000_000_000;
const HOUR = 3_600_000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

interface WasmExports {
  readonly memory: { readonly buffer: ArrayBuffer };
  input(length: number): number;
  call(): number;
  output(): number;
  outputLength(): number;
  clear(): void;
  dropAll(): void;
}

interface WebAssemblyApi {
  compile(bytes: Uint8Array): Promise<CompiledModule>;
  // biome-ignore lint/style/useNamingConvention: the WebAssembly API's own name.
  readonly Instance: new (
    module: CompiledModule,
    imports: object,
  ) => { readonly exports: object };
}

// biome-ignore lint/style/useNamingConvention: the global's own name.
const api = (globalThis as unknown as { readonly WebAssembly: WebAssemblyApi }).WebAssembly;

const load = async (name: string): Promise<CompiledModule> => api.compile(await readFile(new URL(`../../wasm/dist/wasm/${name}`, import.meta.url)));

/** A stand-in for the generated class, counting what the adapter asks of it. */
interface StandIn extends GeneratedInstance {
  readonly asked: { calls: number; cardPays: number; ends: number; destroys: number };
}

type Ran = { readonly status: number; readonly output: Uint8Array };

/** A stand-in over a new WebAssembly instance of `module`; `through`, if given, answers each call in its place, with the real one to hand. */
function standIn(module: CompiledModule, through?: (request: Uint8Array, real: (request: Uint8Array) => Ran) => Ran): StandIn {
  let memory: WasmExports["memory"] | undefined;
  const random = (pointer: number, length: number): void => {
    for (let offset = 0; offset < length; offset += 65_536) {
      globalThis.crypto.getRandomValues(new Uint8Array(memory?.buffer ?? new ArrayBuffer(0), pointer + offset, Math.min(65_536, length - offset)));
    }
  };
  const exports = new api.Instance(module, { sylo: { random } }).exports as WasmExports;
  memory = exports.memory;
  const asked = { calls: 0, cardPays: 0, ends: 0, destroys: 0 };
  const real = (given: Uint8Array): Ran => {
    const pointer = exports.input(given.length);
    new Uint8Array(exports.memory.buffer, pointer, given.length).set(given);
    const status = exports.call();
    const output = new Uint8Array(exports.memory.buffer, exports.output(), exports.outputLength()).slice();
    exports.clear();
    return { status, output };
  };
  const answer = (request: Uint8Array): Ran => (through === undefined ? real(request) : through(request, real));
  return {
    asked,
    call(request) {
      asked.calls += 1;
      return answer(request);
    },
    cardPay(request) {
      asked.cardPays += 1;
      return Promise.resolve(answer(request));
    },
    importLogins(_path, request) {
      // The module reads no file: the stand-in runs the call as given, a real binding with the file it read in its place.
      asked.calls += 1;
      return answer(request);
    },
    end() {
      asked.ends += 1;
      exports.dropAll();
    },
    uniffiDestroy() {
      asked.destroys += 1;
    },
  };
}

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

describe("@sylo/crypto's surface over a native instance", () => {
  test("a phone makes an account and hands a session's keys to your Sylo, then reads what your Sylo sealed", async () => {
    const release = await load("sylo_crypto.wasm");
    const phone = overNative(() => standIn(release), { environment: "staging" });
    expect(phone.memoryBytes).toBe(0);
    const device = phone.createDevDevice();
    const epochs = ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: T0 }));
    const { head } = ok(device.genesis({ at: T0, epochs }));
    const { chain, account } = ok(phone.openChain({ heads: [head], pinned: null }));

    const sylo = SyloCrypto.instantiate(release, { environment: "staging" });
    const activation = sylo.createActivation();
    const syloChain = ok(sylo.openChain({ heads: [head], pinned: null })).chain;
    const scopes = [{ scope: "conversation", epoch: 1 }];
    const members = { kind: "session", account, bundle: chain.last().head, scopes, nbf: T0, exp: T0 + HOUR, reads: 10, aud: activation.id };
    const intent = ok(device.sign("intent", members, "background")).signed;
    const sealed = ok(device.sealIntentKeys({ activationKey: activation.keyObject, intent })).sealed;
    expect(ok(activation.openIntentKeys({ chain: syloChain, intent, now: T0 + 1, sealed })).released).toEqual(scopes);

    const ctx = { use: "record", scope: "conversation", kind: "message", id: "m1", version: 1 };
    const envelope = ok(activation.seal({ chain: syloChain, scope: "conversation", ctx, plaintext: encoder.encode("see you at 7"), now: T0 + 2 })).envelope;
    const opened = ok(device.open({ chain, scope: "conversation", ctx, envelope, authenticated: true }));
    expect(decoder.decode(opened.plaintext)).toBe("see you at 7");
  });

  test("a card's send goes through the generated class's own asynchronous call, never its synchronous one", async () => {
    const instance = standIn(await load("sylo_crypto.wasm"));
    const native = nativeInstance(instance);
    const ran = await native.cardPay?.(new Uint8Array([0]));
    expect(ran?.status).toBe(2);
    expect(instance.asked).toMatchObject({ calls: 0, cardPays: 1 });
  });

  test("the test build is refused unless the caller allows it, and never for production", async () => {
    const vectors = await load("sylo_crypto_vectors.wasm");
    expect(() => overNative(() => standIn(vectors), { environment: "local" })).toThrow(SyloCryptoError);
    expect(() => overNative(() => standIn(vectors), { environment: "production", allowTestInputs: true })).toThrow(SyloCryptoError);
    expect(overNative(() => standIn(vectors), { environment: "local", allowTestInputs: true }).testInputs).toBe(true);
  });

  test("renewing ends the native instance and destroys its object, and the next one comes from the same maker", async () => {
    const release = await load("sylo_crypto.wasm");
    const made: StandIn[] = [];
    const crypto = overNative(
      () => {
        const instance = standIn(release);
        made.push(instance);
        return instance;
      },
      { environment: "staging" },
    );
    const device = crypto.createDevDevice();
    const renewed = crypto.renew();
    expect(made).toHaveLength(2);
    expect(made[0]?.asked).toMatchObject({ ends: 1, destroys: 1 });
    expect(() => device.info()).toThrow("this instance can't be used any more: this instance was renewed");
    expect(renewed.createDevDevice().info().id).toHaveLength(16);
  });

  test("a native call that throws, or answers with something other than a tape, ends the instance and destroys its object", async () => {
    const release = await load("sylo_crypto.wasm");
    const answers: (() => Ran)[] = [
      () => {
        throw new Error("the native call failed");
      },
      () => ({ status: 0.5, output: new Uint8Array() }),
    ];
    for (const broken of answers) {
      const now: { failing: boolean } = { failing: false };
      const instance = standIn(release, (request, real) => (now.failing ? broken() : real(request)));
      const crypto = overNative(() => instance, { environment: "staging" });
      const device = crypto.createDevDevice();
      now.failing = true;
      expect(() => device.info()).toThrow(SyloCryptoError);
      expect(instance.asked).toMatchObject({ ends: 1, destroys: 1 });
      now.failing = false;
      expect(() => device.info()).toThrow("this instance can't be used any more");
    }
  });

  test("a phone's instance takes its server with its options, and opens only that server's accounts (crypto objects rule 367)", async () => {
    const release = await load("sylo_crypto.wasm");
    const server = new Uint8Array(32).fill(0x5e);
    const pinned = overNative(() => standIn(release), { environment: "staging", server, activations: "proven" });
    expect(pinned.server).toEqual(server);
    const device = pinned.createDevDevice();
    const head = ok(device.genesis({ at: T0, epochs: [{ scope: "core", epoch: 1, from: T0 }] })).head;
    expect(ok(pinned.openChain({ heads: [head], pinned: null })).seq).toBe(0);
    const cloud = overNative(() => standIn(release), { environment: "staging" });
    expect(cloud.openChain({ heads: [head], pinned: null })).toEqual({ ok: false, code: "wrong_server" });
  });

  test("a phone's refused server proof carries the report the core made, through the native call (crypto objects rule 364)", async () => {
    const release = await load("sylo_crypto.wasm");
    const made = SyloCrypto.instantiate(release, { environment: "staging" }).createServerKey();
    const other = SyloCrypto.instantiate(release, { environment: "staging" }).createServerKey();
    const otherKey = SyloCrypto.instantiate(release, { environment: "staging", server: other.server }).importServerKey(other.secret);
    const phone = overNative(() => standIn(release), { environment: "staging", server: made.server });
    const { challenge, nonce, origin } = ok(phone.serverChallenge("sylo.example.com"));
    const members = { use: "server", nonce, origin, connect: "wss://sylo.example.com/connect", api: origin, release: "2026.12.1", apiVersion: "1.71" } as const;
    const proof = ok(otherKey.prove({ ...members, code: "printed" })).proof;
    expect(phone.verifyServerProof({ challenge, proof })).toEqual({ ok: false, code: "server_changed", fingerprint: other.fingerprint });
  });
});
