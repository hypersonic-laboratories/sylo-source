// What your Sylo asks a provider's token and revocation endpoints (connectors spec, rules 19, 25 and 27): the code exchange, a renewal and a
// revocation, each a form POST with the client's credentials. The answers are outside content: checked, and never passed on as they are.
import { DEFAULT_DEAD_GRANT, type ExchangeAnswer, type ProviderData } from "./definition.ts";
import { type FormPairs, serializeForm } from "./form.ts";

/** How long the exchange, a renewal or a revocation may take (rule 19, provisional). */
export const TOKEN_TIMEOUT_MS = 10_000;
/**
 * How long a renewal of a rotating refresh token may take (rule 100, provisional): longer, because giving up on one the provider has already
 * answered loses the new token.
 */
export const ROTATING_TIMEOUT_MS = 30_000;
/** An answer without `expires_in` expires in this long (rule 19, provisional). */
export const DEFAULT_EXPIRY_MS = 3_600_000;
/** The most bytes of a token endpoint's answer read. */
const MAX_ANSWER_BYTES = 65_536;

/** The platform's fetch, narrowed to a form POST that follows no redirect; whoever calls hands in its own. */
export type TokenFetch = (
  url: string,
  init: {
    readonly method: "POST";
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string;
    readonly redirect: "manual";
    readonly signal: AbortSignal;
  },
) => Promise<{ readonly status: number; text(): Promise<string> }>;

/** A provider's client in this environment: its id, and a confidential client's secret, which only the edge holds (rule 2). */
export interface ClientCredentials {
  readonly clientId: string;
  readonly clientSecret?: string;
}

/** What the token endpoint gave: an access token and when it expires, a refresh token when it answered one, and the scopes it granted. */
export interface IssuedTokens {
  readonly access: string;
  readonly accessExpires: number;
  readonly refresh?: string;
  readonly scopes: readonly string[];
}

export interface TokenRequest {
  readonly definition: ProviderData;
  readonly client: ClientCredentials;
  readonly fetch: TokenFetch;
  readonly now: () => number;
}

export type Exchanged =
  | { readonly ok: true; readonly tokens: IssuedTokens; readonly answer: ExchangeAnswer }
  | { readonly ok: false; readonly code: "exchange_failed" };

/**
 * A renewal's outcome. `invalid_grant`: the provider refused the refresh token (rule 96). `invalid_client`: it refused our client, which no
 * person can mend, so nothing lapses. `unavailable` with `lost`: no answer, or a server error, so the provider may have rotated the refresh
 * token (rule 100).
 */
export type Renewal =
  | { readonly ok: true; readonly tokens: IssuedTokens }
  | { readonly ok: false; readonly code: "invalid_grant" | "invalid_client" | "unavailable"; readonly lost?: true };

/** What a token endpoint answers a client it won't serve, when the client was changed under the connections it issued tokens to (rule 98). */
const REFUSED_CLIENT: readonly string[] = ["invalid_client", "unauthorized_client", "deleted_client", "disabled_client"];
const TOKEN = /^[\x21-\x7e]{1,8192}$/;
const SCOPE_TOKEN = /^[\x21\x23-\x5b\x5d-\x7e]{1,512}$/;
const MAX_SCOPES = 64;
/** A lifetime past a year is read as a year, so an expiry stays a time a record can hold. */
const MAX_EXPIRY_S = 31_536_000;

/**
 * The code exchange (rule 19): `authorization_code` with the code, the callback, the client id, the verifier when the provider takes PKCE and a
 * confidential client's secret. Anything but `200` with a JSON object holding a non-empty `access_token`, or no answer in time, is
 * `exchange_failed`. No `expires_in` is an hour; no `scope` grants exactly what was asked.
 */
export async function exchangeCode(
  request: TokenRequest & { readonly code: string; readonly callback: string; readonly verifier: string; readonly asked: readonly string[] },
): Promise<Exchanged> {
  const pairs: [string, string][] = [["grant_type", "authorization_code"], ["code", request.code], ["redirect_uri", request.callback], ...clientId(request)];
  if (request.definition.pkce) {
    pairs.push(["code_verifier", request.verifier]);
  }
  const answer = await post(request, request.definition.token, withSecret(request, pairs), TOKEN_TIMEOUT_MS);
  const tokens = answer.status === 200 ? issued(request.definition, answer.json, request.now(), request.asked) : undefined;
  return tokens === undefined || answer.json === undefined ? { ok: false, code: "exchange_failed" } : { ok: true, tokens, answer: answer.json };
}

/**
 * A renewal (rule 25): `refresh_token` with the refresh token, the client id and a confidential client's secret. The provider refusing the
 * refresh token (`invalid_grant`, RFC 6749 section 5.2) lapses the connection; any other failure is `unavailable`, and changes nothing.
 */
export async function renewTokens(request: TokenRequest & { readonly refresh: string; readonly scopes: readonly string[] }): Promise<Renewal> {
  const pairs: [string, string][] = [["grant_type", "refresh_token"], ["refresh_token", request.refresh], ...clientId(request)];
  const timeout = request.definition.refresh === "rotating" ? ROTATING_TIMEOUT_MS : TOKEN_TIMEOUT_MS;
  const answer = await post(request, request.definition.token, withSecret(request, pairs), timeout);
  const tokens = answer.status === 200 ? issued(request.definition, answer.json, request.now(), request.scopes) : undefined;
  if (tokens !== undefined) {
    return { ok: true, tokens };
  }
  const refused = refusal(request.definition, answer);
  if (refused !== undefined) {
    return { ok: false, code: refused };
  }
  // A rotating provider may have rotated before the answer was lost, or before it failed: the caller decides whether the same token may go again.
  return answer.status === 0 || answer.status >= 500 ? { ok: false, code: "unavailable", lost: true } : { ok: false, code: "unavailable" };
}

/** What the answer says of the grant (rule 96): the provider refused the refresh token, or refused our client, or neither. */
function refusal(definition: ProviderData, answer: Answer): "invalid_grant" | "invalid_client" | undefined {
  const error = answer.json?.error;
  if (typeof error !== "string") {
    return undefined;
  }
  const dead = definition.deadGrant ?? DEFAULT_DEAD_GRANT;
  if (dead.statuses.includes(answer.status) && dead.errors.includes(error)) {
    return "invalid_grant";
  }
  return (answer.status === 400 || answer.status === 401) && REFUSED_CLIENT.includes(error) ? "invalid_client" : undefined;
}

/**
 * Revokes a grant (RFC 7009; rule 27): the refresh token when there is one, or else the access token, with its hint, and a confidential
 * client's credentials. Whatever the provider answers, the caller goes on: whether it revoked is the provider's.
 */
export async function revokeToken(request: TokenRequest & { readonly token: string; readonly hint: "refresh_token" | "access_token" }): Promise<boolean> {
  const endpoint = request.definition.revoke;
  if (endpoint === undefined) {
    return false;
  }
  const pairs: [string, string][] = [
    ["token", request.token],
    ["token_type_hint", request.hint],
  ];
  pairs.push(...clientId(request));
  const answer = await post(request, endpoint, withSecret(request, pairs), TOKEN_TIMEOUT_MS);
  return answer.status === 200;
}

/** What a gateway's call to a provider's token or revocation endpoint got (connectors spec, rule 106): its status and answer as they came. */
export interface ProviderAnswer {
  /** The provider's status; 0 when it didn't answer in time, or the request failed on the way. */
  readonly status: number;
  readonly text: string;
}

/**
 * A home's exchange, renewal or revocation for a confidential client (connectors spec, rule 106), which the gateway makes because the secret
 * never leaves the edge: the same form rules 19, 25 and 27 send, the client's id, secret and redirect added here as rule 94 says, and the
 * provider's answer given back unread, at most 64 KiB of it. `grant` is the home's: a code and its verifier, a refresh token, or a token to revoke.
 */
export async function providerTokenCall(
  request: TokenRequest &
    (
      | { readonly grant: "authorization_code"; readonly code: string; readonly verifier?: string; readonly callback: string }
      | { readonly grant: "refresh_token"; readonly refresh: string }
      | { readonly grant: "revoke"; readonly token: string; readonly hint?: "refresh_token" | "access_token" }
    ),
): Promise<ProviderAnswer> {
  let url: string | undefined;
  let pairs: [string, string][];
  if (request.grant === "authorization_code") {
    url = request.definition.token;
    pairs = [["grant_type", "authorization_code"], ["code", request.code], ["redirect_uri", request.callback], ...clientId(request)];
    if (request.verifier !== undefined) {
      pairs.push(["code_verifier", request.verifier]);
    }
  } else if (request.grant === "refresh_token") {
    url = request.definition.token;
    pairs = [["grant_type", "refresh_token"], ["refresh_token", request.refresh], ...clientId(request)];
  } else {
    url = request.definition.revoke;
    pairs = [
      ["token", request.token],
      ...(request.hint === undefined ? [] : ([["token_type_hint", request.hint]] as [string, string][])),
      ...clientId(request),
    ];
  }
  if (url === undefined) {
    return { status: 0, text: "" };
  }
  const timeout = request.grant === "refresh_token" && request.definition.refresh === "rotating" ? ROTATING_TIMEOUT_MS : TOKEN_TIMEOUT_MS;
  const answer = await postRaw(request, url, withSecret(request, pairs), timeout);
  return { status: answer.status, text: answer.text.slice(0, MAX_ANSWER_BYTES) };
}

/** `client_id`, in the form: not for a client that proves itself by HTTP Basic, which names itself there (rule 94). */
function clientId(request: TokenRequest): [string, string][] {
  return basic(request) === undefined ? [["client_id", request.client.clientId]] : [];
}

/** A confidential client's secret, in the form: not for HTTP Basic (rule 94). */
function withSecret(request: TokenRequest, pairs: [string, string][]): FormPairs {
  const { clientSecret } = request.client;
  return request.definition.client === "confidential" && clientSecret !== undefined && basic(request) === undefined
    ? [...pairs, ["client_secret", clientSecret]]
    : pairs;
}

/** The `Authorization` header of a client that proves itself by HTTP Basic: its id and secret each form-encoded first (RFC 6749 section 2.3.1). */
function basic(request: TokenRequest): string | undefined {
  const { clientSecret } = request.client;
  if (request.definition.client !== "confidential" || request.definition.tokenAuth !== "basic" || clientSecret === undefined) {
    return undefined;
  }
  const encode = (value: string): string => serializeForm([["", value]]).slice(1);
  return `Basic ${btoa(`${encode(request.client.clientId)}:${encode(clientSecret)}`)}`;
}

interface Answer {
  readonly status: number;
  readonly json: Readonly<Record<string, unknown>> | undefined;
}

/** Posts a form; an answer that doesn't come in time, or fails on the way, is status 0. */
async function post(request: TokenRequest, url: string, pairs: FormPairs, timeoutMs: number): Promise<Answer> {
  const answer = await postRaw(request, url, pairs, timeoutMs);
  return { status: answer.status, json: answer.text.length > MAX_ANSWER_BYTES ? undefined : jsonObject(answer.text) };
}

/** Posts a form and reads the answer's text; status 0 and no text when it doesn't come in time, or fails on the way. */
async function postRaw(request: TokenRequest, url: string, pairs: FormPairs, timeoutMs: number): Promise<{ readonly status: number; readonly text: string }> {
  const authorization = basic(request);
  try {
    const response = await request.fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
        ...(authorization === undefined ? {} : { authorization }),
      },
      body: serializeForm(pairs),
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: response.status, text: await response.text() };
  } catch {
    return { status: 0, text: "" };
  }
}

function jsonObject(text: string): Readonly<Record<string, unknown>> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Readonly<Record<string, unknown>>) : undefined;
  } catch {
    return undefined;
  }
}

/** The tokens an answer holds, if it holds a usable access token; tokens and scopes a record couldn't keep make it unusable. */
function issued(
  definition: ProviderData,
  json: Readonly<Record<string, unknown>> | undefined,
  now: number,
  asked: readonly string[],
): IssuedTokens | undefined {
  const access = json?.access_token;
  if (json === undefined || typeof access !== "string" || !TOKEN.test(access)) {
    return undefined;
  }
  const refresh = json.refresh_token;
  if (refresh !== undefined && (typeof refresh !== "string" || !TOKEN.test(refresh))) {
    return undefined;
  }
  const scopes = typeof json.scope === "string" ? grantedScopes(definition, json.scope, typeof refresh === "string") : [...asked];
  if (scopes.length === 0 || scopes.length > MAX_SCOPES || !scopes.every((scope) => SCOPE_TOKEN.test(scope))) {
    return undefined;
  }
  const expiresIn = json.expires_in;
  const lifetime =
    typeof expiresIn === "number" && Number.isSafeInteger(expiresIn) && expiresIn > 0 ? Math.min(expiresIn, MAX_EXPIRY_S) * 1000 : DEFAULT_EXPIRY_MS;
  return { access, accessExpires: now + lifetime, ...(typeof refresh === "string" ? { refresh } : {}), scopes };
}

/**
 * The scopes an answer grants (rule 95), split by the definition's separator and spelled the way the definition lists them: a prefix the
 * provider adds removed and a case it changes put back, and the scopes it grants without naming added when a refresh token came.
 */
function grantedScopes(definition: ProviderData, answered: string, refreshed: boolean): string[] {
  const { prefix, ignoreCase, implied } = definition.granted ?? {};
  const listed = new Map(
    Object.values(definition.scopes)
      .flat()
      .filter((scope): scope is string => scope !== undefined)
      .map((scope) => [ignoreCase === true ? scope.toLowerCase() : scope, scope] as const),
  );
  const spelled = answered
    .split(definition.scopeSeparator ?? " ")
    .filter((scope) => scope !== "")
    .map((scope) => {
      const bare = prefix !== undefined && scope.toLowerCase().startsWith(prefix.toLowerCase()) ? scope.slice(prefix.length) : scope;
      return listed.get(ignoreCase === true ? bare.toLowerCase() : bare) ?? bare;
    });
  return [...new Set([...spelled, ...(refreshed ? (implied ?? []) : [])])];
}
