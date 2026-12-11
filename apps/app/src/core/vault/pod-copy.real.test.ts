// The pod copy of an `own` login against the real crypto core (crypto objects spec, rules 299 to 301): the device makes it in one call of the core from the login's record
// (`seal_pod_login`), adding the `logins` epoch to the account's bundle in a head of its own the first time, and what it puts is a seal the pod's `seal_pod_fill` opens under a
// sub-intent for `logins` and gives as a fill the filler opens to the saved username and password. A login that says `ask`, or nothing, has no copy; a copy made at one version
// is refused at another; the sub-intent the device signs names exactly `logins`, and no intent this device signs names `vault`. A login the pod made (`make_pod_login`, rule 361) is
// adopted by a device root (`adopt_pod_login`, rule 362) into a record that opens in the Vault as that login, which says `own`, and its own copy is then sealed and filled as any.
import { DevDevice, PlatformDevice, SyloCrypto, SyloCryptoError } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import { AppDevice } from "../device/app-device.ts";
import type { FetchFn } from "../device/enroll.ts";
import { fakeBackend } from "../device/test-backend.ts";
import { fakeKeys } from "../device/test-keys.ts";
import { memoryStore } from "../platform/device-store.ts";
import type { BackendTarget } from "../recovery/backend.ts";
import { PodCopy } from "./pod-copy.ts";
import { vaultRecords } from "./records.ts";
import { makeLogin } from "./test-made-login.ts";
import { FakeChat, flush } from "./test-pod-chat.ts";
import { fakeAccount, fakeVaultBackend } from "./test-vault.ts";
import { VaultCore } from "./vault-core.ts";

const NOW = Date.UTC(2026, 10, 11, 12, 0, 0);
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const checker = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const USERNAME = "pod.real.user@example.com";
const PASSWORD = "pod-real-fixture-password-7391-kx";
const FRAME = "https://login.example.com";
const TOP = "https://www.example.com";

async function person() {
  const store = memoryStore();
  const dev: DevDevice = (await crypto()).createDevDevice();
  const at = NOW - 86_400_000;
  const made = dev.genesis({ at, epochs: ["connectors", "conversation", "core", "profile"].map((scope) => ({ scope, epoch: 1, from: at })) });
  if (!made.ok) {
    throw new Error(made.code);
  }
  await store.set("sylo.device", JSON.stringify({ file: encodeBase64url(dev.export()), heads: [encodeBase64url(made.head)] }));
  const desktop = await AppDevice.open(store, "staging", { now: () => NOW, crypto, keys: null });
  const server = fakeBackend(checker, made.head);
  const words = desktop.recoveryWords();
  if (words === undefined) {
    throw new Error("no words");
  }
  const joined = await AppDevice.join(
    memoryStore(),
    "staging",
    { heads: [...server.heads], words: words.words, wrap: words.wrap },
    { now: () => NOW, crypto, keys: fakeKeys() },
  );
  if (!joined.ok) {
    throw new Error(joined.code);
  }
  server.heads.push(joined.joining.head);
  const phone = await joined.joining.keep();
  const records = fakeVaultBackend(fakeAccount(1));
  const forward = (url: string, init: Parameters<FetchFn>[1]) =>
    new URL(url).pathname.startsWith("/v1/bundle") ? server.fetch(url, init) : (records.target.fetch as FetchFn)(url, init);
  const target: BackendTarget = { origin: "https://api.example.com", backendToken: async () => "token", fetch: async (url, init) => forward(url, init) };
  const vault = new VaultCore({ keys: async () => phone.vaultKeys(), records: vaultRecords(target), target, store: memoryStore(), now: () => NOW });
  return { phone, server, vault };
}

/** What the pod does with a copy: opens a sub-intent for `logins` this device signed, then fills from the copy it keeps. */
async function podFills(
  phone: AppDevice,
  server: { readonly heads: readonly Uint8Array[] },
  put: { item: string; version: number; sealed: string },
  options: { version?: number; top?: string } = {},
) {
  const c = await crypto();
  const opened = c.openChain({ heads: [...server.heads], pinned: { account: phone.account() } });
  if (!opened.ok) {
    throw new Error(opened.code);
  }
  const activation = c.createActivation();
  const signed = phone.signSubIntent(encodeBase64url(activation.keyObject), "logins");
  if (signed === undefined) {
    throw new Error("no sub-intent");
  }
  const intent = decodeBase64url(signed.frame.intent) ?? new Uint8Array();
  const held = activation.openIntentKeys({ chain: opened.chain, intent, now: NOW, sealed: decodeBase64url(signed.frame.sealedKeys) ?? new Uint8Array() });
  expect(held.ok).toBe(true);
  const made = c.createFillKey({ run: "run-1", start: encodeBase64url(new Uint8Array(16).fill(9)) });
  if (!made.ok) {
    throw new Error(made.code);
  }
  const fill = new Uint8Array(16).fill(5);
  const sealed = activation.sealPodFill({
    chain: opened.chain,
    item: put.item,
    version: options.version ?? put.version,
    sealed: decodeBase64url(put.sealed) ?? new Uint8Array(),
    key: made.fillKey.key,
    run: "run-1",
    fill,
    origin: FRAME,
    top: options.top ?? TOP,
    expires: NOW + 60_000,
    now: NOW,
  });
  if (!sealed.ok) {
    return sealed;
  }
  return made.fillKey.openFill({ fill, field: "password", origin: FRAME, top: options.top ?? TOP, now: NOW, sealed: sealed.sealed });
}

describe("the pod copy against the real core", () => {
  it("is made in one call from an `own` login, adds the `logins` epoch once, and the pod's seal_pod_fill opens it to the saved login", async () => {
    const { phone, server, vault } = await person();
    await vault.refresh();
    const headsBefore = server.heads.length;
    const added = await vault.addLogin({ site: "login.example.com" }, { username: USERNAME, password: PASSWORD }, "own");
    const id = added.ok ? added.login.id : "";
    expect(vault.ownLogins()).toEqual([{ id, version: 1 }]);
    expect(vault.loginsEpoch()).toBeUndefined();
    const put = await vault.sealPod(id);
    expect(put).toMatchObject({ ok: true, item: id, version: 1, epoch: 1, domains: ["example.com"] });
    expect(server.heads.length).toBe(headsBefore + 1);
    expect(vault.loginsEpoch()).toBe(1);
    // the copy is a seal: neither the password nor the username is in what is put
    const sealed = put.ok ? put.sealed : "";
    const text = new TextDecoder("latin1").decode(decodeBase64url(sealed) ?? new Uint8Array());
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(USERNAME);
    // a second login adds no second head
    const second = await vault.addLogin({ site: "other.example.org" }, { username: USERNAME, password: PASSWORD }, "own");
    expect(await vault.sealPod(second.ok ? second.login.id : "")).toMatchObject({ ok: true, epoch: 1 });
    expect(server.heads.length).toBe(headsBefore + 1);
    // the pod, holding `logins` under a sub-intent this device signed, fills from the copy
    if (!put.ok) {
      throw new Error(put.code);
    }
    expect(await podFills(phone, server, put)).toMatchObject({ ok: true, kind: "login", username: USERNAME, password: PASSWORD });
  });

  it("refuses a copy at another version, a top-level page on another domain, and a login that is not `own`", async () => {
    const { phone, server, vault } = await person();
    await vault.refresh();
    const added = await vault.addLogin({ site: "login.example.com" }, { username: USERNAME, password: PASSWORD }, "own");
    const id = added.ok ? added.login.id : "";
    const put = await vault.sealPod(id);
    if (!put.ok) {
      throw new Error(put.code);
    }
    expect(await podFills(phone, server, put, { version: 2 })).toMatchObject({ ok: false });
    expect(await podFills(phone, server, put, { top: "https://www.evil.test" })).toMatchObject({ ok: false, code: "wrong_origin" });
    await vault.setFills(id, "ask");
    expect(await vault.sealPod(id)).toEqual({ ok: false, code: "not_own" });
    const none = await vault.addLogin({ site: "plain.example.net" }, { username: USERNAME, password: PASSWORD });
    expect(await vault.sealPod(none.ok ? none.login.id : "")).toEqual({ ok: false, code: "not_own" });
  });

  it("carries the person's own never-fill sites into the copy: the pod refuses a page on one", async () => {
    const { phone, server, vault } = await person();
    await vault.refresh();
    await vault.addNeverFill("www.example.com");
    const added = await vault.addLogin({ site: "login.example.com" }, { username: USERNAME, password: PASSWORD }, "own");
    const put = await vault.sealPod(added.ok ? added.login.id : "");
    if (!put.ok) {
      throw new Error(put.code);
    }
    expect(await podFills(phone, server, put)).toMatchObject({ ok: false, code: "never_fill" });
  });

  it("puts again, at the same version, a copy made before the person added a never-fill site, and the pod refuses that origin with the new one", async () => {
    const { phone, server, vault } = await person();
    await vault.refresh();
    const chat = new FakeChat();
    const copy = new PodCopy({ chat, vault, later: () => () => undefined });
    try {
      await vault.addLogin({ site: "login.example.com" }, { username: USERNAME, password: PASSWORD }, "own");
      await flush();
      const made = chat.frames.flatMap((frame) => (frame.op === "put" ? [frame.put] : []));
      expect(made).toHaveLength(1);
      const before = made[0];
      if (before === undefined) {
        throw new Error("no put");
      }
      expect(await podFills(phone, server, before)).toMatchObject({ ok: true, password: PASSWORD });
      // the site goes on the person's never-fill list AFTER the copy was made: no login's version moves
      await vault.addNeverFill("login.example.com");
      await flush();
      const after = chat.frames.flatMap((frame) => (frame.op === "put" ? [frame.put] : []));
      expect(after).toHaveLength(2);
      const again = after[1];
      if (again === undefined) {
        throw new Error("no second put");
      }
      expect(again.version).toBe(before.version);
      expect(again.sealed).not.toBe(before.sealed);
      expect(await podFills(phone, server, again)).toMatchObject({ ok: false, code: "never_fill" });
      // the pod keeps the newer copy: the refusing one
      expect(chat.kept.get(before.item)?.version).toBe(before.version);
    } finally {
      copy.dispose();
    }
  });

  it("fills a password of every printable ASCII character and a few others back exactly, on the device's own seal and on the pod's", async () => {
    // a site's password is whatever its owner typed: every key of a US keyboard, and characters no key of it types (an accent, a currency sign, a script, an emoji)
    const ascii = Array.from({ length: 0x7e - 0x20 + 1 }, (_, at) => String.fromCharCode(0x20 + at)).join("");
    // biome-ignore lint/security/noSecrets: fixture passwords, a demo site's published one among them
    const passwords = [ascii, `${ascii.split("").reverse().join("")}!`, "SuperSecretPassword!", "p\u00e4ss\u20ac\u6f22\u5b57\u{1f600}!", "!", "!!x!!"];
    const { phone, server, vault } = await person();
    await vault.refresh();
    const c = await crypto();
    for (const password of passwords) {
      const added = await vault.addLogin({ site: "login.example.com" }, { username: USERNAME, password }, "own");
      const id = added.ok ? added.login.id : "";
      expect(id).not.toBe("");
      // the pod's: the copy it keeps, filled by `seal_pod_fill`, opened by the box's filler
      const put = await vault.sealPod(id);
      if (!put.ok) {
        throw new Error(put.code);
      }
      expect(await podFills(phone, server, put)).toMatchObject({ ok: true, username: USERNAME, password });
      // the device's own: `sealLogin` for a request it answers, opened as the box opens it
      const made = c.createFillKey({ run: "run-2", start: encodeBase64url(new Uint8Array(16).fill(7)) });
      if (!made.ok) {
        throw new Error(made.code);
      }
      const fill = new Uint8Array(16).fill(3);
      const sealed = vault.sealLogin(id, {
        key: made.fillKey.key,
        run: "run-2",
        fill,
        field: "password",
        origin: FRAME,
        top: TOP,
        exp: NOW + 60_000,
        now: NOW,
      });
      if (sealed === undefined || !sealed.ok) {
        throw new Error("the device did not seal the login");
      }
      expect(made.fillKey.openFill({ fill, field: "password", origin: FRAME, top: TOP, now: NOW, sealed: sealed.sealed })).toMatchObject({
        ok: true,
        username: USERNAME,
        password,
      });
    }
  });

  it("signs a sub-intent naming exactly `logins`, and no intent this device signs names `vault`", async () => {
    const { phone, server, vault } = await person();
    await vault.refresh();
    const added = await vault.addLogin({ site: "login.example.com" }, { username: USERNAME, password: PASSWORD }, "own");
    await vault.sealPod(added.ok ? added.login.id : "");
    const c = await crypto();
    const key = encodeBase64url(c.createActivation().keyObject);
    const scopesOf = (frame: { readonly intent: string } | undefined) => {
      const decoded = c.decodeObject("intent", decodeBase64url(frame?.intent ?? "") ?? new Uint8Array());
      return decoded.ok ? (decoded.object.scopes as { scope: string }[]).map((entry) => entry.scope) : undefined;
    };
    expect(scopesOf(phone.signSubIntent(key, "logins")?.frame)).toEqual(["logins"]);
    const signer = phone.signer();
    expect(scopesOf(await signer.subIntent?.(key, "logins"))).toEqual(["logins"]);
    // `vault` is signed by no path: not as a sub-intent, not in a task's key
    expect(await signer.subIntent?.(key, "vault")).toBeUndefined();
    const task = await phone.signTask({ task: "T".repeat(22), scopes: ["conversation", "core", "logins", "profile"], days: 2 });
    expect(task.ok).toBe(true);
    expect(scopesOf(task.ok ? { intent: encodeBase64url(task.intent) } : undefined)).toEqual(["conversation", "core", "logins", "profile"]);
    expect(await phone.signTask({ task: "T".repeat(22), scopes: ["core", "vault"], days: 1 })).toEqual({ ok: false, code: "invalid_scopes" });
    expect(await phone.signTask({ task: "T".repeat(22), scopes: ["core", "files"], days: 1 })).toEqual({ ok: false, code: "invalid_scopes" });
    expect(server.heads.length).toBeGreaterThan(0);
  });

  it("adopts a login the pod made into the Vault as that login, set to `own`, and its copy of it is then made and filled as any", async () => {
    const { phone, server, vault } = await person();
    await vault.refresh();
    // this build's core has the operation, found by a call that opens nothing
    expect(phone.vaultKeys().canAdoptPod()).toBe(true);
    expect(vault.canAdoptPod()).toBe(true);
    // the person has no login of their own, so no epoch of `logins` yet: the device adds it as the first `own` login does, once
    const headsBefore = server.heads.length;
    expect(vault.loginsEpoch()).toBeUndefined();
    expect(await vault.ensureLoginsEpoch()).toBe(true);
    expect(await vault.ensureLoginsEpoch()).toBe(true);
    expect(server.heads.length).toBe(headsBefore + 1);
    expect(vault.loginsEpoch()).toBe(1);
    // the pod, holding `logins` under a sub-intent this device signed, makes a login for a sign-up
    const c = await crypto();
    const made = await makeLogin(c, phone, server, { frame: FRAME, top: TOP, now: NOW, username: USERNAME });
    const madePassword = made.password;
    expect(madePassword).not.toBe("");
    // a copy the pod made is not the Vault's until a device adopts it: the Vault holds no record of it
    expect(vault.holds(made.item)).toBe(false);
    const adopted = await vault.adoptPod(made.item, 1, encodeBase64url(made.copy));
    // nothing of the login but its item comes back to the app
    expect(adopted).toEqual({ ok: true, item: made.item });
    expect(vault.holds(made.item)).toBe(true);
    const shown = vault.getSnapshot().logins.find((login) => login.id === made.item);
    expect(shown).toMatchObject({ id: made.item, username: USERNAME, hasPassword: true, fills: "own", site: "login.example.com" });
    expect(vault.ownLogins()).toEqual([{ id: made.item, version: 1 }]);
    // the Vault's login fills as the one the pod made did: the same password, for the origin the pod made it for
    const second = c.createFillKey({ run: "run-10", start: encodeBase64url(new Uint8Array(16).fill(6)) });
    if (!second.ok) {
      throw new Error(second.code);
    }
    const fill2 = new Uint8Array(16).fill(2);
    const own = vault.sealLogin(made.item, {
      key: second.fillKey.key,
      run: "run-10",
      fill: fill2,
      field: "password",
      origin: FRAME,
      top: TOP,
      exp: NOW + 60_000,
      now: NOW,
    });
    if (own === undefined || !own.ok) {
      throw new Error("the device did not seal the adopted login");
    }
    expect(second.fillKey.openFill({ fill: fill2, field: "password", origin: FRAME, top: TOP, now: NOW, sealed: own.sealed })).toMatchObject({
      ok: true,
      username: USERNAME,
      password: madePassword,
    });
    // its own copy is made from the adopted record, and the pod fills from it
    const put = await vault.sealPod(made.item);
    if (!put.ok) {
      throw new Error(put.code);
    }
    expect(put).toMatchObject({ item: made.item, version: 1, epoch: 1, domains: ["example.com"] });
    expect(await podFills(phone, server, put)).toMatchObject({ ok: true, username: USERNAME, password: madePassword });
    // the record is not the pod's seal: a second adoption of the same item is the record already there, and writes nothing
    expect(await vault.adoptPod(made.item, 1, encodeBase64url(made.copy))).toEqual({ ok: true, item: made.item });
  });

  it("refuses a copy a device made, one of another item or version, and bytes that are no copy, and writes nothing", async () => {
    const { phone, server, vault } = await person();
    await vault.refresh();
    const added = await vault.addLogin({ site: "login.example.com" }, { username: USERNAME, password: PASSWORD }, "own");
    const put = await vault.sealPod(added.ok ? added.login.id : "");
    if (!put.ok) {
      throw new Error(put.code);
    }
    // the login goes from the Vault, so a copy made of it is one no record is held for
    await vault.remove(added.ok ? added.login.id : "");
    expect(vault.holds(put.item)).toBe(false);
    const before = server.heads.length;
    // a copy the device itself made says no `ext.made`: not the pod's to hand over
    expect(await vault.adoptPod(put.item, put.version, put.sealed)).toMatchObject({ ok: false, code: "not_made" });
    expect(vault.holds(put.item)).toBe(false);
    // rule 362's refusals for bytes that are no copy, and an item or version that is not the copy's
    expect(await vault.adoptPod(encodeBase64url(new Uint8Array(16).fill(1)), 1, encodeBase64url(new Uint8Array(2048)))).toMatchObject({ ok: false });
    expect(await vault.adoptPod(put.item, 2, put.sealed)).toMatchObject({ ok: false });
    expect(server.heads.length).toBe(before);
    expect(phone.account().length).toBeGreaterThan(0);
  });

  it("finds a core made before the operation by the call it does not know, once, and then adopts nothing and says `unsupported`", async () => {
    const { phone, vault } = await person();
    await vault.refresh();
    // an older phone's native module answers an operation it lacks as a broken contract, which the binding throws
    const missing = () => {
      throw new SyloCryptoError("no operation `device.adopt_pod_login`");
    };
    const asked = [
      vi.spyOn(DevDevice.prototype, "adoptPodLogin").mockImplementation(missing),
      vi.spyOn(PlatformDevice.prototype, "adoptPodLogin").mockImplementation(missing),
    ];
    try {
      const keys = phone.vaultKeys();
      expect(keys.canAdoptPod()).toBe(false);
      expect(keys.canAdoptPod()).toBe(false);
      // once: the second answer is the first's
      expect(asked.reduce((sum, spy) => sum + spy.mock.calls.length, 0)).toBe(1);
      expect(vault.canAdoptPod()).toBe(false);
      expect(await vault.adoptPod(encodeBase64url(new Uint8Array(16).fill(3)), 1, encodeBase64url(new Uint8Array(1024)))).toEqual({
        ok: false,
        code: "unsupported",
      });
    } finally {
      for (const spy of asked) {
        spy.mockRestore();
      }
    }
  });
});
