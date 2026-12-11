// Sign in with Slack's ID token, verified: the one place the link flow takes a person's Slack identity from. The token comes from Slack's own token
// endpoint in answer to the code (installs.ts `exchangeIdentity`), and is still checked as an OpenID Connect ID token: an RS256 signature under one of
// Slack's published keys, the issuer, the audience (this app's client id), the expiry and the nonce this browser's start made. The workspace and the
// person are the token's own claims, never a query parameter, and never an email or a name that was typed anywhere.

import { decodeBase64url } from "@sylo/protocol/base64url";
import type { SlackFetch } from "./installs.ts";

/** Slack's published signing keys for ID tokens. */
const KEYS_URL = "https://slack.com/openid/connect/keys";
const ISSUER = "https://slack.com";
const SKEW_SECONDS = 120;
const TEAM = /^T[A-Z0-9]{2,20}$/u;
const USER = /^[UW][A-Z0-9]{2,20}$/u;

/** What a verified ID token names. */
export interface SlackIdentity {
  readonly teamId: string;
  readonly slackUser: string;
  readonly name: string;
  readonly teamName: string;
}

interface Jwk {
  readonly kid?: unknown;
  readonly kty?: unknown;
  readonly n?: unknown;
  readonly e?: unknown;
}

async function slackKeys(send: SlackFetch): Promise<readonly Jwk[]> {
  const response = await send(KEYS_URL, { method: "GET", redirect: "error" });
  const parsed: unknown = response.ok ? await response.json().catch(() => undefined) : undefined;
  return typeof parsed === "object" && parsed !== null && Array.isArray(Reflect.get(parsed, "keys")) ? (Reflect.get(parsed, "keys") as Jwk[]) : [];
}

function json(part: string | undefined): Record<string, unknown> | undefined {
  const bytes = part === undefined ? undefined : decodeBase64url(part);
  if (bytes === undefined) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

async function signatureHolds(parts: readonly string[], header: Record<string, unknown>, send: SlackFetch): Promise<boolean> {
  const jwk = (await slackKeys(send)).find((one) => one.kid === header.kid && one.kty === "RSA" && typeof one.n === "string" && typeof one.e === "string");
  const signature = decodeBase64url(parts[2] ?? "");
  if (jwk === undefined || signature === undefined) {
    return false;
  }
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: "RSA", n: jwk.n as string, e: jwk.e as string, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  return crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
}

function claimsHold(claims: Record<string, unknown>, expect: { readonly clientId: string; readonly nonce: string; readonly now: number }): boolean {
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  return (
    claims.iss === ISSUER &&
    aud.includes(expect.clientId) &&
    claims.nonce === expect.nonce &&
    typeof claims.exp === "number" &&
    claims.exp + SKEW_SECONDS > expect.now / 1000
  );
}

/** The identity an ID token names, or the reason it is refused. */
export async function verifyIdToken(
  token: unknown,
  expect: { readonly clientId: string; readonly nonce: string; readonly now: number; readonly send?: SlackFetch },
): Promise<SlackIdentity | "malformed" | "signature" | "claims" | "identity"> {
  const parts = typeof token === "string" && token.length <= 8192 ? token.split(".") : [];
  const header = parts.length === 3 ? json(parts[0]) : undefined;
  const claims = parts.length === 3 ? json(parts[1]) : undefined;
  if (header === undefined || claims === undefined || header.alg !== "RS256") {
    return "malformed";
  }
  if (!(await signatureHolds(parts, header, expect.send ?? fetch).catch(() => false))) {
    return "signature";
  }
  if (!claimsHold(claims, expect)) {
    return "claims";
  }
  const teamId = claims["https://slack.com/team_id"];
  const slackUser = claims["https://slack.com/user_id"];
  if (typeof teamId !== "string" || !TEAM.test(teamId) || typeof slackUser !== "string" || !USER.test(slackUser) || claims.sub !== slackUser) {
    return "identity";
  }
  const name = typeof claims.name === "string" && claims.name.trim() !== "" ? claims.name.trim().slice(0, 80) : slackUser;
  const teamName = claims["https://slack.com/team_name"];
  return { teamId, slackUser, name, teamName: typeof teamName === "string" ? teamName.slice(0, 200) : "" };
}
