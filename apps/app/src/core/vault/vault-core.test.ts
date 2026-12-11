// The vault on a device (crypto objects spec, rules 119 to 124): added once to an older account, read and written as `vault` records the
// backend holds sealed, opened on another of the account's devices, never kept for a site never filled, an older version refused, and a
// password shown only after the biometric check and never put on the clipboard.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { type AuditEvent, auditEventSchema } from "@sylo/protocol/client/audit";
import type { AuditSink } from "@sylo/protocol/client/audit-sink";
import { describe, expect, it } from "vitest";
import { appLog } from "../diagnostics/app-log.ts";
import { memoryStore } from "../platform/device-store.ts";
import type { PageCheck, VaultKeys } from "./keys.ts";
import { vaultRecords } from "./records.ts";
import { fakeAccount, fakeVaultBackend, fakeVaultKeys } from "./test-vault.ts";
import { VaultCore } from "./vault-core.ts";

const NOW = Date.UTC(2026, 9, 19, 12, 0, 0);
const LOGIN = { username: "ana@example.com", password: "correct horse battery staple" };

function device(
  keys: VaultKeys | undefined,
  backend: ReturnType<typeof fakeVaultBackend>,
  more: { audit?: AuditSink; pageCheck?: (prompt: string) => Promise<PageCheck> } = {},
) {
  const store = memoryStore();
  let next = 0;
  const core = new VaultCore({
    keys: async () => keys,
    records: vaultRecords(backend.target),
    target: backend.target,
    store,
    now: () => NOW,
    newId: () => {
      next += 1;
      return encodeBase64url(new Uint8Array(16).fill(next));
    },
    ...more,
  });
  return { core, store };
}

describe("the vault's keys on the chain", () => {
  it("adds the vault to an account made before it, once, then reads it", async () => {
    const account = fakeAccount(0);
    const backend = fakeVaultBackend(account);
    const { core } = device(fakeVaultKeys(account), backend);
    await core.refresh();
    expect(account.security).toBe(1);
    expect(core.getSnapshot()).toMatchObject({ status: "ready", logins: [], neverFill: [], presence: "biometric" });
    await core.refresh();
    expect(backend.requests.filter((request) => request === "POST /v1/bundle")).toHaveLength(1);
  });

  it("takes another device's head when it landed first, and adds no second", async () => {
    const account = fakeAccount(0);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account);
    let looked = false;
    // This device looked before the other's head landed: it signs one of its own, which the backend refuses for the other's.
    const late: VaultKeys = {
      ...keys,
      security: () => {
        if (!looked) {
          looked = true;
          account.security = 1;
          return { ok: true, security: 0 };
        }
        return keys.security();
      },
    };
    const { core } = device(late, backend);
    await core.refresh();
    expect(core.getSnapshot().status).toBe("ready");
    expect(backend.requests).toContain("GET /v1/bundle");
  });

  it("reads and writes nothing of a vault of a newer format than it knows", async () => {
    const account = fakeAccount(2);
    const backend = fakeVaultBackend(account);
    const { core } = device(fakeVaultKeys(account), backend);
    await core.refresh();
    expect(core.getSnapshot().status).toBe("update");
    expect(await core.addLogin({ site: "example.com" }, LOGIN)).toEqual({ ok: false, code: "update" });
    expect(backend.requests.some((request) => request.includes("/v1/records") || request.includes("/v1/changesets"))).toBe(false);
  });

  it("is unavailable on a device with no vault keys", async () => {
    const backend = fakeVaultBackend(fakeAccount(1));
    const { core } = device(undefined, backend);
    await core.refresh();
    expect(core.getSnapshot().status).toBe("unavailable");
    expect(await core.addLogin({ site: "example.com" }, LOGIN)).toEqual({ ok: false, code: "unavailable" });
  });

  it("reads the vault again before a write whose keys' chain lost it since the read, and seals once it holds it", async () => {
    const account = fakeAccount(0);
    const backend = fakeVaultBackend(account);
    const { core } = device(fakeVaultKeys(account), backend);
    await core.refresh();
    expect(core.getSnapshot().status).toBe("ready");
    // the device's own chain went back to one without the vault's head after the read
    account.security = 0;
    expect(await core.addLogin({ site: "example.com" }, LOGIN)).toMatchObject({ ok: true });
    expect(await core.addNeverFill("example.org")).toMatchObject({ ok: true });
    expect(account.security).toBe(1);
    expect(backend.requests.filter((request) => request === "POST /v1/bundle")).toHaveLength(2);
  });

  it("writes with the session device's keys as they are now, not as its last read had them", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const sealedBy: string[] = [];
    const tracked = (keys: VaultKeys, name: string): VaultKeys => ({
      ...keys,
      sealVault: (input) => {
        sealedBy.push(name);
        return keys.sealVault(input);
      },
    });
    let current = tracked(fakeVaultKeys(account, { family: "dev" }), "dev");
    const core = new VaultCore({
      keys: async () => current,
      records: vaultRecords(backend.target),
      target: backend.target,
      store: memoryStore(),
      now: () => NOW,
    });
    await core.refresh();
    // the phone's dev device moved to the platform's keys since: a new device of the same account
    current = tracked(fakeVaultKeys(account), "platform");
    expect(await core.addLogin({ site: "example.com" }, LOGIN)).toMatchObject({ ok: true });
    expect(sealedBy).toEqual(["platform"]);
  });
});

describe("a write the vault refuses", () => {
  it("is the vault's own refusal when the crypto core refuses the seal, never the typed fields', and tells the app's log why", async () => {
    appLog.clear();
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const refusing: VaultKeys = {
      ...fakeVaultKeys(account),
      sealVault: () => ({ ok: false, code: "threw:SyloCryptoError", detail: "the_account_has_no_vault_yet" }),
    };
    const { core } = device(refusing, backend);
    expect(await core.addLogin({ site: "example.com" }, LOGIN)).toEqual({ ok: false, code: "unavailable" });
    expect(await core.addNeverFill("example.org")).toEqual({ ok: false, code: "unavailable" });
    expect(backend.requests).not.toContain("POST /v1/changesets");
    const refused = { outcome: "refused", step: "seal", refusal: "unavailable", code: "threw:SyloCryptoError", detail: "the_account_has_no_vault_yet" };
    const facts = { security: 1, family: "platform", status: "ready" };
    expect(
      appLog
        .getSnapshot()
        .filter((entry) => entry.event === "vault.write")
        .map((entry) => entry.fields),
    ).toEqual([
      { ...refused, op: "never-fill", ...facts },
      { ...refused, op: "login", ...facts },
    ]);
  });

  it("is `text` only for what was typed, which the log never holds", async () => {
    appLog.clear();
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const { core } = device(fakeVaultKeys(account), backend);
    await core.refresh();
    expect(await core.addLogin({ site: "example.com" }, { username: LOGIN.username, password: "line\nfeed" })).toEqual({ ok: false, code: "text" });
    const [entry] = appLog.getSnapshot();
    expect(entry).toMatchObject({ event: "vault.write", fields: { outcome: "refused", op: "login", step: "contents", refusal: "text", security: 1 } });
    const told = JSON.stringify(appLog.getSnapshot());
    for (const said of [LOGIN.username, "line", "example.com"]) {
      expect(told.includes(said)).toBe(false);
    }
  });

  it("says why the vault can't be written now: no keys, or the backend out of reach", async () => {
    appLog.clear();
    const { core: keyless } = device(undefined, fakeVaultBackend(fakeAccount(1)));
    expect(await keyless.addLogin({ site: "example.com" }, LOGIN)).toEqual({ ok: false, code: "unavailable" });
    expect(appLog.getSnapshot().map((entry) => [entry.event, entry.fields])).toEqual([
      ["vault.write", { outcome: "refused", op: "login", step: "keys", refusal: "unavailable", code: "no_keys", status: "unavailable" }],
      ["vault.read", { outcome: "unavailable", code: "no_keys" }],
    ]);
    appLog.clear();
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const { core } = device(fakeVaultKeys(account), backend);
    await core.refresh();
    backend.offline = true;
    expect(await core.addLogin({ site: "example.com" }, LOGIN)).toEqual({ ok: false, code: "offline" });
    expect(appLog.getSnapshot().map((entry) => [entry.event, entry.fields])).toEqual([
      ["vault.write", { outcome: "refused", op: "login", step: "put", refusal: "offline", code: "network", security: 1, family: "platform", status: "ready" }],
    ]);
  });
});

describe("logins", () => {
  it("keeps a login on one device that opens on another, and the backend holds envelopes that say nothing of it", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const phone = device(fakeVaultKeys(account), backend);
    const kept = await phone.core.addLogin({ site: " Login.Example.com/sign-in " }, { ...LOGIN, title: "Example" });
    expect(kept).toMatchObject({
      ok: true,
      login: { origins: ["https://login.example.com"], site: "login.example.com", username: "ana@example.com", title: "Example" },
    });
    expect(backend.requests).toEqual([
      "GET /v1/changes",
      "GET /v1/records/vault/login",
      "GET /v1/records/vault/never-fill",
      "GET /v1/records/vault/otp",
      "POST /v1/changesets",
    ]);
    const [stored] = backend.records.values();
    expect(stored?.version).toBe(1);
    const tablet = device(fakeVaultKeys(account), backend);
    await tablet.core.refresh();
    expect(tablet.core.getSnapshot().logins).toEqual(phone.core.getSnapshot().logins);
    for (const envelope of backend.envelopes()) {
      const text = new TextDecoder().decode(envelope);
      for (const secret of [LOGIN.username, LOGIN.password, "login.example.com", "Example"]) {
        expect(text.includes(secret)).toBe(false);
      }
    }
    // What a screen holds of the vault names no password.
    expect(JSON.stringify(tablet.core.getSnapshot())).not.toContain(LOGIN.password);
  });

  it("lists logins from their labels alone: none is opened whole on a refresh, only to show its password", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const phone = device(fakeVaultKeys(account), backend);
    const kept = await phone.core.addLogin({ site: "example.com" }, { ...LOGIN, title: "Example" });
    const id = kept.ok ? kept.login.id : "";
    const keys = fakeVaultKeys(account);
    const tablet = device(keys, backend);
    await tablet.core.refresh();
    await tablet.core.refresh();
    expect(tablet.core.getSnapshot().logins).toMatchObject([{ id, site: "example.com", username: LOGIN.username, title: "Example" }]);
    expect(keys.openedWhole).toEqual([]);
    expect(await tablet.core.reveal(id, "Show your example.com password")).toEqual({ ok: true, password: LOGIN.password });
    expect(keys.openedWhole).toEqual([{ kind: "login", id, version: 1 }]);
  });

  it("keeps a site typed as an http address as the same host's https origin, its port 80 left out", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const { core } = device(fakeVaultKeys(account), backend);
    await core.refresh();
    const kept = await core.addLogin({ site: "http://Forum.Example.com:80/login" }, LOGIN);
    expect(kept).toMatchObject({ ok: true, login: { origins: ["https://forum.example.com"] } });
  });

  it("refuses what isn't a site, and a password that isn't one, before anything is sent", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const { core } = device(fakeVaultKeys(account), backend);
    await core.refresh();
    for (const site of ["netflix", "http://192.0.2.1", "192.0.2.1", "ana@example.com:pw@example.com", "ftp://example.com"]) {
      expect(await core.addLogin({ site }, LOGIN), site).toEqual({ ok: false, code: "site" });
    }
    expect(await core.addLogin({ site: "example.com" }, { password: "" })).toEqual({ ok: false, code: "text" });
    expect(await core.addLogin({ site: "example.com" }, { password: "line\nfeed" })).toEqual({ ok: false, code: "text" });
    expect(backend.requests).not.toContain("POST /v1/changesets");
  });

  it("refuses an older version of a record the backend serves back", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const phone = device(fakeVaultKeys(account), backend);
    const kept = await phone.core.addLogin({ site: "example.com" }, LOGIN);
    const id = kept.ok ? kept.login.id : "";
    const tablet = device(fakeVaultKeys(account), backend);
    await tablet.store.set(`sylo.vault.seen.${encodeBase64url(account.account)}`, JSON.stringify({ [id]: 3 }));
    await tablet.core.refresh();
    expect(tablet.core.getSnapshot().logins).toEqual([]);
  });

  it("edits a login into its next version: the same id and origins, the username or password changed, the other kept", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const phone = device(fakeVaultKeys(account), backend);
    const kept = await phone.core.addLogin({ site: "example.com" }, { ...LOGIN, title: "Example", note: "work" });
    const id = kept.ok ? kept.login.id : "";
    const changed = await phone.core.editLogin(id, { password: "a new long passphrase" });
    expect(changed).toMatchObject({ ok: true, login: { id, origins: ["https://example.com"], username: LOGIN.username, title: "Example" } });
    expect(backend.records.get(`login ${id}`)?.version).toBe(2);
    const keys = fakeVaultKeys(account, { checks: ["passed"] });
    const tablet = device(keys, backend);
    await tablet.core.refresh();
    expect(await tablet.core.reveal(id, "Show")).toEqual({ ok: true, password: "a new long passphrase" });
    // a new username alone keeps the password; a blank one takes the username off
    expect(await phone.core.editLogin(id, { username: " bo@example.com " })).toMatchObject({ ok: true, login: { username: "bo@example.com" } });
    const third = device(fakeVaultKeys(account, { checks: ["passed", "passed"] }), backend);
    await third.core.refresh();
    expect(await third.core.reveal(id, "Show")).toEqual({ ok: true, password: "a new long passphrase" });
    const cleared = await phone.core.editLogin(id, { username: "  " });
    expect(cleared.ok && cleared.login.username).toBeUndefined();
    expect(phone.core.getSnapshot().logins).toHaveLength(1);
    for (const envelope of backend.envelopes()) {
      expect(new TextDecoder().decode(envelope)).not.toContain("a new long passphrase");
    }
  });

  it("keeps what no form shows through an edit: the origin the person allowed", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const phone = device(fakeVaultKeys(account), backend);
    const kept = await phone.core.addLogin({ site: "example.com" }, LOGIN);
    const id = kept.ok ? kept.login.id : "";
    const origins = ["https://example.com", "https://example.com:8443"];
    expect(await phone.core.allow(id, "https://example.com:8443")).toMatchObject({ ok: true, item: { origins } });
    expect(await phone.core.editLogin(id, { password: "a new long passphrase" })).toMatchObject({ ok: true, login: { id, origins } });
    const tablet = device(fakeVaultKeys(account), backend);
    await tablet.core.refresh();
    expect(tablet.core.getSnapshot().logins).toMatchObject([{ id, origins }]);
  });

  it("writes another page of the site into a login at the person's yes, so it is exact there; its own origin is left alone, a seventeenth is too_large", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const phone = device(fakeVaultKeys(account), backend);
    const kept = await phone.core.addLogin({ site: "example.com" }, LOGIN);
    const id = kept.ok ? kept.login.id : "";
    const login = phone.core.getSnapshot().logins[0] ?? { origins: [] };
    expect(phone.core.matchAt(login, "https://login.example.com")).toBe("site");
    // change allow-origin-site-once: the scope origin writes a site origin in (rule 182), as a sibling's
    const origins = ["https://example.com", "https://login.example.com"];
    expect(await phone.core.allow(id, "https://login.example.com")).toMatchObject({ ok: true, item: { origins } });
    expect(phone.core.matchAt(phone.core.getSnapshot().logins[0] ?? { origins: [] }, "https://login.example.com")).toBe("exact");
    expect(await phone.core.allow(id, "https://example.com")).toMatchObject({ ok: true, item: { origins } });
    expect(await phone.core.allow(id, "https://example.org")).toMatchObject({ ok: false, code: "site" });
    for (let n = 0; n < 14; n += 1) {
      expect((await phone.core.allow(id, `https://a${n}.example.com`)).ok).toBe(true);
    }
    expect(phone.core.getSnapshot().logins[0]?.origins).toHaveLength(16);
    expect(await phone.core.allow(id, "https://b.example.com")).toEqual({ ok: false, code: "too_large" });
  });

  it("writes who answers a sign-in with a login in its ext (rule 122), keeps it through an edit, and another device reads it", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const phone = device(fakeVaultKeys(account), backend);
    const said = await phone.core.addLogin({ site: "example.com" }, LOGIN, "own");
    const none = await phone.core.addLogin({ site: "example.org" }, LOGIN);
    const id = said.ok ? said.login.id : "";
    expect(said).toMatchObject({ ok: true, login: { fills: "own" } });
    // a login written with no word says none, so it follows the level
    expect(none.ok && none.login.fills).toBeUndefined();
    expect(await phone.core.setFills(id, "ask")).toMatchObject({ ok: true, login: { id, fills: "ask" } });
    expect(await phone.core.editLogin(id, { password: "a new long passphrase" })).toMatchObject({ ok: true, login: { id, fills: "ask" } });
    const tablet = device(fakeVaultKeys(account), backend);
    await tablet.core.refresh();
    expect(tablet.core.getSnapshot().logins.find((login) => login.id === id)?.fills).toBe("ask");
    expect(await phone.core.setFills("missing", "own")).toEqual({ ok: false, code: "gone" });
    // nothing of the word is the password: the sealed records hold neither in the clear
    for (const envelope of backend.envelopes()) {
      expect(new TextDecoder().decode(envelope)).not.toContain("a new long passphrase");
    }
  });

  it("moves a login to the site the person typed, with its password, and the old site's allowed port left behind", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const phone = device(fakeVaultKeys(account), backend);
    const kept = await phone.core.addLogin({ site: "example.com" }, LOGIN);
    const id = kept.ok ? kept.login.id : "";
    await phone.core.allow(id, "https://example.com:8443");
    // the same site, typed another way, moves nothing and keeps the port the person allowed
    expect(await phone.core.editLogin(id, { site: "https://example.com/login" })).toMatchObject({
      ok: true,
      login: { origins: ["https://example.com", "https://example.com:8443"] },
    });
    const moved = await phone.core.editLogin(id, { site: "Example.org" });
    expect(moved).toMatchObject({ ok: true, login: { id, origins: ["https://example.org"], username: LOGIN.username } });
    expect(moved.ok && moved.login.allow).toBeFalsy();
    const tablet = device(fakeVaultKeys(account, { checks: ["passed"] }), backend);
    await tablet.core.refresh();
    expect(tablet.core.getSnapshot().logins).toMatchObject([{ id, origins: ["https://example.org"] }]);
    expect(await tablet.core.reveal(id, "Show")).toEqual({ ok: true, password: LOGIN.password });
  });

  it("moves a login to no site that isn't one, and to none never filled", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const { core } = device(fakeVaultKeys(account), backend);
    const kept = await core.addLogin({ site: "example.com" }, LOGIN);
    const id = kept.ok ? kept.login.id : "";
    expect(await core.editLogin(id, { site: "ftp://example.org" })).toEqual({ ok: false, code: "site" });
    expect(await core.editLogin(id, { site: "" })).toEqual({ ok: false, code: "site" });
    await core.addNeverFill("example.net");
    expect(await core.editLogin(id, { site: "example.net" })).toEqual({ ok: false, code: "never_fill" });
    expect(backend.records.get(`login ${id}`)?.version).toBe(1);
    expect(core.getSnapshot().logins).toMatchObject([{ id, origins: ["https://example.com"] }]);
  });

  it("edits nothing for a login it doesn't hold, or a password that isn't one", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const { core } = device(fakeVaultKeys(account), backend);
    const kept = await core.addLogin({ site: "example.com" }, LOGIN);
    const id = kept.ok ? kept.login.id : "";
    expect(await core.editLogin("AAAAAAAAAAAAAAAAAAAAAA", { password: "x1" })).toEqual({ ok: false, code: "gone" });
    expect(await core.editLogin(id, { password: "" })).toEqual({ ok: false, code: "text" });
    expect(backend.records.get(`login ${id}`)?.version).toBe(1);
  });

  it("deletes a login on every device", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const phone = device(fakeVaultKeys(account), backend);
    const kept = await phone.core.addLogin({ site: "example.com" }, LOGIN);
    const id = kept.ok ? kept.login.id : "";
    expect(await phone.core.remove(id)).toEqual({ ok: true });
    expect(phone.core.getSnapshot().logins).toEqual([]);
    expect([...backend.records.values()]).toEqual([{ version: 2 }]);
    const tablet = device(fakeVaultKeys(account), backend);
    await tablet.core.refresh();
    expect(tablet.core.getSnapshot().logins).toEqual([]);
    expect(await phone.core.remove(id)).toEqual({ ok: false, code: "gone" });
  });

  it("keeps showing what it read when the backend can't be reached, and says a write is offline", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const { core } = device(fakeVaultKeys(account), backend);
    await core.addLogin({ site: "example.com" }, LOGIN);
    backend.offline = true;
    await core.refresh();
    expect(core.getSnapshot()).toMatchObject({ status: "offline", logins: [{ site: "example.com" }] });
    expect(await core.addLogin({ site: "example.org" }, LOGIN)).toEqual({ ok: false, code: "offline" });
  });
});

describe("sites never filled", () => {
  it("keeps no login for a site the person never fills, or its subdomains, and none is refused that they did not list", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const { core } = device(fakeVaultKeys(account), backend);
    const listed = await core.addNeverFill("https://Bank.Example/login");
    expect(listed).toMatchObject({ ok: true, site: { host: "bank.example" } });
    expect(await core.addNeverFill("bank.example")).toEqual(listed);
    const before = backend.requests.length;
    expect(await core.addLogin({ site: "login.bank.example" }, LOGIN)).toEqual({ ok: false, code: "never_fill" });
    expect(await core.addLogin({ origin: "https://bank.example" }, LOGIN)).toEqual({ ok: false, code: "never_fill" });
    // an http address is taken as the same host's https origin first, and the never-fill check holds on that
    expect(await core.addLogin({ site: "http://login.bank.example:80/" }, LOGIN)).toEqual({ ok: false, code: "never_fill" });
    expect(backend.requests.length).toBe(before);
    // no list of ours stands in for theirs: a bank they did not list is kept like any shop
    expect(await core.addLogin({ site: "paypal.com" }, LOGIN)).toMatchObject({ ok: true });
    expect(core.neverFilled("https://www.paypal.com")).toBe(false);
    expect(await core.addLogin({ site: "notbank.example" }, LOGIN)).toMatchObject({ ok: true });
    expect(core.neverFilled("https://www.bank.example")).toBe(true);
    expect(core.neverFilled("https://notbank.example")).toBe(false);
  });

  it("offers no login on a page whose frame or top-level page is never filled", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const { core } = device(fakeVaultKeys(account), backend);
    await core.addLogin({ origin: "https://login.example.com" }, LOGIN);
    expect(core.loginsFor("https://login.example.com", "https://www.example.com")).toHaveLength(1);
    // Another page of the domain on the same port is the login's too (rule 181), another port is not.
    expect(core.loginsFor("https://www.example.com", "https://www.example.com")).toHaveLength(1);
    expect(core.loginsFor("https://login.example.com:8443", "https://www.example.com")).toEqual([]);
    await core.addNeverFill("www.example.com");
    expect(core.loginsFor("https://login.example.com", "https://www.example.com")).toEqual([]);
    expect(core.loginsFor("https://www.example.com", "https://www.example.com")).toEqual([]);
  });

  it("offers a login that holds a password for a password field, and a login with none for no password field", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const { core } = device(fakeVaultKeys(account), backend);
    await core.addLogin({ origin: "https://login.example.com" }, { username: "ana@example.com", method: "email" });
    expect(core.loginsFor("https://login.example.com", "https://login.example.com")).toEqual([]);
    expect(core.allowableFor("password", "https://login.example.com", "https://login.example.com")).toEqual([]);
    await core.addLogin({ origin: "https://login.example.com" }, { username: "bob@example.com", password: "a long passphrase here" });
    expect(core.loginsFor("https://login.example.com", "https://login.example.com")).toEqual([expect.objectContaining({ username: "bob@example.com" })]);
  });

  it("offers a sibling's login with a password for a more-origins question, and never one with none", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const { core } = device(fakeVaultKeys(account), backend);
    const sibling = "https://accounts.example.com:8443";
    await core.addLogin({ origin: "https://login.example.com" }, { username: "ana@example.com", method: "email" });
    // The login with no password has none to fill, so it is not worth asking the person to widen.
    expect(core.allowableFor("password", sibling, sibling)).toEqual([]);
    await core.addLogin({ origin: "https://login.example.com" }, { username: "bob@example.com", password: "a long passphrase here" });
    expect(core.allowableFor("password", sibling, sibling)).toEqual([expect.objectContaining({ kind: "login", username: "bob@example.com" })]);
  });

  it("counts every login at an origin, a login with no password too, though it offers only the ones with a password", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const { core } = device(fakeVaultKeys(account), backend);
    const origin = "https://login.example.com";
    await core.addLogin({ origin }, { username: "ana@example.com", method: "social", provider: "Google" });
    await core.addLogin({ origin }, { username: "bob@example.com", password: "a long passphrase here" });
    expect(core.loginsAt(origin, origin).map((login) => login.username)).toEqual(["ana@example.com", "bob@example.com"]);
    expect(core.loginsFor(origin, origin).map((login) => login.username)).toEqual(["bob@example.com"]);
    await core.addNeverFill("login.example.com");
    expect(core.loginsAt(origin, origin)).toEqual([]);
  });
});

describe("one login site (crypto objects rule 181, change login-site-shared-hosts)", () => {
  it("asks the core how a login takes in an origin, and whether a frame and its page are one site", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const { core } = device(fakeVaultKeys(account), backend);
    await core.refresh();
    const login = { origins: ["https://example.com"] };
    expect(core.matchAt(login, "https://example.com")).toBe("exact");
    expect(core.matchAt(login, "https://work.example.com")).toBe("site");
    expect(core.matchAt(login, "https://work.example.com:8443")).toBe("sibling");
    expect(core.matchAt(login, "https://example.org")).toBe("none");
    expect(core.oneSite("https://login.example.com", "https://www.example.com")).toBe(true);
    expect(core.oneSite("https://login.example.com:8443", "https://www.example.com")).toBe(true);
    expect(core.oneSite("https://login.example.com", "https://example.org")).toBe(false);
    expect(core.oneSite("https://acme.zendesk.com", "https://www.acme.zendesk.com")).toBe(true);
    expect(core.oneSite("https://acme.zendesk.com", "https://other.zendesk.com")).toBe(false);
  });

  it("offers no login of one customer's host on a shared host at another's, and asks no allowance there", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const { core } = device(fakeVaultKeys(account), backend);
    await core.addLogin({ origin: "https://acme.zendesk.com" }, LOGIN);
    const other = "https://other.zendesk.com";
    expect(core.loginsAt(other, other)).toEqual([]);
    expect(core.loginsFor(other, other)).toEqual([]);
    expect(core.allowableFor("password", other, other)).toEqual([]);
    expect(core.allowableFor("password", "https://other.zendesk.com:8443", other)).toEqual([]);
    // its own host, with www., is its site
    expect(core.loginsFor("https://www.acme.zendesk.com", "https://www.acme.zendesk.com")).toEqual([expect.objectContaining({ username: LOGIN.username })]);
  });
});

describe("showing a password", () => {
  it("shows it after the biometric check, and nothing when the check is dismissed or the device checks with a passcode", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account, { checks: ["passed", "cancelled"] });
    const { core } = device(keys, backend);
    const kept = await core.addLogin({ site: "example.com" }, LOGIN);
    const id = kept.ok ? kept.login.id : "";
    expect(await core.reveal(id, "Show your example.com password")).toEqual({ ok: true, password: LOGIN.password });
    expect(keys.prompts).toEqual(["Show your example.com password"]);
    expect(await core.reveal(id, "Show your example.com password")).toEqual({ ok: false, code: "cancelled" });
    keys.presenceIs = "passcode";
    expect(await core.reveal(id, "Show your example.com password")).toEqual({ ok: false, code: "passcode" });
    expect(keys.prompts).toHaveLength(2);
    expect(await core.reveal("AAAAAAAAAAAAAAAAAAAAAA", "Show")).toEqual({ ok: false, code: "gone" });
  });

  it("shows it on a device whose keys ask nobody after the page's own check, and says why when that check is missing, dismissed or refused", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const keys = fakeVaultKeys(account, { presence: "none", family: "dev" });
    const asked: string[] = [];
    const answers: PageCheck[] = ["passed", "cancelled", "failed", "unavailable"];
    const { core } = device(keys, backend, {
      pageCheck: async (prompt) => {
        asked.push(prompt);
        return answers.shift() ?? "unavailable";
      },
    });
    const kept = await core.addLogin({ site: "example.com" }, LOGIN);
    const id = kept.ok ? kept.login.id : "";
    expect(await core.reveal(id, "Show your example.com password")).toEqual({ ok: true, password: LOGIN.password });
    expect(asked).toEqual(["Show your example.com password"]);
    expect(await core.reveal(id, "Show")).toEqual({ ok: false, code: "cancelled" });
    expect(await core.reveal(id, "Show")).toEqual({ ok: false, code: "failed" });
    expect(await core.reveal(id, "Show")).toEqual({ ok: false, code: "no_check" });
    // the phone's own biometric prompt was never used for it
    expect(keys.prompts).toEqual([]);
  });

  it("never asks the page's check on a phone, and shows nothing on software keys when the page has no check", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const asked: string[] = [];
    const pageCheck = async (prompt: string): Promise<PageCheck> => {
      asked.push(prompt);
      return "passed";
    };
    // a platform device with no check set up is not a dev device: the page's check cannot stand in for hardware
    const phoneKeys = fakeVaultKeys(account, { presence: "none", family: "platform" });
    const phone = device(phoneKeys, backend, { pageCheck });
    const kept = await phone.core.addLogin({ site: "example.com" }, LOGIN);
    const id = kept.ok ? kept.login.id : "";
    expect(await phone.core.reveal(id, "Show")).toEqual({ ok: false, code: "no_check" });
    expect(asked).toEqual([]);
    const bare = device(fakeVaultKeys(account, { presence: "none", family: "dev" }), backend);
    await bare.core.refresh();
    expect(await bare.core.reveal(id, "Show")).toEqual({ ok: false, code: "no_check" });
  });

  it("never reaches the clipboard: nothing of the vault's core can write one", () => {
    const process = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
    const fs = process.getBuiltinModule("node:fs") as { readdirSync(path: URL): string[]; readFileSync(path: URL, encoding: "utf8"): string };
    const here = new URL("./", import.meta.url);
    const sources = fs.readdirSync(here).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
    expect(sources.length).toBeGreaterThan(4);
    for (const name of sources) {
      expect(fs.readFileSync(new URL(name, here), "utf8"), name).not.toMatch(/clipboard|Clipboard|pasteboard/);
    }
  });
});

describe("the audit trail of the vault", () => {
  function audited(account = fakeAccount(1)) {
    const backend = fakeVaultBackend(account);
    const events: AuditEvent[] = [];
    const { core } = device(fakeVaultKeys(account), backend, {
      audit: { emit: (event) => events.push(event) },
    });
    return { core, backend, events };
  }

  it("records a login added, then deleted, as the person's, with its id and no host, username, password or title", async () => {
    const { core, events } = audited();
    const kept = await core.addLogin({ site: "login.example.com/sign-in" }, { ...LOGIN, title: "Example" });
    const id = kept.ok ? kept.login.id : "";
    expect(events).toEqual([{ at: NOW, actor: "person", action: "vault.add", kind: "login", outcome: "done", item: id }]);
    expect(await core.remove(id)).toEqual({ ok: true });
    expect(events[1]).toEqual({ at: NOW, actor: "person", action: "vault.delete", kind: "login", outcome: "done", item: id });
    for (const event of events) {
      expect(auditEventSchema.safeParse(event).success).toBe(true);
    }
    expect(JSON.stringify(events)).not.toMatch(/ana@example|correct horse|Example|example\.com/);
  });

  it("records a login edit as the person's, with its id and nothing of what changed", async () => {
    const { core, events } = audited();
    const kept = await core.addLogin({ site: "example.com" }, LOGIN);
    const id = kept.ok ? kept.login.id : "";
    await core.editLogin(id, { password: "a new long passphrase" });
    await core.editLogin("AAAAAAAAAAAAAAAAAAAAAA", { password: "a new long passphrase" });
    expect(events.slice(1)).toEqual([
      { at: NOW, actor: "person", action: "vault.edit", kind: "login", outcome: "done", item: id },
      { at: NOW, actor: "person", action: "vault.edit", kind: "login", outcome: "failed", item: "AAAAAAAAAAAAAAAAAAAAAA" },
    ]);
    expect(JSON.stringify(events)).not.toContain("a new long passphrase");
  });

  it("records a refusal as refused and a vault that couldn't be written as failed, and still never a secret", async () => {
    const { core, backend, events } = audited();
    await core.refresh();
    await core.addNeverFill("paypal.com");
    events.length = 0;
    await core.addLogin({ site: "paypal.com" }, LOGIN);
    await core.addLogin({ site: "netflix" }, LOGIN);
    await core.addLogin({ site: "example.com" }, { password: "" });
    backend.offline = true;
    await core.addLogin({ site: "example.org" }, LOGIN);
    expect(events.map(({ action, outcome }) => [action, outcome])).toEqual([
      ["vault.add", "refused"],
      ["vault.add", "refused"],
      ["vault.add", "refused"],
      ["vault.add", "failed"],
    ]);
    expect(events.every((event) => event.site === undefined)).toBe(true);
    expect(JSON.stringify(events)).not.toContain(LOGIN.password);
  });

  it("records a site never filled added and removed as a site, and nothing for one already listed or an id it never held", async () => {
    const { core, events } = audited();
    const listed = await core.addNeverFill("https://Bank.Example/login");
    const id = listed.ok ? listed.site.id : "";
    await core.addNeverFill("bank.example");
    expect(events).toEqual([{ at: NOW, actor: "person", action: "vault.add", kind: "site", outcome: "done", item: id }]);
    await core.remove(id);
    expect(events[1]).toMatchObject({ action: "vault.delete", kind: "site", outcome: "done", item: id });
    await core.remove("never-held");
    expect(events).toHaveLength(2);
    expect(await core.addNeverFill("not a site")).toEqual({ ok: false, code: "site" });
    expect(events[2]).toMatchObject({ action: "vault.add", kind: "site", outcome: "refused" });
  });

  it("is not held up or undone by a sink that throws or rejects", async () => {
    const account = fakeAccount(1);
    const { core } = device(fakeVaultKeys(account), fakeVaultBackend(account), {
      audit: {
        emit: () => {
          throw new Error("trail down");
        },
      },
    });
    expect(await core.addLogin({ site: "example.com" }, LOGIN)).toMatchObject({ ok: true });
    const later = device(fakeVaultKeys(account), fakeVaultBackend(account), {
      audit: { emit: () => Promise.reject(new Error("trail down")) as unknown as undefined },
    });
    expect(await later.core.addLogin({ site: "example.org" }, LOGIN)).toMatchObject({ ok: true });
  });
});

describe("logins that don't sign in with a password (crypto objects spec, rule 122)", () => {
  it("keeps a login with an account and no password, which lists as one without a password", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const phone = device(fakeVaultKeys(account), backend);
    const kept = await phone.core.addLogin({ site: "example.com" }, { username: "ana@example.com" });
    expect(kept).toMatchObject({ ok: true, login: { username: "ana@example.com", hasPassword: false } });
    const tablet = device(fakeVaultKeys(account), backend);
    await tablet.core.refresh();
    expect(tablet.core.getSnapshot().logins).toMatchObject([{ username: "ana@example.com", hasPassword: false }]);
    expect(tablet.core.getSnapshot().logins[0]?.method).toBeUndefined();
    // there is no password to show, which is said as such (not as a login gone from the vault) and asks the person for nothing
    const id = kept.ok ? kept.login.id : "";
    expect(await tablet.core.reveal(id, "Show")).toEqual({ ok: false, code: "no_password" });
    expect(await tablet.core.reveal("AAAAAAAAAAAAAAAAAAAAAA", "Show")).toEqual({ ok: false, code: "gone" });
  });

  it("keeps how the person signs in: a social account with who it is with, an emailed code, a passkey", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const phone = device(fakeVaultKeys(account), backend);
    const social = await phone.core.addLogin({ site: "example.com" }, { username: "ana@example.com", method: "social", provider: "Google" });
    expect(social).toMatchObject({ ok: true, login: { method: "social", provider: "Google", hasPassword: false } });
    expect(await phone.core.addLogin({ site: "example.org" }, { username: "ana@example.com", method: "email" })).toMatchObject({
      ok: true,
      login: { method: "email", hasPassword: false },
    });
    expect(await phone.core.addLogin({ site: "example.net" }, { username: "ana@example.com", method: "passkey" })).toMatchObject({
      ok: true,
      login: { method: "passkey" },
    });
    const tablet = device(fakeVaultKeys(account), backend);
    await tablet.core.refresh();
    expect(
      tablet.core
        .getSnapshot()
        .logins.map(({ method }) => method)
        .sort(),
    ).toEqual(["email", "passkey", "social"]);
  });

  it("refuses a login with neither an account nor a password, an unknown method, and a provider for any method but social", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const phone = device(fakeVaultKeys(account), backend);
    expect(await phone.core.addLogin({ site: "example.com" }, { method: "email" })).toEqual({ ok: false, code: "text" });
    expect(await phone.core.addLogin({ site: "example.com" }, { username: "ana", provider: "Google" })).toEqual({ ok: false, code: "text" });
    expect(await phone.core.addLogin({ site: "example.com" }, { username: "ana", method: "email", provider: "Google" })).toEqual({ ok: false, code: "text" });
    expect(await phone.core.addLogin({ site: "example.com" }, { username: "ana", method: "social", provider: "" })).toEqual({ ok: false, code: "text" });
    expect(await phone.core.addLogin({ site: "example.com" }, { username: "ana", method: "magic" as never })).toEqual({ ok: false, code: "text" });
    expect(await phone.core.addLogin({ site: "example.com" }, { username: "ana", method: "password" as never })).toEqual({ ok: false, code: "text" });
    expect(backend.records.size).toBe(0);
  });

  it("edits the method, adds a password to a login that had none, and takes one off", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const phone = device(fakeVaultKeys(account), backend);
    const kept = await phone.core.addLogin({ site: "example.com" }, { username: "ana@example.com", method: "social", provider: "Google" });
    const id = kept.ok ? kept.login.id : "";
    const withPassword = await phone.core.editLogin(id, { password: "a new long passphrase", method: null, provider: null });
    // a password login has no method: nothing the core keeps says "password"
    expect(withPassword).toMatchObject({ ok: true, login: { id, hasPassword: true } });
    expect(withPassword.ok && withPassword.login.method).toBeUndefined();
    expect(withPassword.ok && withPassword.login.provider).toBeUndefined();
    const keys = fakeVaultKeys(account, { checks: ["passed"] });
    const tablet = device(keys, backend);
    await tablet.core.refresh();
    expect(await tablet.core.reveal(id, "Show")).toEqual({ ok: true, password: "a new long passphrase" });
    const without = await phone.core.editLogin(id, { password: null, method: "email" });
    expect(without).toMatchObject({ ok: true, login: { id, method: "email", hasPassword: false, username: "ana@example.com" } });
    // moving off social drops its provider even when the edit doesn't say so
    const back = await phone.core.editLogin(id, { method: "social", provider: "Apple" });
    expect(back).toMatchObject({ ok: true, login: { method: "social", provider: "Apple" } });
    const away = await phone.core.editLogin(id, { method: "passkey" });
    expect(away.ok && away.login.provider).toBeUndefined();
    expect(backend.records.get(`login ${id}`)?.version).toBe(5);
  });

  it("won't take the last of a login's account and password away", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const phone = device(fakeVaultKeys(account), backend);
    const kept = await phone.core.addLogin({ site: "example.com" }, { username: "ana@example.com" });
    const id = kept.ok ? kept.login.id : "";
    expect(await phone.core.editLogin(id, { username: "  " })).toEqual({ ok: false, code: "text" });
    expect(backend.records.get(`login ${id}`)?.version).toBe(1);
  });

  it("keeps a login saved before there was a method as it was: a password login with no method", async () => {
    const account = fakeAccount(1);
    const backend = fakeVaultBackend(account);
    const phone = device(fakeVaultKeys(account), backend);
    const kept = await phone.core.addLogin({ site: "example.com" }, LOGIN);
    expect(kept).toMatchObject({ ok: true, login: { username: LOGIN.username, hasPassword: true } });
    expect(kept.ok && kept.login.method).toBeUndefined();
    const id = kept.ok ? kept.login.id : "";
    expect(await phone.core.editLogin(id, { username: "bo@example.com" })).toMatchObject({ ok: true, login: { hasPassword: true } });
  });
});
