// The edge's checks of a web device's connection and unlock statement through the real crypto core, on the crypto objects vector file's staging chain
// (crypto objects spec, rules 53, 295 and 296). The vault connection's other tests stand the core in; this is the binding that makes them honest: that
// `SyloKeys` reads the chain's last head for a web entry, hands the core this object's own activation and clock, and refuses with the core's own codes.
// The activation is the object's own random one, never the vector's, so a statement whose resume names the vector's activation is refused at the
// step after every earlier check of the statement passed: `wrong_audience`, and not a code of an earlier step.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { describe, expect, it } from "vitest";
import cryptoObjectsPart2 from "../../../docs/specs/crypto-objects/v1.part2.vectors.json?raw";
import cryptoObjectsPart3 from "../../../docs/specs/crypto-objects/v1.part3.vectors.json?raw";
import cryptoObjects from "../../../docs/specs/crypto-objects/v1.vectors.json?raw";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";

interface Hex {
  readonly hex: string;
}
interface Case {
  readonly id: string;
  readonly inputs: Record<string, unknown>;
  readonly expected?: Record<string, unknown>;
  readonly error?: string;
}

const bytes = (value: unknown): Uint8Array => Uint8Array.from(((value as Hex).hex.match(/../g) ?? []).map((pair) => Number.parseInt(pair, 16)));
// The crypto objects vector file is written in parts; a case is in one of them.
const cases = [cryptoObjects, cryptoObjectsPart2, cryptoObjectsPart3].flatMap((part) => (JSON.parse(part) as { cases: Case[] }).cases);
const named = (id: string): Case => {
  const found = cases.find((each) => each.id === id);
  if (found === undefined) {
    throw new Error(`no vector ${id}`);
  }
  return found;
};

/** A staging SyloKeys over the vector's chain, at the vector's clock, in a fresh object's storage. */
async function withKeys<T>(id: string, run: (keys: SyloKeys, vector: Case) => Promise<T> | T): Promise<T> {
  const vector = named(id);
  const heads = (vector.inputs.heads as Hex[]).map(bytes);
  const core = SyloCrypto.instantiate(cryptoModule, { environment: "staging" });
  const decoded = core.decodeObject("web-unlock", bytes(vector.inputs.statement));
  if (!decoded.ok) {
    throw new Error(`the statement does not decode: ${decoded.code}`);
  }
  const account = decoded.object.account as Uint8Array;
  const stub = syloStub(env, `core-${id}-${crypto.randomUUID()}`);
  return runInDurableObject(stub, async (_instance, state) => {
    const keys = new SyloKeys(cryptoModule, "staging", account, state.storage, () => vector.inputs.now as number);
    expect(await keys.loadChain(async () => heads)).toBe(true);
    return run(keys, vector);
  });
}

describe("a web device's checks through the crypto core", () => {
  it("reads the web entry of the chain's last head, with its until, and no other device", async () => {
    await withKeys("verify-web-unlock-staging", (keys, vector) => {
      const proved = bytes(vector.inputs.proved);
      const entry = keys.webEntry(proved);
      expect(entry).toBeDefined();
      expect(entry?.until).toBeGreaterThan(vector.inputs.now as number);
      expect(keys.webEntry(new Uint8Array(16).fill(7))).toBeUndefined();
      // a full device's entry is no web entry: the chain lists one beside the web device
      const listed = keys.listedDevices();
      expect(listed.some((device) => keys.webEntry(device) === undefined)).toBe(true);
    });
  });

  it("passes every check of a statement the vectors accept but the audience, which is this object's own activation", async () => {
    await withKeys("verify-web-unlock-staging", (keys, vector) => {
      const verified = keys.verifyVaultUnlock({
        statement: bytes(vector.inputs.statement),
        resume: bytes(vector.inputs.resume),
        proved: bytes(vector.inputs.proved),
        challenge: bytes(vector.inputs.challenge),
      });
      expect(verified).toEqual({ ok: false, code: named("verify-web-unlock-resume-other-audience").error });
    });
  });

  it("refuses the statement for a connection another device proved, with the core's code", async () => {
    await withKeys("verify-web-unlock-staging", (keys, vector) => {
      const other = named("verify-web-unlock-other-device");
      const verified = keys.verifyVaultUnlock({
        statement: bytes(vector.inputs.statement),
        resume: bytes(vector.inputs.resume),
        proved: bytes(other.inputs.proved),
        challenge: bytes(vector.inputs.challenge),
      });
      expect(verified).toEqual({ ok: false, code: other.error });
    });
  });
});
