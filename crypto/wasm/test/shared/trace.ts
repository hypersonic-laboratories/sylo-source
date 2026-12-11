// The debug trace seal through the package's API, in whichever runtime imports this: a Sylo's instance sealing a trace to the team's public
// key, and the team's instance, which holds the key, opening it.

import { describe, expect, test } from "vitest";
import { type CompiledModule, type Result, SyloCrypto, SyloCryptoError, type TraceKey } from "../../ts/index.ts";

const encoder = new TextEncoder();
const ONE_MIB = 1_048_576;

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

export function defineTraceTests(runtime: string, load: () => Promise<CompiledModule>): void {
  describe(`the debug trace seal in ${runtime}`, () => {
    const team = async (): Promise<{ crypto: SyloCrypto; key: TraceKey }> => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      return { crypto, key: crypto.createTraceKey() };
    };
    const sylo = async (): Promise<SyloCrypto> => SyloCrypto.instantiate(await load(), { environment: "production" });

    test("a Sylo's instance seals a trace that the team's instance opens", async () => {
      const { key } = await team();
      const trace = encoder.encode("the turn: a prompt, two tool calls and a reply");
      const { envelope } = ok((await sylo()).sealTrace({ key: key.public, account: "acct_1", id: "turn-7", plaintext: trace }));
      expect(ok(key.open({ account: "acct_1", id: "turn-7", envelope })).plaintext).toEqual(trace);
      expect(key.public).toHaveLength(32);
      expect(key.kid).toHaveLength(32);
    });

    test("a trace of 1 MiB seals and opens, and one byte more is too large", async () => {
      const { key } = await team();
      const maker = await sylo();
      const trace = new Uint8Array(ONE_MIB).fill(7);
      const { envelope } = ok(maker.sealTrace({ key: key.public, account: "a", id: "b", plaintext: trace }));
      expect(ok(key.open({ account: "a", id: "b", envelope })).plaintext).toEqual(trace);
      expect(maker.sealTrace({ key: key.public, account: "a", id: "b", plaintext: new Uint8Array(ONE_MIB + 1) })).toEqual({ ok: false, code: "too_large" });
      // A megabyte through the WebAssembly module takes long on a loaded runner: this one is given the time.
    }, 60_000);

    test("a trace is refused for another account, another id or another key, and a bad account or id is refused", async () => {
      const { key } = await team();
      const other = (await team()).key;
      const maker = await sylo();
      const { envelope } = ok(maker.sealTrace({ key: key.public, account: "acct_1", id: "turn-7", plaintext: encoder.encode("x") }));
      expect(key.open({ account: "acct_2", id: "turn-7", envelope })).toEqual({ ok: false, code: "wrong_context" });
      expect(key.open({ account: "acct_1", id: "turn-8", envelope })).toEqual({ ok: false, code: "wrong_context" });
      expect(other.open({ account: "acct_1", id: "turn-7", envelope })).toEqual({ ok: false, code: "wrong_recipient" });
      for (const bad of ["", "a b", "a.b", "x".repeat(129)]) {
        expect(maker.sealTrace({ key: key.public, account: bad, id: "b", plaintext: new Uint8Array(1) })).toEqual({ ok: false, code: "invalid_object" });
        expect(maker.sealTrace({ key: key.public, account: "a", id: bad, plaintext: new Uint8Array(1) })).toEqual({ ok: false, code: "invalid_object" });
        expect(key.open({ account: bad, id: "turn-7", envelope })).toEqual({ ok: false, code: "invalid_object" });
      }
      expect(maker.sealTrace({ key: new Uint8Array(31), account: "a", id: "b", plaintext: new Uint8Array(1) })).toEqual({ ok: false, code: "invalid_key" });
    });

    test("a changed trace does not open", async () => {
      const { key } = await team();
      const { envelope } = ok((await sylo()).sealTrace({ key: key.public, account: "a", id: "b", plaintext: encoder.encode("some trace text") }));
      const changed = envelope.slice();
      changed[changed.length - 1] = (changed.at(-1) ?? 0) ^ 1;
      expect(key.open({ account: "a", id: "b", envelope: changed })).toEqual({ ok: false, code: "open_failed" });
      expect(key.open({ account: "a", id: "b", envelope: envelope.slice(0, -1) }).ok).toBe(false);
    });

    test("the key goes to a file and comes back in another instance, which opens the same traces", async () => {
      const { key } = await team();
      const file = key.export();
      expect(file).toHaveLength(36);
      const again = ok(SyloCrypto.instantiate(await load(), { environment: "local" }).importTraceKey(file)).traceKey;
      expect(again.public).toEqual(key.public);
      expect(again.kid).toEqual(key.kid);
      const { envelope } = ok((await sylo()).sealTrace({ key: key.public, account: "a", id: "b", plaintext: encoder.encode("x") }));
      expect(ok(again.open({ account: "a", id: "b", envelope })).plaintext).toEqual(encoder.encode("x"));
      for (const bad of [new Uint8Array(0), file.slice(0, 35), new Uint8Array(36), file.slice(4)]) {
        expect(SyloCrypto.instantiate(await load(), { environment: "local" }).importTraceKey(bad)).toEqual({ ok: false, code: "malformed" });
      }
    });

    test("a dropped key is gone, and the object has no member of its own to read", async () => {
      const { crypto, key } = await team();
      const { envelope } = ok((await sylo()).sealTrace({ key: key.public, account: "a", id: "b", plaintext: encoder.encode("x") }));
      expect(Object.keys(key)).toEqual([]);
      key.drop();
      expect(() => key.open({ account: "a", id: "b", envelope })).toThrow(SyloCryptoError);
      expect(() => key.export()).toThrow(SyloCryptoError);
      expect(crypto.createTraceKey().public).toHaveLength(32);
    });
  });
}
