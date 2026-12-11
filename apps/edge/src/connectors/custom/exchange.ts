// A custom server's token endpoint (connectors spec, rule 125): the code exchange and the renewal of a public client, each with the RFC 8707 `resource`,
// posted once to the one `token` address the person's sign-in named (checked by `customOrigin`). The answer's tokens never leave this file but in the result.
import type { ApiFetch } from "@sylo/connectors/connection";
import { endpointCaller } from "@sylo/connectors/custom/caller";
import { customOrigin } from "@sylo/connectors/custom/origin";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { parseStrictJson } from "@sylo/protocol/json";

const TIMEOUT_MS = 20_000;
const MAX_BYTES = 65_536;
const FALLBACK_LIFETIME_S = 3600;

export interface CustomTokens {
  readonly access: string;
  readonly accessExpires: number;
  readonly refresh: string | undefined;
  /** The account the sign-in names, when its answer says (`accountOf`). */
  readonly account?: CustomAccount;
}

/** Who signed in (connectors spec, rule 4): the provider's stable id for the account, and how the person knows it when the answer says. */
export interface CustomAccount {
  readonly subject: string;
  readonly name?: string;
}

const CONTROL = /\p{Cc}/u;
const fits = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.isWellFormed() && [...value].length <= max && !CONTROL.test(value);

/** A JWT's claims, read and not verified: the token endpoint's own answer is what vouches for them, and they only tell the person's accounts at one server apart. */
function claimsOf(token: string | undefined): Record<string, unknown> | undefined {
  const parts = token?.split(".");
  const payload = parts?.length === 3 && parts[1] !== undefined ? decodeBase64url(parts[1]) : undefined;
  if (payload === undefined) {
    return undefined;
  }
  try {
    // biome-ignore lint/style/useNamingConvention: the decoder's own option names
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(payload));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The account a sign-in names, from what the token endpoint already gave and with no request of its own: the `sub` of the access token when it is a JWT
 * (RFC 9068), else of the OpenID Connect ID token, with `email`, else `preferred_username`, of the same claims as its name. Undefined when neither says.
 */
export function accountOf(access: string | undefined, idToken?: string): CustomAccount | undefined {
  for (const claims of [claimsOf(access), claimsOf(idToken)]) {
    if (claims !== undefined && fits(claims.sub, 255)) {
      const name = [claims.email, claims.preferred_username].find((each) => fits(each, 320));
      return { subject: claims.sub, ...(name === undefined ? {} : { name }) };
    }
  }
  return undefined;
}

export type Exchanged =
  | { readonly ok: true; readonly tokens: CustomTokens }
  | { readonly ok: false; readonly code: "exchange_failed" | "invalid_grant" | "unavailable" };

interface Grant {
  readonly fetch: ApiFetch;
  readonly own: readonly string[];
  readonly token: string;
  readonly clientId: string;
  readonly resource: string;
  readonly now: () => number;
  readonly signal: AbortSignal;
}

export function exchangeCode(input: Grant & { readonly code: string; readonly verifier: string; readonly callback: string }): Promise<Exchanged> {
  return post(input, [
    ["grant_type", "authorization_code"],
    ["code", input.code],
    ["redirect_uri", input.callback],
    ["client_id", input.clientId],
    ["code_verifier", input.verifier],
    ["resource", input.resource],
  ]);
}

export function renewTokens(input: Grant & { readonly refresh: string }): Promise<Exchanged> {
  return post(input, [
    ["grant_type", "refresh_token"],
    ["refresh_token", input.refresh],
    ["client_id", input.clientId],
    ["resource", input.resource],
  ]);
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one token request: the answer's status and members read in order
async function post(input: Grant, pairs: readonly (readonly [string, string])[]): Promise<Exchanged> {
  const checked = customOrigin(input.token, input.own);
  if (!checked.ok) {
    return { ok: false, code: "exchange_failed" };
  }
  const caller = endpointCaller({ fetch: input.fetch, endpoint: checked.url.href, maxBytes: MAX_BYTES });
  try {
    const answer = await caller.call(
      {
        method: "POST",
        url: checked.url.href,
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams(pairs.map(([name, value]) => [name, value])).toString(),
      },
      AbortSignal.any([input.signal, AbortSignal.timeout(TIMEOUT_MS)]),
    );
    const parsed = answer.truncated ? undefined : parseStrictJson(answer.text, { fractionsIn: [] });
    const json =
      parsed?.ok === true && typeof parsed.value === "object" && parsed.value !== null && !Array.isArray(parsed.value)
        ? (parsed.value as Record<string, unknown>)
        : undefined;
    if (answer.status === 400 && json?.error === "invalid_grant") {
      return { ok: false, code: "invalid_grant" };
    }
    if (answer.status >= 500 || answer.status === 0) {
      return { ok: false, code: "unavailable" };
    }
    const access = json?.access_token;
    const type = json?.token_type;
    if (
      answer.status !== 200 ||
      typeof access !== "string" ||
      access.length === 0 ||
      access.length > 8192 ||
      !/^[\x21-\x7e]+$/.test(access) ||
      (typeof type === "string" && type.toLowerCase() !== "bearer")
    ) {
      return { ok: false, code: "exchange_failed" };
    }
    const refresh = json?.refresh_token;
    const lifetime =
      typeof json?.expires_in === "number" && Number.isFinite(json.expires_in) && json.expires_in > 0 ? Math.floor(json.expires_in) : FALLBACK_LIFETIME_S;
    const keep = typeof refresh === "string" && refresh.length > 0 && refresh.length <= 8192 && /^[\x21-\x7e]+$/.test(refresh) ? refresh : undefined;
    const account = accountOf(access, typeof json?.id_token === "string" ? json.id_token : undefined);
    return { ok: true, tokens: { access, accessExpires: input.now() + lifetime * 1000, refresh: keep, ...(account === undefined ? {} : { account }) } };
  } catch {
    input.signal.throwIfAborted();
    return { ok: false, code: "unavailable" };
  }
}
