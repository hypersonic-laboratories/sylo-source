// A web device's unlock statement and resume proof (crypto objects spec, rules 295 and 296) through the package's API, in whichever runtime
// imports this: the edge's check against a chain, every case of the vector file that names the staging key page, and the key page's two
// steps of each object, with a WebCrypto key making the resume proof's signature.

import { parseVectorFile, type VectorCase } from "@sylo/vectors/vectors";
import { describe, expect, test } from "vitest";
import { type CompiledModule, type Result, SyloCrypto } from "../../ts/index.ts";

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

function find(cases: readonly VectorCase[], id: string): VectorCase {
  const found = cases.find((vector) => vector.id === id);
  if (found === undefined) {
    throw new Error(`no vector case ${id}`);
  }
  return found;
}

export function defineWebUnlockTests(runtime: string, load: () => Promise<CompiledModule>, cryptoObjects: readonly string[]): void {
  const cases = parseVectorFile(cryptoObjects, "crypto-objects", 1).cases.filter((vector) => vector.operation === "verify_web_unlock");

  describe(`a web device's unlock statement in ${runtime}`, () => {
    const staging = async (): Promise<SyloCrypto> => SyloCrypto.instantiate(await load(), { environment: "staging" });

    test("every staging case of the vector file gives its outputs or its code through the package", async () => {
      const crypto = await staging();
      const staged = cases.filter((vector) => vector.inputs.names().includes("environment") && vector.inputs.text("environment") === "staging");
      expect(staged.length).toBeGreaterThan(20);
      for (const vector of staged) {
        const { inputs } = vector;
        const { chain } = ok(crypto.openChain({ heads: inputs.array("heads").map((head) => head as Uint8Array), pinned: null }));
        const verified = chain.verifyWebUnlock({
          statement: inputs.bytes("statement"),
          resume: inputs.bytes("resume"),
          proved: inputs.bytes("proved"),
          activation: inputs.bytes("activation"),
          challenge: inputs.bytes("challenge"),
          now: inputs.integer("now"),
        });
        if ("error" in vector) {
          expect(verified, vector.id).toEqual({ ok: false, code: vector.error });
          continue;
        }
        const unlocked = ok(verified);
        expect(unlocked.device, vector.id).toEqual(vector.expected.bytes("device"));
        expect(unlocked.id, vector.id).toEqual(vector.expected.bytes("id"));
        expect([unlocked.at, unlocked.until], vector.id).toEqual([vector.expected.integer("at"), vector.expected.integer("until")]);
        expect([unlocked.be, unlocked.bs], vector.id).toEqual([vector.expected.boolean("be"), vector.expected.boolean("bs")]);
      }
    });

    test("the key page's steps make the vector's statement from its parts, and refuse an assertion out of bounds", async () => {
      const crypto = await staging();
      const statement = find(cases, "verify-web-unlock-staging").inputs.bytes("statement");
      const decoded = ok(crypto.decodeObject("web-unlock", statement));
      const members = decoded.object;
      expect(decoded.passkey).not.toBeNull();
      const { sig, ad, cd } = decoded.passkey ?? { sig: new Uint8Array(), ad: new Uint8Array(), cd: new Uint8Array() };
      const prepared = ok(
        crypto.prepareWebUnlock({
          account: members.account as Uint8Array,
          device: members.device as Uint8Array,
          by: members.by as Uint8Array,
          key: members.key as Uint8Array,
          at: members.at as number,
        }),
      );
      // The challenge the authenticator is asked for is the one its assertion in the vector holds.
      expect(new TextDecoder().decode(cd)).toContain(`"challenge":"${prepared.challenge}"`);
      expect(ok(crypto.finishWebUnlock({ body: prepared.body, sig, ad, cd })).statement).toEqual(statement);
      expect(crypto.finishWebUnlock({ body: prepared.body, sig, ad: ad.slice(0, 36), cd })).toEqual({ ok: false, code: "invalid_object" });
      expect(crypto.finishWebUnlock({ body: prepared.body, sig: sig.slice(1), ad, cd })).toEqual({ ok: false, code: "bad_signature" });
      const bogusKey = new Uint8Array(65);
      expect(
        crypto.prepareWebUnlock({
          account: members.account as Uint8Array,
          device: members.device as Uint8Array,
          by: members.by as Uint8Array,
          key: bogusKey,
          at: 1,
        }),
      ).toEqual({
        ok: false,
        code: "invalid_key",
      });
    });

    test("a resume proof is made from a WebCrypto key's signature, any s, and no other key's makes one", async () => {
      const crypto = await staging();
      const base = find(cases, "verify-web-unlock-staging").inputs;
      const members = ok(crypto.decodeObject("web-unlock", base.bytes("statement"))).object;
      const unlock = ok(crypto.decodeObject("web-unlock", base.bytes("statement"))).id;
      const made = async (): Promise<{ readonly key: Uint8Array; readonly sign: (message: Uint8Array) => Promise<Uint8Array> }> => {
        const pair = await globalThis.crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
        const key = new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", pair.publicKey));
        return {
          key,
          sign: async (message) => new Uint8Array(await globalThis.crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, message.slice())),
        };
      };
      const [unlockKey, other] = [await made(), await made()];
      const prepared = ok(
        crypto.prepareWebResume({ account: members.account as Uint8Array, unlock, aud: base.bytes("activation"), challenge: base.bytes("challenge") }),
      );
      const signature = await unlockKey.sign(prepared.message);
      const { resume } = ok(crypto.finishWebResume({ body: prepared.body, key: unlockKey.key, signature }));
      expect(ok(crypto.decodeObject("web-resume", resume)).object).toMatchObject({ type: "web-resume", unlock });
      expect(crypto.finishWebResume({ body: prepared.body, key: unlockKey.key, signature: await other.sign(prepared.message) })).toEqual({
        ok: false,
        code: "bad_signature",
      });
      expect(crypto.finishWebResume({ body: prepared.body, key: other.key, signature })).toEqual({ ok: false, code: "bad_signature" });
      expect(crypto.finishWebResume({ body: prepared.body, key: unlockKey.key, signature: signature.slice(1) })).toEqual({ ok: false, code: "bad_signature" });
    });
  });
}
