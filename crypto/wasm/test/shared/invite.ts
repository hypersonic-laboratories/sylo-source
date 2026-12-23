// An invite's keys, join proofs, contact key and contact cards through the package's API on the release module, in whichever runtime imports
// this (people spec 1.6, rules 25 to 29, 33 and 54 to 56): every case of those operations in the people spec's vectors asked as the apps and
// your Sylo ask them, the MAC key never among what comes out, a proof made from a link whose inviter was edited refused at the real inviter,
// and no contact card call in a module a Worker or a browser loads: a card is a phone's.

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

    test.for(cases("contact_key"))("contact_key $id", async (vector) => {
      const inputs = vector.inputs;
      const outcome = (await instance()).contactKey({ secret: inputs.bytes("secret"), inviter: inputs.bytes("inviter"), invite: inputs.bytes("invite") });
      expect(outcome).toEqual("error" in vector ? { ok: false, code: vector.error } : { ok: true, key: vector.expected.bytes("key") });
    });

    test.for(cases("accept_proof"))("accept_proof $id", async (vector) => {
      const inputs = vector.inputs;
      const outcome = (await instance()).acceptProof({
        secret: inputs.bytes("secret"),
        inviter: inputs.bytes("inviter"),
        invite: inputs.bytes("invite"),
        redeemer: inputs.bytes("redeemer"),
        first: inputs.bytes("first"),
      });
      expect(outcome).toEqual("error" in vector ? { ok: false, code: vector.error } : { ok: true, proof: vector.expected.bytes("mac") });
    });

    test.for(cases("check_accept_proof"))("check_accept_proof $id", async (vector) => {
      const inputs = vector.inputs;
      const outcome = (await instance()).checkAcceptProof({
        secret: inputs.bytes("secret"),
        inviter: inputs.bytes("inviter"),
        invite: inputs.bytes("invite"),
        redeemer: inputs.bytes("redeemer"),
        first: inputs.bytes("first"),
        proof: inputs.bytes("mac"),
      });
      expect(outcome).toEqual("error" in vector ? { ok: false, code: vector.error } : { ok: true, valid: true });
    });

    test("a contact card is a phone's to seal and open: the module every Worker and browser loads has no call for it", async () => {
      // Rule 51: only a phone makes an invite, joins or completes a link, and a web device changes nothing of a person's contacts. The card's
      // cases run in the core (crypto/vectors), through the vector build and through the mobile binding, and the calls on native instances.
      const crypto = await instance();
      const [vector] = cases("open_contact_card");
      if (vector === undefined) {
        throw new Error("the people vectors have no open_contact_card case");
      }
      const inputs = vector.inputs;
      const opening = {
        key: inputs.bytes("key"),
        box: inputs.bytes("box"),
        from: inputs.bytes("from"),
        to: inputs.bytes("to"),
        invite: inputs.bytes("invite"),
      };
      expect(() => crypto.openContactCard({ ...opening, rev: inputs.integer("rev") })).toThrow(/no operation `contact_card.open`/u);
      const card = { from: inputs.bytes("from"), to: inputs.bytes("to"), rev: 1, name: "Sam", creature: "fox", at: 0 };
      expect(() => crypto.sealContactCard({ key: inputs.bytes("key"), invite: inputs.bytes("invite"), card })).toThrow(/no operation `contact_card.seal`/u);
      // nor for its photo (people spec 1.7, rules 61 and 62)
      expect(() => crypto.cleanPhoto({ picture: inputs.bytes("box") })).toThrow(/no operation `contact_photo.clean`/u);
      expect(() => crypto.openContactPhoto({ ...opening, rev: 1 })).toThrow(/no operation `contact_photo.open`/u);
      const photo = { from: inputs.bytes("from"), to: inputs.bytes("to"), rev: 1, at: 0 };
      expect(() => crypto.sealContactPhoto({ key: inputs.bytes("key"), invite: inputs.bytes("invite"), photo })).toThrow(/no operation `contact_photo.seal`/u);
    });

    test.for(cases("safety_code"))("safety_code $id", async (vector) => {
      const inputs = vector.inputs;
      const outcome = (await instance()).safetyCode({ account: inputs.bytes("account"), identity: inputs.bytes("identity") });
      expect(outcome).toEqual(
        "error" in vector ? { ok: false, code: vector.error } : { ok: true, code: vector.expected.bytes("code"), text: vector.expected.text("text") },
      );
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
