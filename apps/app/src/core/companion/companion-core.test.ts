// The companion core against the real crypto core: the proof it makes for a connection passes your Sylo's check of that connection and no other
// (crypto objects spec, rules 117 and 118), a grant naming another browser's key opens nothing, a login past its end or ended is forgotten, and
// nothing the browser keeps is key material.
import { encodeBase64url as base64url, decodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import type { SignInClient } from "../auth/sign-in-client.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import { CompanionCore, type CompanionProof, type CompanionProving } from "./companion-core.ts";
import { loadLogin } from "./login.ts";
import { indexedDbShelf, keptSessionKey } from "./session-key.ts";
import { accountAndSylo, browserCrypto, fakeIndexedDb, HOURS_12, T0 } from "./test-companion.ts";

const subtle = globalThis.crypto.subtle;
const CHALLENGE = new Uint8Array(32).fill(7);

/** The device's store, remembering every value it was given, so a test can read all of it. */
function watchedStore(): DeviceStore & { readonly values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    get: async (key) => values.get(key),
    set: async (key, value) => {
      values.set(key, value);
    },
    delete: async (key) => {
      values.delete(key);
    },
  };
}

function signOuts(): { readonly client: SignInClient; readonly sessions: string[] } {
  const sessions: string[] = [];
  const client = { signOut: async (session: string) => void sessions.push(session) } as unknown as SignInClient;
  return { client, sessions };
}

function bytes(text: string | undefined): Uint8Array {
  return decodeBase64url(text ?? "") ?? new Uint8Array();
}

/** The proof `prove` made, or undefined with none. */
function proofOf(proving: CompanionProving): CompanionProof | undefined {
  return proving.ok ? proving.proof : undefined;
}

/** A browser that made its session key and kept the login a device approved for it, and your Sylo's side. */
async function loggedIn(options: { readonly now?: number; readonly exp?: number; readonly otherKey?: boolean } = {}) {
  const indexedDb = fakeIndexedDb();
  const store = watchedStore();
  const { client, sessions } = signOuts();
  const clock = { now: options.now ?? T0 + 1000 };
  const core = new CompanionCore({
    store,
    shelf: indexedDbShelf(indexedDb.factory),
    crypto: browserCrypto,
    client,
    subtle,
    now: () => clock.now,
    storageManager: { persist: async () => true },
  });
  const key = await core.newSessionKey();
  const named = options.otherKey === true ? new Uint8Array(await subtle.exportKey("raw", (await otherKeyPair()).publicKey)) : key.publicKey;
  const account = accountAndSylo();
  const grant = account.grant(named, options.exp);
  await core.keep(account.login(grant, options.exp));
  return { core, store, indexedDb, sessions, account, grant, clock };
}

function otherKeyPair() {
  return subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
}

describe("a browser's companion login", () => {
  it("proves itself on a connection: your Sylo's check passes with that connection's challenge, and with no other", async () => {
    const { core, account, grant } = await loggedIn();
    const made = proofOf(await core.prove(base64url(account.activation.keyObject), base64url(CHALLENGE)));
    expect(made?.grant).toBe(base64url(grant.bytes));
    const check = (challenge: Uint8Array) =>
      account.syloChain.verifyCompanion({
        intent: bytes(made?.grant),
        now: T0 + 2000,
        cancelled: [],
        proof: bytes(made?.proof),
        activation: account.activation.id,
        challenge,
      });
    expect(check(CHALLENGE)).toMatchObject({ ok: true, kind: "web", id: grant.id, scopes: expect.arrayContaining([{ scope: "files", epoch: 1 }]) });
    expect(check(new Uint8Array(32).fill(8))).toEqual({ ok: false, code: "wrong_challenge" });
    // Another activation of your Sylo, after a restart, takes a proof made for it alone.
    const restarted = account.sylo.createActivation();
    expect(
      account.syloChain.verifyCompanion({
        intent: grant.bytes,
        now: T0 + 2000,
        cancelled: [],
        proof: bytes(made?.proof),
        activation: restarted.id,
        challenge: CHALLENGE,
      }),
    ).toEqual({ ok: false, code: "wrong_audience" });
  });

  it("opens nothing with a grant naming another browser's key, nor once the grant is ended or past its end", async () => {
    const other = await loggedIn({ otherKey: true });
    const made = proofOf(await other.core.prove(base64url(other.account.activation.keyObject), base64url(CHALLENGE)));
    const check = (now: number, cancelled: readonly { readonly intent: Uint8Array }[] = []) =>
      other.account.syloChain.verifyCompanion({
        intent: other.grant.bytes,
        now,
        cancelled,
        proof: bytes(made?.proof),
        activation: other.account.activation.id,
        challenge: CHALLENGE,
      });
    expect(check(T0 + 2000)).toEqual({ ok: false, code: "unknown_key" });

    const mine = await loggedIn();
    const proof = bytes(proofOf(await mine.core.prove(base64url(mine.account.activation.keyObject), base64url(CHALLENGE)))?.proof);
    const checkMine = (now: number, cancelled: readonly { readonly intent: Uint8Array }[] = []) =>
      mine.account.syloChain.verifyCompanion({ intent: mine.grant.bytes, now, cancelled, proof, activation: mine.account.activation.id, challenge: CHALLENGE });
    expect(checkMine(T0 + 2000)).toMatchObject({ ok: true });
    expect(checkMine(T0 + 2000, [{ intent: mine.grant.id }])).toEqual({ ok: false, code: "cancelled" });
    expect(checkMine(T0 + HOURS_12 + 1)).toEqual({ ok: false, code: "expired" });
  });

  it("keeps nothing that is key material: the login's public members in the store, and a key object no one can read in IndexedDB", async () => {
    const { core, store, indexedDb, account } = await loggedIn();
    await core.prove(base64url(account.activation.keyObject), base64url(CHALLENGE));
    expect([...store.values.keys()]).toEqual(["sylo.companion"]);
    expect(Object.keys(JSON.parse(store.values.get("sylo.companion") ?? "{}")).sort()).toEqual(["account", "exp", "grant", "id", "session", "user"]);
    const records = indexedDb.records();
    expect(records).toHaveLength(1);
    for (const value of Object.values(records[0] as object)) {
      expect(value).toBeInstanceOf(CryptoKey);
      const key = value as CryptoKey;
      if (key.type === "private") {
        expect(key.extractable).toBe(false);
        await expect(subtle.exportKey("pkcs8", key)).rejects.toThrow();
      }
    }
  });

  it("forgets everything when the person logs out, and signs the session out at the backend", async () => {
    const { core, store, indexedDb, sessions, account } = await loggedIn();
    expect(core.getSnapshot()).toMatchObject({ state: "kept", exp: T0 + HOURS_12, user: "user-1" });
    expect(core.tokens()).toBeDefined();
    await core.end({ reason: "signed_out" });
    expect(sessions).toEqual([base64url(new Uint8Array(32).fill(5))]);
    expect(store.values.size).toBe(0);
    expect(indexedDb.records()).toHaveLength(0);
    expect(core.getSnapshot()).toEqual({ state: "none", ended: { reason: "signed_out" } });
    expect(core.tokens()).toBeUndefined();
    expect(await core.prove(base64url(account.activation.keyObject), base64url(CHALLENGE))).toEqual({ ok: false, problem: "ended" });
  });

  it("forgets everything when your Sylo ends the login, without signing out: the backend ended it already", async () => {
    const { core, store, indexedDb, sessions } = await loggedIn();
    await core.end({ reason: "ended" });
    expect(sessions).toEqual([]);
    expect(store.values.size).toBe(0);
    expect(indexedDb.records()).toHaveLength(0);
    expect(core.getSnapshot()).toEqual({ state: "none", ended: { reason: "ended" } });
  });

  it("takes a login past its end as over, at the next visit and on a connection", async () => {
    const { store, indexedDb } = await loggedIn();
    const later = new CompanionCore({ store, shelf: indexedDbShelf(indexedDb.factory), crypto: browserCrypto, subtle, now: () => T0 + HOURS_12 });
    expect(await later.load()).toBeUndefined();
    expect(later.getSnapshot()).toEqual({ state: "none", ended: { reason: "expired" } });
    expect(await loadLogin(store)).toBeUndefined();
    expect(await keptSessionKey(indexedDbShelf(indexedDb.factory), subtle)).toBeUndefined();

    const fresh = await loggedIn();
    fresh.clock.now = T0 + HOURS_12 + 5;
    expect(await fresh.core.prove(base64url(fresh.account.activation.keyObject), base64url(CHALLENGE))).toEqual({ ok: false, problem: "ended" });
    expect(fresh.core.getSnapshot()).toEqual({ state: "none", ended: { reason: "expired" } });
  });

  it("takes a login whose key this browser lost as over, and makes no proof for a welcome that isn't one", async () => {
    const { core, indexedDb, account } = await loggedIn();
    expect(await core.prove("not an activation key", base64url(CHALLENGE))).toEqual({ ok: false, problem: "failed" });
    expect(await core.prove(base64url(account.activation.keyObject), base64url(new Uint8Array(31)))).toEqual({ ok: false, problem: "failed" });
    expect(core.getSnapshot()).toMatchObject({ state: "kept" });
    await indexedDbShelf(indexedDb.factory).delete();
    expect(await core.prove(base64url(account.activation.keyObject), base64url(CHALLENGE))).toEqual({ ok: false, problem: "ended" });
    expect(core.getSnapshot()).toEqual({ state: "none", ended: { reason: "lost" } });
  });

  // breaks when the core is opened only at the first proof: the module's download and compile then sit inside the first connection's handshake
  it("starts opening the crypto core when it reads a kept login back, before any connection asks for a proof, and opens it once", async () => {
    const { store, indexedDb, account } = await loggedIn();
    let opened = 0;
    const opening = () => {
      opened += 1;
      return browserCrypto();
    };
    const next = new CompanionCore({ store, shelf: indexedDbShelf(indexedDb.factory), crypto: opening, subtle, now: () => T0 + 1000 });
    await next.load();
    expect(opened).toBe(1);
    expect(proofOf(await next.prove(base64url(account.activation.keyObject), base64url(CHALLENGE)))).toBeDefined();
    expect(opened).toBe(1);
  });

  it("opens no crypto core for a browser with no login: a visitor not logged in downloads no module", async () => {
    let opened = 0;
    const core = new CompanionCore({
      store: memoryStore(),
      shelf: indexedDbShelf(fakeIndexedDb().factory),
      crypto: () => {
        opened += 1;
        return browserCrypto();
      },
      subtle,
    });
    expect(await core.load()).toBeUndefined();
    expect(opened).toBe(0);
  });

  it("reads no login from a store that holds something else", async () => {
    const store = memoryStore();
    await store.set("sylo.companion", JSON.stringify({ account: "x", grant: "", id: "y", exp: "soon", session: "s", user: "u" }));
    const core = new CompanionCore({ store, shelf: indexedDbShelf(fakeIndexedDb().factory), crypto: browserCrypto, subtle });
    expect(await core.load()).toBeUndefined();
    expect(core.getSnapshot()).toEqual({ state: "none" });
  });
});
