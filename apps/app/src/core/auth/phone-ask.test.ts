import { encodeSessionClaims, joinSessionToken } from "@sylo/protocol/api/session-token";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import { SessionTokenSource } from "./session-tokens.ts";
import { type FetchFn, SignInClient } from "./sign-in-client.ts";
import { askPhone } from "./use-phone-step.ts";

// biome-ignore lint/style/useNamingConvention: React Native's own name.
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("@sentry/react-native", () => ({ init: () => undefined, captureException: () => "a".repeat(32) }));

const NOW = Date.UTC(2026, 9, 8, 12, 0, 0);
const ORIGIN = "https://api.example.com";
const SESSION = encodeBase64url(new Uint8Array(32).fill(7));
const ACCOUNT = encodeBase64url(new Uint8Array(32).fill(9));

/** A session token in the backend's format; its signature is filler, since the app never checks one. */
function token(aud: "edge" | "backend", account: boolean): string {
  const claims = {
    sid: encodeBase64url(new Uint8Array(16).fill(1)),
    sub: "user-1",
    ...(account ? { acct: ACCOUNT, slot: "main" as const } : {}),
    aud,
    env: "staging",
    iat: NOW,
    exp: NOW + 15 * 60_000,
  };
  return joinSessionToken("k1", encodeSessionClaims(claims), new Uint8Array(64).fill(3));
}

/** A backend whose user has an account or not, and no verified phone either way; it records the paths it was asked. */
function backend(account: boolean): { readonly fetch: FetchFn; readonly paths: string[] } {
  const paths: string[] = [];
  const fetchFn: FetchFn = async (url) => {
    const path = new URL(url).pathname;
    paths.push(path);
    const body =
      path === "/auth/token"
        ? { backendToken: token("backend", account), edgeToken: token("edge", account), expires: NOW + 15 * 60_000 }
        : { phoneVerified: null };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { fetch: fetchFn, paths };
}

function ask(account: boolean) {
  const server = backend(account);
  const client = new SignInClient(ORIGIN, server.fetch);
  return { server, result: askPhone(new SessionTokenSource(client, SESSION, { now: () => NOW }), client) };
}

describe("who meets the phone check", () => {
  it("is a new account being made: it has to verify a phone", async () => {
    const { result } = ask(false);
    expect(await result).toBe("needed");
  });

  it("never an account that exists already (signed in to on this device, or joined by pairing), though the backend holds no verified phone", async () => {
    const { server, result } = ask(true);
    expect(await result).toBe("checked");
    expect(server.paths).not.toContain("/auth/phone");
  });
});
