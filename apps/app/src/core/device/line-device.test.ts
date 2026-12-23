// A phone's part in its account's line and card (crypto objects spec, change `peers`, rules 344 and 356 to 358), against the real crypto
// core for everything the WebAssembly module has: the `peers` sub-intent your Sylo's activation opens, the chain, the heads. The calls
// that make a line statement, a card or a rotation are a native instance's alone (the module leaves them out), so they are stood in for
// here, and what is checked is what this device does around them: which key signs and how often the person is asked, that a head never
// leaves without its statement, that a prompt dismissed part way changes nothing, and that every refusal of the core's is a plain failure.
import { BundleChain, type LineAct, PlatformDevice, type Rotation, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OnLine } from "../people/own-line.ts";
import { memoryStore } from "../platform/device-store.ts";
import { createRecovery } from "../recovery/recovery.ts";
import { AppDevice } from "./app-device.ts";
import { type FakeKeysOptions, fakeKeys } from "./test-keys.ts";
import { isUpdateRequired, noteChainRefusal, resetUpdateRequiredForTests } from "./update-required.ts";

const NOW = Date.UTC(2026, 10, 24, 12, 0, 0);
const cachedModule = await loadModule();
const STATEMENT = Uint8Array.of(0x51, 1);
const HANDOFF = Uint8Array.of(0x52, 2);
const CARD = Uint8Array.of(0x53, 3);
const WRAP = Uint8Array.of(7, 7, 7);
/** A served line as an act is given it: its bytes are the core's to check, and the core's check is stood in for. */
const LINE: OnLine = { statements: [Uint8Array.of(0x50, 0)], here: true };
const ELSEWHERE: OnLine = { ...LINE, here: false };
/** The core's call that makes a head with its `set` statement, by name, for the stand-ins. */
// biome-ignore lint/security/noSecrets: a method's name, which the rule reads as a secret for its mixed case.
const ON_LINE = "signHeadOnLine" as const;

afterEach(() => {
  vi.restoreAllMocks();
  resetUpdateRequiredForTests();
});

/** A phone on its own account, its keys the platform's; `native` stands in for a native core's answer to the call that says it rotates. */
async function phone(options: FakeKeysOptions & { native?: boolean } = {}) {
  const instance = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
  const keys = fakeKeys(options);
  const store = memoryStore();
  const clock = { now: NOW };
  const device = await AppDevice.open(store, "staging", { now: () => clock.now, crypto: async () => instance, keys });
  if (options.native !== false) {
    vi.spyOn(SyloCrypto.prototype, "recoveryKey").mockReturnValue({ ok: false, code: "invalid_words" });
  }
  /** A real head of this device's at the place after its last: what stands in for the head a native call would make. */
  const nextHead = (scope = "logins"): Uint8Array => {
    clock.now += 1000;
    const added = device.headAddingEpoch(scope);
    if (added === undefined) {
      throw new Error("no head to stand in");
    }
    return added.head;
  };
  /** The same phone after the app was started again: a new instance, from what the store and the keys kept. */
  const reopen = async (): Promise<AppDevice> => {
    const again = await AppDevice.reopen(store, "staging", { now: () => clock.now, crypto: async () => instance, keys });
    if (again === undefined) {
      throw new Error("the phone didn't open again");
    }
    return again;
  };
  return { instance, keys, store, clock, device, nextHead, reopen };
}

/** Your Sylo's side: an activation in a core instance of its own, holding the account's chain. */
function syloOn(heads: readonly Uint8Array[]) {
  const sylo = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
  const opened = sylo.openChain({ heads: [...heads], pinned: null });
  if (!opened.ok) {
    throw new Error(opened.code);
  }
  return { sylo, chain: opened.chain, activation: sylo.createActivation() };
}

const bytes = (text: string | undefined): Uint8Array => decodeBase64url(text ?? "") ?? new Uint8Array();

describe("the scope peers in what a device signs", () => {
  /** A phone whose chain lists a `peers` epoch, as the look at start adds one. */
  async function withPeers(options: FakeKeysOptions = {}) {
    const p = await phone(options);
    const added = p.device.headAddingEpoch("peers");
    await added?.keep();
    return p;
  }

  it("a build with the switch off signs no sub-intent that names it, and a session never names it", async () => {
    const p = await withPeers();
    const { sylo, activation } = syloOn(p.device.devices().heads());
    const key = encodeBase64url(activation.keyObject);
    expect(await p.device.signer().subIntent?.(key, "peers", undefined, "open")).toBeUndefined();
    expect(await p.device.signer().subIntent?.(key, "peers", undefined, "send")).toBeUndefined();
    const session = await p.device.signer(undefined, undefined, { peers: true }).session(key);
    const decoded = sylo.decodeObject("intent", bytes(session?.intent));
    expect(decoded.ok && JSON.stringify(decoded.object.scopes)).not.toContain("peers");
    expect(decoded.ok && decoded.object.kind).toBe("session");
  });

  it("with it on: a sub-intent that names peers alone, for a minute, which your Sylo's activation opens", async () => {
    const p = await withPeers();
    const { sylo, chain, activation } = syloOn(p.device.devices().heads());
    const key = encodeBase64url(activation.keyObject);
    const frame = await p.device.signer(undefined, undefined, { peers: true }).subIntent?.(key, "peers", undefined, "open");
    const decoded = sylo.decodeObject("intent", bytes(frame?.intent));
    expect(decoded.ok && decoded.object).toMatchObject({ kind: "sub", scopes: [{ scope: "peers", epoch: 1 }], nbf: p.clock.now, exp: p.clock.now + 60_000 });
    expect(activation.openIntentKeys({ chain, intent: bytes(frame?.intent), now: p.clock.now, sealed: bytes(frame?.sealedKeys) })).toMatchObject({
      ok: true,
      kind: "sub",
      role: "background",
      released: [{ scope: "peers", epoch: 1 }],
    });
    // signed silently, with the background key: nobody is asked
    expect(p.keys.prompts).toEqual([]);
  });

  it("at most one in ten minutes, however often it is asked for", async () => {
    const p = await withPeers();
    const { activation } = syloOn(p.device.devices().heads());
    const key = encodeBase64url(activation.keyObject);
    const signer = p.device.signer(undefined, undefined, { peers: true });
    expect(await signer.subIntent?.(key, "peers", undefined, "open")).toBeDefined();
    p.clock.now += 599_999;
    expect(await signer.subIntent?.(key, "peers", undefined, "open")).toBeUndefined();
    // another signer of the same device shares the limit: it is the device's
    expect(await p.device.signer(undefined, undefined, { peers: true }).subIntent?.(key, "peers", undefined, "open")).toBeUndefined();
    p.clock.now += 1;
    expect(await signer.subIntent?.(key, "peers", undefined, "open")).toBeDefined();
  });

  it("the ten minutes outlast the app: started again, the phone still waits them out", async () => {
    const p = await withPeers();
    const { activation } = syloOn(p.device.devices().heads());
    const key = encodeBase64url(activation.keyObject);
    expect(await p.device.signer(undefined, undefined, { peers: true }).subIntent?.(key, "peers", undefined, "open")).toBeDefined();
    p.clock.now += 60_000;
    const again = await p.reopen();
    expect(await again.signer(undefined, undefined, { peers: true }).subIntent?.(key, "peers", undefined, "open")).toBeUndefined();
    p.clock.now += 540_000;
    expect(await again.signer(undefined, undefined, { peers: true }).subIntent?.(key, "peers", undefined, "open")).toBeDefined();
  });

  it("a clock set back buys nothing: the wait counts from the new now", async () => {
    const p = await withPeers();
    const { activation } = syloOn(p.device.devices().heads());
    const key = encodeBase64url(activation.keyObject);
    const signer = p.device.signer(undefined, undefined, { peers: true });
    expect(await signer.subIntent?.(key, "peers", undefined, "open")).toBeDefined();
    // a minute back: the `peers` epoch is still current then, so only the wait says no
    p.clock.now -= 60_000;
    expect(await signer.subIntent?.(key, "peers", undefined, "open")).toBeUndefined();
    p.clock.now += 599_999;
    expect(await signer.subIntent?.(key, "peers", undefined, "open")).toBeUndefined();
    p.clock.now += 1;
    expect(await signer.subIntent?.(key, "peers", undefined, "open")).toBeDefined();
  });

  it("two asks at once sign one", async () => {
    const p = await withPeers();
    const { activation } = syloOn(p.device.devices().heads());
    const key = encodeBase64url(activation.keyObject);
    const signer = p.device.signer(undefined, undefined, { peers: true });
    const both = await Promise.all([signer.subIntent?.(key, "peers", undefined, "open"), signer.subIntent?.(key, "peers", undefined, "open")]);
    expect(both.filter((each) => each !== undefined)).toHaveLength(1);
  });

  it("a request with no reason, or one it doesn't know, is signed for by nobody, and takes no one's turn", async () => {
    const p = await withPeers();
    const { activation } = syloOn(p.device.devices().heads());
    const key = encodeBase64url(activation.keyObject);
    const signer = p.device.signer(undefined, undefined, { peers: true });
    signer.peers?.front(true);
    signer.peers?.acted();
    expect(await signer.subIntent?.(key, "peers")).toBeUndefined();
    expect(await signer.subIntent?.(key, "peers", undefined, "use" as "send")).toBeUndefined();
    expect(p.keys.prompts).toEqual([]);
    expect(await signer.subIntent?.(key, "peers", undefined, "send")).toBeDefined();
    expect(await signer.subIntent?.(key, "peers", undefined, "open")).toBeDefined();
  });

  it("neither reason spends the other's time, and the person's own message is answered at once, before and after a restart", async () => {
    const p = await withPeers();
    const { activation } = syloOn(p.device.devices().heads());
    const key = encodeBase64url(activation.keyObject);
    const signer = p.device.signer(undefined, undefined, { peers: true });
    expect(await signer.subIntent?.(key, "peers", undefined, "send")).toBeDefined();
    expect(await signer.subIntent?.(key, "peers", undefined, "open")).toBeDefined();
    p.clock.now += 1000;
    expect(await signer.subIntent?.(key, "peers", undefined, "send")).toBeUndefined();
    signer.peers?.acted();
    expect(await signer.subIntent?.(key, "peers", undefined, "open")).toBeUndefined();
    expect(await signer.subIntent?.(key, "peers", undefined, "send")).toBeDefined();
    p.clock.now += 1000;
    const again = (await p.reopen()).signer(undefined, undefined, { peers: true });
    expect(await again.subIntent?.(key, "peers", undefined, "send")).toBeUndefined();
    again.peers?.acted();
    expect(await again.subIntent?.(key, "peers", undefined, "send")).toBeDefined();
  });

  it("the one time an earlier build kept counts for both", async () => {
    const p = await withPeers();
    const { activation } = syloOn(p.device.devices().heads());
    const key = encodeBase64url(activation.keyObject);
    await p.store.set(`sylo.peers.sub.${encodeBase64url(p.device.account())}`, String(p.clock.now - 60_000));
    const signer = p.device.signer(undefined, undefined, { peers: true });
    expect(await signer.subIntent?.(key, "peers", undefined, "send")).toBeUndefined();
    expect(await signer.subIntent?.(key, "peers", undefined, "open")).toBeUndefined();
    p.clock.now += 540_000;
    expect(await signer.subIntent?.(key, "peers", undefined, "send")).toBeDefined();
  });

  it("none while the chain lists no peers epoch, and the other scopes are signed as they were", async () => {
    const p = await phone();
    const { activation } = syloOn([p.device.genesis]);
    const key = encodeBase64url(activation.keyObject);
    const signer = p.device.signer(undefined, undefined, { peers: true });
    expect(await signer.subIntent?.(key, "peers", undefined, "open")).toBeUndefined();
    expect(await signer.subIntent?.(key, "profile")).toBeDefined();
    // one that was not signed starts no ten minutes
    const added = p.device.headAddingEpoch("peers");
    await added?.keep();
    expect(await signer.subIntent?.(key, "peers", undefined, "open")).toBeDefined();
  });
});

describe("a served line, checked before anything is signed on it", () => {
  it.each(["line_mismatch", "line_broken", "stale_line", "unknown_key", "bad_signature", "too_large"])("the core's %s is a plain failure", async (code) => {
    const p = await phone();
    vi.spyOn(BundleChain.prototype, "verifyOwnLine").mockReturnValue({ ok: false, code });
    expect(p.device.checkLine(LINE.statements)).toEqual({ ok: false, code });
  });

  it("a core that throws is a failure too, never a crash, and no statement at all is stale_line", async () => {
    const p = await phone();
    vi.spyOn(BundleChain.prototype, "verifyOwnLine").mockImplementation(() => {
      throw new TypeError("no such call");
    });
    expect(p.device.checkLine(LINE.statements)).toMatchObject({ ok: false, code: expect.stringMatching(/^threw:/) });
    expect(p.device.checkLine([])).toEqual({ ok: false, code: "stale_line" });
  });

  /** A line the core passes, whose statement 0 says `key` signed it at `at`. */
  function passing(key: unknown, at = NOW - 1000) {
    vi.spyOn(BundleChain.prototype, "verifyOwnLine").mockReturnValue({ ok: true, n: 0, line: new Uint8Array(32), replaced: false });
    const decode = SyloCrypto.prototype.decodeObject;
    vi.spyOn(SyloCrypto.prototype, "decodeObject").mockImplementation(function (this: SyloCrypto, type, object) {
      return type === "peer-line" ? { ok: true, object: { at, key }, id: new Uint8Array(32).fill(4), sig: new Uint8Array() } : decode.call(this, type, object);
    } as typeof decode);
  }

  it("says whether statement 0's signer is one the chain trusts now: the phone's own trusted key is, a stranger's isn't", async () => {
    const p = await phone();
    const own = p.keys.publicKey([...p.keys.made].find(([, purpose]) => purpose === "biometric")?.[0] ?? "");
    passing({ alg: "es256", pk: own });
    expect(p.device.checkLine(LINE.statements)).toMatchObject({ ok: true, now: p.clock.now, first: { at: NOW - 1000, current: true } });
    vi.restoreAllMocks();
    passing({ alg: "es256", pk: fakeKeys().publicKey("none") ?? Uint8Array.of(4, ...new Uint8Array(64).fill(7)) });
    expect(p.device.checkLine(LINE.statements)).toMatchObject({ ok: true, first: { current: false } });
    vi.restoreAllMocks();
    // the identity key signs only on a chain whose trusted set is empty, which this one's isn't
    passing({ alg: "ed25519", pk: p.device.identity });
    expect(p.device.checkLine(LINE.statements)).toMatchObject({ ok: true, first: { current: false } });
    vi.restoreAllMocks();
    passing("no key at all");
    expect(p.device.checkLine(LINE.statements)).toMatchObject({ ok: true, first: { current: false } });
  });

  it("on a chain with no trusted signer, the identity key is the current one", async () => {
    const p = await phone({ biometrics: "not-enrolled" });
    passing({ alg: "ed25519", pk: p.device.identity });
    expect(p.device.checkLine(LINE.statements)).toMatchObject({ ok: true, first: { current: true } });
    vi.restoreAllMocks();
    passing({ alg: "ed25519", pk: new Uint8Array(32).fill(1) });
    expect(p.device.checkLine(LINE.statements)).toMatchObject({ ok: true, first: { current: false } });
  });

  it("the check is asked with the whole line as held, nothing new, and no clock", async () => {
    const p = await phone();
    const asked = vi.spyOn(BundleChain.prototype, "verifyOwnLine").mockReturnValue({ ok: false, code: "line_mismatch" });
    p.device.checkLine(LINE.statements);
    expect(asked).toHaveBeenCalledWith({ held: LINE.statements, statements: [], now: null });
  });

  it("saving recovery words on an account that has a line has the device itself check it, and the words go on to be signed", async () => {
    const p = await phone();
    const own = p.keys.publicKey([...p.keys.made].find(([, purpose]) => purpose === "biometric")?.[0] ?? "");
    passing({ alg: "es256", pk: own });
    const checks: unknown[] = [];
    const sign = vi.spyOn(p.device, "signRecoveryCommit").mockResolvedValue({ ok: false, code: "cancelled" });
    const recovery = createRecovery({
      target: {
        origin: "https://api.example.com",
        backendToken: async () => "token",
        fetch: async () => Response.json({ heads: p.device.devices().heads().map(encodeBase64url) }),
      },
      devices: { current: async () => p.device, join: async () => ({ ok: false, code: "unused" }), joined: async () => undefined },
      platform: "ios",
      commits: true,
      // as the app takes it (own-line.ts): the line is used only once the device's own check passed
      takeLine: async (device) => {
        const checked = device.checkLine(LINE.statements);
        checks.push(checked);
        const line = { statements: LINE.statements, here: true };
        return checked.ok ? { ok: true, line, card: undefined } : { ok: false, code: checked.code, plain: { ...line, statements: [] } };
      },
    });
    await (await recovery.show())?.save();
    expect(checks).toEqual([expect.objectContaining({ ok: true })]);
    expect(sign).toHaveBeenCalledOnce();
  });
});

describe("the first statement", () => {
  function standIns() {
    const asked = vi.spyOn(SyloCrypto.prototype, "firstLineMembers").mockReturnValue({ ok: true, members: { step: "first" } });
    const prepare = PlatformDevice.prototype.prepare;
    // the body the core prepared for these members; `finish` takes only that body, with a signature, as the core does
    const prepared = Uint8Array.of(1, 1, 1);
    vi.spyOn(PlatformDevice.prototype, "prepare").mockImplementation(function (this: PlatformDevice, type, members, role) {
      return type === "peer-line" ? { ok: true, body: prepared, message: Uint8Array.of(2) } : prepare.call(this, type, members, role);
    });
    const finish = PlatformDevice.prototype.finish;
    const finished = vi.spyOn(PlatformDevice.prototype, "finish").mockImplementation(function (this: PlatformDevice, input) {
      if (input.type !== "peer-line") {
        return finish.call(this, input);
      }
      return input.body === prepared && input.signature.length > 8 ? { ok: true, signed: STATEMENT } : { ok: false, code: "bad_signature" };
    });
    const identity = vi.spyOn(SyloCrypto.prototype, "signLineStatement").mockReturnValue({ ok: true, statement: STATEMENT });
    return { asked, finished, identity };
  }

  it("is signed by the phone's trusted biometric key, after one check", async () => {
    const p = await phone();
    const s = standIns();
    expect(p.device.lineSigner()).toBe("biometric");
    expect(await p.device.firstStatement({}, "Confirm")).toEqual({ ok: true, statement: STATEMENT });
    expect(p.keys.prompts).toEqual(["Confirm"]);
    expect(s.finished).toHaveBeenCalledWith(expect.objectContaining({ type: "peer-line", role: "biometric" }));
    expect(s.identity).not.toHaveBeenCalled();
    expect(s.asked.mock.calls[0]?.[0]).not.toHaveProperty("replaces");
  });

  it("a line started over passes the statement 0 it replaces", async () => {
    const p = await phone();
    const s = standIns();
    await p.device.firstStatement({ replaces: Uint8Array.of(8) }, "Confirm");
    expect(s.asked.mock.calls[0]?.[0]).toMatchObject({ replaces: Uint8Array.of(8), at: p.clock.now });
  });

  it("on a chain with no trusted signer the identity key signs, and nobody is asked", async () => {
    const p = await phone();
    const s = standIns();
    const state = BundleChain.prototype.state;
    vi.spyOn(BundleChain.prototype, "state").mockImplementation(function (this: BundleChain) {
      return { ...state.call(this), trusted: [], recovery: null };
    });
    expect(p.device.lineSigner()).toBe("identity");
    expect(await p.device.firstStatement({}, "Confirm")).toEqual({ ok: true, statement: STATEMENT });
    expect(p.keys.prompts).toEqual([]);
    expect(s.identity).toHaveBeenCalledTimes(1);
  });

  it("a chain that trusts only a signer this device doesn't hold gets none here: the words are never asked for", async () => {
    const p = await phone();
    const s = standIns();
    const state = BundleChain.prototype.state;
    vi.spyOn(BundleChain.prototype, "state").mockImplementation(function (this: BundleChain) {
      return { ...state.call(this), trusted: [], recovery: new Uint8Array(32).fill(3) };
    });
    expect(p.device.lineSigner()).toBe("none");
    expect(await p.device.firstStatement({}, "Confirm")).toEqual({ ok: false, code: "no_signer" });
    expect(s.asked).not.toHaveBeenCalled();
  });

  it.each(["cancelled", "invalidated"] as const)("a check that was %s signs nothing", async (check) => {
    const p = await phone({ checks: [check] });
    standIns();
    expect(await p.device.firstStatement({}, "Confirm")).toMatchObject({ ok: false });
  });

  it("a core without the calls (the WebAssembly module, a phone's older binary) makes none, and no card", async () => {
    const p = await phone({ native: false });
    expect(p.device.lineSigner()).toBe("none");
    expect(await p.device.firstStatement({}, "Confirm")).toEqual({ ok: false, code: "unavailable_here" });
    expect(p.device.peerCard()).toEqual({ ok: false, code: "unavailable_here" });
  });
});

describe("the card", () => {
  it("is made for the current peers epoch and checked against the device's own chain before it goes anywhere", async () => {
    const p = await phone();
    const added = p.device.headAddingEpoch("peers");
    await added?.keep();
    const made = vi.spyOn(PlatformDevice.prototype, "peerCard").mockReturnValue({ ok: true, card: CARD });
    const checked = vi
      .spyOn(BundleChain.prototype, "verifyOwnCard")
      .mockReturnValue({ ok: true, account: p.device.account(), epoch: 1, kid: Uint8Array.of(1), spk: Uint8Array.of(2) });
    expect(p.device.peerCard()).toEqual({ ok: true, card: CARD, epoch: 1 });
    expect(made.mock.calls[0]?.[0]).toMatchObject({ epoch: 1 });
    expect(checked).toHaveBeenCalledWith(CARD);
    // a card the chain doesn't bear out is no card
    checked.mockReturnValue({ ok: false, code: "key_mismatch" });
    expect(p.device.peerCard()).toEqual({ ok: false, code: "key_mismatch" });
    expect(p.device.cardEpoch(CARD)).toBeUndefined();
  });

  it("none while the chain lists no peers epoch", async () => {
    const p = await phone();
    const made = vi.spyOn(PlatformDevice.prototype, "peerCard").mockReturnValue({ ok: true, card: CARD });
    expect(p.device.peerCard().ok).toBe(false);
    expect(made).not.toHaveBeenCalled();
  });
});

describe("putting recovery words on record, on an account that has a line", () => {
  const Kid = new Uint8Array(32).fill(7);

  /** A phone and the words' calls stood in for; the head the on-line call holds back is a real head of this device's. */
  async function committing(options: FakeKeysOptions & { refuses?: string; byWords?: boolean } = {}) {
    const p = await phone(options);
    const made = p.device.recoveryWords();
    if (made === undefined) {
      throw new Error("no words");
    }
    const head = p.nextHead();
    vi.spyOn(SyloCrypto.prototype, "recoveryKey").mockReturnValue({ ok: true, pk: new Uint8Array(32).fill(3), kid: Kid });
    vi.spyOn(SyloCrypto.prototype, "membersDigest").mockReturnValue({ ok: true, digest: new Uint8Array(32).fill(1) });
    vi.spyOn(SyloCrypto.prototype, "recoveryStatement").mockReturnValue({ ok: true, statement: Uint8Array.of(5) });
    const prepare = PlatformDevice.prototype.prepare;
    vi.spyOn(PlatformDevice.prototype, "prepare").mockImplementation(function (this: PlatformDevice, type, members, role) {
      return type === "trust" ? { ok: true, body: Uint8Array.of(1), message: Uint8Array.of(2) } : prepare.call(this, type, members, role);
    });
    const finish = PlatformDevice.prototype.finish;
    // what the act asked this device's key to sign, and the statement that key's signature finishes
    const asked = { body: Uint8Array.of(3), message: Uint8Array.of(4) };
    const Signed = Uint8Array.of(6);
    vi.spyOn(PlatformDevice.prototype, "finish").mockImplementation(function (this: PlatformDevice, input) {
      if (input.type === "trust") {
        return { ok: true, signed: Uint8Array.of(8) };
      }
      if (input.type === "peer-line") {
        // only the body the act gave, with a signature
        return input.body === asked.body && input.signature.length > 8 ? { ok: true, signed: Signed } : { ok: false, code: "bad_signature" };
      }
      return finish.call(this, input);
    });
    const dropped = { count: 0 };
    const act = {
      drop: () => {
        dropped.count += 1;
      },
    } as unknown as LineAct;
    const begun = vi
      .spyOn(PlatformDevice.prototype, ON_LINE)
      .mockImplementation(() =>
        options.refuses === undefined
          ? { ok: true, act, members: {}, signer: Kid, statement: options.byWords === true ? null : asked }
          : { ok: false, code: options.refuses },
      );
    // as the core: only this act, finished with its own signer's statement, or with the words when they are its signer
    const finished = vi.spyOn(SyloCrypto.prototype, "finishLineAct").mockImplementation((input) => {
      if (input.act !== act) {
        return { ok: false, code: "line_mismatch" };
      }
      const isOwn = options.byWords === true ? input.words === made.words : input.statement === Signed;
      return isOwn ? { ok: true, head, statement: STATEMENT } : { ok: false, code: "unknown_key" };
    });
    const plain = vi.spyOn(PlatformDevice.prototype, "signHead");
    return { ...p, words: made, head, begun, finished, plain, dropped };
  }

  it("the head is made through the on-line call and comes with its statement: one check covers both signatures where the platform allows", async () => {
    const c = await committing();
    const signed = await c.device.signRecoveryCommit(c.words, "Confirm", LINE);
    expect(signed).toMatchObject({ ok: true, head: c.head, line: STATEMENT });
    expect(c.begun.mock.calls[0]?.[0]).toMatchObject({ line: LINE.statements });
    expect(c.finished.mock.calls[0]?.[0]).toMatchObject({ statement: Uint8Array.of(6) });
    expect(c.finished.mock.calls[0]?.[0]).not.toHaveProperty("words");
    // no bare head was ever made
    expect(c.plain).not.toHaveBeenCalled();
    expect(c.keys.prompts).toEqual(["Confirm"]);
  });

  it("where the words are the head's own signer, they finish the act, and the key is asked once", async () => {
    const c = await committing({ byWords: true });
    expect(await c.device.signRecoveryCommit(c.words, "Confirm", LINE)).toMatchObject({ ok: true, line: STATEMENT });
    expect(c.finished.mock.calls[0]?.[0]).toMatchObject({ words: c.words.words });
    expect(c.keys.prompts).toEqual(["Confirm"]);
  });

  it("a platform whose check covers one signature asks a second time for the statement", async () => {
    const c = await committing({ holds: false });
    expect((await c.device.signRecoveryCommit(c.words, "Confirm", LINE)).ok).toBe(true);
    expect(c.keys.prompts).toEqual(["Confirm", "Confirm"]);
  });

  it("the second prompt dismissed ends it with the act dropped: no head, nothing to send", async () => {
    const c = await committing({ holds: false, checks: ["pass", "cancelled"] });
    expect(await c.device.signRecoveryCommit(c.words, "Confirm", LINE)).toEqual({ ok: false, code: "cancelled" });
    expect(c.dropped.count).toBe(1);
    expect(c.finished).not.toHaveBeenCalled();
    expect(c.plain).not.toHaveBeenCalled();
  });

  it.each(["line_mismatch", "stale_line", "line_broken"])(
    "the core's %s for the served line is a plain failure, with nothing signed after it",
    async (code) => {
      const c = await committing({ refuses: code });
      expect(await c.device.signRecoveryCommit(c.words, "Confirm", LINE)).toEqual({ ok: false, code });
      expect(c.finished).not.toHaveBeenCalled();
      expect(c.plain).not.toHaveBeenCalled();
    },
  );

  it("a place that signs no line statement says to use the phone, before anything is asked", async () => {
    const c = await committing();
    expect(await c.device.signRecoveryCommit(c.words, "Confirm", ELSEWHERE)).toEqual({ ok: false, code: "use_phone" });
    expect(c.keys.prompts).toEqual([]);
    expect(c.begun).not.toHaveBeenCalled();
  });

  it("a line that wasn't taken makes no commitment: there is no statement to make it with, and nobody is asked", async () => {
    const c = await committing();
    const untaken = { statements: [], here: true, untaken: "line_swapped" };
    expect(await c.device.signRecoveryCommit(c.words, "Confirm", untaken)).toEqual({ ok: false, code: "line_swapped" });
    expect(c.keys.prompts).toEqual([]);
    expect(c.plain).not.toHaveBeenCalled();
  });

  it("with no line, or none read, the head is made as it always was", async () => {
    const c = await committing();
    vi.spyOn(PlatformDevice.prototype, "signHead").mockReturnValue({ ok: true, head: c.head });
    for (const line of [undefined, { statements: [], here: true }]) {
      const signed = await c.device.signRecoveryCommit(c.words, "Confirm", line);
      expect(signed).toMatchObject({ ok: true, head: c.head });
      expect(signed).not.toHaveProperty("line");
    }
    expect(c.begun).not.toHaveBeenCalled();
  });
});

describe("a rotation of an account that has a line", () => {
  /** The core's rotation calls stood in for: the rotate statement, then the head held back while its handoff waits for the same key. */
  async function rotating(options: FakeKeysOptions & { byWords?: boolean; noHandoff?: boolean } = {}) {
    const p = await phone(options);
    const head = p.nextHead();
    const drops = { begun: 0, held: 0 };
    const begun = vi.spyOn(PlatformDevice.prototype, "beginRotation").mockImplementation(() => ({
      ok: true,
      rotation: {
        drop: () => {
          drops.begun += 1;
        },
      } as unknown as Rotation,
      digest: new Uint8Array(32),
      statement: options.byWords === true ? null : { body: Uint8Array.of(1), message: Uint8Array.of(2) },
    }));
    const made = (from: PlatformDevice) => {
      const created = p.instance.createDevice({ keys: from.info().keys.map(({ role, pk }) => ({ role, pk })) });
      if (!created.ok) {
        throw new Error(created.code);
      }
      return {
        head,
        handoff: options.noHandoff === true ? null : HANDOFF,
        card: options.noHandoff === true ? null : CARD,
        wrap: WRAP,
        words: null,
        device: created.device,
      };
    };
    const held = vi.spyOn(PlatformDevice.prototype, "holdRotation").mockImplementation(function (this: PlatformDevice, input) {
      if (options.byWords !== true && (input.statement?.signature.length ?? 0) < 8) {
        // as the core: a `biometric` authority's rotation is finished only with its rotate statement's signature
        return { ok: false, code: "statement_missing" };
      }
      return options.byWords === true
        ? { ok: true, held: null, handoff: null, made: made(this) }
        : {
            ok: true,
            held: {
              drop: () => {
                drops.held += 1;
              },
            } as unknown as Rotation,
            handoff: { body: Uint8Array.of(3), message: Uint8Array.of(4) },
            made: null,
          };
    });
    const handed = vi.spyOn(PlatformDevice.prototype, "finishHandoff").mockImplementation(function (this: PlatformDevice) {
      return { ok: true, ...made(this) };
    });
    const bare = vi.spyOn(PlatformDevice.prototype, "finishRotation");
    const turning = p.device.rotating();
    if (turning === undefined) {
      throw new Error("a phone's device with no rotation");
    }
    const vault = [...p.keys.blobs.keys()].find((name) => name.startsWith("sylo.vault.")) ?? "";
    const about = (): Record<string, unknown> | undefined => {
      const kept = p.keys.blobs.get(`${vault}.next`);
      if (kept === undefined) {
        return undefined;
      }
      const length = new DataView(kept.buffer, kept.byteOffset).getUint32(4);
      return JSON.parse(new TextDecoder().decode(kept.subarray(8, 8 + length))) as Record<string, unknown>;
    };
    return { ...p, head, turning, begun, held, handed, bare, drops, about };
  }
  const Plan = { authority: "biometric", newWords: true, line: LINE } as const;

  it("the same key signs the rotate statement and the handoff under one check, and the handoff and the card are kept with the new key before anything is sent", async () => {
    const r = await rotating();
    const made = await r.turning.begin(Plan, "Confirm");
    expect(made).toEqual({ ok: true, head: r.head, wrap: WRAP, words: undefined, handoff: HANDOFF, card: CARD });
    expect(r.begun.mock.calls[0]?.[0]).toMatchObject({ line: LINE.statements });
    expect(r.keys.prompts).toEqual(["Confirm"]);
    // the head never came out without its handoff
    expect(r.bare).not.toHaveBeenCalled();
    expect(r.about()).toMatchObject({ head: encodeBase64url(r.head), handoff: encodeBase64url(HANDOFF), card: encodeBase64url(CARD) });
    expect(await r.turning.pending()).toEqual({ head: r.head, wrap: WRAP, stage: "made", handoff: HANDOFF, card: CARD });
  });

  it("a platform whose check covers one signature asks a second time for the handoff", async () => {
    const r = await rotating({ holds: false });
    expect((await r.turning.begin(Plan, "Confirm")).ok).toBe(true);
    expect(r.keys.prompts).toEqual(["Confirm", "Confirm"]);
  });

  it("the second prompt dismissed ends the rotation: the held head is dropped, and no new key is kept", async () => {
    const r = await rotating({ holds: false, checks: ["pass", "cancelled"] });
    expect(await r.turning.begin(Plan, "Confirm")).toEqual({ ok: false, code: "cancelled" });
    expect(r.drops.held).toBe(1);
    expect(r.handed).not.toHaveBeenCalled();
    expect(r.about()).toBeUndefined();
    expect(await r.turning.pending()).toBeUndefined();
  });

  it("the first prompt dismissed makes no head at all", async () => {
    const r = await rotating({ checks: ["cancelled"] });
    expect(await r.turning.begin(Plan, "Confirm")).toEqual({ ok: false, code: "cancelled" });
    expect(r.held).not.toHaveBeenCalled();
    expect(r.drops.begun).toBe(1);
    expect(r.about()).toBeUndefined();
  });

  it("the words sign both in the core, and nobody is asked", async () => {
    const r = await rotating({ byWords: true });
    const made = await r.turning.begin({ authority: "words", words: "the words", line: LINE }, "Confirm");
    expect(made).toMatchObject({ ok: true, handoff: HANDOFF, card: CARD });
    expect(r.keys.prompts).toEqual([]);
    expect(r.handed).not.toHaveBeenCalled();
  });

  it("a rotation on a line that came out with no handoff is kept nowhere", async () => {
    const r = await rotating({ byWords: true, noHandoff: true });
    expect(await r.turning.begin({ authority: "words", words: "the words", line: LINE }, "Confirm")).toEqual({ ok: false, code: "line_missing" });
    expect(r.about()).toBeUndefined();
  });

  it("a place that signs no handoff says to use the phone, and the core is never asked", async () => {
    const r = await rotating();
    expect(await r.turning.begin({ ...Plan, line: ELSEWHERE }, "Confirm")).toEqual({ ok: false, code: "use_phone" });
    expect(r.begun).not.toHaveBeenCalled();
    expect(r.keys.prompts).toEqual([]);
  });

  it("with no line, or none read, the rotation is made as it always was: one signature, no handoff, no card", async () => {
    const r = await rotating();
    vi.spyOn(PlatformDevice.prototype, "finishRotation").mockImplementation(function (this: PlatformDevice) {
      const created = r.instance.createDevice({ keys: this.info().keys.map(({ role, pk }) => ({ role, pk })) });
      if (!created.ok) {
        throw new Error(created.code);
      }
      return { ok: true, head: r.head, handoff: null, card: null, wrap: WRAP, words: null, device: created.device };
    });
    expect(await r.turning.begin({ authority: "biometric", newWords: true, line: { statements: [], here: true } }, "Confirm")).toEqual({
      ok: true,
      head: r.head,
      wrap: WRAP,
      words: undefined,
    });
    expect(r.begun.mock.calls[0]?.[0]).not.toHaveProperty("line");
    expect(r.held).not.toHaveBeenCalled();
    expect(r.keys.prompts).toEqual(["Confirm"]);
    expect(r.about()).not.toHaveProperty("handoff");
    expect(await r.turning.pending()).toEqual({ head: r.head, wrap: WRAP, stage: "made", newWords: undefined });
  });

  it("a kept handoff that doesn't read is never taken for none: its head would go without its statement", async () => {
    const r = await rotating();
    await r.turning.begin(Plan, "Confirm");
    const vault = [...r.keys.blobs.keys()].find((name) => name.endsWith(".next")) ?? "";
    const kept = r.keys.blobs.get(vault) ?? new Uint8Array();
    const length = new DataView(kept.buffer, kept.byteOffset).getUint32(4);
    const about = { ...(JSON.parse(new TextDecoder().decode(kept.subarray(8, 8 + length))) as object), handoff: "not base64url!" };
    const text = new TextEncoder().encode(JSON.stringify(about));
    const again = new Uint8Array(8 + text.length + kept.length - 8 - length);
    again.set(kept.subarray(0, 4), 0);
    new DataView(again.buffer).setUint32(4, text.length);
    again.set(text, 8);
    again.set(kept.subarray(8 + length), 8 + text.length);
    r.keys.blobs.set(vault, again);
    await expect(r.turning.pending()).rejects.toMatchObject({ code: "rotation_unread" });
  });
});

describe("a phone that joins with the recovery words, on an account that has a line", () => {
  const Kid = new Uint8Array(32).fill(7);

  /** A join on a chain that commits a recovery key, the words' calls and the on-line call stood in for; what was signed, and how. */
  async function join(line: OnLine | undefined, options: { refuses?: string; finishes?: string; throws?: Error } = {}) {
    const first = await phone();
    const made = first.device.recoveryWords();
    if (made === undefined) {
      throw new Error("no words");
    }
    const state = BundleChain.prototype.state;
    vi.spyOn(BundleChain.prototype, "state").mockImplementation(function (this: BundleChain) {
      return { ...state.call(this), recovery: new Uint8Array(32).fill(3) };
    });
    const asked = vi.spyOn(SyloCrypto.prototype, "recoveryKey").mockReturnValue({ ok: true, pk: new Uint8Array(32).fill(3), kid: Kid });
    asked.mockClear();
    vi.spyOn(SyloCrypto.prototype, "membersDigest").mockReturnValue({ ok: true, digest: new Uint8Array(32).fill(1) });
    vi.spyOn(SyloCrypto.prototype, "recoveryStatement").mockReturnValue({ ok: true, statement: Uint8Array.of(5) });
    const plain = vi.spyOn(PlatformDevice.prototype, "signHead");
    const held = new Map<LineAct, Uint8Array>();
    // the on-line call, stood in for: a real head of the joining device's is held back until the words sign its statement
    const begun = vi.spyOn(PlatformDevice.prototype, ON_LINE).mockImplementation(function (this: PlatformDevice, input) {
      if (options.throws !== undefined) {
        throw options.throws;
      }
      if (options.refuses !== undefined) {
        return { ok: false, code: options.refuses };
      }
      // the head as it would be without the words' statements, which only a native core makes real ones of
      const { signers: _signers, trust: _trust, ...ext } = input.members.ext as Record<string, never>;
      const head = PlatformDevice.prototype.signHead.call(this, { ...input.members, ext });
      if (!head.ok) {
        return head;
      }
      const act = { drop: () => undefined } as unknown as LineAct;
      held.set(act, head.head);
      return { ok: true, act, members: {}, signer: Kid, statement: null };
    });
    const finished = vi.spyOn(SyloCrypto.prototype, "finishLineAct").mockImplementation((input) => {
      const head = held.get(input.act);
      if (options.finishes !== undefined) {
        return { ok: false, code: options.finishes };
      }
      // as the core: only an act it began, finished by the words that are its signer
      return head === undefined || input.words !== made.words ? { ok: false, code: "unknown_key" } : { ok: true, head, statement: STATEMENT };
    });
    const joined = await AppDevice.join(
      memoryStore(),
      "staging",
      { heads: [first.device.genesis], words: made.words, wrap: made.wrap, trust: true, ...(line === undefined ? {} : { line }) },
      { now: () => NOW, crypto: async () => first.instance, keys: fakeKeys() },
    );
    return { joined, asked, begun, finished, plain, words: made.words };
  }

  it("the words sign for its head and for the line's statement, and the head comes with that statement", async () => {
    const j = await join(LINE);
    expect(j.joined).toMatchObject({ ok: true, joining: { line: STATEMENT } });
    expect(j.begun.mock.calls[0]?.[0]).toMatchObject({ line: LINE.statements });
    expect(j.begun.mock.calls[0]?.[0].members.ext).toMatchObject({ signers: [Kid], trust: [Uint8Array.of(5)] });
    // the words finish the act: no key of the phone's is asked for anything
    expect(j.finished.mock.calls[0]?.[0]).toMatchObject({ words: j.words });
    expect(j.finished.mock.calls[0]?.[0]).not.toHaveProperty("statement");
  });

  it("a place that signs no line statement joins with a plain head: listed, not trusted, and the words sign nothing", async () => {
    const j = await join(ELSEWHERE);
    expect(j.joined.ok).toBe(true);
    expect(j.joined.ok && j.joined.joining.line).toBeUndefined();
    expect(j.begun).not.toHaveBeenCalled();
    expect(j.asked).not.toHaveBeenCalled();
    expect(JSON.stringify(j.plain.mock.calls.map((call) => Object.keys((call[0].ext as object | undefined) ?? {})))).not.toContain("trust");
  });

  it.each(["line_mismatch", "stale_line", "line_broken"])(
    "a served line the core refuses (%s) is that code: the join is not quietly made an untrusted one",
    async (code) => {
      const j = await join(LINE, { refuses: code });
      expect(j.joined).toEqual({ ok: false, code });
      expect(j.finished).not.toHaveBeenCalled();
      // no plain head was signed in its place
      expect(j.plain).not.toHaveBeenCalled();
    },
  );

  it("the words refused at the statement is a code too", async () => {
    const j = await join(LINE, { finishes: "unknown_key" });
    expect(j.joined).toEqual({ ok: false, code: "unknown_key" });
  });

  it("a core with no such call (the WebAssembly module, an older binary) joins with a plain head, as before", async () => {
    // how the crypto package says a call isn't there
    const missing = Object.assign(new Error("no operation `device.sign_head_on_line`"), { name: "SyloCryptoError" });
    const j = await join(LINE, { throws: missing });
    expect(j.joined.ok).toBe(true);
    expect(j.joined.ok && j.joined.joining.line).toBeUndefined();
  });

  it("any other throw is a failure, never a quiet plain join", async () => {
    const j = await join(LINE, { throws: new TypeError("something broke") });
    expect(j.joined).toEqual({ ok: false, code: "threw:TypeError" });
  });

  it("and so is any other error of the crypto package's own", async () => {
    const broken = Object.assign(new Error("this instance can't be used any more: out of memory"), { name: "SyloCryptoError" });
    const j = await join(LINE, { throws: broken });
    expect(j.joined).toMatchObject({ ok: false, code: "threw:SyloCryptoError" });
  });

  it("an account with no line joins as it always did", async () => {
    const j = await join({ statements: [], here: true });
    expect(j.joined.ok).toBe(true);
    expect(j.begun).not.toHaveBeenCalled();
    expect(j.joined.ok && j.joined.joining.line).toBeUndefined();
  });
});

describe("a core too old for a head that lists peers", () => {
  /** The bytes a head holds where it lists an epoch of `scope`: its `scope` member, as canonical CBOR writes it. */
  const naming = (scope: string): Uint8Array =>
    Uint8Array.of(0xa1, 0x65, ...new TextEncoder().encode("scope"), 0x60 + scope.length, ...new TextEncoder().encode(scope));

  it("says to update when it refuses such a head as invalid_object", () => {
    noteChainRefusal("invalid_object", { core: 2, heads: [Uint8Array.of(1), naming("peers")] });
    expect(isUpdateRequired()).toBe(true);
  });

  it("and a core that says no version is an older one", () => {
    noteChainRefusal("invalid_object", { core: undefined, heads: [naming("peers")] });
    expect(isUpdateRequired()).toBe(true);
  });

  it.each([
    ["a core that knows peers", "invalid_object", { core: 3, heads: [naming("peers")] }],
    ["a chain that names no peers", "invalid_object", { core: 2, heads: [naming("files"), naming("peer")] }],
    ["another refusal", "bad_signature", { core: 2, heads: [naming("peers")] }],
    ["a refusal with nothing said of the chain", "invalid_object", undefined],
  ])("%s is not that", (_name, code, met) => {
    noteChainRefusal(code, met);
    expect(isUpdateRequired()).toBe(false);
  });

  it("a real head that lists a peers epoch holds those bytes, and one that lists none doesn't", async () => {
    const p = await phone();
    noteChainRefusal("invalid_object", { core: 2, heads: [p.device.genesis] });
    expect(isUpdateRequired()).toBe(false);
    noteChainRefusal("invalid_object", { core: 2, heads: [p.device.genesis, p.device.headAddingEpoch("peers")?.head ?? new Uint8Array()] });
    expect(isUpdateRequired()).toBe(true);
  });
});
