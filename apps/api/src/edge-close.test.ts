// The backend's call to the edge's `edge_close` (backend API spec, rule 242): a close token the edge can check with the backend's public keys, for the
// group alone and a minute, naming nobody; and what the answer means to the asking: `{}` and `not_available` end it, anything else asks again.
import { verify } from "node:crypto";
import { CLOSE_TOKEN_LIFETIME_MS, checkSessionClaims, parseSessionToken } from "@sylo/protocol/api/session-token";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { SessionTokens } from "./auth/tokens.ts";
import { edgeClose } from "./edge-close.ts";
import { newKeyPair } from "./test/backend.ts";

const NOW = Date.UTC(2026, 11, 26, 9, 0, 0);
const GROUP = `g.${encodeBase64url(new Uint8Array(16).fill(4))}`;

function tokens() {
  const pair = newKeyPair();
  return { pair, tokens: new SessionTokens({ kid: "session-1", signingKey: pair.privateKey, keys: new Map([["session-1", pair.publicKey]]) }, "staging") };
}

const answering = (status: number, body: string) => () => Promise.resolve(new Response(body, { status }));

describe("edgeClose", () => {
  it("posts to the group's edge_close with a close token, for that group alone and a minute, naming nobody, which the backend's key signs", async () => {
    const { pair, tokens: issuer } = tokens();
    const sent: { url: string; init: RequestInit }[] = [];
    const close = edgeClose(
      "https://edge.example.com",
      issuer,
      () => NOW,
      async (url, init) => {
        sent.push({ url, init });
        return new Response("{}", { status: 200 });
      },
    );
    expect(await close(GROUP)).toEqual({ ok: true, answer: "closed" });
    expect(sent.map(({ url, init }) => [url, init.method, init.body, init.redirect])).toEqual([
      [`https://edge.example.com/v1/close/${GROUP}`, "POST", undefined, "manual"],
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
    expect(parsed.claims).toEqual({ sid: expect.any(String), chat: GROUP, aud: "close", env: "staging", iat: NOW, exp: NOW + CLOSE_TOKEN_LIFETIME_MS });
    expect(checkSessionClaims(parsed.claims, { env: "staging", aud: "close" }, NOW).ok).toBe(true);
    for (const aud of ["edge", "purge", "backend"] as const) {
      expect(checkSessionClaims(parsed.claims, { env: "staging", aud }, NOW).ok).toBe(false);
    }
    expect(issuer.check(token, NOW)).toBeUndefined();
    // Each call has a token of its own.
    await close(GROUP);
    const headers = sent[1]?.init.headers as Record<string, string> | undefined;
    expect(headers?.authorization).toMatch(/^Bearer /);
    expect(headers?.authorization).not.toBe(`Bearer ${token}`);
  });

  it("ends the asking for `{}` and for not_available alone: any other refusal's status, or none for no answer, and the next try asks again", async () => {
    const { tokens: issuer } = tokens();
    const closeWith = (fetchFn: Parameters<typeof edgeClose>[3]) => edgeClose("https://edge.example.com", issuer, () => NOW, fetchFn);
    expect(await closeWith(answering(403, '{"error":"not_available"}'))(GROUP)).toEqual({ ok: true, answer: "not_available" });
    expect(await closeWith(answering(503, '{"error":"unavailable"}'))(GROUP)).toEqual({ ok: false, status: 503 });
    expect(await closeWith(answering(401, '{"error":"unauthenticated"}'))(GROUP)).toEqual({ ok: false, status: 401 });
    expect(await closeWith(answering(403, '{"error":"caller_not_allowed"}'))(GROUP)).toEqual({ ok: false, status: 403 });
    expect(await closeWith(answering(503, '{"error":"not_available"}'))(GROUP)).toEqual({ ok: false, status: 503 });
    expect(await closeWith(answering(403, "not json"))(GROUP)).toEqual({ ok: false, status: 403 });
    expect(await closeWith(answering(403, `{"error":"not_available","pad":"${"x".repeat(600)}"}`))(GROUP)).toEqual({ ok: false, status: 403 });
    expect(await closeWith(() => Promise.reject(new TypeError("fetch failed")))(GROUP)).toEqual({ ok: false, status: 0 });
  });

  it("takes a redirect as no answer, and reads no more of a long refusal than it needs", async () => {
    const { tokens: issuer } = tokens();
    const closeWith = (fetchFn: Parameters<typeof edgeClose>[3]) => edgeClose("https://edge.example.com", issuer, () => NOW, fetchFn);
    const moved = () => Promise.resolve(new Response(null, { status: 302, headers: { location: "https://elsewhere.example.com/" } }));
    expect(await closeWith(moved)(GROUP)).toEqual({ ok: false, status: 302 });
    // A body that never ends: the read stops just past the limit.
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new TextEncoder().encode('{"error":"not_available"}'));
      },
    });
    expect(await closeWith(() => Promise.resolve(new Response(endless, { status: 403 })))(GROUP)).toEqual({ ok: false, status: 403 });
    expect(pulled).toBeLessThan(40);
  });

  it("closes a group alone: a direct chat's name is no target", async () => {
    const { tokens: issuer } = tokens();
    const close = edgeClose("https://edge.example.com", issuer, () => NOW, answering(200, "{}"));
    await expect(close(`d.${encodeBase64url(new Uint8Array(32))}`)).rejects.toThrow(RangeError);
  });
});
