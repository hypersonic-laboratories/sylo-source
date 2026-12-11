// One-time codes and allowances through the package's API, in whichever runtime imports this: a phone adding a seed from the key URI a site
// shows and filling its code into the box, a login allowed on a sibling subdomain and filled there, and the calls that hold no key.

import { describe, expect, test } from "vitest";
import { type BundleChain, type CompiledModule, type PlatformDevice, type Result, SyloCrypto, SyloCryptoError } from "../../ts/index.ts";

const T0 = 1_790_000_000_000;
const MINUTE = 60_000;
const START = "box-start".padEnd(22, "0");
const FRAME = "https://login.example.com";
// Another port of the domain: what a login does not take in without the person's yes (crypto objects 1.68, rule 181).
const SIBLING = "https://accounts.example.com:8443";
const PAGE = "https://www.example.com";
// biome-ignore lint/security/noSecrets: the published example key of authenticator apps' docs (RFC 4648 base32 of "Hello!" and DEADBEEF).
const URI = "otpauth://totp/Example:ana@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Example";
// The secret JBSWY3DPEHPK3PXP holds, as RFC 4648's base32 reads it.
const SECRET = new Uint8Array([0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x21, 0xde, 0xad, 0xbe, 0xef]);

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

type KeyPair = { readonly privateKey: CryptoKey; readonly publicKey: CryptoKey };

async function phone(crypto: SyloCrypto): Promise<PlatformDevice> {
  const publicKey = async (): Promise<Uint8Array> => {
    const pair = (await globalThis.crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as KeyPair;
    return new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", pair.publicKey));
  };
  return ok(
    crypto.createDevice({
      keys: [
        { role: "background", pk: await publicKey() },
        { role: "biometric", pk: await publicKey() },
      ],
    }),
  ).device;
}

async function account(crypto: SyloCrypto, device: PlatformDevice): Promise<BundleChain> {
  const genesis = ok(device.genesis({ at: T0, epochs: ["core", "vault"].map((scope) => ({ scope, epoch: 1, from: T0 })) })).head;
  return ok(crypto.openChain({ heads: [genesis], pinned: null })).chain;
}

/** RFC 6238's code, worked out apart from the core with WebCrypto's HMAC-SHA-1: six digits, 30-second steps. */
async function totp(now: number): Promise<string> {
  const key = await globalThis.crypto.subtle.importKey("raw", SECRET, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const step = new DataView(new ArrayBuffer(8));
  // The step's 8 bytes big-endian; every step here is below 2^32, so its high half stays zero.
  step.setUint32(4, Math.floor(now / 30_000));
  const mac = new Uint8Array(await globalThis.crypto.subtle.sign("HMAC", key, step.buffer));
  const offset = (mac.at(-1) ?? 0) & 0x0f;
  const number = new DataView(mac.buffer).getUint32(offset) & 0x7fffffff;
  return String(number % 1_000_000).padStart(6, "0");
}

export function defineCodeTests(runtime: string, load: () => Promise<CompiledModule>): void {
  describe(`one-time codes and allowances in ${runtime}`, () => {
    test("the registrable domain by the pinned public suffix list, and what a login's origins and allowance take in", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      expect(crypto.registrableDomain("www.example.co.uk")).toEqual({ ok: true, domain: "example.co.uk" });
      expect(crypto.registrableDomain("alice.github.io")).toEqual({ ok: true, domain: "alice.github.io" });
      expect(crypto.registrableDomain("co.uk")).toEqual({ ok: false, code: "public_suffix" });
      expect(crypto.registrableDomain("www.Example.com")).toEqual({ ok: false, code: "invalid_object" });
      const login = { origins: [FRAME], allow: null };
      expect(crypto.loginMatch({ ...login, origin: FRAME })).toEqual({ ok: true, match: "exact" });
      expect(crypto.loginMatch({ ...login, origin: SIBLING })).toEqual({ ok: true, match: "sibling" });
      expect(crypto.loginMatch({ ...login, allow: "site", origin: SIBLING })).toEqual({ ok: true, match: "sibling" });
      // From 1.68 another host of the domain on the same port is the login's with or without an allowance.
      expect(crypto.loginMatch({ ...login, origin: "https://accounts.example.com" })).toEqual({ ok: true, match: "site" });
      expect(crypto.loginMatch({ ...login, allow: "site", origin: "https://accounts.example.com" })).toEqual({ ok: true, match: "site" });
      expect(crypto.loginMatch({ origins: ["https://alice.github.io"], allow: null, origin: "https://bob.github.io" })).toEqual({ ok: true, match: "none" });
      expect(crypto.loginMatch({ ...login, allow: "site", origin: "https://login.example.net" })).toEqual({ ok: true, match: "none" });
      expect(crypto.loginMatch({ ...login, origin: "http://login.example.com" })).toEqual({ ok: false, code: "invalid_object" });
    });

    test("a phone adds a seed from its key URI, and its code fills the box's code field, never its secret leaving the core", async () => {
      const box = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const device = await phone(crypto);
      const chain = await account(crypto, device);
      expect(crypto.readKeyUri({ text: URI })).toEqual({ ok: true, algorithm: "sha1", digits: 6, period: 30, issuer: "Example", username: "ana@example.com" });
      expect(crypto.readKeyUri({ text: URI.replace("otpauth://totp/", "otpauth://hotp/") })).toEqual({ ok: false, code: "unsupported_otp" });
      expect(crypto.readKeyUri({ text: "123456" })).toEqual({ ok: false, code: "invalid_otp" });

      const seed = ok(device.sealOtp({ chain, id: null, version: 1, text: URI, choices: { origins: [FRAME], title: "Example" }, now: T0 }));
      const record = { chain, id: seed.id, version: 1, seen: null, envelope: seed.envelope };
      expect(ok(device.openOtpLabels(record)).labels).toEqual({
        kind: "otp",
        item: seed.id,
        version: 1,
        at: T0,
        origins: [FRAME],
        digits: 6,
        period: 30,
        allow: null,
        issuer: "Example",
        username: "ana@example.com",
        title: "Example",
        login: null,
      });
      expect(() => device.openVaultItem({ ...record, kind: "otp" as never })).toThrow(SyloCryptoError);
      expect(device.openVaultLabels({ ...record, kind: "login" })).toEqual({ ok: false, code: "wrong_context" });
      expect(device.sealOtp({ chain, id: null, version: 1, text: "otpauth://totp/a?digits=6", choices: { origins: [FRAME] }, now: T0 })).toEqual({
        ok: false,
        code: "invalid_otp",
      });

      const { fillKey } = ok(box.createFillKey({ run: "run-7", start: START }));
      const fill = globalThis.crypto.getRandomValues(new Uint8Array(16));
      const now = T0 + 7 * MINUTE + 12_345;
      const asked = { ...record, key: fillKey.key, run: "run-7", fill, field: "code" as const, origin: FRAME, top: PAGE, now };
      const { sealed } = ok(device.sealOtpFill(asked));
      const code = await totp(now);
      expect(fillKey.openFill({ fill, field: "code", origin: FRAME, top: PAGE, now, sealed })).toEqual({ ok: true, kind: "code", code });
      const nextStepEnds = (Math.floor(now / 30_000) + 2) * 30_000;
      expect(fillKey.openFill({ fill, field: "code", origin: FRAME, top: PAGE, now: nextStepEnds, sealed })).toEqual({ ok: false, code: "expired" });
      expect(device.sealOtpFill({ ...asked, field: "password" })).toEqual({ ok: false, code: "wrong_kind" });
      expect(device.sealOtpFill({ ...asked, origin: SIBLING })).toEqual({ ok: false, code: "wrong_origin" });

      const wider = ok(device.allowOrigin({ ...record, kind: "otp", origin: SIBLING, scope: "origin", now: T0 + MINUTE }));
      expect(wider.version).toBe(2);
      const allowed = { ...asked, version: 2, seen: 1, envelope: wider.envelope, origin: SIBLING };
      const sibling = ok(device.sealOtpFill(allowed)).sealed;
      expect(fillKey.openFill({ fill, field: "code", origin: SIBLING, top: PAGE, now, sealed: sibling })).toEqual({ ok: true, kind: "code", code });

      // The person's own screen: the same code, the step's end and the seed's labels, apart from any filler; no secret, hash or origin comes back.
      const shown = ok(device.showOtpCode({ ...record, now }));
      expect(shown).toEqual({ ok: true, code, ends: (Math.floor(now / 30_000) + 1) * 30_000, digits: 6, period: 30 });
      expect(ok(device.showOtpCode({ ...record, now: shown.ends })).code).toBe(await totp(shown.ends));
      expect(device.showOtpCode({ ...record, seen: 2, now })).toEqual({ ok: false, code: "stale_item" });
      const loginSeal = ok(device.sealVaultItem({ chain, id: seed.id, version: 1, contents: { kind: "login", origins: [FRAME], password: "pw" }, now: T0 }));
      expect(device.showOtpCode({ ...record, envelope: loginSeal.envelope, now })).toEqual({ ok: false, code: "wrong_context" });
    });

    test("a phone imports another manager's export in one step, and only records and counts come back", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const device = await phone(crypto);
      const chain = await account(crypto, device);
      const csv = [
        "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp",
        `,,login,Example,,,0,${FRAME}/signin,ana@example.com,a password of the person's,${URI}`,
        ",,login,Bank,,,0,https://www.bank.example.com,ana,another,",
        ",,note,A note,The note's text,,0,,,,",
      ].join("\n");
      const file = { bytes: new TextEncoder().encode(csv) };
      const imported = ok(device.importLogins({ chain, file, held: [], neverFill: ["bank.example.com"], now: T0 }));
      expect(imported.counts).toEqual({
        logins: 1,
        codes: 1,
        other: 1,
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
      });
      const [login, seed] = imported.records;
      expect([login?.kind, seed?.kind]).toEqual(["login", "otp"]);
      const labels = ok(
        device.openVaultLabels({ chain, kind: "login", id: login?.id ?? "", version: 1, seen: null, envelope: login?.envelope ?? new Uint8Array() }),
      );
      expect(labels.labels).toMatchObject({ origins: [FRAME], username: "ana@example.com", title: "Example" });
      const seedLabels = ok(device.openOtpLabels({ chain, id: seed?.id ?? "", version: 1, seen: null, envelope: seed?.envelope ?? new Uint8Array() }));
      expect(seedLabels.labels).toMatchObject({ login: login?.id, issuer: "Example" });
      expect(JSON.stringify(imported.counts)).not.toContain("password");
      expect(device.importLogins({ chain, file: { bytes: new TextEncoder().encode("site,user\n") }, held: [], neverFill: [], now: T0 })).toEqual({
        ok: false,
        code: "invalid_object",
      });
      // Only a phone's instance reads a file by its path.
      expect(() => device.importLogins({ chain, file: { path: "export.csv" }, held: [], neverFill: [], now: T0 })).toThrow(SyloCryptoError);
      // A password the file gives a held login is written only to the record that is that account, by what is sealed in the record: the origin
      // and the username its entry names are checked against its own, so no password is carried to another login by what a caller says.
      const bare = ok(
        device.sealVaultItem({ chain, id: null, version: 1, contents: { kind: "login", origins: [FRAME], username: "ana@example.com" }, now: T0 }),
      );
      const record = { id: bare.id, version: 1, seen: null, envelope: bare.envelope };
      const row = (origin: string, username: string) => ({
        chain,
        file: { bytes: new TextEncoder().encode(`name,url,username,password,note\nRow,${origin},${username},fake-pw,\n`) },
        neverFill: [],
        now: T0 + MINUTE,
      });
      const named = (origin: string, username: string) => [{ origin, username, hasPassword: false, record }];
      // A record that is another account than its entry names is left out and counted, and nothing is written to it.
      for (const [origin, username] of [
        [SIBLING, "ana@example.com"],
        [FRAME, "bob"],
      ] as const) {
        const left = ok(device.importLogins({ ...row(origin, username), held: named(origin, username) }));
        expect(left.counts).toMatchObject({ heldUnreadable: 1, restored: 0, logins: 1 });
        expect(left.records.some((each) => each.id === bare.id)).toBe(false);
      }
      const restored = ok(device.importLogins({ ...row(FRAME, "ana@example.com"), held: named(FRAME, "ana@example.com") }));
      expect(restored.counts).toMatchObject({ restored: 1, logins: 0, duplicate: 0 });
      expect(restored.records.map((each) => [each.id, each.version])).toEqual([[bare.id, 2]]);
      // The vault's logins held in the instance a few at a time, and the import naming them: what comes back is what the same logins in one call
      // gave, whichever way they were split; an entry whose record is another account is left out, counted, and not held.
      const first = ok(device.holdLogins({ chain, held: named(FRAME, "ana@example.com"), now: T0 }));
      expect([first.held, first.unreadable]).toEqual([1, 0]);
      const second = ok(device.holdLogins({ chain, held: named(SIBLING, "ana@example.com"), into: first.stage, now: T0 }));
      expect([second.stage === first.stage, second.held, second.unreadable]).toEqual([true, 1, 1]);
      const staged = ok(device.importLogins({ ...row(FRAME, "ana@example.com"), held: first.stage }));
      expect(staged.counts).toEqual({ ...restored.counts, heldUnreadable: 1 });
      expect(staged.records.map((each) => [each.id, each.version])).toEqual([[bare.id, 2]]);
      // The import consumed the stage, whatever it gave: it is gone, so a retry cannot compare with the vault as it was, and an import or a hold
      // that names it is a broken contract, not an import of none. Dropping it does nothing.
      expect(() => device.importLogins({ ...row(FRAME, "ana@example.com"), held: first.stage })).toThrow(SyloCryptoError);
      expect(() => device.holdLogins({ chain, held: [], into: first.stage, now: T0 })).toThrow(SyloCryptoError);
      first.stage.drop();
      // A retry holds again, from what the vault holds then.
      const again = ok(device.holdLogins({ chain, held: named(FRAME, "ana@example.com"), now: T0 }));
      expect(ok(device.importLogins({ ...row(FRAME, "ana@example.com"), held: again.stage })).counts).toEqual(restored.counts);
      // An import the core refuses consumes its stage too.
      const refused = ok(device.holdLogins({ chain, held: named(FRAME, "ana@example.com"), now: T0 }));
      expect(device.importLogins({ chain, file: { bytes: new TextEncoder().encode("site,user\n") }, held: refused.stage, neverFill: [], now: T0 })).toEqual({
        ok: false,
        code: "invalid_object",
      });
      expect(() => device.importLogins({ ...row(FRAME, "ana@example.com"), held: refused.stage })).toThrow(SyloCryptoError);
      // Entries that are no login of an origin are refused before anything is held, and the refusal ends the stage it was given.
      const given = ok(device.holdLogins({ chain, held: named(FRAME, "ana@example.com"), now: T0 }));
      expect(
        device.holdLogins({ chain, held: [{ origin: "not an origin", username: "ana", hasPassword: false, record }], into: given.stage, now: T0 }),
      ).toEqual({ ok: false, code: "invalid_object" });
      expect(() => device.holdLogins({ chain, held: [], into: given.stage, now: T0 })).toThrow(SyloCryptoError);
      // A stage is the core's to bound: it lives ten minutes of the clock it is given, and a later import is refused `expired`.
      const aged = ok(device.holdLogins({ chain, held: named(FRAME, "ana@example.com"), now: T0 }));
      expect(device.importLogins({ ...row(FRAME, "ana@example.com"), held: aged.stage, now: T0 + 10 * MINUTE + 1 })).toEqual({ ok: false, code: "expired" });
      expect(() => device.importLogins({ ...row(FRAME, "ana@example.com"), held: aged.stage })).toThrow(SyloCryptoError);
      // Another device's import, or another account's chain, is refused and ends it.
      const intruder = await phone(crypto);
      const mine = ok(device.holdLogins({ chain, held: named(FRAME, "ana@example.com"), now: T0 }));
      expect(intruder.importLogins({ ...row(FRAME, "ana@example.com"), held: mine.stage })).toEqual({ ok: false, code: "wrong_context" });
      const theirs = await account(crypto, intruder);
      const foreign = ok(device.holdLogins({ chain, held: named(FRAME, "ana@example.com"), now: T0 }));
      expect(device.importLogins({ ...row(FRAME, "ana@example.com"), chain: theirs, held: foreign.stage })).toEqual({ ok: false, code: "wrong_account" });
      expect(() => device.importLogins({ ...row(FRAME, "ana@example.com"), held: foreign.stage })).toThrow(SyloCryptoError);
      // A stage is one instance's: another instance's is refused by this one.
      const other = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const stranger = await phone(other);
      const strange = ok(stranger.holdLogins({ chain: await account(other, stranger), held: [], now: T0 }));
      expect(() => device.importLogins({ ...row(FRAME, "ana@example.com"), held: strange.stage })).toThrow(SyloCryptoError);
    });

    test("a phone imports into a vault whose logins are more than one call carries, as it imports into any other", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const device = await phone(crypto);
      const chain = await account(crypto, device);
      // Two thousand five hundred logins' records are more than the default call cap of 2 MiB: held a few at a time, they are imported all the same.
      const many = Array.from({ length: 2500 }, (_, index) => {
        const sealed = ok(
          device.sealVaultItem({
            chain,
            id: null,
            version: 1,
            contents: { kind: "login", origins: [`https://big${index}.example.com`], username: `u${index}`, password: `pw-${index}`, note: "x".repeat(800) },
            now: T0,
          }),
        );
        return {
          origin: `https://big${index}.example.com`,
          username: `u${index}`,
          hasPassword: true,
          record: { id: sealed.id, version: 1, seen: null, envelope: sealed.envelope },
        };
      });
      expect(many.reduce((total, each) => total + each.record.envelope.length, 0)).toBeGreaterThan(2_162_688);
      const big = ok(
        device.importLogins({
          chain,
          file: {
            bytes: new TextEncoder().encode(
              [
                "name,url,username,password,note",
                "Row,https://big7.example.com,u7,pw-7,x",
                "Row,https://new.example.com,u,pw,",
                // Equal by value to the held login of a late chunk: its password and its 800-character note.
                `Row,https://big2499.example.com,u2499,pw-2499,${"x".repeat(800)}`,
                "",
              ].join("\n"),
            ),
          },
          held: many,
          neverFill: [],
          now: T0 + MINUTE,
        }),
      );
      // The row is a login of its own (its note is not the held login's), the other a new one; every one of the 2,500 was opened and kept, whatever
      // chunk it came in, so a row equal by value to the last of them is its one duplicate: held logins silently dropped would make it a login.
      expect(big.counts).toMatchObject({ logins: 2, heldUnreadable: 0, rows: 3, duplicate: 1, repeated: 0, restored: 0 });
    }, 120_000);

    test("a phone allows a login on a sibling subdomain at the person's yes, and fills it there", async () => {
      const box = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const device = await phone(crypto);
      const chain = await account(crypto, device);
      const contents = { kind: "login" as const, origins: [FRAME], password: "a password of the person's", username: "ana@example.com" };
      const saved = ok(device.sealVaultItem({ chain, id: null, version: 1, contents, now: T0 }));
      const record = { chain, kind: "login" as const, id: saved.id, version: 1, seen: null, envelope: saved.envelope };
      const { fillKey } = ok(box.createFillKey({ run: "run-7", start: START }));
      const fill = globalThis.crypto.getRandomValues(new Uint8Array(16));
      const asked = { ...record, key: fillKey.key, run: "run-7", fill, field: "password" as const, origin: SIBLING, top: PAGE, exp: T0 + 5 * MINUTE, now: T0 };
      expect(device.sealLoginFill(asked)).toEqual({ ok: false, code: "wrong_origin" });
      expect(device.allowOrigin({ ...record, origin: "https://login.example.net", scope: "origin", now: T0 })).toEqual({ ok: false, code: "wrong_origin" });
      expect(device.allowOrigin({ ...record, origin: FRAME, scope: "site", now: T0 })).toEqual({ ok: false, code: "already_allowed" });

      const wider = ok(device.allowOrigin({ ...record, origin: SIBLING, scope: "origin", now: T0 + MINUTE }));
      const next = { ...record, version: wider.version, seen: 1, envelope: wider.envelope };
      expect(ok(device.openVaultLabels(next)).labels).toMatchObject({ version: 2, at: T0 + MINUTE, origins: [SIBLING, FRAME], allow: null });
      // The whole domain's scope is for no sibling, and a same-port host is already the login's (crypto objects 1.68, rule 182).
      expect(device.allowOrigin({ ...next, origin: "https://other.example.com:9443", scope: "site", now: T0 + 2 * MINUTE })).toEqual({
        ok: false,
        code: "invalid_object",
      });
      expect(device.allowOrigin({ ...next, origin: "https://id.example.com", scope: "site", now: T0 + 2 * MINUTE })).toEqual({
        ok: false,
        code: "already_allowed",
      });
      expect(crypto.loginMatch({ origins: [SIBLING, FRAME], allow: null, origin: "https://pay.example.com" })).toEqual({ ok: true, match: "site" });
      const { sealed } = ok(device.sealLoginFill({ ...asked, ...next }));
      expect(fillKey.openFill({ fill, field: "password", origin: SIBLING, top: PAGE, now: T0, sealed })).toEqual({
        ok: true,
        kind: "login",
        username: "ana@example.com",
        password: "a password of the person's",
        item: saved.id,
      });
    });
  });
}
