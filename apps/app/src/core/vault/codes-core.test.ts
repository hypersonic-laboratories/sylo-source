// Authenticator seeds, their codes, "Fill the emailed code", the allowance prompt and importing another manager's export, on this device
// (crypto objects spec, rules 174 to 195; client protocol, rules 736 to 744), through the clients' real session and the stand-in core: a
// seed's key text kept nowhere once sealed, its code sealed only to the request's filler, an allowance written only at the person's yes, and
// an export read by its path alone, never uploaded, a site never filled left out.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ClientFrame, SigninFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { type ImportPlatform, importPicked, pathOf } from "./import-file.ts";
import type { BiometricCheck, PresenceClass } from "./keys.ts";
import { vaultRecords } from "./records.ts";
import { SigninCore } from "./signin-core.ts";
import { type FakeVaultKeys, fakeAccount, fakeFiller, fakeVaultBackend, fakeVaultKeys, sessionChat } from "./test-vault.ts";
import { CODES_UNLOCK_MS, VaultCore } from "./vault-core.ts";

const NOW = Date.UTC(2026, 9, 21, 12, 0, 0);
const ORIGIN = "https://login.example.com";
// Another port of the domain: the one thing a login does not take in without the person's yes (crypto objects 1.68, rule 181).
const SIBLING = "https://accounts.example.com:8443";
const TOP = "https://www.example.com";
const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const KEY_URI = `otpauth://totp/Example:ana@example.com?secret=${SECRET}&issuer=Example`;
const LOGIN = { username: "ana@example.com", password: "correct horse battery staple" };
const FILL = encodeBase64url(Uint8Array.from({ length: 16 }, (_, index) => index));
/** The minor that added one-time codes on a sign-in: a connection of it takes `parts`, `mail` and `signin_mail` (rule 736). */
const CODES = 64;

async function setup(options: { presence?: PresenceClass; checks?: BiometricCheck[]; ownNeverFill?: string } = {}) {
  const clock = { now: NOW };
  const account = fakeAccount(1);
  const backend = fakeVaultBackend(account);
  const keys: FakeVaultKeys = fakeVaultKeys(account, { ...options, now: () => clock.now });
  const store = memoryStore();
  let id = 0;
  const vaultOn = (on: FakeVaultKeys) =>
    new VaultCore({
      keys: async () => on,
      records: vaultRecords(backend.target),
      target: backend.target,
      store,
      now: () => clock.now,
      newId: () => {
        id += 1;
        return encodeBase64url(new Uint8Array(16).fill(id));
      },
    });
  const vault = vaultOn(keys);
  await vault.refresh();
  if (options.ownNeverFill !== undefined) {
    // a site the person never fills: the only kind there is, as no list of ours stands in for it
    expect(await vault.addNeverFill(options.ownNeverFill)).toMatchObject({ ok: true });
  }
  const chat = sessionChat(clock, CODES);
  const core = new SigninCore({ chat: chat.chat, vault, now: () => clock.now, later: () => () => undefined });
  const filler = fakeFiller();
  const request = (requestId: string, more: Partial<SigninFrame> = {}): SigninFrame & { key: string } => ({
    type: "signin",
    requestId,
    state: "open",
    runId: "run-7",
    fill: FILL,
    key: encodeBase64url(filler.key(more.runId ?? "run-7")),
    origin: ORIGIN,
    top: TOP,
    field: "code",
    username: false,
    expires: clock.now + 540_000,
    ...more,
  });
  /** The seal this device sent for `requestId`, opened by the filler as it reads the page. */
  const opened = (requestId: string, reading: { key: string; field?: "password" | "code"; origin?: string; now?: number }) => {
    const answer = chat.sent.find(
      (frame): frame is Extract<ClientFrame, { type: "signin_answer" }> => frame.type === "signin_answer" && frame.requestId === requestId,
    );
    const sealed = answer === undefined ? undefined : decodeBase64url(answer.sealed);
    if (sealed === undefined) {
      throw new Error("no answer");
    }
    return filler.open(sealed, {
      key: decodeBase64url(reading.key) ?? new Uint8Array(),
      fill: decodeBase64url(FILL) ?? new Uint8Array(),
      field: reading.field ?? "code",
      origin: reading.origin ?? ORIGIN,
      top: TOP,
      now: reading.now ?? clock.now,
    });
  };
  return { clock, account, backend, keys, store, vault, vaultOn, chat, core, filler, request, opened };
}

/** Everything a value holds as text, at any depth: what a test looks through for a secret. */
function texts(value: unknown): string {
  if (value instanceof Uint8Array) {
    return new TextDecoder().decode(value);
  }
  return typeof value === "object" && value !== null ? Object.values(value).map(texts).join(" ") : String(value);
}

describe("an authenticator's seed", () => {
  it("is read for the person to check, then sealed straight from its key, which nothing in the app keeps", async () => {
    const { vault, keys, backend, store, chat } = await setup();
    expect(vault.previewSeed(KEY_URI)).toEqual({
      ok: true,
      labels: { algorithm: "sha1", digits: 6, period: 30, issuer: "Example", username: "ana@example.com" },
    });
    const added = await vault.addSeed({ site: "login.example.com" }, KEY_URI, { title: "Example" });
    expect(added).toMatchObject({ ok: true, seed: { origins: [ORIGIN], site: "login.example.com", issuer: "Example", digits: 6, title: "Example" } });
    // the core got the key's text once; the vault's snapshot, its stored versions, the backend and your Sylo got nothing of it
    expect(keys.seedTexts).toEqual([KEY_URI]);
    for (const held of [JSON.stringify(vault.getSnapshot()), texts(backend.envelopes()), JSON.stringify(backend.requests), JSON.stringify(chat.sent)]) {
      expect(held).not.toContain(SECRET);
    }
    expect(texts(await store.get("sylo.vault.seen.UlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlJSUlI"))).not.toContain(SECRET);
    expect(backend.requests).toContain("GET /v1/records/vault/otp");
  });

  it("is synced as an `otp` record: another of the account's devices lists it, and a delete removes it on every device", async () => {
    const { vault, vaultOn, account } = await setup();
    const added = await vault.addSeed({ origin: ORIGIN }, SECRET);
    const other = vaultOn(fakeVaultKeys(account));
    await other.refresh();
    expect(other.getSnapshot().seeds).toEqual([expect.objectContaining({ id: added.ok ? added.seed.id : "", origins: [ORIGIN], digits: 6, period: 30 })]);
    expect(await other.remove(added.ok ? added.seed.id : "")).toEqual({ ok: true });
    await vault.refresh();
    expect(vault.getSnapshot().seeds).toEqual([]);
  });

  it("refuses text that is no key, a counter's key, and a site never filled, before anything is stored", async () => {
    const { vault, backend } = await setup({ ownNeverFill: "bank.example" });
    const kept = backend.envelopes().length;
    expect(vault.previewSeed("not a key")).toEqual({ ok: false, code: "key" });
    expect(await vault.addSeed({ origin: ORIGIN }, "not a key")).toEqual({ ok: false, code: "key" });
    expect(await vault.addSeed({ origin: ORIGIN }, `otpauth://hotp/Example?secret=${SECRET}&counter=1`)).toEqual({ ok: false, code: "unsupported_key" });
    expect(await vault.addSeed({ site: "login.bank.example" }, SECRET)).toEqual({ ok: false, code: "never_fill" });
    expect(await vault.addSeed({ site: "not a site" }, SECRET)).toEqual({ ok: false, code: "site" });
    expect(backend.envelopes()).toHaveLength(kept);
  });
});

describe("showing an authenticator's code", () => {
  it("shows the current code after one check, the next steps' codes without another for a minute, and never the key", async () => {
    const { vault, keys, clock, backend, chat } = await setup();
    const added = await vault.addSeed({ origin: ORIGIN }, KEY_URI);
    const id = added.ok ? added.seed.id : "";
    const first = await vault.showCode(id, "Show your code");
    expect(first).toMatchObject({ ok: true, digits: 6, period: 30, ends: (Math.floor(NOW / 30_000) + 1) * 30_000 });
    expect(keys.prompts).toEqual(["Show your code"]);
    // the step ends: the next code comes with no new prompt, inside the minute
    clock.now += 31_000;
    const next = await vault.showCode(id, "Show your code");
    expect(next).toMatchObject({ ok: true, ends: (Math.floor(clock.now / 30_000) + 1) * 30_000 });
    expect(keys.prompts).toHaveLength(1);
    // past the minute it asks again; hiding ends the window at once
    clock.now += 60_000;
    await vault.showCode(id, "Show your code");
    expect(keys.prompts).toHaveLength(2);
    vault.hideCode(id);
    await vault.showCode(id, "Show your code");
    expect(keys.prompts).toHaveLength(3);
    // nothing of the key reached anywhere it should not
    for (const held of [JSON.stringify(vault.getSnapshot()), texts(backend.envelopes()), JSON.stringify(chat.sent)]) {
      expect(held).not.toContain(SECRET);
    }
  });

  it("starts no window when the code was hidden while the check was still open", async () => {
    const { vault, keys } = await setup();
    const added = await vault.addSeed({ origin: ORIGIN }, KEY_URI);
    const id = added.ok ? added.seed.id : "";
    const pending = vault.showCode(id, "Show your code");
    vault.hideCode(id);
    expect(await pending).toEqual({ ok: false, code: "cancelled" });
    // so a later showing asks again
    expect(await vault.showCode(id, "Show your code")).toMatchObject({ ok: true });
    expect(keys.prompts).toHaveLength(2);
  });

  it("shows nothing when the vault was dropped while the check was still open, and starts no window", async () => {
    const { vault } = await setup();
    const added = await vault.addSeed({ origin: ORIGIN }, KEY_URI);
    const id = added.ok ? added.seed.id : "";
    const pending = vault.showCode(id, "Show your code");
    vault.dispose();
    expect(await pending).toEqual({ ok: false, code: "unavailable" });
  });

  it("opens a window for one seed only: another seed's code asks again", async () => {
    const { vault, keys } = await setup();
    const first = await vault.addSeed({ origin: ORIGIN }, KEY_URI);
    const second = await vault.addSeed({ origin: ORIGIN }, KEY_URI);
    const one = first.ok ? first.seed.id : "";
    const two = second.ok ? second.seed.id : "";
    await vault.showCode(one, "Show your code");
    await vault.showCode(one, "Show your code");
    expect(keys.prompts).toHaveLength(1);
    await vault.showCode(two, "Show your code");
    expect(keys.prompts).toHaveLength(2);
  });

  it("shows nothing when the person dismisses the check, on a passcode device, or for a login's or an unknown id", async () => {
    const { vault, keys } = await setup({ checks: ["cancelled", "unavailable"] });
    const added = await vault.addSeed({ origin: ORIGIN }, KEY_URI);
    const id = added.ok ? added.seed.id : "";
    expect(await vault.showCode(id, "Show")).toEqual({ ok: false, code: "cancelled" });
    expect(await vault.showCode(id, "Show")).toEqual({ ok: false, code: "no_check" });
    const login = await vault.addLogin({ site: "example.com" }, LOGIN);
    expect(await vault.showCode(login.ok ? login.login.id : "", "Show")).toEqual({ ok: false, code: "gone" });
    expect(await vault.showCode("AAAAAAAAAAAAAAAAAAAAAA", "Show")).toEqual({ ok: false, code: "gone" });
    keys.presenceIs = "passcode";
    expect(await vault.showCode(id, "Show")).toEqual({ ok: false, code: "passcode" });
  });
});

describe("the Codes tab's one check", () => {
  /** Two seeds, as a tab lists them. */
  async function twoSeeds() {
    const parts = await setup();
    const first = await parts.vault.addSeed({ origin: ORIGIN }, KEY_URI);
    const second = await parts.vault.addSeed({ origin: SIBLING }, KEY_URI);
    return { ...parts, one: first.ok ? first.seed.id : "", two: second.ok ? second.seed.id : "" };
  }

  it("gives no code before it passed, and asks nothing for one", async () => {
    const { vault, keys, one } = await twoSeeds();
    expect(vault.tabCode(one)).toEqual({ ok: false, code: "locked" });
    expect(keys.prompts).toEqual([]);
  });

  it("shows every seed's code after one check, step after step, and never the key", async () => {
    const { vault, keys, clock, backend, chat, one, two } = await twoSeeds();
    expect(await vault.unlockCodes("Unlock your codes")).toEqual({ ok: true, until: NOW + CODES_UNLOCK_MS });
    expect(vault.tabCode(one)).toMatchObject({ ok: true, digits: 6, period: 30, ends: (Math.floor(NOW / 30_000) + 1) * 30_000 });
    expect(vault.tabCode(two)).toMatchObject({ ok: true, digits: 6 });
    clock.now += 61_000;
    expect(vault.tabCode(two)).toMatchObject({ ok: true, ends: (Math.floor(clock.now / 30_000) + 1) * 30_000 });
    expect(keys.prompts).toEqual(["Unlock your codes"]);
    for (const held of [JSON.stringify(vault.getSnapshot()), texts(backend.envelopes()), JSON.stringify(chat.sent)]) {
      expect(held).not.toContain(SECRET);
    }
  });

  it("ends at its cap, whatever the screen does", async () => {
    const { vault, clock, one } = await twoSeeds();
    await vault.unlockCodes("Unlock your codes");
    clock.now += CODES_UNLOCK_MS - 1;
    expect(vault.tabCode(one)).toMatchObject({ ok: true });
    clock.now += 1;
    expect(vault.tabCode(one)).toEqual({ ok: false, code: "locked" });
    // and stays ended: the clock going back opens nothing
    clock.now -= 10_000;
    expect(vault.tabCode(one)).toEqual({ ok: false, code: "locked" });
  });

  it("ends when the tab is locked, and a check still open when it is locked opens nothing", async () => {
    const { vault, keys, one } = await twoSeeds();
    await vault.unlockCodes("Unlock your codes");
    vault.lockCodes();
    expect(vault.tabCode(one)).toEqual({ ok: false, code: "locked" });
    const pending = vault.unlockCodes("Unlock your codes");
    vault.lockCodes();
    expect(await pending).toEqual({ ok: false, code: "cancelled" });
    expect(vault.tabCode(one)).toEqual({ ok: false, code: "locked" });
    expect(keys.prompts).toHaveLength(2);
  });

  it("opens nothing when the vault is dropped while its check is open", async () => {
    const { vault, one } = await twoSeeds();
    const pending = vault.unlockCodes("Unlock your codes");
    vault.dispose();
    expect(await pending).toMatchObject({ ok: false });
    expect(vault.tabCode(one)).toMatchObject({ ok: false });
  });

  it("ends with the vault", async () => {
    const { vault, one } = await twoSeeds();
    await vault.unlockCodes("Unlock your codes");
    vault.dispose();
    expect(vault.tabCode(one)).toMatchObject({ ok: false });
  });

  it("opens nothing else: a password, one code's own showing and a fill each still ask", async () => {
    const { vault, keys, core, chat, request, one } = await twoSeeds();
    const login = await vault.addLogin({ site: "example.com" }, LOGIN);
    const loginId = login.ok ? login.login.id : "";
    await vault.unlockCodes("Unlock your codes");
    expect(vault.tabCode(loginId)).toEqual({ ok: false, code: "gone" });
    expect(await vault.reveal(loginId, "Show your password")).toMatchObject({ ok: true });
    expect(await vault.showCode(one, "Show your code")).toMatchObject({ ok: true });
    chat.feed(request("req-1"));
    await core.fillSeed("req-1", one);
    expect(keys.prompts).toEqual(["Unlock your codes", "Show your password", "Show your code", "Fill your authenticator code for login.example.com"]);
  });

  it("shows nothing when the check is dismissed or the device can only ask with a passcode key that asks nobody", async () => {
    const { vault, keys } = await setup({ checks: ["cancelled"] });
    const added = await vault.addSeed({ origin: ORIGIN }, KEY_URI);
    const id = added.ok ? added.seed.id : "";
    expect(await vault.unlockCodes("Unlock your codes")).toEqual({ ok: false, code: "cancelled" });
    expect(vault.tabCode(id)).toEqual({ ok: false, code: "locked" });
    keys.presenceIs = "passcode";
    expect(await vault.unlockCodes("Unlock your codes")).toEqual({ ok: false, code: "passcode" });
    expect(vault.tabCode(id)).toEqual({ ok: false, code: "locked" });
  });
});

describe("Use your authenticator code", () => {
  it("is offered for a code field when a seed takes the origin in, and seals its code to that request's filler alone, after one check", async () => {
    const { vault, core, chat, request, opened, keys, filler } = await setup();
    const added = await vault.addSeed({ origin: ORIGIN }, KEY_URI);
    const seedId = added.ok ? added.seed.id : "";
    const asked = request("req-1");
    chat.feed(asked);
    expect(core.card("req-1")?.offers).toEqual({ saved: [], seeds: [expect.objectContaining({ id: seedId })], mail: false, form: true });
    await core.fillSeed("req-1", seedId);
    expect(keys.prompts).toEqual(["Fill your authenticator code for login.example.com"]);
    expect(core.card("req-1")).toMatchObject({ phase: "sent", answered: "seed" });
    const filled = opened("req-1", { key: asked.key });
    expect(filled).toMatchObject({ ok: true, contents: { kind: "code", origins: [ORIGIN], top: TOP } });
    // only the request's own filler opens it, only into a code field of the request's frame
    expect(opened("req-1", { key: encodeBase64url(filler.key("run-7")) })).toEqual({ ok: false, code: "wrong_recipient" });
    expect(opened("req-1", { key: asked.key, field: "password" })).toEqual({ ok: false, code: "wrong_kind" });
    expect(opened("req-1", { key: asked.key, origin: SIBLING })).toEqual({ ok: false, code: "wrong_origin" });
    // nothing your Sylo got names the seed, its site or its code
    const code = filled.ok && filled.contents.kind === "code" ? filled.contents.code : "";
    const sent = JSON.stringify(chat.sent);
    for (const said of [SECRET, code, "Example"]) {
      expect(sent).not.toContain(said);
    }
    // a second request of the task fills at a tap
    chat.feed(request("req-2", { fill: encodeBase64url(new Uint8Array(16).fill(7)) }));
    await core.fillSeed("req-2", seedId);
    expect(keys.prompts).toHaveLength(1);
  });

  it("is never offered for a password field, a site never filled, or on a device that checks with a passcode", async () => {
    const passcode = await setup({ presence: "passcode" });
    await passcode.vault.addSeed({ origin: ORIGIN }, SECRET);
    passcode.chat.feed(passcode.request("req-1"));
    expect(passcode.core.card("req-1")?.offers).toEqual({ saved: [], seeds: [], savedWithheld: "passcode", mail: false, form: true });
    const { vault, core, chat, request } = await setup();
    await vault.addSeed({ origin: ORIGIN }, SECRET);
    chat.feed(request("req-1", { field: "password", username: true }));
    expect(core.card("req-1")?.offers.seeds).toEqual([]);
    await vault.addNeverFill("example.com");
    chat.feed(request("req-2", { runId: "run-8" }));
    expect(core.card("req-2")?.offers.seeds).toEqual([]);
  });

  it("seals nothing when the person dismisses the check", async () => {
    const { vault, core, chat, request, keys } = await setup({ checks: ["cancelled"] });
    const added = await vault.addSeed({ origin: ORIGIN }, SECRET);
    chat.feed(request("req-1"));
    await core.fillSeed("req-1", added.ok ? added.seed.id : "");
    expect(keys.fillsSealed).toEqual([]);
    expect(core.card("req-1")).toMatchObject({ phase: "open", problem: "cancelled" });
  });

  it("takes a typed code of exactly the request's parts", async () => {
    const { core, chat, request } = await setup();
    chat.feed(request("req-1", { parts: 6 }));
    expect(core.card("req-1")?.parts).toBe(6);
    core.submit("req-1", { code: "12345" });
    expect(core.card("req-1")?.problem).toBe("text");
    core.submit("req-1", { code: "123456" });
    expect(core.card("req-1")).toMatchObject({ phase: "sent", answered: "typed" });
  });
});

describe("Fill the emailed code", () => {
  it("is offered when the request has mail, asks your Sylo to look, and shows how the look goes", async () => {
    const { core, chat, request } = await setup();
    chat.feed(request("req-1", { mail: true }), request("req-2", { runId: "run-8" }));
    expect(core.card("req-1")?.offers.mail).toBe(true);
    expect(core.card("req-2")?.offers.mail).toBe(false);
    core.askMail("req-2");
    expect(chat.sent.filter((frame) => frame.type === "signin_mail")).toEqual([]);
    core.askMail("req-1");
    expect(chat.sent.filter((frame) => frame.type === "signin_mail")).toEqual([{ type: "signin_mail", requestId: "req-1" }]);
    expect(core.card("req-1")?.mail).toBe("asking");
    chat.feed({ type: "signin_mail", requestId: "req-1", state: "looking" });
    expect(core.card("req-1")?.mail).toBe("looking");
    // a second tap while it looks sends nothing more
    core.askMail("req-1");
    expect(chat.sent.filter((frame) => frame.type === "signin_mail")).toHaveLength(1);
    chat.feed({ type: "signin_mail", requestId: "req-1", state: "none" });
    expect(core.card("req-1")?.mail).toBe("none");
    // none found: the request stays open, and asking again looks again
    core.askMail("req-1");
    expect(chat.sent.filter((frame) => frame.type === "signin_mail")).toHaveLength(2);
    chat.feed(request("req-1", { mail: true, state: "filling", mine: true }));
    expect(core.card("req-1")).toMatchObject({ phase: "filling" });
    expect(core.card("req-1")?.mail).toBeUndefined();
  });

  it("says so when the connection is closed, or its Sylo is older than the emailed code", async () => {
    const { core, chat, request } = await setup();
    chat.feed(request("req-1", { mail: true }));
    chat.disconnect();
    core.askMail("req-1");
    expect(core.card("req-1")).toMatchObject({ problem: "offline" });
    expect(core.card("req-1")?.mail).toBeUndefined();
    // the note is the connection's: it is gone the moment the connection is back, not latched until another tap
    chat.connect(request("req-1", { mail: true }));
    expect(core.card("req-1")?.problem).toBeUndefined();
  });
});

describe("the allowance prompt", () => {
  it("offers a login of a sibling port when none takes the origin in, and writes nothing until the person says yes", async () => {
    const { vault, core, chat, request, backend } = await setup();
    const added = await vault.addLogin({ origin: ORIGIN }, LOGIN);
    const loginId = added.ok ? added.login.id : "";
    const before = backend.requests.filter((line) => line.startsWith("POST /v1/changesets")).length;
    chat.feed(request("req-1", { field: "password", username: true, origin: SIBLING }));
    expect(core.card("req-1")?.offers).toMatchObject({
      saved: [],
      allow: { items: [expect.objectContaining({ kind: "login", id: loginId })], origin: SIBLING, host: "accounts.example.com:8443", domain: "example.com" },
    });
    expect(backend.requests.filter((line) => line.startsWith("POST /v1/changesets"))).toHaveLength(before);
    expect(vault.getSnapshot().logins).toEqual([expect.objectContaining({ id: loginId, origins: [ORIGIN] })]);
  });

  it("writes the allowance at the person's yes, after the check, then fills there, and the login is offered there from then on", async () => {
    const { vault, vaultOn, core, chat, request, opened, keys, account } = await setup();
    const added = await vault.addLogin({ origin: ORIGIN }, LOGIN);
    const loginId = added.ok ? added.login.id : "";
    const asked = request("req-1", { field: "password", username: true, origin: SIBLING });
    chat.feed(asked);
    await core.allowAndUse("req-1", loginId);
    expect(keys.prompts).toEqual(["Use your saved login on accounts.example.com"]);
    expect(vault.getSnapshot().logins).toEqual([expect.objectContaining({ id: loginId, origins: [SIBLING, ORIGIN] })]);
    expect(opened("req-1", { key: asked.key, field: "password", origin: SIBLING })).toMatchObject({
      ok: true,
      contents: { kind: "login", password: LOGIN.password },
    });
    // the next version is what another device reads
    const other = vaultOn(fakeVaultKeys(account));
    await other.refresh();
    expect(other.getSnapshot().logins).toEqual([expect.objectContaining({ id: loginId, origins: [SIBLING, ORIGIN] })]);
    chat.feed(request("req-2", { runId: "run-8", field: "password", username: true, origin: SIBLING }));
    expect(core.card("req-2")?.offers).toMatchObject({ saved: [expect.objectContaining({ id: loginId })] });
    expect(core.card("req-2")?.offers.allow).toBeUndefined();
  });

  it("allows the origin when asked, and writes nothing when the check is dismissed or for a site never filled", async () => {
    const dismissed = await setup({ checks: ["cancelled"] });
    const added = await dismissed.vault.addLogin({ origin: ORIGIN }, LOGIN);
    const writes = () => dismissed.backend.requests.filter((line) => line.startsWith("POST /v1/changesets")).length;
    const before = writes();
    dismissed.chat.feed(dismissed.request("req-1", { field: "password", username: true, origin: SIBLING }));
    await dismissed.core.allowAndUse("req-1", added.ok ? added.login.id : "");
    expect(writes()).toBe(before);
    expect(dismissed.vault.getSnapshot().logins[0]?.origins).toEqual([ORIGIN]);
    await dismissed.core.allowAndUse("req-1", added.ok ? added.login.id : "");
    expect(dismissed.vault.getSnapshot().logins[0]).toMatchObject({ origins: [SIBLING, ORIGIN] });
    expect(dismissed.vault.getSnapshot().logins[0]?.allow).toBeUndefined();

    // a login saved before the person listed its site is kept, and not allowed on more of the site once they have
    const blocked = await setup();
    await blocked.vault.addLogin({ origin: "https://www.bank.example" }, LOGIN);
    expect(await blocked.vault.addNeverFill("bank.example")).toMatchObject({ ok: true });
    blocked.chat.feed(blocked.request("req-1", { field: "password", username: true, origin: "https://login.bank.example" }));
    expect(blocked.core.card("req-1")?.offers.allow).toBeUndefined();
    expect(await blocked.vault.allow(blocked.vault.getSnapshot().logins[0]?.id ?? "", "https://login.bank.example")).toEqual({
      ok: false,
      code: "never_fill",
    });
  });

  it("offers a seed of a sibling port for a code field, and fills its code there once allowed", async () => {
    const { vault, core, chat, request, opened } = await setup();
    const added = await vault.addSeed({ origin: ORIGIN }, SECRET);
    const asked = request("req-1", { origin: SIBLING });
    chat.feed(asked);
    expect(core.card("req-1")?.offers.allow?.items).toEqual([expect.objectContaining({ kind: "otp", id: added.ok ? added.seed.id : "" })]);
    await core.allowAndUse("req-1", added.ok ? added.seed.id : "");
    expect(vault.getSnapshot().seeds[0]?.origins).toEqual([SIBLING, ORIGIN]);
    expect(opened("req-1", { key: asked.key, origin: SIBLING })).toMatchObject({ ok: true, contents: { kind: "code" } });
  });
});

describe("importing another manager's export", () => {
  const Csv =
    "url,username,password\nhttps://login.example.com,ana@example.com,first secret\nhttps://www.bank.example,ana,second secret\nhttps://shop.example.org,,third secret\n";

  it("reads the picked file by its path alone, stores sealed records, never uploads the file, and leaves a never-fill site out", async () => {
    const { vault, account, backend, keys } = await setup({ ownNeverFill: "bank.example" });
    account.files.set("/cache/DocumentPicker/export.csv", Csv);
    const discarded: string[] = [];
    const platform: ImportPlatform = {
      pick: async () => ({ uri: "file:///cache/DocumentPicker/export.csv" }),
      discard: async (uri) => {
        discarded.push(uri);
      },
    };
    const imported = await importPicked(vault, platform);
    expect(imported).toEqual({
      ok: true,
      report: {
        counts: {
          logins: 2,
          codes: 0,
          other: 0,
          notWebsite: 0,
          unreadable: 0,
          neverFill: 1,
          duplicate: 0,
          codesUnreadable: 0,
          restored: 0,
          noPassword: 0,
          codesSkipped: 0,
          secondPassword: 0,
          secondNote: 0,
          fields: 0,
          heldUnreadable: 0,
          merged: 0,
          repeated: 0,
          rows: 3,
        },
        unsaved: 0,
        unsavedCodes: 0,
        records: 2,
      },
    });
    expect(keys.imports).toEqual(["/cache/DocumentPicker/export.csv"]);
    expect(discarded).toEqual(["file:///cache/DocumentPicker/export.csv"]);
    expect(
      vault
        .getSnapshot()
        .logins.map((login) => login.site)
        .sort(),
    ).toEqual(["login.example.com", "shop.example.org"]);
    // what reached the backend: the person's never-fill site and two sealed records, nothing of the file
    expect(backend.envelopes()).toHaveLength(3);
    const sent = `${JSON.stringify(backend.requests)} ${texts(backend.envelopes())}`;
    for (const said of ["first secret", "second secret", "third secret", "url,username,password"]) {
      expect(sent).not.toContain(said);
    }
  });

  it("reads a computer's pick by its handle and not a path, leaves the person's file alone, and deletes it only when asked", async () => {
    const { vault, account, keys } = await setup();
    account.files.set("7", Csv);
    const erased: string[] = [];
    const platform: ImportPlatform = {
      pick: async () => ({ uri: "pick:7", handle: "7" }),
      discard: async () => undefined,
      erase: async (picked) => {
        erased.push(picked.handle ?? "");
        return true;
      },
    };
    const imported = await importPicked(vault, platform);
    expect(imported).toMatchObject({ ok: true, report: { counts: { logins: 3 } } });
    expect(keys.imports).toEqual(["7"]);
    expect(erased).toEqual([]);
    expect(imported.ok ? await imported.erase?.() : undefined).toBe(true);
    expect(erased).toEqual(["7"]);
    // A chooser a system doesn't have is its own answer, and a pick with no handle and no file address reads as no export.
    expect(await importPicked(vault, { pick: async () => ({ unavailable: true }), discard: async () => undefined })).toEqual({
      ok: false,
      code: "unsupported",
    });
    expect(await importPicked(vault, { pick: async () => ({ uri: "pick:9" }), discard: async () => undefined })).toEqual({ ok: false, code: "file" });
  });

  it("leaves out a login the vault holds, and deletes the picked copy when the file isn't an export", async () => {
    const { vault, account } = await setup();
    await vault.addLogin({ origin: ORIGIN }, LOGIN);
    account.files.set("/cache/a.csv", `url,username,password\nhttps://login.example.com,ana@example.com,${LOGIN.password}\n`);
    account.files.set("/cache/b.csv", "name,notes\nnothing,here\n");
    const discarded: string[] = [];
    const platform = (path: string): ImportPlatform => ({
      pick: async () => ({ uri: `file://${path}` }),
      discard: async (uri) => {
        discarded.push(uri);
      },
    });
    expect(await importPicked(vault, platform("/cache/a.csv"))).toMatchObject({ ok: true, report: { counts: { logins: 0, duplicate: 1 } } });
    expect(await importPicked(vault, platform("/cache/b.csv"))).toEqual({ ok: false, code: "file" });
    expect(discarded).toEqual(["file:///cache/a.csv", "file:///cache/b.csv"]);
    expect(await importPicked(vault, { pick: async () => undefined, discard: async () => undefined })).toEqual({ ok: false, code: "cancelled" });
  });

  it("gives a login the vault holds with no password the password a file has for it, as its next version, and never drops it as already held", async () => {
    const { vault, account } = await setup();
    const added = await vault.addLogin({ origin: ORIGIN }, { username: "ana@example.com", method: "social", provider: "Google" });
    expect(added.ok && added.login.hasPassword).toBe(false);
    const other = "https://accounts.example.com";
    await vault.addLogin({ origin: other }, LOGIN);
    account.files.set(
      "/cache/a.csv",
      `url,username,password\n${ORIGIN},ana@example.com,first secret\n${ORIGIN},ana@example.com,second secret\n${other},ana@example.com,${LOGIN.password}\n`,
    );
    const imported = await importPicked(vault, { pick: async () => ({ uri: "file:///cache/a.csv" }), discard: async () => undefined });
    // The first row restores the password; the second and the row for a login that has a password are duplicates.
    expect(imported).toMatchObject({ ok: true, report: { counts: { logins: 0, duplicate: 2, restored: 1 }, unsaved: 0 } });
    const logins = vault.getSnapshot().logins;
    expect(logins).toHaveLength(2);
    const restored = logins.find((login) => login.site === "login.example.com");
    // Its password is held now, and its other members are kept.
    expect(restored).toMatchObject({ hasPassword: true, method: "social", provider: "Google", username: "ana@example.com" });
    // The login of the domain's other host is offered here too, on the same port (rule 181).
    expect(vault.loginsFor(ORIGIN, ORIGIN)).toHaveLength(2);
  });

  it("counts a password as added only when it was stored, so a restore that couldn't be saved is not also reported added", async () => {
    const { vault, account, backend } = await setup();
    await vault.addLogin({ origin: ORIGIN }, { username: "ana@example.com", method: "social", provider: "Google" });
    account.files.set("/cache/a.csv", `url,username,password\n${ORIGIN},ana@example.com,first secret\n`);
    backend.offline = true;
    const imported = await importPicked(vault, { pick: async () => ({ uri: "file:///cache/a.csv" }), discard: async () => undefined });
    expect(imported).toMatchObject({ ok: true, report: { counts: { restored: 0, logins: 0 }, unsaved: 1 } });
    // Nothing was written: the login still has no password, and a re-import over a working network gives it the password.
    expect(vault.getSnapshot().logins[0]?.hasPassword).toBe(false);
    backend.offline = false;
    expect(await importPicked(vault, { pick: async () => ({ uri: "file:///cache/a.csv" }), discard: async () => undefined })).toMatchObject({
      ok: true,
      report: { counts: { restored: 1 }, unsaved: 0 },
    });
    expect(vault.getSnapshot().logins[0]?.hasPassword).toBe(true);
  });

  it("offers to delete the export file only when every row of it was saved", async () => {
    const { vault, account, backend } = await setup();
    account.files.set("7", Csv);
    const platform: ImportPlatform = { pick: async () => ({ uri: "pick:7", handle: "7" }), discard: async () => undefined, erase: async () => true };
    backend.offline = true;
    const failed = await importPicked(vault, platform);
    expect(failed).toMatchObject({ ok: true, report: { unsaved: 3 } });
    expect(failed.ok && failed.erase).toBeUndefined();
    backend.offline = false;
    const saved = await importPicked(vault, platform);
    expect(saved).toMatchObject({ ok: true, report: { unsaved: 0 } });
    expect(saved.ok && saved.erase).toBeTypeOf("function");
  });

  it("takes only a file path from the chooser", () => {
    expect(pathOf("file:///var/mobile/Containers/Data/tmp/My%20Export.csv")).toBe("/var/mobile/Containers/Data/tmp/My Export.csv");
    expect(pathOf("content://com.android.providers/document/1")).toBeUndefined();
    expect(pathOf("blob:https://app.example.com/1")).toBeUndefined();
  });
});
