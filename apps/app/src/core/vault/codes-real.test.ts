// Seeds, their codes, allowances and an import against the real crypto core: a seed's key text never comes back into JavaScript once it is
// sealed, and nothing the vault holds, stores or sends holds its secret; its code opens only in the request's filler; a login allowed on a
// sibling subdomain at the person's yes fills there; and an export becomes sealed records the backend can't read, a never-fill site left
// out (crypto objects spec, rules 174 to 195; client protocol, rules 737 to 741).
import { type DevDevice, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ClientFrame, SigninFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { AppDevice } from "../device/app-device.ts";
import type { FetchFn } from "../device/enroll.ts";
import { fakeBackend } from "../device/test-backend.ts";
import { fakeKeys } from "../device/test-keys.ts";
import { memoryStore } from "../platform/device-store.ts";
import type { BackendTarget } from "../recovery/backend.ts";
import type { VaultKeys } from "./keys.ts";
import { vaultRecords } from "./records.ts";
import { SigninCore } from "./signin-core.ts";
import { fakeAccount, fakeVaultBackend, sessionChat } from "./test-vault.ts";
import { VaultCore } from "./vault-core.ts";

const NOW = Date.UTC(2026, 9, 21, 12, 0, 0);
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const checker = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const KEY_URI = `otpauth://totp/Example:ana@example.com?secret=${SECRET}&issuer=Example`;
const ORIGIN = "https://login.example.com";
// Another port of the domain: what a login does not take in without the person's yes (crypto objects 1.68, rule 181).
const SIBLING = "https://accounts.example.com:8443";
const TOP = "https://www.example.com";
const START = encodeBase64url(new Uint8Array(16).fill(9));
const LOGIN = { username: "ana@example.com", password: "correct horse battery staple" };

/** A desktop's dev device of an account made before the vault, a phone that joined it, their backend and their vaults. */
async function account() {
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
  const keys = fakeKeys();
  const joined = await AppDevice.join(
    memoryStore(),
    "staging",
    { heads: [...server.heads], words: words.words, wrap: words.wrap },
    { now: () => clock.now, crypto, keys },
  );
  if (!joined.ok) {
    throw new Error(joined.code);
  }
  server.heads.push(joined.joining.head);
  const phone = await joined.joining.keep();
  await desktop.adoptChain([...server.heads]);
  const records = fakeVaultBackend(fakeAccount(1));
  const bodies: string[] = [];
  const fetch: FetchFn = (url, init) => {
    bodies.push(String(init.body ?? ""));
    return new URL(url).pathname.startsWith("/v1/bundle") ? server.fetch(url, init) : (records.target.fetch as FetchFn)(url, init);
  };
  const target: BackendTarget = { origin: "https://api.example.com", backendToken: async () => "token", fetch };
  const vaultOf = (device: AppDevice, wrap: (held: VaultKeys) => VaultKeys = (held) => held) =>
    new VaultCore({
      keys: async () => wrap(device.vaultKeys()),
      records: vaultRecords(target),
      target,
      store: memoryStore(),
      now: () => clock.now,
    });
  return { clock, desktop, phone, keys, records, bodies, vaultOf };
}

/** A device's vault keys with every value they hand back kept: what JavaScript got of the vault. */
function recorded() {
  const given: unknown[] = [];
  const wrap = (keys: VaultKeys): VaultKeys => {
    const calls = keys as unknown as Record<string, (...args: unknown[]) => unknown>;
    return Object.fromEntries(
      Object.entries(calls).map(([name, call]) => [
        name,
        (...args: unknown[]) => {
          const value = call(...args);
          given.push(value);
          return value;
        },
      ]),
    ) as unknown as VaultKeys;
  };
  return { wrap, given };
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

/** A sign-in request of task `run-7` whose fill key the box's filler made, and that filler's key. */
function boxRequest(requestId: string, more: Partial<SigninFrame>) {
  const filler = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
  const made = filler.createFillKey({ run: "run-7", start: START });
  if (!made.ok) {
    throw new Error("no fill key");
  }
  const fill = new Uint8Array(16).fill(4);
  const request: SigninFrame = {
    type: "signin",
    requestId,
    state: "open",
    runId: "run-7",
    fill: encodeBase64url(fill),
    key: encodeBase64url(made.fillKey.key),
    origin: ORIGIN,
    top: TOP,
    field: "code",
    username: false,
    expires: NOW + 540_000,
    ...more,
  };
  return { request, fillKey: made.fillKey, fill };
}

function sealOf(sent: readonly ClientFrame[], requestId: string): Uint8Array {
  const answer = sent.find(
    (frame): frame is Extract<ClientFrame, { type: "signin_answer" }> => frame.type === "signin_answer" && frame.requestId === requestId,
  );
  const sealed = answer === undefined ? undefined : decodeBase64url(answer.sealed);
  if (sealed === undefined) {
    throw new Error("no answer");
  }
  return sealed;
}

/** RFC 4226 / 6238 from the spec alone, with WebCrypto's own HMAC: the reference a shown code is held against. */
async function referenceTotp(base32: string, at: number, digits = 6, period = 30): Promise<string> {
  const alphabet = Array.from({ length: 26 }, (_, letter) => String.fromCharCode(65 + letter)).join("") + "234567";
  let bits = "";
  for (const char of base32.toUpperCase()) {
    bits += alphabet.indexOf(char).toString(2).padStart(5, "0");
  }
  const key = Uint8Array.from({ length: Math.floor(bits.length / 8) }, (_, index) => Number.parseInt(bits.slice(index * 8, index * 8 + 8), 2));
  const counter = new DataView(new ArrayBuffer(8));
  // a step is far below 2^32: the counter's high four bytes stay zero
  counter.setUint32(4, Math.floor(at / (period * 1000)));
  const hmac = await globalThis.crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const mac = new Uint8Array(await globalThis.crypto.subtle.sign("HMAC", hmac, counter));
  const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
  const word = (((mac[offset] ?? 0) & 0x7f) << 24) | ((mac[offset + 1] ?? 0) << 16) | ((mac[offset + 2] ?? 0) << 8) | (mac[offset + 3] ?? 0);
  return String(word % 10 ** digits).padStart(digits, "0");
}

describe("showing a seed's code against the crypto core", () => {
  it("shows the code an independent RFC 6238 generator works out, at each step, and its key never comes back", async () => {
    const { clock, phone, vaultOf } = await account();
    const seen = recorded();
    const vault = vaultOf(phone, seen.wrap);
    await vault.refresh();
    const added = await vault.addSeed({ origin: ORIGIN }, KEY_URI);
    const id = added.ok ? added.seed.id : "";
    for (const offset of [0, 7_000, 29_000, 30_000, 61_000]) {
      clock.now = NOW + offset;
      const shown = await vault.showCode(id, "Show your code");
      expect(shown).toMatchObject({ ok: true, digits: 6, period: 30 });
      expect(shown.ok ? shown.code : "").toBe(await referenceTotp(SECRET, clock.now));
      expect(shown.ok ? shown.ends : 0).toBe((Math.floor(clock.now / 30_000) + 1) * 30_000);
    }
    expect(seen.given.some((value) => holds(value, SECRET))).toBe(false);
    expect(JSON.stringify(vault.getSnapshot())).not.toContain(SECRET);
  });
});

describe("seeds, codes, allowances and imports, against the crypto core", () => {
  it("keeps a seed whose secret never comes back into JavaScript, and fills its code only in the request's filler", async () => {
    const { clock, phone, desktop, records, bodies, vaultOf } = await account();
    const seen = recorded();
    const vault = vaultOf(phone, seen.wrap);
    await vault.refresh();
    expect(vault.previewSeed(KEY_URI)).toEqual({
      ok: true,
      labels: { algorithm: "sha1", digits: 6, period: 30, issuer: "Example", username: "ana@example.com" },
    });
    const added = await vault.addSeed({ origin: ORIGIN }, KEY_URI, { title: "Example" });
    expect(added).toMatchObject({ ok: true, seed: { origins: [ORIGIN], issuer: "Example", username: "ana@example.com", digits: 6, period: 30 } });
    // what the core handed back, what the vault holds, what it stored and sent: nothing holds the secret
    expect(seen.given.length).toBeGreaterThan(2);
    expect(seen.given.some((value) => holds(value, SECRET))).toBe(false);
    expect(JSON.stringify(vault.getSnapshot())).not.toContain(SECRET);
    expect(records.envelopes().some((envelope) => holds(envelope, SECRET) || holds(envelope, "Example"))).toBe(false);
    expect(bodies.some((body) => body.includes(SECRET))).toBe(false);
    // the desktop lists it too, from its labels
    const onDesktop = vaultOf(desktop);
    await onDesktop.refresh();
    expect(onDesktop.getSnapshot().seeds).toEqual([expect.objectContaining({ origins: [ORIGIN], title: "Example" })]);

    const { request, fillKey, fill } = boxRequest("req-1", {});
    const chat = sessionChat(clock, 64);
    const core = new SigninCore({ chat: chat.chat, vault, now: () => clock.now });
    chat.feed(request);
    const [offered] = core.card("req-1")?.offers.seeds ?? [];
    expect(offered).toMatchObject({ site: "login.example.com" });
    await core.fillSeed("req-1", offered?.id ?? "");
    const sealed = sealOf(chat.sent, "req-1");
    const reading = { fill, field: "code" as const, origin: ORIGIN, top: TOP, now: NOW + 1000, sealed };
    const filled = fillKey.openFill(reading);
    expect(filled).toMatchObject({ ok: true, kind: "code" });
    const code = filled.ok && filled.kind === "code" ? filled.code : "";
    expect(code).toMatch(/^\d{6}$/);
    expect(fillKey.openFill({ ...reading, field: "password" })).toEqual({ ok: false, code: "wrong_kind" });
    expect(fillKey.openFill({ ...reading, origin: SIBLING })).toEqual({ ok: false, code: "wrong_origin" });
    const sent = JSON.stringify(chat.sent);
    for (const said of [SECRET, code, "example.com"]) {
      expect(sent).not.toContain(said);
    }
    expect(seen.given.some((value) => holds(value, SECRET) || holds(value, code))).toBe(false);
  });

  it("allows a login on a sibling port at the person's yes, and fills it there", async () => {
    const { clock, phone, keys, vaultOf } = await account();
    const vault = vaultOf(phone);
    await vault.refresh();
    const added = await vault.addLogin({ origin: ORIGIN }, LOGIN);
    const loginId = added.ok ? added.login.id : "";
    const { request, fillKey, fill } = boxRequest("req-1", { field: "password", username: true, origin: SIBLING });
    const chat = sessionChat(clock, 64);
    const core = new SigninCore({ chat: chat.chat, vault, now: () => clock.now });
    chat.feed(request);
    expect(core.card("req-1")?.offers).toMatchObject({ saved: [], allow: { items: [expect.objectContaining({ id: loginId })], domain: "example.com" } });
    await core.allowAndUse("req-1", loginId);
    expect(keys.prompts).toEqual(["Use your saved login on accounts.example.com"]);
    expect(vault.getSnapshot().logins).toEqual([expect.objectContaining({ id: loginId, origins: [SIBLING, ORIGIN] })]);
    const reading = { fill, field: "password" as const, origin: SIBLING, top: TOP, now: NOW + 1000, sealed: sealOf(chat.sent, "req-1") };
    expect(fillKey.openFill(reading)).toEqual({ ok: true, kind: "login", username: LOGIN.username, password: LOGIN.password, item: loginId });
    // the whole domain on the same port is the login's already (rule 181), with no allowance written
    expect(vault.loginsFor("https://pay.example.com", TOP)).toEqual([expect.objectContaining({ id: loginId })]);
    expect(vault.loginsFor("https://example.org", TOP)).toEqual([]);
  });

  it("imports an export as sealed records the backend can't read, leaving out a site never filled and a login the vault holds", async () => {
    const { phone, records, bodies, vaultOf } = await account();
    const vault = vaultOf(phone);
    await vault.refresh();
    await vault.addLogin({ origin: ORIGIN }, { ...LOGIN, title: "Example" });
    // a made-up bank the person never fills
    expect(await vault.addNeverFill("bank.example")).toMatchObject({ ok: true });
    const csv = [
      "name,url,username,password,note",
      "Example,https://login.example.com/signin,ana@example.com,correct horse battery staple,",
      "Bank,https://www.bank.example/,ana,a bank password,",
      "Shop,https://shop.example.org/,,a shop password,gift list",
      "",
    ].join("\n");
    const imported = await vault.importFile({ bytes: new TextEncoder().encode(csv) });
    expect(imported).toEqual({
      ok: true,
      report: {
        counts: {
          logins: 1,
          codes: 0,
          other: 0,
          notWebsite: 0,
          unreadable: 0,
          neverFill: 1,
          duplicate: 1,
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
        records: 1,
      },
    });
    expect(
      vault
        .getSnapshot()
        .logins.map((login) => login.site)
        .sort(),
    ).toEqual(["login.example.com", "shop.example.org"]);
    for (const secret of ["a shop password", "a bank password", "gift list", "shop.example.org", "bank.example"]) {
      expect(records.envelopes().some((envelope) => holds(envelope, secret))).toBe(false);
      expect(bodies.some((body) => body.includes(secret))).toBe(false);
    }
  });
  it("gives a held login with no password the password a file has for it, as its next version, and a row whose file holds a password it did not take is not kept", async () => {
    const { phone, records, vaultOf } = await account();
    const vault = vaultOf(phone);
    await vault.refresh();
    const added = await vault.addLogin({ origin: ORIGIN }, { username: "ana@example.com", method: "social", provider: "Google", title: "Example" });
    const id = added.ok ? added.login.id : "";
    const csv = ["name,url,username,password,note", "Example,https://login.example.com/signin,ana@example.com,a restored password,", ""].join("\n");
    const imported = await vault.importFile({ bytes: new TextEncoder().encode(csv) });
    expect(imported).toMatchObject({ ok: true, report: { counts: { logins: 0, duplicate: 0, restored: 1 }, unsaved: 0 } });
    expect(vault.getSnapshot().logins).toEqual([expect.objectContaining({ id, hasPassword: true, method: "social", provider: "Google", title: "Example" })]);
    expect(records.envelopes().some((envelope) => holds(envelope, "a restored password"))).toBe(false);
    // A RoboForm row whose two password fields differ is unreadable, not a login that has lost its password.
    const roboform = [
      "Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2",
      'pin,https://pin.example.com,,ana,,,,"p$,PIN,,pwd,1234","q$,Pass,,pwd,form-pw"',
      "bare,https://bare.example.com,,ana,,,,",
      "",
    ].join("\n");
    expect(await vault.importFile({ bytes: new TextEncoder().encode(roboform) })).toMatchObject({
      ok: true,
      report: { counts: { logins: 1, unreadable: 1, noPassword: 1 }, unsaved: 0 },
    });
  });

  it("imports an authenticator key RoboForm keeps in a form field, and says every other field it did not place", async () => {
    const { phone, records, vaultOf } = await account();
    const vault = vaultOf(phone);
    await vault.refresh();
    const roboform = [
      "Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2",
      `Example,https://login.example.com/signin,,ana@example.com,a roboform password,,Work,"User ID$,,,txt,ana@example.com","Password$,,,pwd,a roboform password","TOTP Key$,,,txt,${SECRET}"`,
      'Shop,https://shop.example.org/signin,,bo@example.com,a shop password,,Work,"Answer$,Pet,,txt,a security answer"',
      "",
    ].join("\n");
    const imported = await vault.importFile({ bytes: new TextEncoder().encode(roboform) });
    expect(imported).toMatchObject({ ok: true, report: { counts: { logins: 2, codes: 1, fields: 1, codesUnreadable: 0 }, unsaved: 0 } });
    expect(vault.getSnapshot().seeds).toEqual([expect.objectContaining({ origins: [ORIGIN] })]);
    for (const secret of ["a roboform password", "a security answer", SECRET]) {
      expect(records.envelopes().some((envelope) => holds(envelope, secret))).toBe(false);
    }
  });

  it("names every origin of a login it holds, so a row at its later origin is the same account, and counts the key a restored row carries", async () => {
    const { phone, vaultOf } = await account();
    const vault = vaultOf(phone);
    await vault.refresh();
    // A login with no password and one with a password, each allowed on a second origin (listed first, so the row's origin is the later one).
    const bare = await vault.addLogin({ origin: ORIGIN }, { username: "ana@example.com", method: "social", provider: "Google" });
    const kept = await vault.addLogin({ origin: "https://shop.example.org" }, { username: "bo@example.com", password: "a shop password" });
    expect(bare.ok && kept.ok).toBe(true);
    const bareId = bare.ok ? bare.login.id : "";
    const keptId = kept.ok ? kept.login.id : "";
    expect(await vault.allow(bareId, SIBLING)).toMatchObject({ ok: true });
    expect(await vault.allow(keptId, "https://store.example.org")).toMatchObject({ ok: true });
    expect(vault.getSnapshot().logins.find((login) => login.id === bareId)?.origins).toEqual([SIBLING, ORIGIN]);
    const csv = [
      "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp",
      `,,login,Example,,,0,${ORIGIN}/signin,ana@example.com,a restored password,${KEY_URI}`,
      ",,login,Shop,,,0,https://shop.example.org/signin,bo@example.com,another password,",
      "",
    ].join("\n");
    const imported = await vault.importFile({ bytes: new TextEncoder().encode(csv) });
    // The row at the later origin restores the bare login (not a second login), the other has another password than the login that holds one, so
    // it is a login of its own, said so, and the key the restored row carries is counted, never silently dropped.
    expect(imported).toMatchObject({
      ok: true,
      report: { counts: { logins: 1, restored: 1, duplicate: 0, codes: 0, codesSkipped: 1, secondPassword: 1 }, unsaved: 0 },
    });
    expect(vault.getSnapshot().logins).toHaveLength(3);
    expect(vault.getSnapshot().logins.find((login) => login.id === bareId)).toMatchObject({ hasPassword: true });
  });
});
