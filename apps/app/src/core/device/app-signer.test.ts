// The app's device signing sessions for a sealed Sylo, against the real crypto core: the sessions it signs open in an activation as your Sylo's
// does, in an instance of its own, and each intent goes to the person's Unlock Log as a backend would take it. When the app sends them is the
// shared session's (@sylo/protocol/client/session); the store's tests cover that.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { AppDevice } from "./app-device.ts";
import type { FetchFn } from "./enroll.ts";
import { fakeKeys } from "./test-keys.ts";
import { unlockLog } from "./unlock-log.ts";

const NOW = Date.UTC(2026, 9, 9, 12, 0, 0);
const ORIGIN = "https://api.example.com";
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });

function bytes(text: string | null | undefined): Uint8Array {
  const decoded = decodeBase64url(text ?? "");
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

/** This device, and your Sylo in a core instance of its own, holding the account's chain pinned from the device's genesis. */
async function deviceAndSylo() {
  const store = memoryStore();
  let now = NOW;
  const device = await AppDevice.open(store, "staging", { now: () => now, crypto });
  const sylo = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
  const opened = sylo.openChain({ heads: [device.genesis], pinned: null });
  if (!opened.ok) {
    throw new Error(opened.code);
  }
  return { store, device, sylo, chain: opened.chain, activation: sylo.createActivation(), later: (ms: number) => (now += ms) };
}

describe("the app's device's sessions", () => {
  it("signs one for an activation, which opens there with the conversation's and core's keys, under its background key", async () => {
    const { device, chain, activation } = await deviceAndSylo();
    const signed = device.signSession(encodeBase64url(activation.keyObject));
    if (signed === undefined) {
      throw new Error("no session");
    }
    expect(signed.frame.type).toBe("session");
    expect(bytes(signed.frame.intent)).toEqual(signed.intent);
    const opened = activation.openIntentKeys({ chain, intent: signed.intent, now: NOW + 1000, sealed: bytes(signed.frame.sealedKeys) });
    expect(opened).toMatchObject({
      ok: true,
      kind: "session",
      role: "background",
      nbf: NOW,
      exp: NOW + 3_600_000,
      released: [
        { scope: "conversation", epoch: 1 },
        { scope: "core", epoch: 1 },
      ],
    });
  });

  it("signs nothing for what isn't an activation key, and one signed for another activation doesn't open in this one", async () => {
    const { device, sylo, chain, activation } = await deviceAndSylo();
    expect(device.signSession("not-a-key!")).toBeUndefined();
    expect(device.signSession(encodeBase64url(new Uint8Array(32)))).toBeUndefined();
    const other = device.signSession(encodeBase64url(sylo.createActivation().keyObject));
    if (other === undefined) {
      throw new Error("no session");
    }
    expect(activation.openIntentKeys({ chain, intent: other.intent, now: NOW + 1000, sealed: bytes(other.frame.sealedKeys) })).toEqual({
      ok: false,
      code: "wrong_audience",
    });
  });

  it("signs afresh each time, so a new activation after a restart gets a session of its own, timed from when it asked", async () => {
    const { device, sylo, chain, later } = await deviceAndSylo();
    later(40 * 60_000);
    const restarted = sylo.createActivation();
    const signed = device.signSession(encodeBase64url(restarted.keyObject));
    if (signed === undefined) {
      throw new Error("no session");
    }
    const opened = restarted.openIntentKeys({ chain, intent: signed.intent, now: NOW + 41 * 60_000, sealed: bytes(signed.frame.sealedKeys) });
    expect(opened).toMatchObject({ ok: true, nbf: NOW + 40 * 60_000, exp: NOW + 100 * 60_000 });
  });

  it("is still the same device after a reload: its sessions open under the account's chain", async () => {
    const { store, sylo, chain } = await deviceAndSylo();
    const reloaded = await AppDevice.open(store, "staging", { now: () => NOW, crypto });
    const activation = sylo.createActivation();
    const signed = reloaded.signSession(encodeBase64url(activation.keyObject));
    if (signed === undefined) {
      throw new Error("no session");
    }
    expect(activation.openIntentKeys({ chain, intent: signed.intent, now: NOW, sealed: bytes(signed.frame.sealedKeys) })).toMatchObject({ ok: true });
  });
});

describe("the signer the chat takes", () => {
  it("hands each intent it signs to the log, and signs nothing it can't", async () => {
    const { device, activation } = await deviceAndSylo();
    const logged: Uint8Array[] = [];
    const signer = device.signer((intent) => logged.push(intent));
    const frame = await signer.session(encodeBase64url(activation.keyObject));
    expect(frame?.type).toBe("session");
    expect(logged).toEqual([bytes(frame?.intent)]);
    expect(await signer.session("not-a-key!")).toBeUndefined();
    expect(logged).toHaveLength(1);
  });

  it("writes each intent to the Unlock Log: sealed to core, sent with the person's token and a request proof the account's chain verifies", async () => {
    const { store, device, sylo, chain, activation } = await deviceAndSylo();
    const sent: { url: string; init: RequestInit }[] = [];
    const statuses: number[] = [];
    const fetchFn: FetchFn = async (url, init) => {
      sent.push({ url, init });
      return Response.json({ seq: 1, at: NOW, hash: encodeBase64url(new Uint8Array(32)) });
    };
    const signer = device.signer(
      unlockLog({ origin: ORIGIN, backendToken: async () => "backend-token", fetch: fetchFn, appended: (s) => statuses.push(s) }, device),
    );
    const frame = await signer.session(encodeBase64url(activation.keyObject));
    await expect.poll(() => statuses).toEqual([200]);

    const [request] = sent;
    expect(request?.url).toBe(`${ORIGIN}/v1/unlock-log`);
    expect(request?.init.method).toBe("POST");
    const headers = new Headers(request?.init.headers);
    expect(headers.get("authorization")).toBe("Bearer backend-token");
    const body = String(request?.init.body);
    const digest = sylo.requestDigest({ method: "POST", target: "/v1/unlock-log", body: new TextEncoder().encode(body) });
    expect(chain.verifyRequestProof({ proof: bytes(headers.get("sylo-proof")), request: digest, presence: false })).toMatchObject({ ok: true });

    const { id, envelope } = JSON.parse(body) as { id: string; envelope: string };
    expect(bytes(id)).toHaveLength(16);
    // Only the device can open what it sealed to core: a copy of its file stands in for it here.
    const file = JSON.parse((await store.get("sylo.device")) ?? "{}") as { file: string };
    const copy = sylo.importDevDevice(bytes(file.file));
    if (!copy.ok) {
      throw new Error(copy.code);
    }
    const ctx = { use: "unlock-log", account: device.account() };
    const opened = copy.device.open({ chain, scope: "core", ctx, envelope: bytes(envelope), authenticated: true });
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    const entry = sylo.decodeObject("unlock-log-entry", opened.plaintext);
    expect(entry.ok && entry.object.event).toBe("intent");
    expect(entry.ok && entry.object.intent).toEqual(bytes(frame?.intent));
  });

  it("never holds back the session when the log can't be written", async () => {
    const { device, activation } = await deviceAndSylo();
    const statuses: number[] = [];
    const offline: FetchFn = () => Promise.reject(new TypeError("offline"));
    const signer = device.signer(unlockLog({ origin: ORIGIN, backendToken: async () => "t", fetch: offline, appended: (s) => statuses.push(s) }, device));
    expect((await signer.session(encodeBase64url(activation.keyObject)))?.type).toBe("session");
    await expect.poll(() => statuses).toEqual([0]);
  });
});

describe("the session signed off the thread", () => {
  it("signs the same session as the synchronous form under a fixed clock: the same kind, scopes, times, reads and audience, by the background key", async () => {
    const { device, sylo, chain, activation } = await deviceAndSylo();
    const key = encodeBase64url(activation.keyObject);
    const sync = device.signSession(key);
    const async = await device.signSessionAsync(key);
    if (sync === undefined || async === undefined) {
      throw new Error("no session");
    }
    const open = (signed: { readonly intent: Uint8Array; readonly frame: { readonly sealedKeys: string } }) =>
      activation.openIntentKeys({ chain, intent: signed.intent, now: NOW + 1000, sealed: bytes(signed.frame.sealedKeys) });
    expect(open(async)).toMatchObject({ ok: true, kind: "session", role: "background", nbf: NOW, exp: NOW + 3_600_000 });
    expect(open(sync)).toMatchObject({ ok: true, kind: "session", role: "background", nbf: NOW, exp: NOW + 3_600_000 });
    const members = (signed: { readonly intent: Uint8Array }) => {
      const decoded = sylo.decodeObject("intent", signed.intent);
      const { kind, scopes, nbf, exp, reads, aud, account, bundle } = decoded.ok ? decoded.object : ({} as Record<string, undefined>);
      return { kind, scopes, nbf, exp, reads, aud, account, bundle };
    };
    expect(members(async).kind).toBe("session");
    expect(members(async)).toEqual(members(sync));
  });

  it("sets the last session when the signature resolves, so a sub-intent signed after it names that session as its parent", async () => {
    const { device, sylo, activation } = await deviceAndSylo();
    const key = encodeBase64url(activation.keyObject);
    const parentOf = (signed: { readonly intent: Uint8Array } | undefined) => {
      const decoded = sylo.decodeObject("intent", signed?.intent ?? new Uint8Array());
      return decoded.ok ? decoded.object.parent : undefined;
    };
    expect(parentOf(await device.signSubIntentAsync(key, "connectors"))).toEqual(new Uint8Array(32));
    const session = await device.signSessionAsync(key);
    const decoded = sylo.decodeObject("intent", session?.intent ?? new Uint8Array());
    expect(parentOf(await device.signSubIntentAsync(key, "connectors"))).toEqual(decoded.ok ? decoded.id : undefined);
  });

  it("signs a request proof off the thread that the account's chain verifies as the synchronous one", async () => {
    const { device } = await deviceAndSylo();
    const request = { method: "POST", target: "/v1/x", body: new Uint8Array([1]), account: device.account() };
    const proof = await device.requestProofAsync(request);
    expect(proof.length).toBeGreaterThan(0);
    expect(proof).not.toEqual(new Uint8Array());
  });
  it("makes no synchronous key call on a phone's connect path once the binary can sign off the thread: the session, its sub-intent and the Unlock Log's proof", async () => {
    for (const asyncBackground of [true, false]) {
      const keys = fakeKeys({ asyncBackground });
      const phone = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto, keys });
      const sylo = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
      const activation = sylo.createActivation();
      const key = encodeBase64url(activation.keyObject);
      const statuses: number[] = [];
      const fetchFn: FetchFn = async () => Response.json({ seq: 1, at: NOW, hash: encodeBase64url(new Uint8Array(32)) });
      const signer = phone.signer(unlockLog({ origin: ORIGIN, backendToken: async () => "t", fetch: fetchFn, appended: (s) => statuses.push(s) }, phone));
      const before = keys.signs.sync;
      expect((await signer.session(key))?.type).toBe("session");
      expect((await signer.subIntent?.(key, "connectors"))?.type).toBe("session");
      await expect.poll(() => statuses).toEqual([200, 200]);
      // Sync calls before this connect path are the device's own opening; the path itself adds none where the binary has signBackground.
      expect(keys.signs.sync - before).toBe(asyncBackground ? 0 : 4);
      expect(keys.signs.async).toBe(asyncBackground ? 4 : 0);
    }
  });
});
