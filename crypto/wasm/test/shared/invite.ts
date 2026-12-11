// An invite's keys and join proof through the package's API on the release module, in whichever runtime imports this (people spec 1.0,
// rules 25 to 29): every invite_keys, join_proof and check_join_proof case of the people spec's vectors asked as the apps and your Sylo ask
// them, the MAC key never among what comes out, and a proof made from a link whose inviter was edited refused at the real inviter.

import { parseVectorFile, type VectorCase } from "@sylo/vectors/vectors";
import { describe, expect, test } from "vitest";
import { type CompiledModule, SyloCrypto } from "../../ts/index.ts";

/** Fixed labels, no real account or link. */
const SECRET = new Uint8Array(32).fill(0x5e);
const INVITER = new Uint8Array(32).fill(0x1a);
const INVITE = new Uint8Array(16).fill(0x1d);
const REDEEMER = new Uint8Array(32).fill(0x2b);

function same(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, at) => byte === b[at]);
}

function edited(bytes: Uint8Array, at: number): Uint8Array {
  const changed = bytes.slice();
  changed[at] = (changed[at] ?? 0) ^ 0x01;
  return changed;
}

export function defineInviteTests(runtime: string, load: () => Promise<CompiledModule>, text: string): void {
  const file = parseVectorFile(text, "people", 1);
  const cases = (operation: string): readonly VectorCase[] => file.cases.filter((vector) => vector.operation === operation);
  const instance = async (): Promise<SyloCrypto> => SyloCrypto.instantiate(await load(), { environment: "staging" });

  describe(`an invite's keys and join proof through the API in ${runtime}`, () => {
    test.for(cases("invite_keys"))("invite_keys $id", async (vector) => {
      const inputs = vector.inputs;
      const outcome = (await instance()).inviteKeys({ secret: inputs.bytes("secret"), inviter: inputs.bytes("inviter"), invite: inputs.bytes("invite") });
      if ("error" in vector) {
        expect(outcome).toEqual({ ok: false, code: vector.error });
      } else {
        // The lookup key and the lookup, and nothing else: the case's MAC key never reaches JavaScript.
        expect(outcome).toEqual({ ok: true, lookupKey: vector.expected.bytes("lookup_key"), lookup: vector.expected.bytes("lookup") });
        expect(Object.values(outcome).some((value) => value instanceof Uint8Array && same(value, vector.expected.bytes("mac_key")))).toBe(false);
      }
    });

    test.for(cases("join_proof"))("join_proof $id", async (vector) => {
      const inputs = vector.inputs;
      const outcome = (await instance()).joinProof({
        secret: inputs.bytes("secret"),
        inviter: inputs.bytes("inviter"),
        invite: inputs.bytes("invite"),
        redeemer: inputs.bytes("redeemer"),
      });
      expect(outcome).toEqual("error" in vector ? { ok: false, code: vector.error } : { ok: true, proof: vector.expected.bytes("mac") });
    });

    test.for(cases("check_join_proof"))("check_join_proof $id", async (vector) => {
      const inputs = vector.inputs;
      const outcome = (await instance()).checkJoinProof({
        secret: inputs.bytes("secret"),
        inviter: inputs.bytes("inviter"),
        invite: inputs.bytes("invite"),
        redeemer: inputs.bytes("redeemer"),
        proof: inputs.bytes("mac"),
      });
      expect(outcome).toEqual("error" in vector ? { ok: false, code: vector.error } : { ok: true, valid: true });
    });

    test("a redeemer's proof from the link checks at the inviter, and one from a link whose inviter was edited doesn't", async () => {
      const crypto = await instance();
      const made = crypto.joinProof({ secret: SECRET, inviter: INVITER, invite: INVITE, redeemer: REDEEMER });
      if (!made.ok) {
        throw new Error(made.code);
      }
      expect(crypto.checkJoinProof({ secret: SECRET, inviter: INVITER, invite: INVITE, redeemer: REDEEMER, proof: made.proof })).toEqual({
        ok: true,
        valid: true,
      });

      const other = edited(INVITER, 31);
      const keys = crypto.inviteKeys({ secret: SECRET, inviter: INVITER, invite: INVITE });
      const otherKeys = crypto.inviteKeys({ secret: SECRET, inviter: other, invite: INVITE });
      if (!keys.ok || !otherKeys.ok) {
        throw new Error("an invite's keys derive");
      }
      // The backend finds no invite for the edited link's lookup key.
      expect(same(otherKeys.lookup, keys.lookup)).toBe(false);
      const forged = crypto.joinProof({ secret: SECRET, inviter: other, invite: INVITE, redeemer: REDEEMER });
      if (!forged.ok) {
        throw new Error(forged.code);
      }
      expect(crypto.checkJoinProof({ secret: SECRET, inviter: INVITER, invite: INVITE, redeemer: REDEEMER, proof: forged.proof })).toEqual({
        ok: false,
        code: "bad_join_proof",
      });
      // Nor does the real proof check for another redeemer, so the backend can't move a redemption to another account.
      expect(crypto.checkJoinProof({ secret: SECRET, inviter: INVITER, invite: INVITE, redeemer: edited(REDEEMER, 0), proof: made.proof })).toEqual({
        ok: false,
        code: "bad_join_proof",
      });
    });
  });
}
