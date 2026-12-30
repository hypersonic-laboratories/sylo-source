// A web device's secrets at rest (crypto objects spec, rule 252) through the package's API, in whichever runtime imports this: the PRF salts,
// and the key derived from a PRF output, which seals what a key page keeps and opens it again only under the same output, device and purpose.
// The known answer matches the core's own test (crypto/core/src/web_rest_tests.rs), computed apart from the crate.

import { describe, expect, test } from "vitest";
import { type CompiledModule, type Result, SyloCrypto } from "../../ts/index.ts";

const encoder = new TextEncoder();
const hex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const PRF = Uint8Array.from({ length: 32 }, (_, i) => i);
const ID = Uint8Array.from({ length: 16 }, (_, i) => 0x40 + i);

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

export function defineWebRestTests(runtime: string, load: () => Promise<CompiledModule>): void {
  describe(`a web device's secrets at rest in ${runtime}`, () => {
    const page = async (): Promise<SyloCrypto> => SyloCrypto.instantiate(await load(), { environment: "staging" });

    test("the PRF salts are the hashes of their tagged purposes", async () => {
      const crypto = await page();
      // biome-ignore lint/security/noSecrets: a public salt, the hash of a fixed tag.
      expect(hex(crypto.webPrfSalt("unlock"))).toBe("d4650e34b8cc74b32d85a3975abc72b058b72aaceb080c18f2e730d1c51adee3");
      // biome-ignore lint/security/noSecrets: a public salt, the hash of a fixed tag.
      expect(hex(crypto.webPrfSalt("vault"))).toBe("6e9b737869561c8a2e5cc1b4b969f211d4a8f5939558386ff7d314bc552e51d4");
    });

    test("the locked purpose has its own salt, and unlocking the device does not open what is sealed under it", async () => {
      const crypto = await page();
      const salts = (["unlock", "vault", "locked"] as const).map((purpose) => hex(crypto.webPrfSalt(purpose)));
      expect(new Set(salts).size).toBe(3);
      const locked = ok(crypto.restKey({ prf: PRF, id: ID, purpose: "locked" })).restKey;
      const { sealed } = ok(locked.seal(encoder.encode("the lock secret")));
      expect(ok(ok(crypto.restKey({ prf: PRF, id: ID, purpose: "locked" })).restKey.open(sealed)).plaintext).toEqual(encoder.encode("the lock secret"));
      for (const purpose of ["unlock", "vault"] as const) {
        expect(ok(crypto.restKey({ prf: PRF, id: ID, purpose })).restKey.open(sealed)).toEqual({ ok: false, code: "open_failed" });
      }
    });

    test("the talk purpose has a key of its own, and nothing sealed under it opens under another (crypto objects change web-talk, rule 390)", async () => {
      // The key page evaluates the PRF over the unlock salt alone and derives every purpose's key from that one output (rule 252); `talk` names a
      // salt and a key of its own all the same.
      const crypto = await page();
      const salts = (["unlock", "vault", "locked", "talk"] as const).map((purpose) => hex(crypto.webPrfSalt(purpose)));
      expect(new Set(salts).size).toBe(4);
      const talk = ok(crypto.restKey({ prf: PRF, id: ID, purpose: "talk" })).restKey;
      const { sealed } = ok(talk.seal(encoder.encode("not a talk secret: a generic seal")));
      for (const purpose of ["unlock", "vault", "locked"] as const) {
        expect(ok(crypto.restKey({ prf: PRF, id: ID, purpose })).restKey.open(sealed)).toEqual({ ok: false, code: "open_failed" });
      }
    });

    test("a seal opens under the same PRF output, device and purpose, in another instance too, and under no other", async () => {
      const { restKey } = ok((await page()).restKey({ prf: PRF, id: ID, purpose: "unlock" }));
      const secret = encoder.encode("the recipient secret");
      const { sealed } = ok(restKey.seal(secret));
      expect(sealed).toHaveLength(12 + secret.length + 16);
      expect(ok(restKey.seal(secret)).sealed.slice(0, 12)).not.toEqual(sealed.slice(0, 12));
      // A later load of the page: a new instance, the same passkey.
      const again = ok((await page()).restKey({ prf: PRF, id: ID, purpose: "unlock" })).restKey;
      expect(ok(again.open(sealed)).plaintext).toEqual(secret);
      const otherPrf = PRF.slice();
      otherPrf[0] = 0xff;
      const otherId = ID.slice();
      otherId[0] = 0xff;
      const crypto = await page();
      for (const input of [
        { prf: otherPrf, id: ID, purpose: "unlock" as const },
        { prf: PRF, id: otherId, purpose: "unlock" as const },
        { prf: PRF, id: ID, purpose: "vault" as const },
      ]) {
        expect(ok(crypto.restKey(input)).restKey.open(sealed)).toEqual({ ok: false, code: "open_failed" });
      }
      const changed = sealed.slice();
      changed[20] = (changed[20] ?? 0) ^ 1;
      expect(again.open(changed)).toEqual({ ok: false, code: "open_failed" });
      expect(again.open(sealed.slice(0, 27))).toEqual({ ok: false, code: "malformed" });
    });

    test("a PRF output or id of the wrong length is refused, and a dropped key seals nothing", async () => {
      const crypto = await page();
      expect(crypto.restKey({ prf: PRF.slice(1), id: ID, purpose: "unlock" })).toEqual({ ok: false, code: "invalid_key" });
      expect(crypto.restKey({ prf: PRF, id: ID.slice(1), purpose: "unlock" })).toEqual({ ok: false, code: "malformed" });
      const { restKey } = ok(crypto.restKey({ prf: PRF, id: ID, purpose: "unlock" }));
      expect(restKey.seal(new Uint8Array(65_537))).toEqual({ ok: false, code: "too_large" });
      restKey.drop();
      expect(() => restKey.seal(new Uint8Array(1))).toThrow();
    });
  });
}
