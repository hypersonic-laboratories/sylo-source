import { describe, expect, it } from "vitest";
import type { LogEvent, LogFields } from "../log.ts";
import { FIREBASE_PROJECT, firebaseToken, googleKeys, PHONE_NUMBER, signingKey } from "../test/firebase.ts";
import { firebaseVerifier, keepFor, MAX_AUTH_AGE_S } from "./firebase.ts";

const NOW = Date.UTC(2026, 9, 8, 9, 0, 0);
const AT = NOW / 1000;
const KEY = signingKey("key-1");
const OTHER = signingKey("key-2");

function verifier(google = googleKeys([KEY, OTHER])) {
  const logged: { event: LogEvent; fields: LogFields }[] = [];
  const log = { event: (event: LogEvent, fields: LogFields = {}) => logged.push({ event, fields }) };
  return { phone: firebaseVerifier(FIREBASE_PROJECT, log, google.send), google, logged };
}

describe("firebaseVerifier", () => {
  it("takes a token Google's key signed for this project, from a phone sign-in just made", async () => {
    const { phone } = verifier();
    expect(await phone.check(firebaseToken({ at: AT, key: KEY }), NOW)).toEqual({ ok: true });
    expect(await phone.check(firebaseToken({ at: AT - 120, key: OTHER }), NOW)).toEqual({ ok: true });
  });

  it("refuses a forged token: another key under Google's key id, changed claims, an unknown key id, or no RS256", async () => {
    const { phone, google } = verifier();
    const forger = signingKey("key-1");
    expect(await phone.check(firebaseToken({ at: AT, key: forger }), NOW)).toEqual({ ok: false, reason: "signature" });
    const [header, , signature] = firebaseToken({ at: AT, key: KEY }).split(".");
    const [, otherClaims] = firebaseToken({ at: AT, key: KEY, claims: { phone_number: "+15555550199" } }).split(".");
    expect(await phone.check(`${header}.${otherClaims}.${signature}`, NOW)).toEqual({ ok: false, reason: "signature" });
    expect(await phone.check(firebaseToken({ at: AT, key: forger, kid: "key-9" }), NOW)).toEqual({ ok: false, reason: "key" });
    for (const alg of ["none", "HS256", "RS512", "ES256"]) {
      expect(await phone.check(firebaseToken({ at: AT, key: KEY, alg }), NOW)).toEqual({ ok: false, reason: "form" });
    }
    for (const malformed of ["", "a.b", "a.b.c", `${header}.${otherClaims}`, `${header}.${otherClaims}.${signature}.x`, `${header}.e30.${signature}`]) {
      expect(await phone.check(malformed, NOW)).toEqual({ ok: false, reason: "form" });
    }
    // A key id the kept set lacks is refused without fetching again.
    expect(google.state.fetches).toBe(1);
  });

  it("refuses a token for another project, or from another issuer", async () => {
    const { phone } = verifier();
    expect(await phone.check(firebaseToken({ at: AT, key: KEY, claims: { aud: "another-project" } }), NOW)).toEqual({ ok: false, reason: "audience" });
    const issuers = ["https://securetoken.google.com/another-project", `https://accounts.google.com/${FIREBASE_PROJECT}`, FIREBASE_PROJECT];
    for (const iss of issuers) {
      expect(await phone.check(firebaseToken({ at: AT, key: KEY, claims: { iss } }), NOW)).toEqual({ ok: false, reason: "issuer" });
    }
  });

  it("refuses an expired token, one from the future, one claiming more than an hour, and a phone step too long ago", async () => {
    const { phone } = verifier();
    const refused = { ok: false, reason: "time" };
    expect(await phone.check(firebaseToken({ at: AT - 3600, key: KEY, claims: { auth_time: AT - 3600 } }), NOW)).toEqual(refused);
    expect(await phone.check(firebaseToken({ at: AT - 3601, key: KEY }), NOW)).toEqual(refused);
    expect(await phone.check(firebaseToken({ at: AT - 300, key: KEY, claims: { exp: AT } }), NOW)).toEqual(refused);
    expect(await phone.check(firebaseToken({ at: AT - 300, key: KEY, claims: { exp: AT + 1 } }), NOW)).toEqual({ ok: true });
    expect(await phone.check(firebaseToken({ at: AT + 61, key: KEY }), NOW)).toEqual(refused);
    expect(await phone.check(firebaseToken({ at: AT + 60, key: KEY }), NOW)).toEqual({ ok: true });
    expect(await phone.check(firebaseToken({ at: AT, key: KEY, claims: { exp: AT + 3601 } }), NOW)).toEqual(refused);
    expect(await phone.check(firebaseToken({ at: AT, key: KEY, claims: { auth_time: AT - MAX_AUTH_AGE_S - 1 } }), NOW)).toEqual(refused);
    expect(await phone.check(firebaseToken({ at: AT, key: KEY, claims: { auth_time: AT - MAX_AUTH_AGE_S } }), NOW)).toEqual({ ok: true });
    expect(await phone.check(firebaseToken({ at: AT, key: KEY, claims: { auth_time: AT + 1 } }), NOW)).toEqual(refused);
    expect(await phone.check(firebaseToken({ at: AT, key: KEY, claims: { iat: "now" } }), NOW)).toEqual({ ok: false, reason: "form" });
  });

  it("refuses a token with no phone number, or not from a phone sign-in", async () => {
    const { phone } = verifier();
    for (const phoneNumber of [undefined, "", "5555550123", "+0555550123", `${PHONE_NUMBER} `]) {
      expect(await phone.check(firebaseToken({ at: AT, key: KEY, claims: { phone_number: phoneNumber } }), NOW)).toEqual({ ok: false, reason: "phone" });
    }
    for (const firebase of [undefined, { sign_in_provider: "password" }, { sign_in_provider: "anonymous" }]) {
      expect(await phone.check(firebaseToken({ at: AT, key: KEY, claims: { firebase } }), NOW)).toEqual({ ok: false, reason: "provider" });
    }
  });

  it("keeps Google's keys for their max-age, then fetches them again, and takes a key that came with the new set", async () => {
    const { phone, google } = verifier(googleKeys([KEY], "public, max-age=600"));
    expect(await phone.check(firebaseToken({ at: AT, key: KEY }), NOW)).toEqual({ ok: true });
    expect(await phone.check(firebaseToken({ at: AT, key: KEY }), NOW + 599_000)).toEqual({ ok: true });
    expect(google.state.fetches).toBe(1);
    google.state.keys = [KEY, OTHER];
    expect(await phone.check(firebaseToken({ at: AT, key: OTHER }), NOW + 599_000)).toEqual({ ok: false, reason: "key" });
    expect(await phone.check(firebaseToken({ at: AT + 600, key: OTHER }), NOW + 600_000)).toEqual({ ok: true });
    expect(google.state.fetches).toBe(2);
  });

  it("answers unavailable while Google's keys can't be had, trying again only after a pause, and fetches once for checks at once", async () => {
    const { phone, google, logged } = verifier();
    google.state.down = true;
    expect(await phone.check(firebaseToken({ at: AT, key: KEY }), NOW)).toBe("unavailable");
    expect(await phone.check(firebaseToken({ at: AT, key: KEY }), NOW + 9_999)).toBe("unavailable");
    expect(google.state.fetches).toBe(1);
    google.state.down = false;
    const checks = await Promise.all([1, 2, 3].map(() => phone.check(firebaseToken({ at: AT, key: KEY }), NOW + 10_000)));
    expect(checks).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    expect(google.state.fetches).toBe(2);
    expect(logged.map((line) => line.event)).toEqual(["phone.keys", "phone.keys"]);
    expect(logged[0]?.fields).toMatchObject({ status: 0, err_name: "TypeError" });
    expect(JSON.stringify(logged)).not.toContain(PHONE_NUMBER);
  });

  it("refuses a key set with no key it can use, and skips RSA keys under 2048 bits", async () => {
    const weak = signingKey("key-weak", 1024);
    const { phone, google } = verifier(googleKeys([weak]));
    expect(await phone.check(firebaseToken({ at: AT, key: weak }), NOW)).toBe("unavailable");
    google.state.keys = [weak, KEY];
    expect(await phone.check(firebaseToken({ at: AT, key: weak }), NOW + 10_000)).toEqual({ ok: false, reason: "key" });
    expect(await phone.check(firebaseToken({ at: AT, key: KEY }), NOW + 10_000)).toEqual({ ok: true });
  });

  it("keeps a key set for its Cache-Control max-age, between a minute and a day", () => {
    expect(keepFor("public, max-age=21600, must-revalidate, no-transform")).toBe(21_600_000);
    expect(keepFor("max-age=5")).toBe(60_000);
    expect(keepFor("max-age=999999999")).toBe(86_400_000);
    expect(keepFor("no-cache")).toBe(60_000);
    expect(keepFor("s-max-age=21600")).toBe(60_000);
    expect(keepFor(null)).toBe(60_000);
  });
});
