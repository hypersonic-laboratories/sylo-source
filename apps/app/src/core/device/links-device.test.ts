// A phone's part in linking two people (people spec, rules 25 to 29, 32, 33 and 54 to 56), against the real crypto core where the
// WebAssembly module has the call: the invite keys, the contact key, the join proof and its check, and the safety code. The card
// operations are a native instance's alone, so here they are refused, never thrown; the core's check of a served line, `verify_person`,
// is stood in for as in ./pin-device.test.ts, and what is checked is what this device asks of it: the first id from the link or the proof.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { AppDevice } from "./app-device.ts";
import { fakeKeys } from "./test-keys.ts";

const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
const cachedModule = await loadModule();
const CONTACT = new Uint8Array(32).fill(5);
const FIRST = new Uint8Array(32).fill(1);
const IDENTITY = new Uint8Array(32).fill(2);
const LINE = [0, 1, 2].map((n) => Uint8Array.of(0x50, n));
const CARD = Uint8Array.of(0x53, 1);
const PARTS = { secret: new Uint8Array(32).fill(7), inviter: new Uint8Array(32).fill(8), invite: new Uint8Array(16).fill(9) };

afterEach(() => {
  vi.restoreAllMocks();
});

async function phone(): Promise<AppDevice> {
  const instance = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
  return AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto: async () => instance, keys: fakeKeys() });
}

function checksAt(n: number, moved = false) {
  return vi.spyOn(SyloCrypto.prototype, "verifyPerson").mockImplementation(() =>
    moved
      ? { ok: true, moved: true, n, line: new Uint8Array(32).fill(n) }
      : {
          ok: true,
          moved: false,
          first: FIRST,
          n,
          line: new Uint8Array(32).fill(n),
          rotations: 0,
          identity: IDENTITY,
          floor: 0,
          card: { epoch: 1, kid: new Uint8Array(32), spk: new Uint8Array(32) },
        },
  );
}

describe("a phone's part in linking", () => {
  it("derives an invite's keys and a join proof the inviter checks, bound to the redeemer's account and first id", async () => {
    const links = (await phone()).linksDevice();
    if (links === undefined) {
      throw new Error("no links device");
    }
    const keys = links.inviteKeys(PARTS);
    const again = links.inviteKeys(PARTS);
    expect(keys.ok && again.ok && keys.lookupKey.length === 32 && keys.lookup.length === 32).toBe(true);
    expect(keys.ok && again.ok ? [keys.lookupKey, keys.lookup] : []).toEqual(again.ok ? [again.lookupKey, again.lookup] : [undefined]);
    const key = links.contactKey(PARTS);
    expect(key.ok && key.key.length).toBe(32);
    const redeemer = new Uint8Array(32).fill(3);
    const first = new Uint8Array(32).fill(4);
    const proof = links.acceptProof({ ...PARTS, redeemer, first });
    if (!proof.ok) {
      throw new Error(proof.code);
    }
    expect(links.checkAcceptProof({ ...PARTS, redeemer, first, proof: proof.proof }).ok).toBe(true);
    // another first id, another redeemer or an edited inviter: the proof fails at the inviter
    expect(links.checkAcceptProof({ ...PARTS, redeemer, first: new Uint8Array(32).fill(6), proof: proof.proof })).toEqual({
      ok: false,
      code: "bad_join_proof",
    });
    expect(links.checkAcceptProof({ ...PARTS, inviter: new Uint8Array(32).fill(1), redeemer, first, proof: proof.proof })).toEqual({
      ok: false,
      code: "bad_join_proof",
    });
    expect(links.inviteKeys({ ...PARTS, invite: new Uint8Array(15) })).toEqual({ ok: false, code: "malformed_invite" });
  });

  it("checks a served line at first sight against the first id it was given, signing nothing", async () => {
    const links = (await phone()).linksDevice();
    const verify = checksAt(2);
    expect(links?.checkPerson({ contact: CONTACT, line: LINE, card: CARD, firstId: FIRST })).toEqual({ ok: true, identity: IDENTITY });
    expect(verify).toHaveBeenCalledWith({ contact: CONTACT, first: LINE[0], line: LINE.slice(1), card: CARD, pin: null, firstId: FIRST, handoffs: true });
    verify.mockRestore();
    checksAt(2, true);
    expect(links?.checkPerson({ contact: CONTACT, line: LINE, card: CARD, firstId: FIRST })).toEqual({ ok: false, code: "moved" });
    expect(links?.checkPerson({ contact: CONTACT, line: [], card: CARD, firstId: FIRST })).toEqual({ ok: false, code: "stale_line" });
  });

  it("signs a first-sight pin with the first id from the link or the proof, and its pin gives the identity for the safety code", async () => {
    const device = await phone();
    const verify = checksAt(2);
    const signed = device.signContactPin({ contact: CONTACT, line: LINE, card: CARD, from: undefined, firstId: FIRST });
    expect(signed.ok).toBe(true);
    // first sight with the first id from a link or a proof walks the contact's handoffs: one who locked a device out is still linked
    expect(verify).toHaveBeenCalledWith(expect.objectContaining({ pin: null, firstId: FIRST, handoffs: true }));
    verify.mockClear();
    device.signContactPin({ contact: CONTACT, line: LINE, card: CARD, from: undefined });
    expect(verify).toHaveBeenCalledWith(expect.objectContaining({ firstId: null, handoffs: false }));
    const checked = signed.ok ? device.checkContactPin(signed.pin) : undefined;
    expect(checked).toMatchObject({ ok: true, contact: CONTACT, identity: IDENTITY });
    const links = device.linksDevice();
    const own = links?.ownIdentity();
    const code = own === undefined ? undefined : links?.safetyCode({ account: device.account(), identity: own });
    expect(code?.ok === true ? code.text : "").toMatch(/^\d{5}( \d{5}){5}$/);
  });

  it("refuses the card operations the WebAssembly module doesn't have, never throws", async () => {
    const links = (await phone()).linksDevice();
    const card = { from: CONTACT, to: new Uint8Array(32), rev: 0, name: "Sam", creature: "fox", at: NOW };
    const sealed = links?.sealCard({ key: new Uint8Array(32), invite: new Uint8Array(16), card });
    expect(sealed?.ok).toBe(false);
  });
});
