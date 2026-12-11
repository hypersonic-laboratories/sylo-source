// The vault and a sign-in against the real crypto core: an account made before the vault gets it added once, by whichever of its devices
// gets there first; a login kept on one device opens on another and never at the backend, which holds only ciphertext; and a saved login
// the person used on their phone, behind its biometric check, opens only in the filler whose key the request carried, for that fill, frame,
// page and time (crypto objects spec, rules 119 to 128; client protocol, rules 591 to 594). A phone of the account adds and keeps its own
// items too, and keeps the head adding the vault whatever chain another reader fetched before it.
import { type DevDevice, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { SigninFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { AppDevice } from "../device/app-device.ts";
import type { FetchFn } from "../device/enroll.ts";
import { fakeBackend } from "../device/test-backend.ts";
import { type FakeKeysOptions, fakeKeys } from "../device/test-keys.ts";
import { appLog } from "../diagnostics/app-log.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import { heldStore } from "../platform/test-store.ts";
import type { BackendTarget } from "../recovery/backend.ts";
import { type ConfirmLink, desktopConfirm, deviceConfirmOf } from "./desktop-confirm.ts";
import type { VaultKeys, VaultRecord } from "./keys.ts";
import { vaultRecords } from "./records.ts";
import { SigninCore } from "./signin-core.ts";
import { fakeAccount, fakeVaultBackend, sessionChat } from "./test-vault.ts";
import { VaultCore } from "./vault-core.ts";

const NOW = Date.UTC(2026, 9, 20, 12, 0, 0);
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const checker = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const LOGIN = { username: "ana@example.com", password: "correct horse battery staple" };
/** A password of letters and digits alone, as the Add Login screen sends one. */
const TYPED = "lettersanddigits2026";
const ORIGIN = "https://login.example.com";
const TOP = "https://www.example.com";
const START = encodeBase64url(new Uint8Array(16).fill(9));

/** A desktop's dev device of an account made before the vault, a phone that joined it with the recovery words, and their backend. */
async function account(phoneStore: DeviceStore = memoryStore(), keyOptions: FakeKeysOptions = {}) {
  const clock = { now: NOW };
  const store = memoryStore();
  const dev: DevDevice = (await crypto()).createDevDevice();
  const at = NOW - 86_400_000;
  const made = dev.genesis({ at, epochs: ["connectors", "conversation", "core", "profile"].map((scope) => ({ scope, epoch: 1, from: at })) });
  if (!made.ok) {
    throw new Error(made.code);
  }
  await store.set("sylo.device", JSON.stringify({ file: encodeBase64url(dev.export()), heads: [encodeBase64url(made.head)] }));
  const desktop = await AppDevice.open(store, "staging", { now: () => clock.now, crypto, keys: null });
  const server = fakeBackend(checker, made.head);
  const words = desktop.recoveryWords();
  if (words === undefined) {
    throw new Error("no words");
  }
  const keys = fakeKeys(keyOptions);
  const joined = await AppDevice.join(
    phoneStore,
    "staging",
    { heads: [...server.heads], words: words.words, wrap: words.wrap },
    {
      now: () => clock.now,
      crypto,
      keys,
    },
  );
  if (!joined.ok) {
    throw new Error(joined.code);
  }
  server.heads.push(joined.joining.head);
  const phone = await joined.joining.keep();
  await desktop.adoptChain([...server.heads]);
  // the backend: its chain and heads as the device tests' backend keeps them, its vault records as the stand-in's
  const records = fakeVaultBackend(fakeAccount(1));
  const fetch: FetchFn = (url, init) =>
    new URL(url).pathname.startsWith("/v1/bundle") ? server.fetch(url, init) : (records.target.fetch as FetchFn)(url, init);
  const target: BackendTarget = { origin: "https://api.example.com", backendToken: async () => "token", fetch };
  const vaultOf = (device: AppDevice, wrap: (held: VaultKeys) => VaultKeys = (held) => held) =>
    new VaultCore({ keys: async () => wrap(device.vaultKeys()), records: vaultRecords(target), target, store: memoryStore(), now: () => clock.now });
  return { clock, desktop, phone, keys, server, records, vaultOf };
}

/** A device's vault keys with every value they hand back kept, and every record opened whole: what JavaScript got of the vault. */
function recorded() {
  const given: unknown[] = [];
  const whole: VaultRecord[] = [];
  const wrap = (keys: VaultKeys): VaultKeys => {
    const calls = keys as unknown as Record<string, (...args: unknown[]) => unknown>;
    const kept = Object.entries(calls).map(([name, call]) => [
      name,
      (...args: unknown[]) => {
        if (name === "openVault") {
          whole.push(args[0] as VaultRecord);
        }
        const value = call(...args);
        given.push(value);
        return value;
      },
    ]);
    return Object.fromEntries(kept) as unknown as VaultKeys;
  };
  return { wrap, given, whole };
}

/** Whether `value`, at any depth, holds `secret` as text or as its UTF-8 bytes. */
function holds(value: unknown, secret: string): boolean {
  if (typeof value === "string") {
    return value.includes(secret);
  }
  if (value instanceof Uint8Array) {
    return new TextDecoder("utf-8", { fatal: false }).decode(value).includes(secret);
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value).some((member) => holds(member, secret));
  }
  return false;
}

describe("the vault, against the crypto core", () => {
  it("is added once to an older account, and a login kept on one device opens on another, never at the backend", async () => {
    const { desktop, phone, server, records, vaultOf } = await account();
    const onDesktop = vaultOf(desktop);
    expect(await onDesktop.addLogin({ origin: ORIGIN }, { ...LOGIN, title: "Example" })).toMatchObject({ ok: true, login: { origins: [ORIGIN] } });
    const added = server.heads.length;
    // the phone looked before the desktop's head: its own is refused for the one stored first, and it takes that chain
    const onPhone = vaultOf(phone);
    await onPhone.refresh();
    expect(server.heads.length).toBe(added);
    expect(phone.vaultKeys().security()).toEqual({ ok: true, security: 1 });
    expect(onPhone.getSnapshot()).toMatchObject({ status: "ready", logins: [{ site: "login.example.com", username: LOGIN.username, title: "Example" }] });
    expect(checker.openChain({ heads: [...server.heads], pinned: null }).ok).toBe(true);
    for (const envelope of records.envelopes()) {
      const text = new TextDecoder().decode(envelope);
      for (const secret of [LOGIN.username, LOGIN.password, "login.example.com", "Example"]) {
        expect(text.includes(secret)).toBe(false);
      }
    }
  });

  it("seals a saved login, after the phone's biometric check, so that only the request's filler opens it, for its fill, frame, page and time", async () => {
    const { clock, desktop, phone, keys, vaultOf } = await account();
    await vaultOf(desktop).addLogin({ origin: ORIGIN }, LOGIN);
    const seen = recorded();
    const vault = vaultOf(phone, seen.wrap);
    await vault.refresh();
    const filler = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
    const made = filler.createFillKey({ run: "run-7", start: START });
    const other = filler.createFillKey({ run: "run-8", start: START });
    if (!made.ok || !other.ok) {
      throw new Error("no fill key");
    }
    const fill = new Uint8Array(16).fill(4);
    const request: SigninFrame = {
      type: "signin",
      requestId: "req-1",
      state: "open",
      runId: "run-7",
      fill: encodeBase64url(fill),
      key: encodeBase64url(made.fillKey.key),
      origin: ORIGIN,
      top: TOP,
      field: "password",
      username: true,
      expires: NOW + 540_000,
    };
    const chat = sessionChat(clock);
    const core = new SigninCore({ chat: chat.chat, vault, now: () => clock.now });
    chat.feed(request);
    await vault.refresh();
    const [offered] = core.card("req-1")?.offers.saved ?? [];
    expect(offered).toMatchObject({ site: "login.example.com", username: LOGIN.username });
    await core.useSaved("req-1", offered?.id ?? "");
    expect(keys.prompts).toEqual(["Sign in to login.example.com with your saved login"]);
    const answer = chat.sent.find((frame) => frame.type === "signin_answer");
    const sealed = answer?.type === "signin_answer" ? decodeBase64url(answer.sealed) : undefined;
    if (sealed === undefined) {
      throw new Error("no answer");
    }
    const reading = { fill, field: "password" as const, origin: ORIGIN, top: TOP, now: NOW + 1000, sealed };
    expect(made.fillKey.openFill(reading)).toEqual({ ok: true, kind: "login", username: LOGIN.username, password: LOGIN.password, item: offered?.id });
    expect(other.fillKey.openFill(reading)).toEqual({ ok: false, code: "wrong_recipient" });
    expect(made.fillKey.openFill({ ...reading, fill: new Uint8Array(16).fill(5) })).toEqual({ ok: false, code: "wrong_context" });
    expect(made.fillKey.openFill({ ...reading, origin: "https://evil.example.com" })).toEqual({ ok: false, code: "wrong_origin" });
    expect(made.fillKey.openFill({ ...reading, field: "code" })).toEqual({ ok: false, code: "wrong_kind" });
    expect(made.fillKey.openFill({ ...reading, now: NOW + 600_000 })).toEqual({ ok: false, code: "expired" });
    // what went to your Sylo is the request's id and the seal: never the site, the username or the password
    const sent = JSON.stringify(chat.sent);
    for (const said of ["example.com", LOGIN.username, LOGIN.password]) {
      expect(sent.includes(said)).toBe(false);
    }
    // the refreshes and the saved login's seal handed JavaScript labels and a seal, and opened no login whole
    expect(seen.whole).toEqual([]);
    expect(seen.given.length).toBeGreaterThan(3);
    expect(seen.given.some((value) => holds(value, LOGIN.password))).toBe(false);
    expect(JSON.stringify(vault.getSnapshot())).not.toContain(LOGIN.password);
    // showing it is the one call that does, behind the biometric check
    expect(await vault.reveal(offered?.id ?? "", "Show your login.example.com password")).toEqual({ ok: true, password: LOGIN.password });
    expect(seen.whole).toEqual([{ kind: "login", id: offered?.id, version: 1 }]);
    expect(seen.given.some((value) => holds(value, LOGIN.password))).toBe(true);
  });

  it("confirms the person with the device's own presence key for a change your Sylo asked for, and a device whose keys ask nobody has no such check", async () => {
    const { desktop, phone, keys, vaultOf } = await account();
    // a platform device, as the desktop app's window is on a Mac or a PC: the presence key signs behind the system's check
    const onPhone = vaultOf(phone);
    expect(await onPhone.canConfirm()).toBe(true);
    expect(await onPhone.confirm("Save your example.com login")).toEqual({ ok: true });
    expect(keys.prompts).toEqual(["Save your example.com login"]);
    // the person dismisses the sheet: nothing is confirmed
    keys.options.checks = ["cancelled"];
    expect(await onPhone.confirm("Save your example.com login")).toEqual({ ok: false, code: "cancelled" });
    // a software dev device asks nobody: it has no check to give, and asks nothing
    const onDev = vaultOf(desktop);
    expect(await onDev.canConfirm()).toBe(false);
    expect(await onDev.confirm("Save your example.com login")).toEqual({ ok: false, code: "no_check" });
    expect(keys.prompts).toHaveLength(2);
  });

  it("confirms with the passcode key first where it asks a person, so a Mac's sheet takes Touch ID or the password, and stops when it is dismissed", async () => {
    const { phone, keys, vaultOf } = await account(memoryStore(), { asksPerson: true });
    const signed: string[] = [];
    const sign = keys.sign;
    keys.sign = async (alias, message, prompt) => {
      signed.push(alias.slice(alias.lastIndexOf(".") + 1));
      return sign(alias, message, prompt);
    };
    const window = vaultOf(phone);
    expect(await window.confirm("Save your example.com login")).toEqual({ ok: true });
    expect(signed).toEqual(["passcode"]);
    // dismissed: one sheet, nothing else asked
    keys.options.checks = ["cancelled"];
    expect(await window.confirm("Save your example.com login")).toEqual({ ok: false, code: "cancelled" });
    expect(signed).toEqual(["passcode", "passcode"]);
    // the passcode key stopped opening: the biometric key asks instead
    keys.options.checks = ["invalidated"];
    expect(await window.confirm("Save your example.com login")).toEqual({ ok: true });
    expect(signed).toEqual(["passcode", "passcode", "passcode", "biometric"]);
  });

  it("shows one sheet per press: a check that was shown and failed ends it, on a Mac and on a Windows or Linux shape alike", async () => {
    for (const shape of [{ asksPerson: true }, { asksPerson: true, biometrics: "unavailable" as const }]) {
      const { phone, keys, vaultOf } = await account(memoryStore(), shape);
      const window = vaultOf(phone);
      keys.options.checks = ["failed", "failed", "failed"];
      keys.prompts.length = 0;
      expect(await window.confirm("Save your example.com login")).toEqual({ ok: false, code: "failed" });
      expect(keys.prompts).toEqual(["Save your example.com login"]);
      // the next press is a new sheet that can pass
      keys.options.checks = [];
      expect(await window.confirm("Save your example.com login")).toEqual({ ok: true });
      expect(keys.prompts).toHaveLength(2);
    }
  });

  it("shows one sheet when the biometric check is shown and failed, for Show and for a confirm that fell back to it, and never the Mac's password after it", async () => {
    const { phone, keys, vaultOf } = await account(memoryStore(), { asksPerson: true });
    const window = vaultOf(phone);
    await window.refresh();
    const kept = await window.addLogin({ site: "example.com" }, LOGIN);
    const id = kept.ok ? kept.login.id : "";
    const signed: string[] = [];
    const sign = keys.sign;
    keys.sign = async (alias, message, prompt) => {
      signed.push(alias.slice(alias.lastIndexOf(".") + 1));
      return sign(alias, message, prompt);
    };
    // Show: the Touch ID sheet fails, and that is the end of the press, with no second sheet that takes the password
    keys.options.checks = ["failed", "failed", "failed"];
    expect(await window.reveal(id, "Show your example.com password")).toEqual({ ok: false, code: "failed" });
    expect(signed).toEqual(["biometric"]);
    // the next press is a new sheet that can pass
    keys.options.checks = [];
    expect(await window.reveal(id, "Show your example.com password")).toEqual({ ok: true, password: LOGIN.password });
    expect(signed).toEqual(["biometric", "biometric"]);
    // a confirm whose passcode key stopped opening asks the biometric key, and a failed sheet there ends it as failed, not as no check
    signed.length = 0;
    keys.options.checks = ["invalidated", "failed"];
    expect(await window.confirm("Save your example.com login")).toEqual({ ok: false, code: "failed" });
    expect(signed).toEqual(["passcode", "biometric"]);
  });

  it("saves a login the desktop window's way: confirmed with the device key behind the system's check, then readable on another device", async () => {
    const { desktop, phone, keys, server, records, vaultOf } = await account();
    // the window's vault, whose device keys are the computer's (the fake platform stands in for the Secure Enclave and its Touch ID sheet)
    const window = vaultOf(phone);
    await window.refresh();
    const link: ConfirmLink = { current: () => deviceConfirmOf(window), subscribe: () => () => undefined };
    // the form's order: the check first, and nothing written until it passes
    keys.options.checks = ["cancelled"];
    expect(await desktopConfirm(link, "Save your example.com login")).toBe("cancelled");
    expect(window.getSnapshot().logins).toEqual([]);
    expect(await desktopConfirm(link, "Save your example.com login")).toBe("ok");
    expect(keys.prompts).toEqual(["Save your example.com login", "Save your example.com login"]);
    const kept = await window.addLogin({ site: "example.com" }, LOGIN);
    expect(kept.ok).toBe(true);
    // the other full device reads it, sealed as the backend holds it
    await desktop.adoptChain([...server.heads]);
    const other = vaultOf(desktop);
    await other.refresh();
    const id = kept.ok ? kept.login.id : "";
    expect(other.getSnapshot()).toMatchObject({ status: "ready", logins: [{ id, site: "example.com", username: LOGIN.username }] });
    for (const envelope of records.envelopes()) {
      const text = new TextDecoder().decode(envelope);
      expect(text.includes(LOGIN.password)).toBe(false);
    }
  });

  it("is added by the phone of an older account on its first read, which keeps a login and a site never filled, as the desktop does", async () => {
    const { desktop, phone, server, vaultOf } = await account();
    const onPhone = vaultOf(phone);
    await onPhone.refresh();
    expect(phone.vaultKeys().family()).toBe("platform");
    expect(phone.vaultKeys().security()).toEqual({ ok: true, security: 1 });
    // what the Add Login screen sends: the site as typed, the email, a password of letters and digits
    const kept = await onPhone.addLogin({ site: "example.com" }, { username: LOGIN.username, password: TYPED });
    expect(kept).toMatchObject({ ok: true, login: { origins: ["https://example.com"], site: "example.com", username: LOGIN.username } });
    expect(await onPhone.addNeverFill("example.org")).toMatchObject({ ok: true, site: { host: "example.org" } });
    const onDesktop = vaultOf(desktop);
    expect(await onDesktop.addNeverFill("bank.example")).toMatchObject({ ok: true });
    await onPhone.refresh();
    expect(onPhone.getSnapshot()).toMatchObject({ status: "ready", logins: [{ site: "example.com" }] });
    expect(onPhone.getSnapshot().neverFill.map((site) => site.host)).toEqual(["bank.example", "example.org"]);
    expect(checker.openChain({ heads: [...server.heads], pinned: null }).ok).toBe(true);
  });

  it("keeps the head adding the vault when a chain another reader fetched before it lands while the head is kept, and writes after", async () => {
    appLog.clear();
    // the phone's Keychain: slow enough that a read finishing meanwhile writes after the head being kept
    const held = heldStore();
    const { phone, server, records, vaultOf } = await account(held.store);
    const fetched = [...server.heads];
    const vault = vaultOf(phone);
    const keeping = held.hold();
    const reading = vault.refresh();
    await keeping;
    // the backend stored the head adding the vault, which the phone is keeping: the device list's chain, fetched just before, comes in now
    const adopting = phone.adoptChain(fetched);
    held.release();
    await reading;
    expect(await adopting).toBe(false);
    expect(vault.getSnapshot().status).toBe("ready");
    expect(phone.headsAfter(-1)).toHaveLength(server.heads.length);
    expect(phone.vaultKeys().security()).toEqual({ ok: true, security: 1 });
    expect(await vault.addLogin({ site: "example.com" }, { username: LOGIN.username, password: TYPED })).toMatchObject({ ok: true });
    expect(await vault.addNeverFill("example.org")).toMatchObject({ ok: true });
    expect(records.envelopes()).toHaveLength(2);
    expect(appLog.getSnapshot().filter((entry) => entry.event === "vault.write")).toEqual([]);
  });

  it("offers only taking over for a fill key that isn't the request's task's", async () => {
    const { clock, phone, vaultOf } = await account();
    const vault = vaultOf(phone);
    await vault.refresh();
    const filler = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
    const made = filler.createFillKey({ run: "run-8", start: START });
    if (!made.ok) {
      throw new Error("no fill key");
    }
    const chat = sessionChat(clock);
    const core = new SigninCore({ chat: chat.chat, vault, now: () => clock.now });
    chat.feed({
      type: "signin",
      requestId: "req-1",
      state: "open",
      runId: "run-7",
      fill: encodeBase64url(new Uint8Array(16)),
      key: encodeBase64url(made.fillKey.key),
      origin: ORIGIN,
      top: TOP,
      field: "password",
      username: true,
      expires: NOW + 540_000,
    });
    expect(core.card("req-1")?.offers).toEqual({ saved: [], seeds: [], mail: false, form: false });
  });
});
