// This device as the app holds it from launch (current-device.ts), against the real crypto core, with the phone's keys stood in for
// (test-keys.ts) and a backend checking heads as ours does (test-backend.ts): a phone that kept a dev device's file moves before its first
// approval, signs none until it has, reports each failed move once, says how its keys stand, and the chat's signer follows the move.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import type { ApprovalSigned } from "../chat/approval.ts";
import { memoryStore } from "../platform/device-store.ts";
import type { BackendTarget } from "../recovery/backend.ts";
import { AppDevice, type DeviceSigner, DeviceUnavailable, type Moved } from "./app-device.ts";
import { CurrentDevice } from "./current-device.ts";
import type { CustodyState } from "./custody-state.ts";
import { fakeBackend } from "./test-backend.ts";
import { fakeKeys } from "./test-keys.ts";

const NOW = Date.UTC(2026, 9, 13, 9, 0, 0);
const ORIGIN = "https://api.example.com";
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const sylo = SyloCrypto.instantiate(cachedModule, { environment: "staging" });

/** A phone whose store kept a dev device's file, as phones kept it before their keys moved to the platform, held as the app holds it. */
async function legacyPhone() {
  const store = memoryStore();
  const old = await AppDevice.open(store, "staging", { now: () => NOW, crypto, keys: null });
  const keys = fakeKeys();
  const server = fakeBackend(SyloCrypto.instantiate(cachedModule, { environment: "staging" }), old.genesis);
  const reported: string[] = [];
  const states: CustodyState[] = [];
  const current = new CurrentDevice({
    open: () => AppDevice.open(store, "staging", { now: () => NOW, crypto, keys }),
    move: (device, backendTarget) => AppDevice.move(device, backendTarget, "ios"),
    report: (failure) => reported.push(failure),
    observe: (state) => states.push(state),
    now: () => NOW,
  });
  const target: BackendTarget = { origin: ORIGIN, backendToken: async () => "token", fetch: server.fetch };
  const action = sendAction(old.account());
  return { keys, server, reported, states, current, target, oldId: old.id, action, card: { action: encodeBase64url(action), expires: NOW + 60_000 } };
}

function sendAction(account: Uint8Array): Uint8Array {
  const encoded = sylo.encodeObject("action", {
    kind: "send",
    account,
    run: "turn-1",
    idem: new Uint8Array(16).fill(3),
    connection: "test",
    to: ["ana@example.com"],
    text: "On my way.",
  });
  if (!encoded.ok) {
    throw new Error(encoded.code);
  }
  return encoded.bytes;
}

/** Your Sylo's check of an approval, against the chain the backend holds. */
function verified(heads: readonly Uint8Array[], signed: ApprovalSigned, action: Uint8Array) {
  const opened = sylo.openChain({ heads, pinned: null });
  if (!(opened.ok && signed.ok)) {
    throw new Error("no chain or no approval");
  }
  const approval = decodeBase64url(signed.approval) ?? new Uint8Array();
  return opened.chain.verifyApproval({ approval, action, kind: "send", connection: "test", run: "turn-1", now: NOW + 1000, used: 0, since: null });
}

async function signerOf(current: CurrentDevice, target: BackendTarget): Promise<DeviceSigner> {
  const signer = await current.signer(target, undefined);
  if (signer === undefined) {
    throw new Error("no signer");
  }
  return signer;
}

describe("a phone that kept a dev device's file, as the app holds it", () => {
  it("moves when the chat first connects, so its first approval asks for Face ID and verifies as the new device's biometric key", async () => {
    const phone = await legacyPhone();
    const signer = await signerOf(phone.current, phone.target);
    expect(phone.server.heads).toHaveLength(2);
    const moved = await phone.current.open();
    expect(moved?.movable).toBe(false);
    const signed = await signer.approvals?.sign(phone.card);
    expect(verified(phone.server.heads, signed ?? { ok: false, reason: "not_signed" }, phone.action)).toMatchObject({
      ok: true,
      role: "biometric",
      device: moved?.id,
    });
    expect(phone.keys.prompts).toEqual(["Confirm it's you to let your Sylo send a message"]);
    expect(phone.reported).toEqual([]);
    expect(phone.states.at(-1)).toEqual({
      custody: { keys: { kind: "platform", level: "secure-enclave" }, approvals: "biometric", movable: false },
      lastMove: { at: NOW, tries: 1, ok: true },
    });
  });

  it("signs no approval while its keys haven't moved, reports each failure's code once, and asks for Face ID once a later try moves", async () => {
    const phone = await legacyPhone();
    phone.server.answer.bundle = 503;
    const signer = await signerOf(phone.current, phone.target);
    expect(await signer.approvals?.sign(phone.card)).toEqual({ ok: false, reason: "keys_moving" });
    expect(await signer.approvals?.sign(phone.card)).toEqual({ ok: false, reason: "keys_moving" });
    expect(phone.keys.prompts).toEqual([]);
    expect(phone.reported).toEqual(["post:unavailable"]);
    expect(phone.states.at(-1)).toEqual({
      custody: { keys: { kind: "dev" }, approvals: "none", movable: true, moveFailure: "post:unavailable" },
      lastMove: { at: NOW, tries: 3, ok: false, failure: "post:unavailable" },
    });

    phone.server.answer.bundle = undefined;
    const signed = await signer.approvals?.sign(phone.card);
    expect(verified(phone.server.heads, signed ?? { ok: false, reason: "not_signed" }, phone.action)).toMatchObject({ ok: true, role: "biometric" });
    expect(phone.keys.prompts).toHaveLength(1);
    expect(phone.states.at(-1)?.lastMove).toEqual({ at: NOW, tries: 4, ok: true });
  });

  it("tries the move again at each session, and signs the sessions after it as the moved device", async () => {
    const phone = await legacyPhone();
    phone.server.answer.bundle = 503;
    const signer = await signerOf(phone.current, phone.target);
    phone.server.answer.bundle = undefined;
    const activation = sylo.createActivation();
    const keyObject = encodeBase64url(activation.keyObject);
    const before = await signer.session(keyObject);
    // The session is signed at once, by the device as it is; the move it started lands after.
    await vi.waitFor(() => expect(phone.server.heads).toHaveLength(2));
    const moved = await phone.current.ready(phone.target);
    const after = await signer.session(keyObject);
    const opened = sylo.openChain({ heads: phone.server.heads, pinned: null });
    if (!opened.ok || before === undefined || after === undefined || moved === undefined) {
      throw new Error("no chain or no session");
    }
    const signedBy = (frame: { readonly intent: string; readonly sealedKeys: string }) =>
      activation.openIntentKeys({
        chain: opened.chain,
        intent: decodeBase64url(frame.intent) ?? new Uint8Array(),
        now: NOW + 1,
        sealed: decodeBase64url(frame.sealedKeys) ?? new Uint8Array(),
      });
    expect(signedBy(before)).toMatchObject({ ok: true, role: "background", device: phone.oldId });
    expect(signedBy(after)).toMatchObject({ ok: true, role: "background", device: moved.id });
  });

  it("never starts a second move while a slow one is on its way: one move, one new device on the chain, one registration", async () => {
    // The review's probe (PR 1699): a network that comes up in steps holds the move's POST past the wait, and a later call must not repeat it.
    const store = memoryStore();
    const old = await AppDevice.open(store, "staging", { now: () => NOW, crypto, keys: null });
    const server = fakeBackend(SyloCrypto.instantiate(cachedModule, { environment: "staging" }), old.genesis);
    let clock = NOW;
    let moves = 0;
    const current = new CurrentDevice({
      open: () => AppDevice.open(store, "staging", { now: () => NOW, crypto, keys: fakeKeys() }),
      move: (device, backendTarget) => {
        moves += 1;
        return AppDevice.move(device, backendTarget, "ios");
      },
      now: () => clock,
    });
    let release: (() => void) | undefined;
    let held = true;
    const slowFetch: typeof server.fetch = async (url, init) => {
      if (held && init.method === "POST" && String(url).includes("/v1/bundle")) {
        held = false;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return server.fetch(url, init);
    };
    const slow: BackendTarget = { origin: ORIGIN, backendToken: async () => "token", fetch: slowFetch };
    const first = current.ready(slow);
    await vi.waitFor(() => expect(release).toBeDefined());
    clock += 16_000;
    const waited = await current.ready(slow);
    expect(waited?.id).toEqual(old.id);
    release?.();
    const moved = await first;
    await vi.waitFor(() => expect(server.registered).toHaveLength(1));
    expect({ moves, heads: server.heads.length, registered: server.registered.length }).toEqual({ moves: 1, heads: 2, registered: 1 });
    // Once it has landed, the next call is the moved device, and still no further move.
    const after = await current.ready(slow);
    expect(after?.id).toEqual(moved?.id);
    expect(after?.id).not.toEqual(old.id);
    expect(moves).toBe(1);
  });

  it("stops waiting for a slow move after the wait, with the device as it is, and the move goes on to land", async () => {
    vi.useFakeTimers();
    try {
      const fake = (id: string, movable: boolean) =>
        ({ id, movable, close: () => undefined, missingScopes: () => [], custody: () => undefined }) as unknown as AppDevice;
      const before = fake("before", true);
      const after = fake("after", false);
      let finish: ((moved: Moved) => void) | undefined;
      let moves = 0;
      const current = new CurrentDevice({
        open: async () => before,
        move: () => {
          moves += 1;
          return new Promise<Moved>((resolve) => {
            finish = resolve;
          });
        },
      });
      const target: BackendTarget = { origin: ORIGIN, backendToken: async () => "token", fetch: async () => new Response("{}") };
      let got: string | undefined;
      const call = current.ready(target).then((device) => {
        got = String(device?.id);
      });
      await vi.advanceTimersByTimeAsync(14_000);
      expect(got).toBeUndefined();
      await vi.advanceTimersByTimeAsync(2_000);
      await call;
      expect(got).toBe("before");
      // Another call past the wait does not start another move either.
      expect(String((await current.ready(target))?.id)).toBe("before");
      expect(moves).toBe(1);
      finish?.({ ok: true, device: after });
      await vi.advanceTimersByTimeAsync(0);
      expect(String((await current.ready(target))?.id)).toBe("after");
      expect(moves).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the device it has when a move throws, reporting it as a failed move", async () => {
    const store = memoryStore();
    await AppDevice.open(store, "staging", { now: () => NOW, crypto, keys: null });
    const reported: string[] = [];
    const current = new CurrentDevice({
      open: () => AppDevice.open(store, "staging", { now: () => NOW, crypto, keys: fakeKeys() }),
      move: async () => {
        throw new Error("the key module failed while cleaning up");
      },
      report: (failure) => reported.push(failure),
    });
    const server = fakeBackend(sylo, new Uint8Array());
    const device = await current.ready({ origin: ORIGIN, backendToken: async () => "token", fetch: server.fetch });
    expect(device?.movable).toBe(true);
    expect(reported).toEqual(["threw"]);
  });

  it("opens again at the next connection when this launch's open failed, reporting the failure once", async () => {
    const store = memoryStore();
    const reported: string[] = [];
    let failures = 1;
    const current = new CurrentDevice({
      open: async () => {
        if (failures > 0) {
          failures -= 1;
          throw new DeviceUnavailable("the phone gave no random bytes for its keys' tag", { code: "keys:tag:TypeError" });
        }
        return AppDevice.open(store, "staging", { now: () => NOW, crypto, keys: fakeKeys() });
      },
      move: async () => ({ ok: false, failure: "not_movable" }),
      reportOpen: (failure) => reported.push(failure),
    });
    expect(await current.open()).toBeUndefined();
    expect(await current.custody()).toBeUndefined();
    const server = fakeBackend(sylo, new Uint8Array());
    const device = await current.ready({ origin: ORIGIN, backendToken: async () => "token", fetch: server.fetch });
    expect(device?.custody()).toMatchObject({ keys: { kind: "platform" }, movable: false });
    expect(await current.open()).toBe(device);
    expect(reported).toEqual(["open:keys:tag:TypeError"]);
    expect(await store.get("sylo.device")).toBeDefined();
  });

  it("says nothing of a move on a device that never had to make one", async () => {
    const states: CustodyState[] = [];
    const current = new CurrentDevice({
      open: () => AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto, keys: fakeKeys() }),
      move: async () => ({ ok: false, failure: "not_movable" }),
      observe: (state) => states.push(state),
    });
    const server = fakeBackend(sylo, new Uint8Array());
    await current.ready({ origin: ORIGIN, backendToken: async () => "token", fetch: server.fetch });
    expect(states).toEqual([{ custody: { keys: { kind: "platform", level: "secure-enclave" }, approvals: "biometric", movable: false } }]);
  });
});

describe("an account made before `profile`, as the app holds its device", () => {
  /** A store keeping a dev device whose account's genesis lists the scopes it had before `profile`, and the backend holding that genesis. */
  async function olderAccount() {
    const store = memoryStore();
    const dev = sylo.createDevDevice();
    const made = dev.genesis({
      at: NOW - 86_400_000,
      epochs: ["connectors", "conversation", "core"].map((scope) => ({ scope, epoch: 1, from: NOW - 86_400_000 })),
    });
    if (!made.ok) {
      throw new Error(made.code);
    }
    await store.set("sylo.device", JSON.stringify({ file: encodeBase64url(dev.export()), heads: [encodeBase64url(made.head)] }));
    const server = fakeBackend(SyloCrypto.instantiate(cachedModule, { environment: "staging" }), made.head);
    const posts: string[] = [];
    const fetch: typeof server.fetch = (url, init) => {
      if (init.method === "POST") {
        posts.push(new URL(url).pathname);
      }
      return server.fetch(url, init);
    };
    const target: BackendTarget = { origin: ORIGIN, backendToken: async () => "token", fetch };
    return { store, server, posts, target };
  }

  it("adds it in the background as the chat first connects, then signs `profile` sub-intents without asking", async () => {
    const { store, server, target } = await olderAccount();
    const current = new CurrentDevice({
      open: () => AppDevice.open(store, "staging", { now: () => NOW, crypto, keys: null }),
      move: async () => ({ ok: false, failure: "not_movable" }),
    });
    const signer = await signerOf(current, target);
    const device = await current.open();
    await vi.waitFor(() => expect(device?.missingScopes()).toEqual([]));
    expect(server.heads).toHaveLength(2);
    const opened = sylo.openChain({ heads: server.heads, pinned: null });
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    expect(opened.chain.currentEpoch("profile", NOW)).toMatchObject({ ok: true, epoch: 1 });
    const activation = sylo.createActivation();
    const frame = await signer.subIntent?.(encodeBase64url(activation.keyObject), "profile");
    const keys = activation.openIntentKeys({
      chain: opened.chain,
      intent: decodeBase64url(frame?.intent ?? "") ?? new Uint8Array(),
      now: NOW + 1,
      sealed: decodeBase64url(frame?.sealedKeys ?? "") ?? new Uint8Array(),
    });
    expect(keys).toMatchObject({ ok: true, kind: "sub", role: "background", released: [{ scope: "profile", epoch: 1 }] });
    // Once it's there, a later connection adds nothing.
    await current.ready(target);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(server.heads).toHaveLength(2);
  });

  it("tells a failure's code once, and tries again at the next connection until the backend takes the head", async () => {
    const { store, server, posts, target } = await olderAccount();
    server.answer.bundle = 503;
    const reported: string[] = [];
    const current = new CurrentDevice({
      open: () => AppDevice.open(store, "staging", { now: () => NOW, crypto, keys: null }),
      move: async () => ({ ok: false, failure: "not_movable" }),
      reportScopes: (failure) => reported.push(failure),
    });
    await current.ready(target);
    await vi.waitFor(() => expect(reported).toEqual(["scopes:post:unavailable"]));
    await current.ready(target);
    await vi.waitFor(() => expect(posts).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(reported).toEqual(["scopes:post:unavailable"]);
    server.answer.bundle = undefined;
    const device = await current.ready(target);
    await vi.waitFor(() => expect(device?.missingScopes()).toEqual([]));
    expect(server.heads).toHaveLength(2);
  });

  it("adds none while a phone's keys haven't moved, and adds it on top of the head that moves them", async () => {
    const { store, server, posts, target } = await olderAccount();
    server.answer.bundle = 503;
    const current = new CurrentDevice({
      open: () => AppDevice.open(store, "staging", { now: () => NOW, crypto, keys: fakeKeys() }),
      move: (device, backendTarget) => AppDevice.move(device, backendTarget, "ios"),
    });
    expect((await current.ready(target))?.movable).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(posts).toEqual(["/v1/bundle"]);
    server.answer.bundle = undefined;
    const moved = await current.ready(target);
    expect(moved?.movable).toBe(false);
    await vi.waitFor(() => expect(moved?.missingScopes()).toEqual([]));
    expect(server.heads).toHaveLength(3);
    // The head that moved the keys lists no `profile`; the one after it adds it, signed by the same account's identity.
    const scopesOf = (count: number) => {
      const opened = sylo.openChain({ heads: server.heads.slice(0, count), pinned: null });
      return opened.ok ? opened.chain.last().scopes.map((entry) => entry.scope) : [];
    };
    expect([scopesOf(2), scopesOf(3)]).toEqual([
      ["connectors", "conversation", "core"],
      ["connectors", "conversation", "core", "files", "profile", "workspace"],
    ]);
  });
});

describe("a device opened ahead of the first call", () => {
  const stub = (id: string) => ({ id, custody: () => undefined }) as unknown as AppDevice;

  it("is the one open() returns, and input.open never runs", async () => {
    const early = stub("early");
    const open = vi.fn(async () => stub("late"));
    const current = new CurrentDevice({ open, early: () => Promise.resolve(early), move: async () => ({ kind: "none" }) as unknown as Moved });
    expect(await current.open()).toBe(early);
    expect(await current.open()).toBe(early);
    expect(open).not.toHaveBeenCalled();
  });

  it("falls back to input.open once when it yields nothing or fails", async () => {
    for (const makeEarly of [() => Promise.resolve(undefined), () => Promise.reject(new Error("refused"))]) {
      const early = makeEarly();
      const open = vi.fn(async () => stub("late"));
      const current = new CurrentDevice({ open, early: () => early, move: async () => ({ kind: "none" }) as unknown as Moved });
      expect((await current.open())?.id).toBe("late");
      await current.open();
      expect(open).toHaveBeenCalledTimes(1);
    }
  });
});
