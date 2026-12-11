// The web key page decides what it may answer by itself with `lookAt` (`@sylo/protocol/client/vault-look`); the phone and the desktop with `VaultCore`.
// Both are held to one 30-row table here: the same rows, the same stand-in core, the same origins and pages, the same logins, seeds, never-fill sites and
// registrable domains. A change to either that the other doesn't follow turns this red.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { hostOfOrigin, type LookRow, lookAt, nearOf } from "@sylo/protocol/client/vault-look";
import { describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { vaultRecords } from "./records.ts";
import { fakeAccount, fakeMatch, fakeVaultBackend, fakeVaultKeys } from "./test-vault.ts";
import { VaultCore } from "./vault-core.ts";

const NOW = Date.UTC(2026, 9, 19, 12, 0, 0);
// biome-ignore lint/security/noSecrets: an authenticator seed made up for the test.
const SEED = "otpauth://totp/Example:ana?secret=JBSWY3DPEHPK3PXP&issuer=Example";

const ORIGINS = [
  "https://login.example.com",
  "https://www.example.com",
  "https://accounts.example.com",
  "https://login.example.com:8443",
  "https://shop.example.org",
  "https://bank.example",
  "https://login.bank.example",
  "https://paypal.com",
  "https://www.paypal.com",
  "https://notbank.example",
  "https://example.com",
  "https://acme.zendesk.com",
  "https://www.acme.zendesk.com",
  "https://other.zendesk.com",
];

async function loaded() {
  const account = fakeAccount(1);
  const backend = fakeVaultBackend(account);
  let next = 0;
  const core = new VaultCore({
    keys: async () => fakeVaultKeys(account),
    records: vaultRecords(backend.target),
    target: backend.target,
    store: memoryStore(),
    now: () => NOW,
    newId: () => {
      next += 1;
      return encodeBase64url(new Uint8Array(16).fill(next));
    },
  });
  const login = async (origin: string, fields: { username: string; password?: string; method?: "email" }) => {
    const kept = await core.addLogin({ origin }, fields);
    expect(kept.ok).toBe(true);
    return kept.ok ? kept.login.id : "";
  };
  await login("https://login.example.com", { username: "ana", password: "correct horse battery staple" });
  await login("https://login.example.com", { username: "bob", method: "email" });
  const wide = await login("https://www.example.com", { username: "cy", password: "correct horse battery staple" });
  expect((await core.allow(wide, "https://www.example.com")).ok).toBe(true);
  await login("https://shop.example.org", { username: "dee", password: "correct horse battery staple" });
  await login("https://login.example.com:8443", { username: "eve", password: "correct horse battery staple" });
  await login("https://acme.zendesk.com", { username: "fay", password: "correct horse battery staple" });
  expect((await core.addSeed({ origin: "https://login.example.com" }, SEED)).ok).toBe(true);
  expect((await core.addSeed({ origin: "https://shop.example.org" }, SEED)).ok).toBe(true);
  expect((await core.addNeverFill("bank.example")).ok).toBe(true);
  expect((await core.addNeverFill("notthere.example")).ok).toBe(true);
  expect((await core.addNeverFill("paypal.com")).ok).toBe(true);
  return core;
}

describe("the key page's look and the vault's, held to one table", () => {
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one table walked in full, each case compared two ways.
  it("agree on what is found, whether a never-fill site stands in the way and the domains, for every origin and page of the table", async () => {
    const core = await loaded();
    const snapshot = core.getSnapshot();
    const rowOf = (view: { id: string; origins: readonly string[]; allow?: "site"; hasPassword?: boolean }): LookRow => ({
      id: view.id,
      origins: view.origins,
      allow: view.allow ?? null,
      hasPassword: view.hasPassword,
    });
    const rows = {
      logins: snapshot.logins.map(rowOf),
      seeds: snapshot.seeds.map(rowOf),
      neverFill: snapshot.neverFill.map((site) => site.host),
    };
    let compared = 0;
    for (const field of ["password", "code"] as const) {
      for (const origin of ORIGINS) {
        for (const top of [origin, "https://www.example.com", "https://bank.example", "https://other.zendesk.com"]) {
          const look = lookAt({
            ...rows,
            field,
            origin,
            top,
            match: (row, at) => fakeMatch(row.origins, row.allow ?? null, at),
            domainOf: (at) => core.domainOf(at),
          });
          const expected = field === "password" ? core.loginsAt(origin, top) : core.seedsFor(origin, top);
          expect(look.found.map((each) => each.id)).toEqual(expected.map((each) => each.id));
          // how near each is, and whether the frame and the page are one login site (change signin-exact-first), as the app's holder reads them
          expect(look.found.map((each) => each.near)).toEqual(expected.map((each) => nearOf(each.origins, origin, core.matchAt(each, origin))));
          expect(look.sameSite).toBe(core.oneSite(origin, top));
          if (field === "password") {
            expect(look.found.map((each) => each.hasPassword)).toEqual(core.loginsAt(origin, top).map((login) => login.hasPassword));
          }
          expect(look.neverFilled).toBe(core.neverFilled(origin) || core.neverFilled(top));
          expect(look.domain).toBe(core.domainOf(origin));
          expect(look.topDomain).toBe(core.domainOf(top));
          expect(hostOfOrigin(origin)).toBe(new URL(origin).hostname);
          compared += 1;
        }
      }
    }
    expect(compared).toBe(112);
    // the table is not vacuous: some pairs find rows, some are blocked by the person's list
    const found = ORIGINS.filter((origin) => core.loginsAt(origin, origin).length > 0).length;
    expect(found).toBeGreaterThanOrEqual(3);
    expect(core.neverFilled("https://login.bank.example")).toBe(true);
    expect(core.neverFilled("https://www.paypal.com")).toBe(true);
    expect(core.neverFilled("https://paypal.com")).toBe(true);
    // and the shared host's rows are in it: one customer's login is found at its own host and its www. twin, never at another's
    expect(core.loginsAt("https://www.acme.zendesk.com", "https://www.acme.zendesk.com")).toHaveLength(1);
    expect(core.loginsAt("https://other.zendesk.com", "https://other.zendesk.com")).toEqual([]);
    expect(core.oneSite("https://acme.zendesk.com", "https://other.zendesk.com")).toBe(false);
  });
});
