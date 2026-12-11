// Rotating the root key through the package's API (crypto objects spec, change `rotate`), in whichever runtime imports this: what a
// verifier keeps of a chain that holds a rotation, whether an object takes the backend's chain over its pinned fork, and the statements a
// head carries. The chains are the rotation vectors' own, as a rotation is made on the device it keeps, by a native instance.

import { parseVectorFile, type VectorCase, VectorFields } from "@sylo/vectors/vectors";
import { describe, expect, test } from "vitest";
import { type BundleChain, type CompiledModule, type Result, SyloCrypto } from "../../ts/index.ts";

type KeyPair = { readonly privateKey: CryptoKey; readonly publicKey: CryptoKey };

const T0 = 1_790_000_000_000;

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

function heads(vector: VectorCase, name = "heads"): Uint8Array[] {
  return vector.inputs.array(name).map((head) => {
    if (!(head instanceof Uint8Array)) {
      throw new Error(`${vector.id}: a head that isn't bytes`);
    }
    return head;
  });
}

export function defineRotationTests(runtime: string, load: () => Promise<CompiledModule>, vectors: string): void {
  const cases = parseVectorFile(vectors, "crypto-objects-rotate", 1).cases;
  const named = (id: string): VectorCase => {
    const found = cases.find((vector) => vector.id === id);
    if (found === undefined) {
      throw new Error(`the rotation vectors have no ${id}`);
    }
    return found;
  };
  const expected = (vector: VectorCase): VectorFields => {
    if (!("expected" in vector)) {
      throw new Error(`${vector.id} is a refusal`);
    }
    return vector.expected;
  };

  describe(`a chain that holds a rotation, in ${runtime}`, () => {
    const open = async (chain: readonly Uint8Array[]): Promise<{ crypto: SyloCrypto; chain: BundleChain }> => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      return { crypto, chain: ok(crypto.openChain({ heads: chain, pinned: null })).chain };
    };

    test("a verifier keeps the new identity, the trusted signers, the count of rotations and each scope's rotation epoch", async () => {
      const vector = named("chain-state-rotated-by-biometric");
      const { chain } = await open(heads(vector));
      const state = chain.state();
      const want = expected(vector);
      expect(state.identity).toEqual(want.bytes("identity"));
      expect(state.identity).toEqual(chain.last().identity);
      expect(state.recovery).toBeNull();
      expect(state.trusted).toEqual(want.array("trusted"));
      expect(state.rotations).toBe(1);
      expect(state.kinds.at(-1)).toBe("rotation");
      expect(state.floors.map((floor) => floor.scope)).toEqual(want.array("floors").map((floor) => (floor instanceof VectorFields ? floor.text("scope") : "")));
      expect(chain.last().devices).toHaveLength(1);
      // Before the rotation head the same chain has the genesis's identity and no rotation epoch.
      const before = (await open(heads(vector).slice(0, -1))).chain.state();
      expect(before).toMatchObject({ rotations: 0, floors: [] });
      expect(before.identity).not.toEqual(state.identity);

      const words = await open(heads(named("chain-state-rotated-by-words-soft")));
      expect(words.chain.state()).toMatchObject({ trusted: [], rotations: 1 });
      expect(words.chain.state().recovery).toEqual(expected(named("chain-state-rotated-by-words-soft")).bytes("recovery"));
    });

    test("a head of the identity a rotation replaced is refused by its own code, and a rotation epoch is current from its head on", async () => {
      const old = heads(named("chain-rotate-then-old-identity"));
      const { chain } = await open(old.slice(0, -1));
      expect(chain.extend(old.at(-1) ?? new Uint8Array())).toEqual({ ok: false, code: "old_identity" });
      const next = heads(named("chain-rotate-then-new-identity"));
      expect(chain.extend(next.at(-1) ?? new Uint8Array()).ok).toBe(true);

      const ahead = named("current-epoch-rotated-ahead");
      const rotated = await open(heads(ahead));
      const current = ok(rotated.chain.currentEpoch(ahead.inputs.text("scope"), ahead.inputs.integer("now")));
      expect(current.epoch).toBe(expected(ahead).integer("epoch"));
      expect(current.from).toBeGreaterThan(ahead.inputs.integer("now"));
    });

    test("an object takes the backend's chain over its pinned fork only for a rotation, and never past its rotation record", async () => {
      const replace = async (id: string) => {
        const vector = named(id);
        const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
        const served = ok(crypto.openChain({ heads: heads(vector), pinned: null })).chain;
        const pinned = heads(vector, "kept");
        const kept = pinned.length === 0 ? null : ok(crypto.openChain({ heads: pinned, pinned: null })).chain;
        return served.replaceFork({ kept, rotations: vector.inputs.integer("rotations") });
      };
      expect(await replace("replace-fork-plain-sibling")).toEqual({ ok: true });
      expect(await replace("replace-fork-device-change-sibling")).toEqual({ ok: true });
      expect(await replace("replace-fork-trusted-branch")).toEqual({ ok: false, code: "bundle_fork" });
      expect(await replace("replace-fork-no-rotation")).toEqual({ ok: false, code: "bundle_fork" });
      expect(await replace("replace-fork-reset-fewer")).toEqual({ ok: false, code: "stale_bundle" });
      expect(await replace("replace-fork-reset-sibling-rotation")).toEqual({ ok: true });
      // A pin alone still refuses the fork: only the object's own check, with the heads it keeps, replaces it.
      const vector = named("replace-fork-plain-sibling");
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const kept = ok(crypto.openChain({ heads: heads(vector, "kept"), pinned: null }));
      const pinned = { account: kept.account, seq: kept.seq, head: kept.head };
      expect(crypto.openChain({ heads: heads(vector), pinned })).toEqual({ ok: false, code: "bundle_fork" });
    });

    test("a statement names its head's digest, and of a device's keys only its biometric key signs one", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const digested = named("head-digest-trust");
      const digest = ok(crypto.headDigest(digested.inputs.bytes("head"))).digest;
      expect(digest).toEqual(expected(digested).bytes("digest"));
      expect(crypto.headDigest(Uint8Array.of(0))).toEqual({ ok: false, code: "malformed" });

      const publicKey = async (): Promise<Uint8Array> => {
        const pair = (await globalThis.crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as KeyPair;
        return new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", pair.publicKey));
      };
      const keys = [
        { role: "background" as const, pk: await publicKey() },
        { role: "biometric" as const, pk: await publicKey() },
        { role: "passcode" as const, pk: await publicKey() },
      ];
      const phone = ok(crypto.createDevice({ keys })).device;
      for (const type of ["trust", "rotate"] as const) {
        expect(phone.prepare(type, { head: digest, at: T0 }, "biometric").ok).toBe(true);
        expect(phone.prepare(type, { head: digest, at: T0 }, "passcode")).toEqual({ ok: false, code: "wrong_key_role" });
        expect(phone.prepare(type, { head: digest, at: T0 }, "background")).toEqual({ ok: false, code: "wrong_key_role" });
      }
    });
  });
}
