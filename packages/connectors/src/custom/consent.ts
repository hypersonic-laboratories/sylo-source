// The consent page of a custom connector (connectors spec, rules 122 and 123; operations `consent_url`'s custom form and `check_custom_consent`).
// The device runs `checkCustomConsent` before it opens what your Sylo sent: a server's metadata may name any authorization host, so the person
// signs in only at the origin the card showed, and a code can only come back to our own callback. It reads no network and imports nothing of Sylo's runtime.
import { MAX_CONSENT_URL, pkceChallenge } from "../consent.ts";
import { parseForm, serializeForm } from "../form.ts";

import { type ParsedUrl, parseUrl } from "./origin.ts";

const VISIBLE = /^[\x21-\x7e]*$/;

export type CustomConsentCheck = { readonly ok: true } | { readonly ok: false; readonly code: "wrong_endpoint" | "wrong_redirect" };

/**
 * Whether a device may open `url`, in this order: visible text of at most 4096 characters in `https`, with no userinfo and no `#`, whose
 * origin is exactly `authOrigin`, the one the proposal showed the person, or `wrong_endpoint`; `redirect_uri` exactly once and equal to
 * `callback`, the callback of the edge this device connects to, or `wrong_redirect`; `code_challenge_method` exactly once and `S256`, or `wrong_endpoint`.
 */
export function checkCustomConsent(url: string, expected: { readonly authOrigin: string; readonly callback: string }): CustomConsentCheck {
  if (typeof url !== "string" || url.length > MAX_CONSENT_URL || !VISIBLE.test(url) || url.includes("#") || url.includes("\\") || !url.startsWith("https://")) {
    return { ok: false, code: "wrong_endpoint" };
  }
  let parsed: ParsedUrl;
  try {
    parsed = parseUrl(url);
  } catch {
    return { ok: false, code: "wrong_endpoint" };
  }
  if (parsed.username !== "" || parsed.password !== "" || parsed.origin !== expected.authOrigin || !url.startsWith(`${expected.authOrigin}/`)) {
    return { ok: false, code: "wrong_endpoint" };
  }
  const query = url.includes("?") ? parseForm(url.slice(url.indexOf("?") + 1)) : [];
  const redirects = query.filter(([name]) => name === "redirect_uri");
  if (redirects.length !== 1 || redirects[0]?.[1] !== expected.callback) {
    return { ok: false, code: "wrong_redirect" };
  }
  const methods = query.filter(([name]) => name === "code_challenge_method");
  return methods.length === 1 && methods[0]?.[1] === "S256" ? { ok: true } : { ok: false, code: "wrong_endpoint" };
}

export interface CustomConsentInput {
  readonly authorize: string;
  readonly clientId: string;
  /** The edge's callback, the client's only redirect URI (rule 17). */
  readonly callback: string;
  readonly scopes: readonly string[];
  readonly state: string;
  readonly verifier: string;
  /** RFC 8707's resource the token is for. */
  readonly resource: string;
}

/**
 * The server's `authorize`, `?` and in this order: `response_type`, `client_id`, `redirect_uri`, `scope` (when there are any, joined by a space),
 * `state`, the S256 challenge and its method, then `resource`. The person's device checks this URL before it opens it.
 */
export async function buildConsentUrl(input: CustomConsentInput): Promise<{ readonly url: string; readonly challenge: string }> {
  const challenge = await pkceChallenge(input.verifier);
  const pairs: (readonly [string, string])[] = [
    ["response_type", "code"],
    ["client_id", input.clientId],
    ["redirect_uri", input.callback],
    ...(input.scopes.length === 0 ? [] : [["scope", input.scopes.join(" ")] as const]),
    ["state", input.state],
    ["code_challenge", challenge],
    ["code_challenge_method", "S256"],
    ["resource", input.resource],
  ];
  const joiner = input.authorize.includes("?") ? "&" : "?";
  return { url: `${input.authorize}${joiner}${serializeForm(pairs)}`, challenge };
}
