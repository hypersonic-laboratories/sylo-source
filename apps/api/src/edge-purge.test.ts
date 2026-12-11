// The backend's call to the edge's `edge_purge` (backend API spec, rule 122): a purge token the edge can check with the backend's public
// keys, for the purged account alone, for a minute; and what the answer's status means to the purge.
import { verify } from "node:crypto";
import { checkSessionClaims, PURGE_TOKEN_LIFETIME_MS, parseSessionToken } from "@sylo/protocol/api/session-token";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { SessionTokens } from "./auth/tokens.ts";
import { edgeWipe } from "./edge-purge.ts";
import { newKeyPair } from "./test/backend.ts";

const NOW = Date.UTC(2026, 9, 13, 9, 0, 0);
const ACCOUNT = new Uint8Array(32).fill(9);
const USER = "AAAAAAAAAAAAAAAAAAAAAA";

function tokens() {
  const pair = newKeyPair();
  return { pair, tokens: new SessionTokens({ kid: "session-1", signingKey: pair.privateKey, keys: new Map([["session-1", pair.publicKey]]) }, "staging") };
}

describe("edgeWipe", () => {
  it("posts to the account's edge_purge with a purge token, for that account alone and a minute, which the backend's key signs", async () => {
    const { pair, tokens: issuer } = tokens();
    const sent: { url: string; init: RequestInit }[] = [];
    const wipe = edgeWipe(
      "https://edge.example.com",
      issuer,
      () => NOW,
      async (url, init) => {
        sent.push({ url, init });
        return new Response("{}", { status: 200 });
      },
    );
    expect(await wipe({ user: USER, account: ACCOUNT })).toEqual({ ok: true });
    expect(sent.map(({ url, init }) => [url, init.method, init.body])).toEqual([
      [`https://edge.example.com/v1/purge/${encodeBase64url(ACCOUNT)}`, "POST", undefined],
    ]);
    const [first] = sent;
    if (first === undefined) {
      throw new Error("nothing was sent");
    }
    const [, token = ""] = String((first.init.headers as Record<string, string>).authorization).split(" ");
    const parsed = parseSessionToken(token);
    if (!parsed.ok) {
      throw new Error("not a session token");
    }
    const publicKey = { key: { kty: "OKP", crv: "Ed25519", x: encodeBase64url(pair.publicKey) }, format: "jwk" } as const;
    expect(verify(null, parsed.input, publicKey, parsed.signature)).toBe(true);
    expect(parsed.claims).toMatchObject({ sub: USER, acct: encodeBase64url(ACCOUNT), slot: "main", aud: "purge", env: "staging", iat: NOW });
    expect(parsed.claims.exp - parsed.claims.iat).toBe(PURGE_TOKEN_LIFETIME_MS);
    expect(checkSessionClaims(parsed.claims, { env: "staging", aud: "edge" }, NOW).ok).toBe(false);
    expect(issuer.check(token, NOW)).toBeUndefined();
  });

  it("takes only a 200 as a wipe: a refusal's status, or none for no answer, and the next pass asks again", async () => {
    const { tokens: issuer } = tokens();
    const refused = edgeWipe(
      "https://edge.example.com",
      issuer,
      () => NOW,
      async () => new Response('{"error":"unavailable"}', { status: 503 }),
    );
    expect(await refused({ user: USER, account: ACCOUNT })).toEqual({ ok: false, status: 503 });
    const unreachable = edgeWipe(
      "https://edge.example.com",
      issuer,
      () => NOW,
      () => Promise.reject(new TypeError("fetch failed")),
    );
    expect(await unreachable({ user: USER, account: ACCOUNT })).toEqual({ ok: false, status: 0 });
  });
});
