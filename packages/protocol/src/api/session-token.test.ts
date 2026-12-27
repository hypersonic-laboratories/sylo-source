import { generateKeyPairSync, sign, verify } from "node:crypto";
import { describe, expect, test } from "vitest";
import { encodeBase64url } from "../base64url.ts";
import { devSignInInput } from "./auth.ts";
import {
  checkSessionClaims,
  encodeSessionClaims,
  isAcceptableEd25519Key,
  joinSessionToken,
  parseSessionKeys,
  parseSessionToken,
  type SessionClaims,
  sessionTokenInput,
} from "./session-token.ts";

const NOW = Date.UTC(2026, 9, 8, 9, 0, 0);
const CLAIMS: SessionClaims = {
  sid: encodeBase64url(new Uint8Array(16).fill(1)),
  sub: "AAAAAAAAAAAAAAAAAAAAAA",
  acct: encodeBase64url(new Uint8Array(32).fill(2)),
  slot: "main",
  aud: "edge",
  env: "staging",
  iat: NOW,
  exp: NOW + 900_000,
};
const { privateKey, publicKey } = generateKeyPairSync("ed25519");

function token(claims: unknown = CLAIMS, kid = "session-1"): string {
  const payload = typeof claims === "string" ? claims : encodeBase64url(new TextEncoder().encode(JSON.stringify(claims)));
  return joinSessionToken(kid, payload, sign(null, sessionTokenInput(kid, payload), privateKey));
}

describe("session tokens", () => {
  test("round-trip, with a signature over the key's name and the claims as sent", () => {
    const text = joinSessionToken("session-1", encodeSessionClaims(CLAIMS), new Uint8Array(64));
    const parsed = parseSessionToken(token());
    expect(text.split(".")[1]).toBe(token().split(".")[1]);
    expect(parsed).toMatchObject({ ok: true, kid: "session-1", claims: CLAIMS });
    if (parsed.ok) {
      expect(verify(null, parsed.input, publicKey, parsed.signature)).toBe(true);
      expect(new TextDecoder().decode(parsed.input)).toBe(`sylo-session-token/1.session-1.${token().split(".")[1]}`);
    }
  });

  test("name a companion session's grant, which only a verifier that takes companions takes", () => {
    const { aud, env, iat, exp, ...first } = CLAIMS;
    const companion = { ...first, grant: encodeBase64url(new Uint8Array(32).fill(3)), aud, env, iat, exp };
    const parsed = parseSessionToken(token(companion));
    expect(parsed).toMatchObject({ ok: true, claims: companion });
    expect(encodeSessionClaims(companion)).toBe(token(companion).split(".")[1]);
    const expected = { env: "staging", aud: "edge" } as const;
    expect(checkSessionClaims(companion, expected, NOW)).toEqual({ ok: false, code: "companion" });
    expect(checkSessionClaims(companion, { ...expected, companions: true }, NOW)).toEqual({ ok: true });
    expect(checkSessionClaims(CLAIMS, { ...expected, companions: true }, NOW)).toEqual({ ok: true });
    expect(parseSessionToken(token({ ...CLAIMS, grant: encodeBase64url(new Uint8Array(31)) }))).toEqual({ ok: false, code: "malformed" });
  });

  test("vault_claim_refused_unless_taken: a web device's token says `vault`, which only a verifier that takes one takes, after companions", () => {
    const web = { ...CLAIMS, vault: true as const };
    const expected = { env: "staging", aud: "edge" } as const;
    expect(parseSessionToken(token(web))).toMatchObject({ ok: true, claims: web });
    // Encoded right after `dev` and before `env`, so the claims' text is fixed.
    expect(Buffer.from(encodeSessionClaims({ ...web, dev: true }), "base64url").toString()).toMatch(/"aud":"edge","dev":true,"vault":true,"env":"staging"/);
    expect(checkSessionClaims(web, expected, NOW)).toEqual({ ok: false, code: "vault" });
    expect(checkSessionClaims(web, { ...expected, companions: true }, NOW)).toEqual({ ok: false, code: "vault" });
    expect(checkSessionClaims(web, { ...expected, vault: true }, NOW)).toEqual({ ok: true });
    expect(checkSessionClaims(CLAIMS, { ...expected, vault: true }, NOW)).toEqual({ ok: true });
    // A companion's grant is refused first, and an expired or foreign token is told by its own code before `vault`.
    const both = { ...web, grant: encodeBase64url(new Uint8Array(32).fill(3)) };
    expect(checkSessionClaims(both, { ...expected, vault: true }, NOW)).toEqual({ ok: false, code: "companion" });
    expect(checkSessionClaims(web, { ...expected, env: "production" }, NOW)).toEqual({ ok: false, code: "wrong_env" });
    expect(parseSessionToken(token({ ...CLAIMS, vault: false }))).toEqual({ ok: false, code: "malformed" });
  });

  test("leave out acct and slot together, for a user with no account yet", () => {
    const { acct: _acct, slot: _slot, ...none } = CLAIMS;
    expect(parseSessionToken(token(none))).toMatchObject({ ok: true, claims: none });
    const { slot: _alone, ...acctOnly } = CLAIMS;
    expect(parseSessionToken(token(acctOnly))).toEqual({ ok: false, code: "malformed" });
  });

  test.for([
    ["an extra member", { ...CLAIMS, admin: true }],
    ["a slot other than main", { ...CLAIMS, slot: "work" }],
    ["a lifetime over an hour", { ...CLAIMS, exp: NOW + 3_600_001 }],
    ["an end before its start", { ...CLAIMS, exp: NOW }],
    ["a fractional time", { ...CLAIMS, iat: NOW + 0.5 }],
    ["an account id a byte short", { ...CLAIMS, acct: encodeBase64url(new Uint8Array(31)) }],
    ["a user id that isn't id text", { ...CLAIMS, sub: "a b" }],
    ["no audience", (({ aud: _aud, ...rest }) => rest)(CLAIMS)],
    ["an audience no verifier is", { ...CLAIMS, aud: "keyrelease" }],
    ["a dev mark that isn't true", { ...CLAIMS, dev: false }],
  ] as const)("refuse %s", ([, claims]) => {
    expect(parseSessionToken(token(claims))).toEqual({ ok: false, code: "malformed" });
  });

  test("refuse what two readers could read differently: repeated members, base64url with fill bits, text outside ASCII", () => {
    const repeated = `{"sid":"${CLAIMS.sid}","sub":"${CLAIMS.sub}","sub":"BBBBBBBBBBBBBBBBBBBBBB","aud":"edge","env":"staging","iat":${NOW},"exp":${NOW + 1}}`;
    expect(parseSessionToken(token(encodeBase64url(new TextEncoder().encode(repeated))))).toEqual({ ok: false, code: "malformed" });
    const good = token().split(".");
    const payload = good[1] ?? "";
    // The last character of a payload whose length leaves fill bits, with a fill bit set: the same bytes to a lenient decoder.
    const filled = payload.length % 4 === 0 ? undefined : `${payload.slice(0, -1)}${String.fromCharCode(payload.charCodeAt(payload.length - 1) + 1)}`;
    if (filled !== undefined) {
      expect(parseSessionToken(`${good[0]}.${filled}.${good[2]}`)).toEqual({ ok: false, code: "malformed" });
    }
    const accented = encodeBase64url(new TextEncoder().encode(JSON.stringify({ ...CLAIMS, sub: "é" })));
    expect(parseSessionToken(token(accented))).toEqual({ ok: false, code: "malformed" });
  });

  test("refuse a payload byte outside printable ASCII, JSON's own tab and newline included", () => {
    for (const space of ["\t", "\n", "\r"]) {
      const spaced = JSON.stringify(CLAIMS).replace(",", `,${space}`);
      expect(parseSessionToken(token(encodeBase64url(new TextEncoder().encode(spaced))))).toEqual({ ok: false, code: "malformed" });
    }
    expect(parseSessionToken(token(encodeBase64url(new TextEncoder().encode(JSON.stringify(CLAIMS).replace(",", ", ")))))).toMatchObject({ ok: true });
  });

  test("refuse a token with more parts, a short signature, a key name that isn't id text, or past the length limit", () => {
    const [kid, payload, signature] = token().split(".");
    for (const bad of [`${kid}.${payload}.${signature}.x`, `${kid}.${payload}.${signature?.slice(1)}`, `a b.${payload}.${signature}`, "x".repeat(1025)]) {
      expect(parseSessionToken(bad)).toEqual({ ok: false, code: "malformed" });
    }
  });

  test("check the environment, then the audience, then the end, then a start too far ahead", () => {
    const edge = { env: "staging", aud: "edge" } as const;
    expect(checkSessionClaims(CLAIMS, edge, NOW)).toEqual({ ok: true });
    expect(checkSessionClaims(CLAIMS, { env: "production", aud: "backend" }, NOW + 900_000)).toEqual({ ok: false, code: "wrong_env" });
    expect(checkSessionClaims(CLAIMS, { env: "staging", aud: "backend" }, NOW + 900_000)).toEqual({ ok: false, code: "wrong_audience" });
    expect(checkSessionClaims({ ...CLAIMS, aud: "backend" }, { env: "staging", aud: "backend" }, NOW)).toEqual({ ok: true });
    expect(checkSessionClaims(CLAIMS, edge, NOW + 900_000)).toEqual({ ok: false, code: "expired" });
    expect(checkSessionClaims(CLAIMS, edge, NOW + 899_999)).toEqual({ ok: true });
    expect(checkSessionClaims(CLAIMS, edge, NOW - 60_000)).toEqual({ ok: true });
    expect(checkSessionClaims(CLAIMS, edge, NOW - 60_001)).toEqual({ ok: false, code: "not_yet_valid" });
  });

  test("keep a purge token apart from the edge's and the backend's, each taking only its own", () => {
    const purge: SessionClaims = { ...CLAIMS, aud: "purge", exp: NOW + 60_000 };
    expect(parseSessionToken(token(purge))).toMatchObject({ ok: true, claims: purge });
    expect(checkSessionClaims(purge, { env: "staging", aud: "purge" }, NOW)).toEqual({ ok: true });
    expect(checkSessionClaims(purge, { env: "staging", aud: "edge" }, NOW)).toEqual({ ok: false, code: "wrong_audience" });
    expect(checkSessionClaims(purge, { env: "staging", aud: "backend" }, NOW)).toEqual({ ok: false, code: "wrong_audience" });
    expect(checkSessionClaims(CLAIMS, { env: "staging", aud: "purge" }, NOW)).toEqual({ ok: false, code: "wrong_audience" });
  });

  test("keep a close token apart from the others: it names a group and nobody, and only a close token names a group (rule 242)", () => {
    const { sub, acct, slot, ...nobody } = CLAIMS;
    const close: SessionClaims = { ...nobody, chat: "g.AAAAAAAAAAAAAAAAAAAAAA", aud: "close", exp: NOW + 60_000 };
    expect(parseSessionToken(token(close))).toMatchObject({ ok: true, claims: close });
    expect(encodeSessionClaims(close)).toBe(
      token({ sid: close.sid, chat: close.chat, aud: "close", env: "staging", iat: NOW, exp: NOW + 60_000 }).split(".")[1],
    );
    expect(checkSessionClaims(close, { env: "staging", aud: "close" }, NOW)).toEqual({ ok: true });
    for (const aud of ["edge", "backend", "purge"] as const) {
      expect(checkSessionClaims(close, { env: "staging", aud }, NOW)).toEqual({ ok: false, code: "wrong_audience" });
    }
    expect(checkSessionClaims(CLAIMS, { env: "staging", aud: "close" }, NOW)).toEqual({ ok: false, code: "wrong_audience" });
    for (const wrong of [
      { ...close, sub },
      { ...close, acct, slot },
      { ...close, grant: encodeBase64url(new Uint8Array(32).fill(3)) },
      { ...close, dev: true },
      { ...close, vault: true },
      { ...nobody, aud: "close" },
      { ...close, chat: "d.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" },
      { ...close, chat: "g.AAAAAAAAAAAAAAAAAAAAAB" },
      { ...close, chat: "g.AAAAAAAAAAAAAAAAAAAAA" },
      { ...CLAIMS, chat: close.chat },
      { ...nobody, aud: "edge" },
    ]) {
      expect(parseSessionToken(token(wrong)), JSON.stringify(wrong)).toEqual({ ok: false, code: "malformed" });
    }
  });

  test("encode the members in one order, the dev mark only when there is one", () => {
    const decoded = (claims: SessionClaims) => new TextDecoder().decode(Buffer.from(encodeSessionClaims(claims), "base64url"));
    expect(decoded(CLAIMS)).toBe(
      `{"sid":"${CLAIMS.sid}","sub":"${CLAIMS.sub}","acct":"${CLAIMS.acct}","slot":"main","aud":"edge","env":"staging","iat":${NOW},"exp":${NOW + 900_000}}`,
    );
    expect(decoded({ ...CLAIMS, dev: true })).toContain('"aud":"edge","dev":true,"env"');
  });
});

describe("parseSessionKeys", () => {
  const key = encodeBase64url(new Uint8Array(32).fill(3));

  test("take one or two named 32-byte keys", () => {
    expect([...(parseSessionKeys(JSON.stringify({ a: key })) ?? [])]).toEqual([["a", new Uint8Array(32).fill(3)]]);
    expect(parseSessionKeys(JSON.stringify({ a: key, b: key }))?.size).toBe(2);
  });

  test.for([
    undefined,
    "",
    "{}",
    "[]",
    "not json",
    JSON.stringify({ a: key, b: key, c: key }),
    JSON.stringify({ "a b": key }),
    JSON.stringify({ a: `${key}A` }),
    `{"a":"${key}","a":"${key}"}`,
  ])("refuse %j", (text) => {
    expect(parseSessionKeys(text)).toBeUndefined();
  });
});

describe("the Ed25519 key check", () => {
  const withSign = (bytes: Uint8Array): Uint8Array => Uint8Array.from(bytes, (byte, index) => (index === 31 ? byte | 0x80 : byte));
  const point = (hex: string): Uint8Array => Uint8Array.from(Buffer.from(hex, "hex"));

  test("take a real public key, whichever its sign bit", () => {
    const { publicKey: real } = generateKeyPairSync("ed25519");
    const bytes = Buffer.from(String(real.export({ format: "jwk" }).x), "base64url");
    expect(isAcceptableEd25519Key(bytes)).toBe(true);
    expect(isAcceptableEd25519Key(new Uint8Array(32).fill(3))).toBe(true);
  });

  test("refuse each point of small order, with either sign bit, and every y at or past p", () => {
    const smallOrder = [
      new Uint8Array(32),
      Uint8Array.from({ length: 32 }, (_, index) => (index === 0 ? 1 : 0)),
      point("ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"),
      // biome-ignore lint/security/noSecrets: a public point of order 8 on the curve, not a secret.
      point("26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05"),
      // biome-ignore lint/security/noSecrets: a public point of order 8 on the curve, not a secret.
      point("c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a"),
    ];
    for (const key of [...smallOrder, ...smallOrder.map(withSign)]) {
      expect(isAcceptableEd25519Key(key)).toBe(false);
    }
    for (const low of [0xed, 0xee, 0xff]) {
      const atLeastP = new Uint8Array(32).fill(0xff);
      atLeastP[0] = low;
      atLeastP[31] = 0x7f;
      expect(isAcceptableEd25519Key(atLeastP)).toBe(false);
    }
    expect(isAcceptableEd25519Key(point("ebffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f"))).toBe(true);
    expect(isAcceptableEd25519Key(new Uint8Array(31).fill(3))).toBe(false);
  });

  test("decide what parseSessionKeys takes", () => {
    const identity = encodeBase64url(Uint8Array.from({ length: 32 }, (_, index) => (index === 0 ? 1 : 0)));
    expect(parseSessionKeys(JSON.stringify({ a: encodeBase64url(new Uint8Array(32).fill(3)), b: identity }))).toBeUndefined();
  });
});

describe("what a dev sign-in signs", () => {
  test("sign the origin, the environment, the name, the time, the nonce and the identity, one per line", () => {
    const fields = { origin: "https://api.example.com", env: "staging", name: "dev-a", at: 5, nonce: "AAAA", identity: undefined };
    expect(new TextDecoder().decode(devSignInInput(fields))).toBe("sylo-dev-sign-in/1\nhttps://api.example.com\nstaging\ndev-a\n5\nAAAA\n");
    expect(new TextDecoder().decode(devSignInInput({ ...fields, identity: "BBBB" }))).toMatch(/\nAAAA\nBBBB$/);
    expect(() => devSignInInput({ ...fields, origin: "https://api.example.com\nstaging" })).toThrow(RangeError);
    expect(() => devSignInInput({ ...fields, name: "dév" })).toThrow(RangeError);
  });
});
