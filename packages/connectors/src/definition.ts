// A provider's definition and its checks (docs/specs/connectors/v1.md, rules 1 to 6): what a connector supplies about its provider, checked
// member by member (`checkProvider`, operation `check_provider`), and the level a consent gives a connection (`grantedLevel`, rule 3).
import { type PermissionLevel, permissionLevels } from "@sylo/protocol/connectors/record";

export { type PermissionLevel, permissionLevels };

/** The members of a definition's data: every member of rule 1 but `account`, which is code. */
export interface ProviderData {
  /** A name: the provider's id in records, frames and the edge's configuration. */
  readonly id: string;
  /** What the apps call it. */
  readonly name: string;
  /** The command namespaces whose actions it serves. */
  readonly namespaces: readonly string[];
  /** `confidential`: only the edge holds its secret (rule 2). */
  readonly client: "public" | "confidential";
  /** It takes PKCE with S256, which it then always gets. */
  readonly pkce: boolean;
  readonly authorize: string;
  readonly token: string;
  readonly revoke?: string;
  /** Each level the provider offers, `read` always among them, and the scopes consent to it asks for. */
  readonly scopes: OfferedScopes;
  /** More authorization parameters, sent in this order after the ones the consent URL writes itself (rule 15). */
  readonly params?: readonly (readonly [string, string])[];
  readonly refresh: "standard" | "rotating" | "none";
  /** The only origins the access token is ever sent to (rule 24). */
  readonly api: readonly string[];
  /**
   * From 1.10 (rule 93): the providers that share one OAuth client and one project, a name. They share the client's settings
   * (`<FAMILY>_CLIENT_ID`), and the provider revokes a grant for all of them at once, so a family's grant is revoked only when the person's
   * last connection in it goes (rule 97).
   */
  readonly family?: string;
  /** From 1.10 (rule 94): how a confidential client proves itself at the token endpoint: in the form (`post`, the default) or by HTTP Basic. */
  readonly tokenAuth?: "post" | "basic";
  /** From 1.10 (rule 95): what separates scopes in the consent URL and in the token endpoint's answer: a space (the default) or a comma. */
  readonly scopeSeparator?: " " | ",";
  /** From 1.10 (rule 95): how the token endpoint spells the scopes it grants, when it isn't the way the definition lists them. */
  readonly granted?: GrantedSpelling;
  /** From 1.10 (rule 96): the answer that means the provider refused the refresh token, when it isn't a `400` with `invalid_grant`. */
  readonly deadGrant?: DeadAnswer;
  /** From 1.10 (rule 100): with `rotating`, how long after a renewal the provider still takes the same refresh token again, in milliseconds. */
  readonly refreshGraceMs?: number;
}

/** How a provider spells the scopes it grants (rule 95). */
export interface GrantedSpelling {
  /** Written before a scope in the answer and not in the definition: removed from the front of a scope that has it. */
  readonly prefix?: string;
  /** Scopes are the same whatever their case. */
  readonly ignoreCase?: boolean;
  /** Granted when requested, but never named in the answer: added when the answer holds a refresh token. */
  readonly implied?: readonly string[];
}

/** The answer that means a grant is dead (rule 96): an HTTP status among `statuses` and an `error` member of its JSON among `errors`. */
export interface DeadAnswer {
  readonly statuses: readonly number[];
  readonly errors: readonly string[];
}

/** What the token endpoint answers when it refuses a refresh token, for a definition that says nothing (rule 96). */
export const DEFAULT_DEAD_GRANT: DeadAnswer = Object.freeze({ statuses: [400], errors: ["invalid_grant"] });

export type OfferedScopes = { readonly read: readonly string[] } & { readonly [Level in Exclude<PermissionLevel, "read">]?: readonly string[] };

/** The account a code exchange connected (rule 4): the provider's stable id for it, and how the person knows it. */
export interface Account {
  readonly subject: string;
  readonly label: string;
}

/** A call to the provider's API with the new access token, which only reaches its `api` origins (rule 4). */
export type ApiCall = (request: { readonly method: "GET"; readonly url: string }) => Promise<{ readonly status: number; readonly text: string }>;

/** The token endpoint's answer to a code exchange, as JSON: what `account` reads the account from. */
export type ExchangeAnswer = Readonly<Record<string, unknown>>;

/**
 * A provider's full definition: its data, and `account`, which gives the account a code exchange connected, from the exchange's answer or one
 * call to an `api` origin; undefined when it can't, which fails the flow `account_unknown`.
 */
export interface ProviderDefinition extends ProviderData {
  account(answer: ExchangeAnswer, api: ApiCall): Promise<Account | undefined>;
}

export const providerErrorCodes = ["invalid_provider", "pkce_required", "scopes_not_nested"] as const;
export type ProviderErrorCode = (typeof providerErrorCodes)[number];

export type ProviderCheck = { readonly ok: true } | { readonly ok: false; readonly code: ProviderErrorCode };

/** The parameters the consent URL writes itself, which no definition's `params` may name (rule 15). */
export const CONSENT_PARAMETERS: readonly string[] = Object.freeze([
  "response_type",
  "client_id",
  "redirect_uri",
  "scope",
  "state",
  "code_challenge",
  "code_challenge_method",
]);

const MEMBERS = new Set([
  "id",
  "name",
  "namespaces",
  "client",
  "pkce",
  "authorize",
  "token",
  "revoke",
  "scopes",
  "params",
  "refresh",
  "api",
  "family",
  "tokenAuth",
  "scopeSeparator",
  "granted",
  "deadGrant",
  "refreshGraceMs",
]);
const GRANTED_MEMBERS = new Set(["prefix", "ignoreCase", "implied"]);
const DEAD_MEMBERS = new Set(["statuses", "errors"]);
const ERROR_NAME = /^[a-z][a-z0-9_]{0,63}$/;
const NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const HOST = "[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?";
// A path is `/` and visible text but `?` and `#`: an endpoint has no query or fragment of its own.
const HTTPS_URL = new RegExp(`^https://${HOST}/[\\x21\\x22\\x24-\\x3e\\x40-\\x7e]*$`);
const HTTPS_ORIGIN = new RegExp(`^https://${HOST}$`);
const SCOPE_TOKEN = /^[\x21\x23-\x5b\x5d-\x7e]{1,512}$/;
const PARAM_NAME = /^[a-z0-9_-]{1,64}$/;
const VISIBLE = /^[\x21-\x7e]{1,256}$/;
// Unicode's control characters are exactly U+0000 to U+001F and U+007F to U+009F.
const CONTROL = /\p{Cc}/u;

/**
 * Checks a definition's data (rule 6): the first code that applies, of a member missing, not listed, of the wrong type or outside its rule
 * (`invalid_provider`); a public client without PKCE (`pkce_required`); an offered level's scopes missing a lower one's (`scopes_not_nested`).
 * `account`, which is code, is left out of the check.
 */
export function checkProvider(definition: unknown): ProviderCheck {
  if (!isValidData(definition)) {
    return { ok: false, code: "invalid_provider" };
  }
  if (definition.client === "public" && !definition.pkce) {
    return { ok: false, code: "pkce_required" };
  }
  return isNested(definition.scopes) ? { ok: true } : { ok: false, code: "scopes_not_nested" };
}

/** The levels a definition offers, lowest first. */
export function offeredLevels(scopes: OfferedScopes): PermissionLevel[] {
  return permissionLevels.filter((level) => scopes[level] !== undefined);
}

export type GrantedLevel =
  | { readonly ok: true; readonly level: PermissionLevel }
  | { readonly ok: false; readonly code: "level_not_offered" | "scopes_missing" };

/**
 * The level a connection gets (rule 3): the highest the provider offers at or below `asked` whose every scope is among `granted`;
 * `level_not_offered` when it doesn't offer `asked`, `scopes_missing` when not even read's scopes were all granted.
 */
export function grantedLevel(scopes: OfferedScopes, asked: PermissionLevel, granted: readonly string[]): GrantedLevel {
  if (scopes[asked] === undefined) {
    return { ok: false, code: "level_not_offered" };
  }
  const given = new Set(granted);
  const candidates = offeredLevels(scopes).filter((level) => permissionLevels.indexOf(level) <= permissionLevels.indexOf(asked));
  for (const level of candidates.reverse()) {
    if ((scopes[level] ?? []).every((scope) => given.has(scope))) {
      return { ok: true, level };
    }
  }
  return { ok: false, code: "scopes_missing" };
}

/** Whether `level` allows what `needed` does: levels allow everything the ones before them do (the commands spec, rule 44). */
export function levelAllows(level: PermissionLevel, needed: PermissionLevel): boolean {
  return permissionLevels.indexOf(level) >= permissionLevels.indexOf(needed);
}

/**
 * The names of a provider's client in the edge's configuration (rule 2): `<ID>_CLIENT_ID`, and a confidential client's Worker secret
 * `<ID>_CLIENT_SECRET`, `<ID>` the provider's id upper-cased with its hyphens written as underscores.
 */
export function clientSettingNames(id: string): { readonly clientId: string; readonly clientSecret: string } {
  const prefix = id.toUpperCase().replaceAll("-", "_");
  return { clientId: `${prefix}_CLIENT_ID`, clientSecret: `${prefix}_CLIENT_SECRET` };
}

/** The settings a definition's client may be in, in the order they are tried (rule 97): its family's, if it has one, then its own. */
export function clientSettingCandidates(definition: Pick<ProviderData, "id" | "family">): { readonly clientId: string; readonly clientSecret: string }[] {
  return [...(definition.family === undefined ? [] : [clientSettingNames(definition.family)]), clientSettingNames(definition.id)];
}

function isValidData(value: unknown): value is ProviderData {
  if (!isRecord(value) || !Object.keys(value).every((member) => MEMBERS.has(member))) {
    return false;
  }
  const { id, name, namespaces, client, pkce, authorize, token, revoke, scopes, params, refresh, api } = value;
  return (
    isName(id) &&
    isDisplayName(name) &&
    isDistinctList(namespaces, 1, 8, isName) &&
    (client === "public" || client === "confidential") &&
    typeof pkce === "boolean" &&
    isHttpsUrl(authorize) &&
    isHttpsUrl(token) &&
    (revoke === undefined || isHttpsUrl(revoke)) &&
    isScopes(scopes) &&
    (params === undefined || isParams(params)) &&
    (refresh === "standard" || refresh === "rotating" || refresh === "none") &&
    isDistinctList(api, 1, 8, (origin) => typeof origin === "string" && HTTPS_ORIGIN.test(origin)) &&
    hasValidDialect(value)
  );
}

/** The members rule 1 has from 1.10, each when it is there (rules 93 to 96 and 100). */
function hasValidDialect(value: Readonly<Record<string, unknown>>): boolean {
  const { client, scopes, refresh, family, tokenAuth, scopeSeparator, granted, deadGrant, refreshGraceMs } = value;
  return (
    (family === undefined || isName(family)) &&
    (tokenAuth === undefined || tokenAuth === "post" || (tokenAuth === "basic" && client === "confidential")) &&
    (scopeSeparator === undefined || scopeSeparator === " " || (scopeSeparator === "," && scopesAvoid(scopes, ","))) &&
    (granted === undefined || isGranted(granted)) &&
    (deadGrant === undefined || isDead(deadGrant)) &&
    (refreshGraceMs === undefined ||
      (refresh === "rotating" &&
        typeof refreshGraceMs === "number" &&
        Number.isSafeInteger(refreshGraceMs) &&
        refreshGraceMs >= 10_000 &&
        refreshGraceMs <= 300_000))
  );
}

/** Scope tokens that hold the separator would read as two. */
function scopesAvoid(scopes: unknown, separator: string): boolean {
  return (
    isRecord(scopes) &&
    Object.values(scopes).every((list) => Array.isArray(list) && list.every((scope) => typeof scope === "string" && !scope.includes(separator)))
  );
}

function isGranted(value: unknown): boolean {
  if (!isRecord(value) || !Object.keys(value).every((member) => GRANTED_MEMBERS.has(member))) {
    return false;
  }
  const { prefix, ignoreCase, implied } = value;
  return (
    (prefix === undefined || (typeof prefix === "string" && VISIBLE.test(prefix))) &&
    (ignoreCase === undefined || typeof ignoreCase === "boolean") &&
    (implied === undefined || isDistinctList(implied, 1, 8, (scope) => typeof scope === "string" && SCOPE_TOKEN.test(scope)))
  );
}

function isDead(value: unknown): boolean {
  if (!isRecord(value) || !Object.keys(value).every((member) => DEAD_MEMBERS.has(member))) {
    return false;
  }
  const { statuses, errors } = value;
  return (
    isDistinctList(statuses, 1, 4, (status) => typeof status === "number" && Number.isInteger(status) && status >= 200 && status <= 599) &&
    isDistinctList(errors, 1, 4, (error) => typeof error === "string" && ERROR_NAME.test(error))
  );
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isName(value: unknown): value is string {
  return typeof value === "string" && value.length <= 32 && NAME.test(value);
}

function isDisplayName(value: unknown): boolean {
  if (typeof value !== "string" || !value.isWellFormed()) {
    return false;
  }
  const length = [...value].length;
  return length >= 1 && length <= 40 && !CONTROL.test(value);
}

function isHttpsUrl(value: unknown): boolean {
  return typeof value === "string" && HTTPS_URL.test(value);
}

function isDistinctList(value: unknown, min: number, max: number, item: (entry: unknown) => boolean): boolean {
  return Array.isArray(value) && value.length >= min && value.length <= max && value.every(item) && new Set(value).size === value.length;
}

function isScopes(value: unknown): boolean {
  if (!isRecord(value) || value.read === undefined) {
    return false;
  }
  return Object.entries(value).every(
    ([level, scopes]) =>
      (permissionLevels as readonly string[]).includes(level) && isDistinctList(scopes, 1, 32, (scope) => typeof scope === "string" && SCOPE_TOKEN.test(scope)),
  );
}

function isParams(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= 8 &&
    value.every(
      (pair) =>
        Array.isArray(pair) &&
        pair.length === 2 &&
        typeof pair[0] === "string" &&
        PARAM_NAME.test(pair[0]) &&
        !CONSENT_PARAMETERS.includes(pair[0]) &&
        typeof pair[1] === "string" &&
        VISIBLE.test(pair[1]),
    )
  );
}

/** Each offered level's scopes hold every scope of each lower offered level (rule 3). */
function isNested(scopes: OfferedScopes): boolean {
  const levels = offeredLevels(scopes);
  return levels.every((level, index) => levels.slice(0, index).every((lower) => (scopes[lower] ?? []).every((scope) => scopes[level]?.includes(scope))));
}
