// A phone's device whose keys the platform holds, against the real crypto core, with the phone's key module stood in for by Node's P-256
// keys (test-keys.ts): what the device keeps, what each path signs with which key, what a dismissed check or a missing one leaves, a second
// phone joining with the recovery words, and a phone that kept a dev device's file moving to the platform's keys.
import { DevDevice, SyloCrypto, SyloCryptoError } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import type { ApprovalSigned } from "../chat/approval.ts";
import { memoryStore } from "../platform/device-store.ts";
import { AppDevice, DeviceUnavailable } from "./app-device.ts";
import type { KeyPurpose, PlatformKeys } from "./key-store.ts";
import { SPARE_KEY, slotsOf } from "./shelf.ts";
import { type BackendAnswer, fakeBackend } from "./test-backend.ts";
import { type FakeKeys, fakeKeys } from "./test-keys.ts";

const NOW = Date.UTC(2026, 9, 12, 12, 0, 0);
/** The test timeout is only for a hang: a loaded runner must not be what trips it. */
const HANG_MS = 60_000;
/** How long the slow key takes to answer: the test sleeps it in real time, so it is far inside the timeout and far longer than a tick. */
const SLOW_ANSWER_MS = 400;
const ORIGIN = "https://api.example.com";
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const CARD = { schedule: { tz: "Europe/Lisbon", at: [420] }, scopes: ["core"] };

function approvalOf(signed: ApprovalSigned): Uint8Array {
  if (!signed.ok) {
    throw new Error(signed.reason);
  }
  return decodeBase64url(signed.approval) ?? new Uint8Array();
}

/** A phone's device, and your Sylo's side in an instance of its own holding the account's chain, and an action object to approve. */
async function phone(options: Parameters<typeof fakeKeys>[0] = {}) {
  const keys = fakeKeys(options);
  const store = memoryStore();
  const device = await AppDevice.open(store, "staging", { now: () => NOW, crypto, keys });
  const sylo = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
  const opened = sylo.openChain({ heads: [device.genesis], pinned: null });
  if (!opened.ok) {
    throw new Error(opened.code);
  }
  const encoded = sylo.encodeObject("action", {
    kind: "send",
    account: device.account(),
    run: "turn-1",
    idem: new Uint8Array(16).fill(3),
    connection: "test",
    to: ["ana@example.com"],
    text: "On my way.",
  });
  if (!encoded.ok) {
    throw new Error(encoded.code);
  }
  const verify = (approval: Uint8Array) =>
    opened.chain.verifyApproval({ approval, action: encoded.bytes, kind: "send", connection: "test", run: "turn-1", now: NOW + 1000, used: 0, since: null });
  return { keys, store, device, sylo, chain: opened.chain, action: encodeBase64url(encoded.bytes), verify };
}

describe("a phone's device with the platform's keys", () => {
  it("makes its keys in the platform, keeps only their tag and its heads in the store, and lists no dev device, so production takes it", async () => {
    const { keys, store, device } = await phone();
    expect([...keys.made.values()].sort()).toEqual(["background", "biometric", "passcode", "vault"]);
    const kept = JSON.parse((await store.get("sylo.device")) ?? "{}");
    expect(Object.keys(kept).sort()).toEqual(["heads", "level", "platform"]);
    expect(kept.level).toBe("secure-enclave");
    expect(keys.blobs.has(`sylo.vault.${kept.platform}`)).toBe(true);
    const production = SyloCrypto.instantiate(cachedModule, { environment: "production" });
    expect(production.openChain({ heads: [device.genesis], pinned: null }).ok).toBe(true);
  });

  it("names itself to the Mac's own host by its keys' tag and its newest head, and a dev device names nothing", async () => {
    const { store, device } = await phone();
    const kept = JSON.parse((await store.get("sylo.device")) ?? "{}");
    expect(device.hostDevice()).toEqual({ tag: kept.platform, head: device.genesis, heads: [device.genesis], moving: { retiring: false, at: undefined } });
    const dev = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto, keys: null });
    expect(dev.hostDevice()).toBeUndefined();
  });

  it("comes back as the same device at the next launch, from its vault, with the platform's vault key", async () => {
    const { keys, store, device } = await phone();
    const relaunched = await AppDevice.open(store, "staging", { now: () => NOW + 60_000, crypto, keys });
    expect(relaunched.id).toEqual(device.id);
    expect(relaunched.identity).toEqual(device.identity);
    expect(relaunched.movable).toBe(false);
  });

  it("signs sessions and request proofs silently with the background key, as your Sylo and the backend check them", async () => {
    const { keys, device, sylo, chain } = await phone();
    const activation = sylo.createActivation();
    const session = device.signSession(encodeBase64url(activation.keyObject));
    if (session === undefined) {
      throw new Error("no session");
    }
    const opened = activation.openIntentKeys({
      chain,
      intent: session.intent,
      now: NOW + 1,
      sealed: decodeBase64url(session.frame.sealedKeys) ?? new Uint8Array(),
    });
    expect(opened).toMatchObject({ ok: true, role: "background" });
    const proof = device.requestProof({ method: "PUT", target: "/v1/devices/x", body: new Uint8Array(), account: device.account() });
    const request = sylo.requestDigest({ method: "PUT", target: "/v1/devices/x", body: new Uint8Array() });
    expect(chain.verifyRequestProof({ proof, request, presence: false })).toMatchObject({ ok: true, role: "background" });
    expect(keys.prompts).toEqual([]);
  });

  it("approves with the biometric key after a check that says what it approves, and your Sylo's check passes", async () => {
    const { keys, device, action, verify } = await phone();
    const signed = await device.signApproval({ action, expires: NOW + 60_000 });
    expect(verify(approvalOf(signed))).toMatchObject({ ok: true, role: "biometric" });
    expect(keys.prompts).toEqual(["Confirm it's you to let your Sylo send a message"]);
  });

  it("signs nothing when the person dismisses the check, and says so as a cancel", async () => {
    const { keys, device, action } = await phone({ checks: ["cancelled"] });
    expect(await device.signApproval({ action, expires: NOW + 60_000 })).toEqual({ ok: false, reason: "cancelled" });
    expect(keys.prompts).toHaveLength(1);
  });

  it("falls back to the passcode key when the biometrics aren't set up, or the biometric key stopped opening", async () => {
    const unenrolled = await phone({ biometrics: "not-enrolled" });
    expect([...unenrolled.keys.made.values()]).not.toContain("biometric");
    expect(unenrolled.verify(approvalOf(await unenrolled.device.signApproval({ action: unenrolled.action, expires: NOW + 60_000 })))).toMatchObject({
      role: "passcode",
    });
    const changed = await phone({ checks: ["invalidated"] });
    expect(changed.verify(approvalOf(await changed.device.signApproval({ action: changed.action, expires: NOW + 60_000 })))).toMatchObject({
      role: "passcode",
    });
    expect(changed.keys.prompts).toHaveLength(2);
  });

  it("says no check is available when neither presence key can sign", async () => {
    const { device, action } = await phone({ checks: ["unavailable", "unavailable"] });
    expect(await device.signApproval({ action, expires: NOW + 60_000 })).toEqual({ ok: false, reason: "unavailable" });
  });

  it("signs a routine intent with a presence key after a check, and a cancelled check signs none", async () => {
    const { device, chain } = await phone({ checks: ["cancelled"] });
    expect(await device.signRoutine(CARD)).toEqual({ ok: false, code: "cancelled" });
    const signed = await device.signRoutine(CARD);
    if (!signed.ok) {
      throw new Error(signed.code);
    }
    expect(chain.verifyIntent({ intent: signed.intent, now: NOW, as: "background", cancelled: [] })).toMatchObject({ ok: true, role: "biometric" });
  });

  it("signs a task key's intent with a presence key whose check names the task, and a cancelled check signs none", async () => {
    const { device, chain, keys } = await phone({ checks: ["cancelled"] });
    const ask = { task: "AAECAwQFBgcICQoLDA0ODw", scopes: ["core", "conversation"], days: 31, title: "Watch the flight price" };
    expect(await device.signTask(ask)).toEqual({ ok: false, code: "cancelled" });
    const signed = await device.signTask(ask);
    if (!signed.ok) {
      throw new Error(signed.code);
    }
    expect(chain.verifyIntent({ intent: signed.intent, now: NOW, as: "background", cancelled: [] })).toMatchObject({
      ok: true,
      kind: "task",
      role: "biometric",
    });
    expect(keys.prompts).toEqual(
      Array(2).fill("Confirm it's you to let your Sylo keep working on \"Watch the flight price\" for up to 31 days while you're away"),
    );
  });

  it("makes a software presence key only where the build takes one, and no device at all without a presence key", async () => {
    const simulator = await phone({ biometrics: "unavailable", refuse: ["passcode"], softwareFallback: true });
    expect([...simulator.keys.made.values()].sort()).toEqual(["background", "presence-fallback", "vault"]);
    await expect(phone({ biometrics: "unavailable", refuse: ["passcode"] })).rejects.toThrow(DeviceUnavailable);
  });

  it("leaves the phone, vault and keys, when it's forgotten", async () => {
    const { keys, device } = await phone();
    await device.forget();
    expect(keys.made.size).toBe(0);
    expect(keys.blobs.size).toBe(0);
  });

  it(
    "opens its vault by awaiting the key's answer, so a slow one leaves the JavaScript thread free meanwhile",
    async () => {
      const { keys, store, device } = await phone();
      // the answer takes far longer than the 5 ms between ticks, so a thread left free runs about eighty of them, and one held for the answer runs
      // none until it ends: a few is all that is asked, so a runner that stalls for most of the wait still passes and a thread that is held does not
      const slow = {
        ...keys,
        agree: async (alias: string, point: Uint8Array) => {
          await new Promise((resolve) => setTimeout(resolve, SLOW_ANSWER_MS));
          return keys.agree(alias, point);
        },
      };
      let ticks = 0;
      const timer = setInterval(() => {
        ticks += 1;
      }, 5);
      const again = await AppDevice.open(store, "staging", { now: () => NOW, crypto, keys: slow });
      clearInterval(timer);
      expect(ticks).toBeGreaterThan(3);
      expect(again.id).toEqual(device.id);
    },
    HANG_MS,
  );

  it("isn't replaced when its vault fails to open for now: the open fails, and the next one finds it", async () => {
    const { keys, store, device } = await phone();
    const before = await store.get("sylo.device");
    const locked = {
      ...keys,
      agree: async () => {
        throw new Error("the key isn't available yet");
      },
    };
    await expect(AppDevice.open(store, "staging", { now: () => NOW, crypto, keys: locked })).rejects.toThrow(DeviceUnavailable);
    expect(await store.get("sylo.device")).toBe(before);
    expect((await AppDevice.open(store, "staging", { now: () => NOW, crypto, keys })).id).toEqual(device.id);
  });

  it("is made anew when the platform lost one of its keys, the one before set aside under its account, never written over", async () => {
    const { keys, store, device } = await phone();
    const before = (await store.get("sylo.device")) ?? "";
    keys.remove(`sylo.${JSON.parse(before).platform}.passcode`);
    const reasons: string[] = [];
    const again = await AppDevice.open(store, "staging", { now: () => NOW, crypto, keys, onSetAside: (reason) => reasons.push(reason) });
    expect(again.identity).not.toEqual(device.identity);
    expect(reasons).toEqual(["gone:key:passcode"]);
    const [aside] = await slotsOf(store, encodeBase64url(device.account()));
    expect(aside === undefined ? undefined : await store.get(aside)).toBe(before);
    expect(await store.get("sylo.device")).not.toBe(before);
  });

  it("never writes one device's record over another's: a move to a taken slot and a join's keep are refused", async () => {
    const { keys, store, device } = await phone();
    const other = await AppDevice.open(store, "staging", { now: () => NOW, crypto, keys: fakeKeys(), slot: SPARE_KEY });
    await expect(other.keepAt("sylo.device")).rejects.toMatchObject({ code: "slot_taken" });
    const made = device.recoveryWords();
    if (made === undefined) {
      throw new Error("no words");
    }
    const joined = await AppDevice.join(
      store,
      "staging",
      { heads: [device.genesis], words: made.words, wrap: made.wrap },
      { now: () => NOW, crypto, keys: fakeKeys() },
    );
    if (!joined.ok) {
      throw new Error(joined.code);
    }
    await expect(joined.joining.keep()).rejects.toMatchObject({ code: "slot_taken" });
    expect((await AppDevice.open(store, "staging", { now: () => NOW, crypto, keys })).id).toEqual(device.id);
  });
});

describe("a second phone joining with the recovery words", () => {
  it("joins the account with its own platform keys, and signs as a device of the chain its head extends", async () => {
    const first = await phone();
    const made = first.device.recoveryWords();
    if (made === undefined) {
      throw new Error("no words");
    }
    const secondKeys = fakeKeys();
    const store = memoryStore();
    const joined = await AppDevice.join(
      store,
      "staging",
      { heads: [first.device.genesis], words: made.words, wrap: made.wrap },
      { now: () => NOW, crypto, keys: secondKeys },
    );
    if (!joined.ok) {
      throw new Error(joined.code);
    }
    const second = await joined.joining.keep();
    expect(second.identity).toEqual(first.device.identity);
    expect(second.id).not.toEqual(first.device.id);
    const opened = first.sylo.openChain({ heads: [first.device.genesis, joined.joining.head], pinned: null });
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    const signed = await second.signApproval({ action: first.action, expires: NOW + 60_000 });
    const encoded = decodeBase64url(first.action) ?? new Uint8Array();
    const checked = opened.chain.verifyApproval({
      approval: approvalOf(signed),
      action: encoded,
      kind: "send",
      connection: "test",
      run: "turn-1",
      now: NOW + 1000,
      used: 0,
      since: null,
    });
    expect(checked).toMatchObject({ ok: true, role: "biometric" });
    // It comes back from its own vault at the next launch.
    const relaunched = await AppDevice.open(store, "staging", { now: () => NOW, crypto, keys: secondKeys });
    expect(relaunched.id).toEqual(second.id);
  });

  it("keeps nothing and leaves no keys when the words aren't the account's", async () => {
    const first = await phone();
    const secondKeys = fakeKeys();
    const other = (await phone()).device.recoveryWords();
    const made = first.device.recoveryWords();
    if (made === undefined || other === undefined) {
      throw new Error("no words");
    }
    const joined = await AppDevice.join(
      memoryStore(),
      "staging",
      { heads: [first.device.genesis], words: other.words, wrap: made.wrap },
      { crypto, keys: secondKeys },
    );
    expect(joined.ok).toBe(false);
    expect(secondKeys.made.size).toBe(0);
  });
});

/** A backend holding the account's chain from `genesis`, checking heads and proofs with the core as the backend does. */
function backend(genesis: Uint8Array, answer: BackendAnswer = {}) {
  return fakeBackend(SyloCrypto.instantiate(cachedModule, { environment: "staging" }), genesis, answer);
}

describe("a phone that kept a dev device's file", () => {
  /** A phone whose store holds a dev device's file, as phones kept it before their keys moved to the platform. */
  async function legacy(keys: PlatformKeys & Pick<FakeKeys, "made" | "blobs" | "prompts"> = fakeKeys()) {
    const store = memoryStore();
    const old = await AppDevice.open(store, "staging", { now: () => NOW, crypto, keys: null });
    const device = await AppDevice.open(store, "staging", { now: () => NOW, crypto, keys });
    return { store, old, keys, device };
  }

  /** The phone's key module failing to make keys for `purpose` as the native module throws: its code, and its message. */
  function failing(purpose: KeyPurpose, code: string, message: string) {
    const keys = fakeKeys({ biometrics: "unavailable" });
    const generate: PlatformKeys["generate"] = async (alias, asked) => {
      if (asked === purpose) {
        throw Object.assign(new Error(message), { code });
      }
      return keys.generate(alias, asked);
    };
    return { ...keys, generate };
  }

  /** A card's action object for the account, to approve. */
  function card(account: Uint8Array) {
    const sylo = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
    const encoded = sylo.encodeObject("action", {
      kind: "send",
      account,
      run: "turn-1",
      idem: new Uint8Array(16),
      connection: "test",
      to: ["ana@example.com"],
      text: "On my way.",
    });
    if (!encoded.ok) {
      throw new Error(encoded.code);
    }
    return { action: encodeBase64url(encoded.bytes), expires: NOW + 60_000 };
  }

  it("signs no approval or routine intent before it moves, as its software presence key would sign them asking nobody", async () => {
    const { keys, device } = await legacy();
    expect(await device.signApproval(card(device.account()))).toEqual({ ok: false, reason: "keys_moving" });
    expect(await device.signRoutine(CARD)).toEqual({ ok: false, code: "keys_moving" });
    expect(keys.prompts).toEqual([]);
  });

  it("says no check is set up when a move finds neither biometrics nor a passcode, posting nothing and keeping no keys", async () => {
    const { keys, device } = await legacy(failing("passcode", "ERR_UNAVAILABLE", "no check this key needs is set up on this phone"));
    const server = backend(device.genesis);
    expect(await AppDevice.move(device, { origin: ORIGIN, backendToken: async () => "token", fetch: server.fetch }, "ios")).toEqual({
      ok: false,
      failure: "no_check",
    });
    expect(server.heads).toHaveLength(1);
    expect(keys.made.size).toBe(0);
    expect(await device.signApproval(card(device.account()))).toEqual({ ok: false, reason: "unavailable" });
  });

  it("names a key module's failure by the step, its code and the OS status its message ends with, and nothing else of the message", async () => {
    const { device } = await legacy(failing("background", "ERR_KEY_FAILURE", "the key operation failed: store -34018"));
    const server = backend(device.genesis);
    const moved = await AppDevice.move(device, { origin: ORIGIN, backendToken: async () => "token", fetch: server.fetch }, "ios");
    expect(moved).toEqual({ ok: false, failure: "keys:background:ERR_KEY_FAILURE:-34018" });
    expect(device.custody().moveFailure).toBe("keys:background:ERR_KEY_FAILURE:-34018");
  });

  it("opens it as before, then moves to the platform's keys once the backend stores the head adding them, keeping the account", async () => {
    const { store, old, keys, device } = await legacy();
    expect(device.movable).toBe(true);
    expect(device.identity).toEqual(old.identity);
    const server = backend(device.genesis);
    const outcome = await AppDevice.move(device, { origin: ORIGIN, backendToken: async () => "token", fetch: server.fetch }, "ios");
    if (!outcome.ok) {
      throw new Error(outcome.failure);
    }
    const moved = outcome.device;
    expect(moved.identity).toEqual(old.identity);
    expect(moved.id).not.toEqual(old.id);
    expect(moved.movable).toBe(false);
    expect(server.heads).toHaveLength(2);
    expect(server.registered).toEqual([encodeBase64url(moved.id)]);
    const kept = JSON.parse((await store.get("sylo.device")) ?? "{}");
    expect(Object.keys(kept).sort()).toEqual(["heads", "level", "platform"]);
    // The dev device stays listed in the new head, so what it signed carries on; its file is gone from the phone.
    const checker = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
    const opened = checker.openChain({ heads: server.heads, pinned: null });
    expect(opened.ok && opened.chain.last().devices.map((entry) => entry.dev)).toEqual(expect.arrayContaining([true, false]));
    const relaunched = await AppDevice.open(store, "staging", { now: () => NOW, crypto, keys });
    expect(relaunched.id).toEqual(moved.id);
  });

  it("moves on top of a head another device added first, though a phone's core never gives out a dev device's file", async () => {
    const { store, old, keys, device } = await legacy();
    const server = backend(device.genesis);
    // Another device of the account added an epoch the phone hasn't seen: the backend's chain is a head ahead of what the phone kept.
    const added = old.headAddingEpoch(`routine:${"A".repeat(22)}`);
    if (added === undefined) {
      throw new Error("no head");
    }
    server.heads.push(added.head);
    // The phone's binding refuses `dev.export` (the crypto core's mobile binding): the file it kept is all a phone has of its dev device.
    const exported = vi.spyOn(DevDevice.prototype, "export").mockImplementation(() => {
      throw new SyloCryptoError("dev.export is refused on a phone");
    });
    try {
      const moved = await AppDevice.move(device, { origin: ORIGIN, backendToken: async () => "token", fetch: server.fetch }, "ios");
      expect(moved).toMatchObject({ ok: true });
      expect(server.heads).toHaveLength(3);
      const kept = JSON.parse((await store.get("sylo.device")) ?? "{}");
      expect(kept.heads).toEqual(server.heads.map(encodeBase64url));
      expect(Object.keys(kept)).not.toContain("file");
      expect([...keys.made.values()].sort()).toEqual(["background", "biometric", "passcode", "vault"]);
    } finally {
      exported.mockRestore();
    }
  });

  it("carries on as the dev device, leaving no keys, when the backend doesn't store the head", async () => {
    const { store, keys, device } = await legacy();
    const before = await store.get("sylo.device");
    const server = backend(device.genesis, { bundle: 503 });
    const moved = await AppDevice.move(device, { origin: ORIGIN, backendToken: async () => "token", fetch: server.fetch }, "ios");
    expect(moved).toEqual({ ok: false, failure: "post:unavailable" });
    expect(keys.made.size).toBe(0);
    expect(keys.blobs.size).toBe(0);
    expect(await store.get("sylo.device")).toBe(before);
    expect(device.custody()).toEqual({ keys: { kind: "dev" }, approvals: "none", movable: true, moveFailure: "post:unavailable" });
  });
});
