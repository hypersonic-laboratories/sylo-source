// The consent page: the URL your Sylo sends a device for a flow (connectors spec, rule 15; operation `consent_url`), and the check a device runs
// before it opens one (rule 16; operation `check_consent`), or a Composio Connect Link (rule 72; operation `check_connect_link`). PKCE is
// OAuth's (RFC 7636), not Sylo protocol crypto: the platform hashes the verifier.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { PermissionLevel, ProviderData } from "./definition.ts";
import { parseForm, serializeForm } from "./form.ts";

/** The longest consent URL a device opens (rule 16). */
export const MAX_CONSENT_URL = 4096;

export type ConsentUrl = { readonly ok: true; readonly url: string; readonly challenge?: string } | { readonly ok: false; readonly code: "level_not_offered" };

export interface ConsentInput {
  readonly definition: ProviderData;
  readonly clientId: string;
  /** The edge's callback, the client's only redirect URI (rule 17). */
  readonly callback: string;
  readonly level: PermissionLevel;
  readonly state: string;
  /** The flow's PKCE verifier; left out of the URL, which carries only its challenge, for a provider without PKCE. */
  readonly verifier: string;
}

/**
 * The provider's `authorize`, `?`, and in this order: `response_type`, `client_id`, `redirect_uri`, `scope` (the level's scopes joined by
 * the definition's separator, a space unless it says a comma), `state`, the PKCE challenge and its method when the provider takes PKCE, then the definition's own `params`.
 */
export async function consentUrl(input: ConsentInput): Promise<ConsentUrl> {
  const { definition } = input;
  const scopes = definition.scopes[input.level];
  if (scopes === undefined) {
    return { ok: false, code: "level_not_offered" };
  }
  const challenge = definition.pkce ? await pkceChallenge(input.verifier) : undefined;
  const pairs: (readonly [string, string])[] = [
    ["response_type", "code"],
    ["client_id", input.clientId],
    ["redirect_uri", input.callback],
    ["scope", scopes.join(definition.scopeSeparator ?? " ")],
    ["state", input.state],
    ...(challenge === undefined ? [] : [["code_challenge", challenge] as const, ["code_challenge_method", "S256"] as const]),
    ...(definition.params ?? []),
  ];
  const url = `${definition.authorize}?${serializeForm(pairs)}`;
  return challenge === undefined ? { ok: true, url } : { ok: true, url, challenge };
}

/** RFC 7636's S256 challenge: base64url of SHA-256 of the verifier's ASCII bytes. */
export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return encodeBase64url(new Uint8Array(digest));
}

export type ConsentCheck = { readonly ok: true } | { readonly ok: false; readonly code: "wrong_endpoint" | "wrong_redirect" };

const VISIBLE = /^[\x21-\x7e]*$/;

/**
 * Whether a device may open `url` (rule 16), in this order: it is visible text of at most 4096 characters starting with `authorize` (the
 * endpoint the device's own build lists for the provider) and `?`, with no `#`, or `wrong_endpoint`; its query holds `redirect_uri` exactly
 * once, and it is `callback`, the callback of the edge the device connects to, or `wrong_redirect`.
 */
export function checkConsent(input: { readonly authorize: string; readonly callback: string; readonly url: string }): ConsentCheck {
  const { url } = input;
  const prefix = `${input.authorize}?`;
  if (url.length > MAX_CONSENT_URL || !VISIBLE.test(url) || !url.startsWith(prefix) || url.includes("#")) {
    return { ok: false, code: "wrong_endpoint" };
  }
  const redirects = parseForm(url.slice(prefix.length)).filter(([name]) => name === "redirect_uri");
  return redirects.length === 1 && redirects[0]?.[1] === input.callback ? { ok: true } : { ok: false, code: "wrong_redirect" };
}

/** Where Composio's Connect Links are served (connectors spec, rule 72): the origin this build opens a link through Composio from. */
export const COMPOSIO_CONNECT_ORIGIN = "https://connect.composio.dev";

/**
 * Whether a device may open `url` as a Connect Link (rule 72): visible text of at most 4096 characters starting with `origin` (the Connect Link
 * origin the device's own build lists) followed by `/`, with no `#`, or `wrong_endpoint`. It can't tell which auth config, user or callback the
 * link carries: your Sylo checks the account with Composio before it seals anything (rule 74).
 */
export function checkConnectLink(input: { readonly origin: string; readonly url: string }): ConsentCheck {
  const { url } = input;
  const accepted = url.length <= MAX_CONSENT_URL && VISIBLE.test(url) && url.startsWith(`${input.origin}/`) && !url.includes("#");
  return accepted ? { ok: true } : { ok: false, code: "wrong_endpoint" };
}
