// The vault and the fill seal through the package's API, in whichever runtime imports this: a phone adding the vault to its account and
// writing and reading logins, and the box's filler opening a login a phone sealed to its key, with what each refuses and what the instance
// keeps of a password once the call that handled it returned.

import { describe, expect, test } from "vitest";
import { type BundleChain, type CompiledModule, type FillContents, type PlatformDevice, type Result, SyloCrypto, SyloCryptoError } from "../../ts/index.ts";
import { contains, watched } from "./instance.ts";

const T0 = 1_790_000_000_000;
const MINUTE = 60_000;
const START = "box-start".padEnd(22, "0");
const FRAME = "https://login.example.com";
const PAGE = "https://www.example.com";
const PASSWORD = "a password long enough to find in memory, 52 characters";
const encoder = new TextEncoder();

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

type KeyPair = { readonly privateKey: CryptoKey; readonly publicKey: CryptoKey };

/** A platform device, its keys' public halves made by WebCrypto: the vault's calls sign with the identity key the core holds, not these. */
async function phone(crypto: SyloCrypto): Promise<PlatformDevice> {
  const publicKey = async (): Promise<Uint8Array> => {
    const pair = (await globalThis.crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as KeyPair;
    return new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", pair.publicKey));
  };
  const keys = [
    { role: "background" as const, pk: await publicKey() },
    { role: "biometric" as const, pk: await publicKey() },
  ];
  return ok(crypto.createDevice({ keys })).device;
}

function epochs(scopes: readonly string[]): { scope: string; epoch: number; from: number }[] {
  return scopes.map((scope) => ({ scope, epoch: 1, from: T0 }));
}

function opened(crypto: SyloCrypto, heads: readonly Uint8Array[]): BundleChain {
  return ok(crypto.openChain({ heads: [...heads], pinned: null })).chain;
}

function login(exp: number): FillContents {
  return { kind: "login", origins: [FRAME], top: PAGE, exp, username: "ana@example.com", password: PASSWORD, item: "AAECAwQFBgcICQoLDA0ODw" };
}

export function defineVaultTests(runtime: string, load: () => Promise<CompiledModule>): void {
  describe(`the vault and the fill seal in ${runtime}`, () => {
    test("a new account's genesis holds the vault, and a phone writes, reads and refuses its logins", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const device = await phone(crypto);
      const genesis = ok(device.genesis({ at: T0, epochs: epochs(["connectors", "conversation", "core", "profile", "vault"]) })).head;
      const chain = opened(crypto, [genesis]);
      expect(chain.vaultSecurity()).toEqual({ ok: true, security: 1 });
      expect(chain.last().vault).toBe(1);

      const contents = { kind: "login" as const, origins: [FRAME, PAGE], password: PASSWORD, username: "ana@example.com", title: "Example" };
      const sealed = ok(device.sealVaultItem({ chain, id: null, version: 1, contents, now: T0 + MINUTE }));
      expect(sealed.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
      const read = ok(device.openVaultItem({ chain, kind: "login", id: sealed.id, version: 1, seen: null, envelope: sealed.envelope })).item;
      expect(read).toEqual({
        kind: "login",
        item: sealed.id,
        version: 1,
        at: T0 + MINUTE,
        origins: [FRAME, PAGE],
        password: PASSWORD,
        method: null,
        provider: null,
        username: "ana@example.com",
        title: "Example",
        note: null,
        allow: null,
        ext: null,
      });

      const asked = { chain, kind: "login" as const, id: sealed.id, version: 1, envelope: sealed.envelope };
      expect(device.openVaultItem({ ...asked, seen: 2 })).toEqual({ ok: false, code: "stale_item" });
      expect(device.openVaultItem({ ...asked, version: 2, seen: null })).toEqual({ ok: false, code: "wrong_context" });
      expect(device.openVaultItem({ ...asked, kind: "never-fill", seen: null })).toEqual({ ok: false, code: "wrong_context" });
      expect(() => device.openVaultItem({ ...asked } as never)).toThrow(SyloCryptoError);
      const http = { ...contents, origins: ["http://login.example.com"] };
      expect(device.sealVaultItem({ chain, id: sealed.id, version: 2, contents: http, now: T0 })).toEqual({ ok: false, code: "invalid_object" });

      const site = ok(device.sealVaultItem({ chain, id: null, version: 1, contents: { kind: "never-fill", host: "bank.example.com" }, now: T0 }));
      const blocked = ok(device.openVaultItem({ chain, kind: "never-fill", id: site.id, version: 1, seen: 1, envelope: site.envelope })).item;
      expect(blocked).toEqual({ kind: "never-fill", item: site.id, version: 1, at: T0, host: "bank.example.com", ext: null });
    });

    test("the lock's secret is a vault item of the kind lock: it opens only as a lock, with the secret whole", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const device = await phone(crypto);
      const genesis = ok(device.genesis({ at: T0, epochs: epochs(["connectors", "conversation", "core", "profile", "vault"]) })).head;
      const chain = opened(crypto, [genesis]);
      const lock = ok(crypto.lockMake());
      const sealed = ok(
        device.sealVaultItem({ chain, id: null, version: 1, contents: { kind: "lock", lock: lock.lock, kid: lock.kid, ls: lock.ls }, now: T0 }),
      );
      const read = ok(device.openVaultItem({ chain, kind: "lock", id: sealed.id, version: 1, seen: null, envelope: sealed.envelope })).item;
      expect(read).toEqual({ kind: "lock", item: sealed.id, version: 1, at: T0, lock: lock.lock, kid: lock.kid, ls: lock.ls, ext: null });
      // another kind's name does not open it
      const asLogin = { chain, kind: "login" as const, id: sealed.id, version: 1, seen: null, envelope: sealed.envelope };
      expect(device.openVaultItem(asLogin)).toEqual({ ok: false, code: "wrong_context" });
      // a lock secret of the wrong length is refused by the core, not stored
      const short = { kind: "lock" as const, lock: lock.lock, kid: lock.kid, ls: lock.ls.slice(0, 31) };
      expect(device.sealVaultItem({ chain, id: null, version: 1, contents: short, now: T0 })).toEqual({ ok: false, code: "invalid_object" });
    });

    test("an older account adds the vault once, and the heads after it carry it on", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "local" });
      const device = crypto.createDevDevice();
      const genesis = ok(device.genesis({ at: T0, epochs: epochs(["conversation", "core"]) })).head;
      const chain = opened(crypto, [genesis]);
      expect(chain.vaultSecurity()).toEqual({ ok: true, security: 0 });
      expect(chain.last().vault).toBeNull();
      const contents = { kind: "login" as const, origins: [FRAME], password: "x" };
      expect(() => device.sealVaultItem({ chain, id: null, version: 1, contents, now: T0 })).toThrow(SyloCryptoError);

      const added = ok(device.signVaultHead({ chain, from: T0, at: T0 + MINUTE })).head;
      ok(chain.extend(added));
      expect(chain.vaultSecurity()).toEqual({ ok: true, security: 1 });
      expect(chain.last().scopes.map((entry) => entry.scope)).toEqual(["conversation", "core", "vault"]);
      expect(() => device.signVaultHead({ chain, from: T0, at: T0 + MINUTE })).toThrow(SyloCryptoError);
      const sealed = ok(device.sealVaultItem({ chain, id: null, version: 1, contents, now: T0 + MINUTE }));
      const read = ok(device.openVaultItem({ chain, kind: "login", id: sealed.id, version: 1, seen: null, envelope: sealed.envelope })).item;
      expect(read.kind === "login" ? read.password : null).toBe("x");

      // A head a caller builds without `ext.vault` would extend the chain, which no verifier refuses for it, and no device would read the
      // vault on it again: the core signs none, whoever builds it.
      const last = chain.last();
      const members = { seq: last.seq + 1, account: last.account, prev: last.head, at: T0 + 2 * MINUTE, devices: [device.deviceEntry()] };
      const scopes = last.scopes.map((entry) => ({ scope: entry.scope, epoch: entry.epoch, kem: entry.kem, pk: entry.pk, from: entry.from }));
      expect(() => device.signHead({ ...members, scopes })).toThrow(/ext\.vault/);
      expect(() => device.signHead({ ...members, scopes, ext: { vault: 0 } })).toThrow(SyloCryptoError);
      ok(chain.extend(ok(device.signHead({ ...members, scopes, ext: { vault: 1 } })).head));
      expect(chain.vaultSecurity()).toEqual({ ok: true, security: 1 });
      expect(device.openVaultItem({ chain, kind: "login", id: sealed.id, version: 1, seen: null, envelope: sealed.envelope }).ok).toBe(true);
    });

    test("a login's own word (ext.fills, ask or own) round trips through seal and open, and shows in its labels", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const device = await phone(crypto);
      const chain = opened(crypto, [ok(device.genesis({ at: T0, epochs: epochs(["core", "vault"]) })).head]);
      for (const fills of ["ask", "own"] as const) {
        const contents = { kind: "login" as const, origins: [FRAME], password: PASSWORD, username: "ana@example.com", ext: { fills } };
        const saved = ok(device.sealVaultItem({ chain, id: null, version: 1, contents, now: T0 }));
        const record = { chain, kind: "login" as const, id: saved.id, version: 1, seen: null, envelope: saved.envelope };
        expect(ok(device.openVaultItem(record)).item).toMatchObject({ kind: "login", ext: { fills } });
        expect(ok(device.openVaultLabels({ ...record, seen: 1 })).labels).toMatchObject({ kind: "login", fills });
      }
    });

    test("a phone opens a login's labels alone, and seals a saved login for a fill from its record, the filler opening it for its field", async () => {
      const box = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const device = await phone(crypto);
      const chain = opened(crypto, [ok(device.genesis({ at: T0, epochs: epochs(["core", "vault"]) })).head]);
      const contents = { kind: "login" as const, origins: [FRAME], password: PASSWORD, username: "ana@example.com", title: "Example", note: "in the safe" };
      const saved = ok(device.sealVaultItem({ chain, id: null, version: 1, contents, now: T0 }));
      const record = { chain, kind: "login" as const, id: saved.id, version: 1, seen: 1, envelope: saved.envelope };
      const labels = ok(device.openVaultLabels(record)).labels;
      expect(labels).toEqual({
        kind: "login",
        item: saved.id,
        version: 1,
        at: T0,
        origins: [FRAME],
        username: "ana@example.com",
        title: "Example",
        method: null,
        provider: null,
        hasPassword: true,
        allow: null,
        fills: null,
      });
      expect(device.openVaultLabels({ ...record, seen: 2 })).toEqual({ ok: false, code: "stale_item" });
      expect(device.openVaultLabels({ ...record, kind: "never-fill" })).toEqual({ ok: false, code: "wrong_context" });

      const { fillKey } = ok(box.createFillKey({ run: "run-7", start: START }));
      const fill = globalThis.crypto.getRandomValues(new Uint8Array(16));
      const asked = { ...record, key: fillKey.key, run: "run-7", fill, field: "password" as const, origin: FRAME, top: PAGE, exp: T0 + 5 * MINUTE, now: T0 };
      const { sealed } = ok(device.sealVaultFill(asked));
      const reading = { fill, field: "password" as const, origin: FRAME, top: PAGE, now: T0 + MINUTE, sealed };
      expect(fillKey.openFill(reading)).toEqual({ ok: true, kind: "login", username: "ana@example.com", password: PASSWORD, item: saved.id });
      const typed = ok(crypto.sealFill({ key: fillKey.key, run: "run-7", fill, contents: login(T0 + MINUTE), now: T0 })).sealed;
      expect(sealed.length).toBe(typed.length);
      expect(device.sealVaultFill({ ...asked, run: "run-8" })).toEqual({ ok: false, code: "wrong_run" });
      expect(device.sealVaultFill({ ...asked, field: "code" })).toEqual({ ok: false, code: "wrong_kind" });
      expect(device.sealVaultFill({ ...asked, exp: T0 + 10 * MINUTE + 1 })).toEqual({ ok: false, code: "invalid_object" });
      expect(device.sealVaultFill({ ...asked, origin: "https://accounts.example.com" })).toEqual({ ok: false, code: "wrong_origin" });
      expect(device.sealVaultFill({ ...asked, seen: 2 })).toEqual({ ok: false, code: "stale_item" });
      const site = ok(device.sealVaultItem({ chain, id: null, version: 1, contents: { kind: "never-fill", host: "bank.example.com" }, now: T0 }));
      expect(device.sealVaultFill({ ...asked, id: site.id, envelope: site.envelope })).toEqual({ ok: false, code: "wrong_context" });
      expect(ok(device.openVaultLabels({ ...record, kind: "never-fill", id: site.id, envelope: site.envelope })).labels).toEqual({
        kind: "never-fill",
        item: site.id,
        version: 1,
        at: T0,
        host: "bank.example.com",
        ext: null,
      });
      expect(() => device.sealVaultFill({ ...asked, seen: undefined } as never)).toThrow(SyloCryptoError);
      // What crosses into JavaScript on those paths: labels and a seal, never the password.
      expect(contains(sealed, encoder.encode(PASSWORD.slice(0, 16)))).toBe(false);
      expect(JSON.stringify(labels)).not.toContain(PASSWORD.slice(0, 16));
    });

    test("a login with no password keeps how it signs in, lists without a password, and seals a fill with its username alone (rules 122, 142 and 143)", async () => {
      const box = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const device = await phone(crypto);
      const chain = opened(crypto, [ok(device.genesis({ at: T0, epochs: epochs(["core", "vault"]) })).head]);
      const contents = { kind: "login" as const, origins: [FRAME], username: "ana@example.com", method: "social" as const, provider: "Google" };
      const saved = ok(device.sealVaultItem({ chain, id: null, version: 1, contents, now: T0 }));
      const record = { chain, kind: "login" as const, id: saved.id, version: 1, seen: 1, envelope: saved.envelope };
      expect(ok(device.openVaultLabels(record)).labels).toEqual({
        kind: "login",
        item: saved.id,
        version: 1,
        at: T0,
        origins: [FRAME],
        username: "ana@example.com",
        title: null,
        method: "social",
        provider: "Google",
        hasPassword: false,
        allow: null,
        fills: null,
      });
      expect(ok(device.openVaultItem(record)).item).toMatchObject({ kind: "login", password: null, method: "social", provider: "Google" });
      const { fillKey } = ok(box.createFillKey({ run: "run-9", start: START }));
      const fill = globalThis.crypto.getRandomValues(new Uint8Array(16));
      const asked = { ...record, key: fillKey.key, run: "run-9", fill, field: "password" as const, origin: FRAME, top: PAGE, exp: T0 + 5 * MINUTE, now: T0 };
      const { sealed } = ok(device.sealVaultFill(asked));
      const reading = { fill, field: "password" as const, origin: FRAME, top: PAGE, now: T0 + MINUTE, sealed };
      expect(fillKey.openFill(reading)).toEqual({ ok: true, kind: "login", username: "ana@example.com", password: null, item: saved.id });
      // a login holds an account, a password or both; a provider belongs to the social method alone
      expect(device.sealVaultItem({ chain, id: null, version: 1, contents: { kind: "login", origins: [FRAME] }, now: T0 })).toEqual({
        ok: false,
        code: "invalid_object",
      });
      expect(device.sealVaultItem({ chain, id: null, version: 1, contents: { ...contents, method: "email" as const }, now: T0 })).toEqual({
        ok: false,
        code: "invalid_object",
      });
      expect(
        device.sealVaultItem({ chain, id: null, version: 1, contents: { kind: "login", origins: [FRAME], password: PASSWORD, method: "passkey" }, now: T0 }).ok,
      ).toBe(true);
    });

    test("a phone checks the filler's key and seals a login to it, which the filler opens for its field and frame alone", async () => {
      const box = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const device = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const { fillKey } = ok(box.createFillKey({ run: "run-7", start: START }));
      expect(box.createFillKey({ run: "run-7", start: "short" })).toEqual({ ok: false, code: "invalid_object" });
      const key = fillKey.key;
      key.fill(0);
      expect(fillKey.key).not.toEqual(key);
      expect(device.checkFillKey({ key: fillKey.key, run: "run-7" })).toEqual({ ok: true, id: fillKey.id, kid: fillKey.kid, run: "run-7", start: START });
      expect(device.checkFillKey({ key: fillKey.key, run: "run-8" })).toEqual({ ok: false, code: "wrong_run" });

      const fill = globalThis.crypto.getRandomValues(new Uint8Array(16));
      const sealed = ok(device.sealFill({ key: fillKey.key, run: "run-7", fill, contents: login(T0 + 5 * MINUTE), now: T0 })).sealed;
      const request = { fill, field: "password" as const, origin: FRAME, top: PAGE, now: T0 + MINUTE, sealed };
      expect(fillKey.openFill(request)).toEqual({ ok: true, kind: "login", username: "ana@example.com", password: PASSWORD, item: "AAECAwQFBgcICQoLDA0ODw" });
      expect(fillKey.openFill({ ...request, field: "code" })).toEqual({ ok: false, code: "wrong_kind" });
      expect(fillKey.openFill({ ...request, origin: "https://other.example.com" })).toEqual({ ok: false, code: "wrong_origin" });
      expect(fillKey.openFill({ ...request, top: FRAME })).toEqual({ ok: false, code: "wrong_origin" });
      expect(fillKey.openFill({ ...request, now: T0 + 5 * MINUTE })).toEqual({ ok: false, code: "expired" });
      expect(fillKey.openFill({ ...request, fill: new Uint8Array(16) })).toEqual({ ok: false, code: "wrong_context" });
      const restarted = ok(box.createFillKey({ run: "run-7", start: START })).fillKey;
      expect(restarted.openFill(request)).toEqual({ ok: false, code: "wrong_recipient" });

      const code = { kind: "code" as const, origins: [FRAME], top: PAGE, exp: T0 + MINUTE, code: "482913" };
      const sealedCode = ok(device.sealFill({ key: fillKey.key, run: "run-7", fill, contents: code, now: T0 })).sealed;
      expect(fillKey.openFill({ ...request, field: "code", now: T0, sealed: sealedCode })).toEqual({ ok: true, kind: "code", code: "482913" });
      expect(sealedCode.length).toBe(sealed.length);
      for (const exp of [T0, T0 + 10 * MINUTE + 1]) {
        expect(device.sealFill({ key: fillKey.key, run: "run-7", fill, contents: login(exp), now: T0 })).toEqual({ ok: false, code: "invalid_object" });
      }

      fillKey.drop();
      expect(() => fillKey.openFill(request)).toThrow(SyloCryptoError);
    });

    test("an instance keeps no window of a password once the call that sealed, opened or filled it returned", async () => {
      const box = watched(await load(), { environment: "staging" });
      const phoneSide = watched(await load(), { environment: "staging" });
      const device = await phone(phoneSide.crypto);
      const genesis = ok(device.genesis({ at: T0, epochs: epochs(["core", "vault"]) })).head;
      const chain = opened(phoneSide.crypto, [genesis]);
      const windows = Array.from({ length: PASSWORD.length - 15 }, (_, at) => encoder.encode(PASSWORD.slice(at, at + 16)));
      const kept = (memory: Uint8Array): boolean => windows.some((window) => contains(memory, window));

      const sealed = ok(device.sealVaultItem({ chain, id: null, version: 1, contents: { kind: "login", origins: [FRAME], password: PASSWORD }, now: T0 }));
      ok(device.openVaultItem({ chain, kind: "login", id: sealed.id, version: 1, seen: null, envelope: sealed.envelope }));
      const { fillKey } = ok(box.crypto.createFillKey({ run: "run-7", start: START }));
      const fill = new Uint8Array(16).fill(5);
      const seal = ok(phoneSide.crypto.sealFill({ key: fillKey.key, run: "run-7", fill, contents: login(T0 + MINUTE), now: T0 })).sealed;
      expect(kept(phoneSide.memory())).toBe(false);
      const record = { chain, kind: "login" as const, id: sealed.id, version: 1, seen: null, envelope: sealed.envelope };
      ok(device.openVaultLabels(record));
      expect(kept(phoneSide.memory())).toBe(false);
      const asked = { ...record, key: fillKey.key, run: "run-7", fill, field: "password" as const, origin: FRAME, top: PAGE, exp: T0 + MINUTE, now: T0 };
      ok(device.sealVaultFill(asked));
      expect(kept(phoneSide.memory())).toBe(false);
      ok(fillKey.openFill({ fill, field: "password", origin: FRAME, top: PAGE, now: T0, sealed: seal }));
      expect(kept(box.memory())).toBe(false);
    });
  });
}
