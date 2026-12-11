// This device's part in connected accounts, against the real crypto core: the `connectors` epoch a new account starts with, or a head adding it
// to an account made before, stored with the backend; the sub-intents it signs for your Sylo, which open in an activation; and the connections it
// reads from records your Sylo sealed, without ever keeping a token.
import { type DevDevice, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { AppDevice } from "../device/app-device.ts";
import type { FetchFn } from "../device/enroll.ts";
import { memoryStore } from "../platform/device-store.ts";
import { connectDevice, ensureEpoch, listConnections } from "./accounts.ts";

const NOW = Date.UTC(2026, 10, 11, 12, 0, 0);
const ORIGIN = "https://api.example.com";
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });

function bytes(text: string | undefined): Uint8Array {
  const decoded = decodeBase64url(text ?? "");
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

/** A device kept from before connected accounts: its account's genesis lists only the session's scopes. */
async function olderDevice(store = memoryStore()): Promise<{ readonly store: ReturnType<typeof memoryStore>; readonly genesis: Uint8Array }> {
  const core = await crypto();
  const device: DevDevice = core.createDevDevice();
  const at = NOW - 86_400_000;
  const made = device.genesis({ at, epochs: ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: at })) });
  if (!made.ok) {
    throw new Error(made.code);
  }
  await store.set("sylo.device", JSON.stringify({ file: encodeBase64url(device.export()), heads: [encodeBase64url(made.head)] }));
  return { store, genesis: made.head };
}

/** A backend holding the account's heads, checking each new one with its own core, and the connection records it serves. */
function backend(heads: Uint8Array[], records: { id: string; version: number; envelope: Uint8Array }[] = []) {
  const posted: string[] = [];
  const post = async (body: string): Promise<Response> => {
    const head = bytes(JSON.parse(body).head);
    const checked = (await crypto()).openChain({ heads: [...heads, head], pinned: null });
    posted.push(checked.ok ? "stored" : checked.code);
    if (!checked.ok) {
      return Response.json({ error: "bundle_refused", detail: checked.code }, { status: 400 });
    }
    heads.push(head);
    return Response.json({ seq: heads.length - 1, id: "x" });
  };
  const fetchFn: FetchFn = async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    if (init.method === "POST" && pathname === "/v1/bundle") {
      return post(String(init.body));
    }
    if (init.method === "GET" && pathname === "/v1/bundle") {
      return Response.json({ heads: heads.slice(Number(searchParams.get("from") ?? "0")).map(encodeBase64url) });
    }
    if (init.method === "GET" && pathname === "/v1/records/connectors/connection") {
      const listed = records.map((record) => ({ scope: "connectors", kind: "connection", ...record, at: NOW, envelope: encodeBase64url(record.envelope) }));
      return Response.json({ records: listed });
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  };
  return { fetch: fetchFn, posted, target: { origin: ORIGIN, backendToken: async () => "backend-token", fetch: fetchFn } };
}

describe("the connectors epoch", () => {
  it("comes with a new account's genesis", async () => {
    const device = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto });
    expect(device.hasEpoch("connectors")).toBe(true);
    const { posted, target } = backend([device.genesis]);
    expect(await ensureEpoch(device, target, "connectors")).toBe(true);
    expect(posted).toEqual([]);
  });

  it("is added to an account made before, by a head the backend checks and stores, and kept on the device", async () => {
    const { store, genesis } = await olderDevice();
    const device = await AppDevice.open(store, "staging", { now: () => NOW, crypto });
    expect(device.hasEpoch("connectors")).toBe(false);
    const heads = [genesis];
    const { posted, target } = backend(heads);
    expect(await ensureEpoch(device, target, "connectors")).toBe(true);
    expect(posted).toEqual(["stored"]);
    // Your Sylo, holding the chain, finds a current epoch to seal tokens to, and the session's scopes are as they were.
    const chain = (await crypto()).openChain({ heads, pinned: null });
    expect(chain.ok && chain.chain.currentEpoch("connectors", NOW).ok).toBe(true);
    expect(chain.ok && chain.chain.currentEpoch("core", NOW)).toMatchObject({ ok: true, epoch: 1 });
    const reloaded = await AppDevice.open(store, "staging", { now: () => NOW, crypto });
    expect(reloaded.hasEpoch("connectors")).toBe(true);
  });

  it("takes the head that added it first from the backend's chain when its own lands too late", async () => {
    const { store, genesis } = await olderDevice();
    const before = await store.get("sylo.device");
    const first = await AppDevice.open(store, "staging", { now: () => NOW, crypto });
    const heads = [genesis];
    expect(await ensureEpoch(first, backend(heads).target, "connectors")).toBe(true);
    // The same device as it was kept before that head: its own head conflicts, and the chain the backend serves holds the epoch.
    const stale = memoryStore();
    await stale.set("sylo.device", before ?? "");
    const second = await AppDevice.open(stale, "staging", { now: () => NOW, crypto });
    expect(second.hasEpoch("connectors")).toBe(false);
    const served = backend(heads);
    const conflicting: FetchFn = async (url, init) =>
      init.method === "POST" ? Response.json({ error: "head_conflict" }, { status: 409 }) : served.fetch(url, init);
    expect(await ensureEpoch(second, { ...served.target, fetch: conflicting }, "connectors")).toBe(true);
    expect(heads).toHaveLength(2);
    expect(second.hasEpoch("connectors")).toBe(true);
  });
});

describe("sub-intents and connections", () => {
  /** This device, and your Sylo in a core instance of its own, holding the account's chain. */
  async function deviceAndSylo() {
    const device = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto });
    const sylo = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
    const opened = sylo.openChain({ heads: [device.genesis], pinned: null });
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    return { device, chain: opened.chain, activation: sylo.createActivation() };
  }

  it("signs a sub-intent naming connectors alone, which opens in your Sylo's activation, and only for scopes its policy signs", async () => {
    const { device, chain, activation } = await deviceAndSylo();
    const logged: Uint8Array[] = [];
    const signer = device.signer((intent) => logged.push(intent));
    const key = encodeBase64url(activation.keyObject);
    await signer.session(key);
    const frame = await signer.subIntent?.(key, "connectors");
    const opened = activation.openIntentKeys({ chain, intent: bytes(frame?.intent), now: NOW, sealed: bytes(frame?.sealedKeys) });
    expect(opened).toMatchObject({ ok: true, kind: "sub", role: "background", released: [{ scope: "connectors", epoch: 1 }] });
    expect(logged).toHaveLength(2);
    // the files sub-intent is one its policy signs; the vault's is not (its security version is the person's to show)
    expect(await signer.subIntent?.(key, "files")).toBeDefined();
    expect(signer.subIntent?.(key, "vault")).toBeUndefined();
  });

  it("reads the connections your Sylo sealed, and keeps nothing of their tokens", async () => {
    const { device, chain, activation } = await deviceAndSylo();
    const key = encodeBase64url(activation.keyObject);
    const sub = device.signSubIntent(key, "connectors");
    expect(activation.openIntentKeys({ chain, intent: sub?.intent ?? new Uint8Array(), now: NOW, sealed: bytes(sub?.frame.sealedKeys) }).ok).toBe(true);
    const record = {
      v: 1,
      provider: "gmail",
      connection: "AAAAAAAAAAAAAAAAAAAAAA",
      label: "ana@example.com",
      subject: "1081",
      level: "draft",
      scopes: ["openid"],
      connectedAt: NOW,
      generation: 1,
      access: "canary-access-token",
      accessExpires: NOW + 3_600_000,
      refresh: "canary-refresh-token",
    };
    const ctx = { use: "record", scope: "connectors", kind: "connection", id: record.connection, version: 1 };
    const sealed = activation.seal({ chain, scope: "connectors", ctx, plaintext: new TextEncoder().encode(JSON.stringify(record)), now: NOW });
    if (!sealed.ok) {
      throw new Error(sealed.code);
    }
    const { target } = backend([device.genesis], [{ id: record.connection, version: 1, envelope: sealed.envelope }]);
    const views = await listConnections(target, device);
    expect(views).toEqual([
      {
        id: record.connection,
        provider: "gmail",
        providerName: "Gmail",
        label: "ana@example.com",
        level: "draft",
        lapsed: false,
        connectedAt: NOW,
        backend: "native",
        // a record kept without permissions allows what its level does (connectors spec, rule 86)
        offered: ["read", "draft", "act"],
        allow: ["read", "draft"],
        permissionsVersion: 0,
      },
    ]);
    expect(JSON.stringify(views)).not.toContain("canary");
    // Through the device's part as the connect core takes it.
    expect(await connectDevice({ device: async () => device, target }).list()).toEqual(views);
  });

  it("reads the reach of a grant your Sylo sealed onto a record (connectors 1.32), and none for a record without it or with a member it cannot read", async () => {
    const { device, chain, activation } = await deviceAndSylo();
    const key = encodeBase64url(activation.keyObject);
    const sub = device.signSubIntent(key, "connectors");
    expect(activation.openIntentKeys({ chain, intent: sub?.intent ?? new Uint8Array(), now: NOW, sealed: bytes(sub?.frame.sealedKeys) }).ok).toBe(true);
    const made = (connection: string, ext?: Record<string, unknown>) => {
      const record = {
        v: 2,
        backend: "composio",
        provider: "slack",
        connection,
        label: `Acme ${connection}`,
        subject: connection,
        level: "read",
        connectedAt: NOW,
        generation: 1,
        composio: { account: "ca_1", user: "user_1", auth: "ac_1" },
        ...(ext === undefined ? {} : { ext }),
      };
      const ctx = { use: "record", scope: "connectors", kind: "connection", id: connection, version: 1 };
      const sealed = activation.seal({ chain, scope: "connectors", ctx, plaintext: new TextEncoder().encode(JSON.stringify(record)), now: NOW });
      if (!sealed.ok) {
        throw new Error(sealed.code);
      }
      return { id: connection, version: 1, envelope: sealed.envelope };
    };
    const { target } = backend(
      [device.genesis],
      [
        made("AAAAAAAAAAAAAAAAAAAAAA", { grant: { reach: "act" } }),
        made("BBBBBBBBBBBBBBBBBBBBBB"),
        made("CCCCCCCCCCCCCCCCCCCCCC", { grant: { reach: "wide" } }),
      ],
    );
    const views = await listConnections(target, device);
    expect(views.map((view) => [view.id, view.reach])).toEqual([
      ["AAAAAAAAAAAAAAAAAAAAAA", "act"],
      ["BBBBBBBBBBBBBBBBBBBBBB", undefined],
      ["CCCCCCCCCCCCCCCCCCCCCC", undefined],
    ]);
  });

  it("numbers the accounts that share a label by when they were connected, so Settings and a card name each one", async () => {
    const { device, chain, activation } = await deviceAndSylo();
    const key = encodeBase64url(activation.keyObject);
    const sub = device.signSubIntent(key, "connectors");
    expect(activation.openIntentKeys({ chain, intent: sub?.intent ?? new Uint8Array(), now: NOW, sealed: bytes(sub?.frame.sealedKeys) }).ok).toBe(true);
    const made = (connection: string, connectedAt: number) => {
      const record = {
        v: 1,
        provider: "gmail",
        connection,
        label: "ana@example.com",
        subject: connection,
        level: "read",
        scopes: ["openid"],
        connectedAt,
        generation: 1,
        access: "a",
        accessExpires: NOW + 3_600_000,
      };
      const ctx = { use: "record", scope: "connectors", kind: "connection", id: connection, version: 1 };
      const sealed = activation.seal({ chain, scope: "connectors", ctx, plaintext: new TextEncoder().encode(JSON.stringify(record)), now: NOW });
      if (!sealed.ok) {
        throw new Error(sealed.code);
      }
      return { id: connection, version: 1, envelope: sealed.envelope };
    };
    // The id that sorts first was connected last.
    const { target } = backend([device.genesis], [made("AAAAAAAAAAAAAAAAAAAAAA", NOW), made("BBBBBBBBBBBBBBBBBBBBBB", NOW - 1000)]);
    const views = await listConnections(target, device);
    expect(Object.fromEntries(views.map((view) => [view.id, view.label]))).toEqual({
      AAAAAAAAAAAAAAAAAAAAAA: "ana@example.com #2",
      BBBBBBBBBBBBBBBBBBBBBB: "ana@example.com #1",
    });
  });
});
