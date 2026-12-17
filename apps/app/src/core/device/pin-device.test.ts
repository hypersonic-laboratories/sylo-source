// A phone's part in the contact pins (people spec, rule 35; crypto objects spec, rules 349 and 350), against the real crypto core: the pin it
// signs with its background key passes the core's own `verify_contact_pin` against the account's chain, for the contact and the statement the
// check gave. The contact's line and card are a native instance's to make (crypto/wasm/README.md), so the core's check of them,
// `verify_person`, is stood in for, and what is checked is what this device asks of it: where the walk starts, that no handoff is followed,
// and that an `ahead` pin is signed at that statement or not at all.
import { BundleChain, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PEERS_CORE } from "../people/peers-core.ts";
import { memoryStore } from "../platform/device-store.ts";
import { AppDevice } from "./app-device.ts";
import { fakeKeys } from "./test-keys.ts";

const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
const cachedModule = await loadModule();
const CONTACT = new Uint8Array(32).fill(5);
const FIRST = new Uint8Array(32).fill(1);
const IDENTITY = new Uint8Array(32).fill(2);
/** The contact's line as served: statement 0 and four more, opaque here (the core's check of them is stood in for). */
const LINE = [0, 1, 2, 3, 4].map((n) => Uint8Array.of(0x50, n));
const CARD = Uint8Array.of(0x53, 1);

afterEach(() => {
  vi.restoreAllMocks();
});

async function phone(): Promise<AppDevice> {
  const instance = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
  return AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto: async () => instance, keys: fakeKeys() });
}

/** The core's check of the contact, stood in for: a walk that ended at `n`, whose statement's id is `n` repeated, with the card's epoch. */
function checksTo(n: number, options: { readonly moved?: boolean; readonly epoch?: number } = {}) {
  return vi.spyOn(SyloCrypto.prototype, "verifyPerson").mockImplementation(() =>
    options.moved === true
      ? { ok: true, moved: true, n, line: new Uint8Array(32).fill(n) }
      : {
          ok: true,
          moved: false,
          first: FIRST,
          n,
          // statement 0's id is the line's own `first` (rule 349)
          line: n === 0 ? FIRST : new Uint8Array(32).fill(n),
          rotations: 0,
          identity: IDENTITY,
          floor: 0,
          card: { epoch: options.epoch ?? 1, kid: new Uint8Array(32), spk: new Uint8Array(32) },
        },
  );
}

describe("signing a contact pin", () => {
  it("a phone gives its part where the core knows peers", async () => {
    const device = await phone();
    const crypto = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
    expect((crypto.coreVersion ?? 0) >= PEERS_CORE).toBe(true);
    expect(device.pinsDevice()).toBeDefined();
  });

  it("at first sight: the whole line from statement 0, no pin, no handoff followed; the pin passes the account's own check", async () => {
    const device = await phone();
    const verify = checksTo(3);
    const signed = device.signContactPin({ contact: CONTACT, line: LINE, card: CARD, from: undefined });
    expect(signed.ok).toBe(true);
    expect(verify).toHaveBeenCalledWith({ contact: CONTACT, first: LINE[0], line: LINE.slice(1), card: CARD, pin: null, firstId: null, handoffs: false });
    const checked = signed.ok ? device.checkContactPin(signed.pin) : undefined;
    expect(checked).toMatchObject({ ok: true, contact: CONTACT, n: 3, line: new Uint8Array(32).fill(3), epoch: 1 });
  });

  it("from a pin it holds: the walk starts at that pin's statement, and the newer one passes against it", async () => {
    const device = await phone();
    checksTo(1);
    const held = device.signContactPin({ contact: CONTACT, line: LINE, card: CARD, from: undefined });
    const verify = checksTo(4);
    const signed = held.ok ? device.signContactPin({ contact: CONTACT, line: LINE, card: CARD, from: held.pin }) : held;
    expect(signed.ok).toBe(true);
    expect(verify.mock.lastCall?.[0]).toMatchObject({ line: LINE.slice(1), pin: { n: 1, first: FIRST } });
    expect(held.ok && signed.ok ? device.checkContactPin(signed.pin, held.pin) : undefined).toMatchObject({ ok: true, n: 4 });
    // and the older one is behind the newer
    expect(held.ok && signed.ok ? device.checkContactPin(held.pin, signed.pin) : undefined).toEqual({ ok: false, code: "stale_pin" });
  });

  it("ahead: signed at that statement, the line given no further; another id there is contact_mismatch; a line short of it stale_line", async () => {
    const device = await phone();
    checksTo(0);
    const held = device.signContactPin({ contact: CONTACT, line: LINE, card: CARD, from: undefined });
    const from = held.ok ? held.pin : undefined;
    const verify = checksTo(2);
    const at = device.signContactPin({ contact: CONTACT, line: LINE, card: CARD, from, at: { n: 2, line: new Uint8Array(32).fill(2) } });
    expect(at.ok && device.checkContactPin(at.pin)).toMatchObject({ ok: true, n: 2 });
    expect(verify.mock.lastCall?.[0]).toMatchObject({ line: LINE.slice(0, 3) });
    expect(device.signContactPin({ contact: CONTACT, line: LINE, card: CARD, from, at: { n: 2, line: new Uint8Array(32).fill(9) } })).toEqual({
      ok: false,
      code: "contact_mismatch",
    });
    expect(device.signContactPin({ contact: CONTACT, line: LINE, card: CARD, from, at: { n: 7, line: new Uint8Array(32).fill(7) } })).toEqual({
      ok: false,
      code: "stale_line",
    });
  });

  it("a contact that handed on to another identity is moved: nothing is signed until the person confirms it", async () => {
    const device = await phone();
    checksTo(2, { moved: true });
    expect(device.signContactPin({ contact: CONTACT, line: LINE, card: CARD, from: undefined })).toEqual({ ok: false, code: "moved" });
  });

  it("the core's refusal is the answer, never a crash", async () => {
    const device = await phone();
    vi.spyOn(SyloCrypto.prototype, "verifyPerson").mockReturnValue({ ok: false, code: "contact_mismatch" });
    expect(device.signContactPin({ contact: CONTACT, line: LINE, card: CARD, from: undefined })).toEqual({ ok: false, code: "contact_mismatch" });
    vi.spyOn(SyloCrypto.prototype, "verifyPerson").mockImplementation(() => {
      throw new Error("core");
    });
    expect(device.signContactPin({ contact: CONTACT, line: LINE, card: CARD, from: undefined }).ok).toBe(false);
    expect(device.signContactPin({ contact: CONTACT, line: [], card: CARD, from: undefined })).toEqual({ ok: false, code: "stale_line" });
  });

  it("a pin given to walk from that doesn't pass its check is no start, never first sight", async () => {
    const device = await phone();
    const verify = checksTo(3);
    const calls = verify.mock.calls.length;
    expect(device.signContactPin({ contact: CONTACT, line: LINE, card: CARD, from: Uint8Array.of(1, 2, 3) })).toEqual({ ok: false, code: "no_start" });
    expect(verify.mock.calls.length).toBe(calls);
  });
});

describe("after a rotation of the account's own (rule 349)", () => {
  /**
   * A phone that signed `old` before its account rotated: its chain grows by one head, which the core's reading of the chain is made to call a
   * rotation, and the pin then reads as stale against the chain as it is now. Checked against the heads before that one, the real core's check runs.
   */
  async function rotated() {
    const device = await phone();
    checksTo(3);
    const old = device.signContactPin({ contact: CONTACT, line: LINE, card: CARD, from: undefined });
    if (!old.ok) {
      throw new Error(old.code);
    }
    const before = device.devices().heads();
    const added = device.headAddingEpoch("logins");
    if (added === undefined || !(await device.adoptChain([...before, added.head]))) {
      throw new Error("no head to grow the chain by");
    }
    const lastSeq = before.length;
    const realState = BundleChain.prototype.state;
    vi.spyOn(BundleChain.prototype, "state").mockImplementation(function (this: BundleChain) {
      const state = realState.call(this);
      return { ...state, kinds: state.kinds.map((kind, at) => (at === lastSeq ? "rotation" : kind)) };
    });
    const realVerify = BundleChain.prototype.verifyContactPin;
    const prefix = vi.fn((chain: BundleChain, input: Parameters<BundleChain["verifyContactPin"]>[0]) => realVerify.call(chain, input));
    vi.spyOn(BundleChain.prototype, "verifyContactPin").mockImplementation(function (this: BundleChain, input) {
      return this.last().seq === lastSeq ? { ok: false, code: "stale_pin" } : prefix(this, input);
    });
    return { device, old: old.pin, prefix };
  }

  it("its own stale pin, its signature checked against the chain before the rotation, is where the walk starts", async () => {
    const { device, old, prefix } = await rotated();
    const verify = checksTo(4);
    const again = device.signContactPin({ contact: CONTACT, line: LINE, card: CARD, from: old });
    expect(again.ok).toBe(true);
    expect(prefix).toHaveBeenCalledOnce();
    expect(prefix.mock.calls[0]?.[0].last().seq).toBe(device.devices().heads().length - 2);
    expect(verify.mock.lastCall?.[0]).toMatchObject({ line: LINE.slice(3), pin: { n: 3, first: FIRST } });
  });

  it("a stale pin whose signature doesn't hold (forged under this device's name) is no start", async () => {
    const { device, old } = await rotated();
    const forged = old.slice();
    forged[forged.length - 1] = (forged.at(-1) ?? 0) ^ 1;
    const verify = checksTo(4);
    const calls = verify.mock.calls.length;
    expect(device.signContactPin({ contact: CONTACT, line: LINE, card: CARD, from: forged })).toEqual({ ok: false, code: "no_start" });
    expect(verify.mock.calls.length).toBe(calls);
  });

  it("a stale pin another device signed, a removed one's or one still listed, is no start", async () => {
    const { device, old, prefix } = await rotated();
    prefix.mockImplementationOnce(() => ({ ok: false, code: "unknown_key" }));
    expect(device.signContactPin({ contact: CONTACT, line: LINE, card: CARD, from: old })).toEqual({ ok: false, code: "no_start" });
    // a pin that holds, but signed by another device of the account's
    prefix.mockImplementationOnce(() => ({
      ok: true,
      first: FIRST,
      n: 3,
      line: new Uint8Array(32).fill(3),
      rotations: 0,
      identity: IDENTITY,
      floor: 0,
      epoch: 1,
      contact: CONTACT,
      device: new Uint8Array(16).fill(7),
      role: "background",
    }));
    expect(device.signContactPin({ contact: CONTACT, line: LINE, card: CARD, from: old })).toEqual({ ok: false, code: "no_start" });
  });

  it("a stale pin the old chain attributes to this device, but under a key it doesn't hold, is no start", async () => {
    const { device, old, prefix } = await rotated();
    const stranger = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
    const other = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto: async () => stranger, keys: fakeKeys() });
    checksTo(3);
    // a pin signed with another key, which an older head (a stolen phone's) listed under this device's id
    const forged = other.signContactPin({ contact: CONTACT, line: LINE, card: CARD, from: undefined });
    if (!forged.ok) {
      throw new Error(forged.code);
    }
    prefix.mockImplementationOnce(() => ({
      ok: true,
      first: FIRST,
      n: 3,
      line: new Uint8Array(32).fill(3),
      rotations: 0,
      identity: IDENTITY,
      floor: 0,
      epoch: 1,
      contact: CONTACT,
      device: device.id,
      role: "background",
    }));
    const verify = checksTo(4);
    const calls = verify.mock.calls.length;
    expect(device.signContactPin({ contact: CONTACT, line: LINE, card: CARD, from: forged.pin })).toEqual({ ok: false, code: "no_start" });
    expect(verify.mock.calls.length).toBe(calls);
    // its own pin, through the same check, still is
    expect(device.signContactPin({ contact: CONTACT, line: LINE, card: CARD, from: old }).ok).toBe(true);
  });
});
