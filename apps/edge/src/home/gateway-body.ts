// What the gateway takes from a home's runtime for one paid call (the home spec, rule 27, operation `check_gateway_body`): a role, and its
// `params` and body with exactly the members its row lists. The runtime names what it wants (the messages, a query, a tool) and never how it is
// made: a model, a provider and its routing, an address, a key, a privacy field, a user at the provider, or an OAuth client's id, secret or
// redirect is a member no row lists, so it is refused `gateway_field` by name and never stripped. The gateway sets those itself, as the metered
// layer does for a Sylo in the cloud. Pure and keyless: the relay and its tests read the same rows.
import { VIDEO_STYLES } from "@sylo/cli/context";
import { parseStrictJson } from "@sylo/protocol/json";

/** The roles of this minor (rule 27's table), in its order. */
export const gatewayRoles = [
  "turn",
  "background",
  "router",
  "embedding",
  "transcription",
  "search",
  "picture",
  "composio",
  "composio_proxy",
  "composio_link",
  "oauth_token",
  "oauth_revoke",
  "composio_accounts",
  "composio_delete",
  "news_pool",
  "video",
] as const;
export type GatewayRole = (typeof gatewayRoles)[number];

export const gatewayBodyCodes = ["unknown_role", "invalid_body", "gateway_field"] as const;
export type GatewayBodyCode = (typeof gatewayBodyCodes)[number];

/** A JSON value as a role's row reads it: an object's own members only. */
type Members = Readonly<Record<string, unknown>>;

/** The body a role's row takes, once checked: an object read from JSON, or the bytes themselves. */
export type CheckedBody =
  | { readonly ok: true; readonly role: GatewayRole; readonly params: Members; readonly json: Members }
  | { readonly ok: true; readonly role: "transcription"; readonly params: Members; readonly bytes: true }
  | { readonly ok: false; readonly code: GatewayBodyCode };

/**
 * What a member's value must be, as the row says it: data, which `fits` reads, so the rows are constants. Lengths of text are in code points;
 * `match` names one of the patterns below.
 */
type Member =
  | { readonly text: readonly [number, number] }
  | { readonly integer: readonly [number, number] }
  | { readonly number: readonly [number, number] }
  | { readonly oneOf: readonly string[] }
  | { readonly match: keyof typeof PATTERNS }
  | { readonly array: readonly [number, number]; readonly of: Member }
  | { readonly boolean: true }
  | { readonly object: true }
  | { readonly reasoning: true }
  | { readonly toolChoice: true }
  | { readonly texts: true };

/** A table of members, each required unless optional; `since` gives the minor a member came in, unlisted on a tunnel of an earlier one. */
interface Table {
  readonly required: Readonly<Record<string, Member>>;
  readonly optional: Readonly<Record<string, Member>>;
  readonly since?: Readonly<Record<string, number>>;
}

/**
 * A row: its params' members and its body's; `bytes` for a body of bytes, and `grant` for an OAuth exchange's members, read together. `since`
 * is the minor the role came in, unknown on a tunnel of an earlier one (rule 39).
 */
interface Row {
  readonly params: Table;
  readonly body: "bytes" | (Table & { readonly grant?: true });
  readonly since?: number;
}

/** The minor of the home spec that brought the Composio roles and the members below (rule 27, from 1.3). */
const COMPLETED = 3;
/** The minor that brought the Composio accounts' roles, which connecting and removing an account at home needs (rules 27 and 31, from 1.7). */
export const ACCOUNTS_MINOR = 7;
/** The minor that brought the shared news pool to a home's Feed (rule 27, from 1.23). */
export const POOL_MINOR = 23;
/** The minor that brought clips to a home (rule 27, from 1.27). */
export const VIDEO_MINOR = 27;

const PATTERNS = {
  /** An id, as the client protocol's Terms spell one. */
  id: /^[A-Za-z0-9_-]{1,64}$/,
  /** A value token of at most 64 characters: a provider's name (connectors rule 7). */
  provider: /^(?=.{1,64}$)[a-z0-9]+(?:[-_][a-z0-9]+)*$/,
  /** A Composio tool's slug: `A` to `Z`, `0` to `9` and `_`, 1 to 128. */
  tool: /^[A-Z0-9_]{1,128}$/,
  /** A BCP 47 primary language tag: 2 to 8 letters. */
  language: /^[A-Za-z]{2,8}$/,
  /** An opaque picture: base64url. */
  picture: /^[A-Za-z0-9_-]+$/,
  /** A connected site's name, as a search filter takes one. */
  site: /^(?=.{1,253}$)[a-z0-9-]+(?:\.[a-z0-9-]+)+$/,
  /** A proxied provider call's address: https only. */
  https: /^https:\/\/[^\s]{1,2040}$/,
  /** A connector's id (connectors rule 42). */
  connector: /^(?=.{1,64}$)[a-z0-9]+(?:[-_][a-z0-9]+)*$/,
  /** A nonce registered with `connect_register`: 32 bytes in base64url. */
  nonce: /^[A-Za-z0-9_-]{43}$/,
} as const;

const ANY_LENGTH = [0, Number.MAX_SAFE_INTEGER] as const;
const NONE: Readonly<Table> = { required: {}, optional: {} } as const;
const CHAT_REQUIRED = { messages: { array: [1, 2000], of: { object: true } } } as const;
const CHAT_OPTIONAL = {
  max_tokens: { integer: [1, 65_536] },
  temperature: { number: [0, 2] },
  stop: { array: [0, 4], of: { text: ANY_LENGTH } },
  response_format: { object: true },
  reasoning: { reasoning: true },
} as const;
const TURN: Row = {
  params: NONE,
  body: { required: CHAT_REQUIRED, optional: { tools: { array: [0, 128], of: { object: true } }, tool_choice: { toolChoice: true }, ...CHAT_OPTIONAL } },
} as const;

const ROWS: Readonly<Record<GatewayRole, Row>> = {
  turn: TURN,
  background: TURN,
  router: { params: NONE, body: { required: CHAT_REQUIRED, optional: CHAT_OPTIONAL } },
  embedding: { params: NONE, body: { required: { input: { array: [1, 256], of: { text: ANY_LENGTH } } }, optional: {} } },
  transcription: {
    params: {
      required: { format: { oneOf: ["m4a", "webm", "ogg", "mp3", "wav"] } },
      optional: { language: { match: "language" }, terms: { text: [1, 500] } },
      since: { terms: COMPLETED },
    },
    body: "bytes",
  },
  search: {
    params: NONE,
    body: {
      required: { query: { text: [1, 400] }, kind: { oneOf: ["web", "news"] } },
      optional: { count: { integer: [1, 20] }, freshness: { oneOf: ["day", "week", "month"] }, sites: { array: [0, 16], of: { match: "site" } } },
      since: { sites: COMPLETED },
    },
  },
  picture: {
    params: NONE,
    body: {
      required: { prompt: { text: [1, 4000] }, shape: { oneOf: ["square", "portrait", "landscape"] } },
      optional: { inputs: { array: [0, 4], of: { match: "picture" } } },
    },
  },
  composio: { params: NONE, body: { required: { tool: { match: "tool" }, account: { match: "id" }, arguments: { object: true } }, optional: {} } },
  composio_proxy: {
    params: NONE,
    body: {
      required: {
        account: { match: "id" },
        method: { oneOf: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] },
        url: { match: "https" },
        headers: { texts: true },
      },
      optional: { body: { text: ANY_LENGTH } },
    },
    since: COMPLETED,
  },
  composio_link: {
    params: NONE,
    body: { required: { connector: { match: "connector" }, level: { oneOf: ["read", "draft", "act"] }, nonce: { match: "nonce" } }, optional: {} },
    since: COMPLETED,
  },
  oauth_token: {
    params: { required: { provider: { match: "provider" } }, optional: {} },
    body: {
      required: { grant: { oneOf: ["authorization_code", "refresh_token"] } },
      optional: { code: { text: [1, 4096] }, code_verifier: { text: [43, 128] }, refresh_token: { text: [1, 4096] } },
      grant: true,
    },
  },
  oauth_revoke: {
    params: { required: { provider: { match: "provider" } }, optional: {} },
    body: { required: { token: { text: [1, 4096] } }, optional: { hint: { oneOf: ["access_token", "refresh_token"] } } },
  },
  composio_accounts: { params: NONE, body: { required: {}, optional: { accounts: { array: [1, 50], of: { match: "id" } } } }, since: ACCOUNTS_MINOR },
  composio_delete: { params: NONE, body: { required: { account: { match: "id" }, revoke: { boolean: true } }, optional: {} }, since: ACCOUNTS_MINOR },
  news_pool: {
    params: NONE,
    body: {
      required: { op: { oneOf: ["count", "candidates"] }, since: { integer: [0, Number.MAX_SAFE_INTEGER] } },
      optional: { limit: { integer: [1, 200] } },
    },
    since: POOL_MINOR,
  },
  video: {
    params: NONE,
    body: {
      required: { prompt: { text: [1, 1500] }, shape: { oneOf: ["square", "portrait", "landscape"] } },
      // A clip's look by its name in `sylo video make`: the gateway adds its words to the prompt, as the cloud's clip maker does.
      optional: { style: { oneOf: VIDEO_STYLES }, input: { match: "picture" } },
    },
    since: VIDEO_MINOR,
  },
} as const;

function isObject(value: unknown): value is Members {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function inRange(value: number, [min, max]: readonly [number, number]): boolean {
  return value >= min && value <= max;
}

/** Whether `value` is what `member` says. */
function fits(member: Member, value: unknown): boolean {
  if ("integer" in member) {
    return Number.isSafeInteger(value) && inRange(value as number, member.integer);
  }
  if ("number" in member) {
    return typeof value === "number" && Number.isFinite(value) && inRange(value, member.number);
  }
  if ("array" in member) {
    return Array.isArray(value) && inRange(value.length, member.array) && value.every((each) => fits(member.of, each));
  }
  if ("boolean" in member) {
    return typeof value === "boolean";
  }
  return "text" in member || "oneOf" in member || "match" in member ? fitsText(member, value) : fitsObject(member, value);
}

/** The members whose value is text. */
function fitsText(member: Extract<Member, { text: unknown } | { oneOf: unknown } | { match: unknown }>, value: unknown): boolean {
  if (typeof value !== "string") {
    return false;
  }
  if ("text" in member) {
    return value.isWellFormed() && inRange([...value].length, member.text);
  }
  return "oneOf" in member ? member.oneOf.includes(value) : PATTERNS[member.match].test(value);
}

/** The members whose value is an object, or a tool choice's word. */
function fitsObject(member: Extract<Member, { object: true } | { reasoning: true } | { texts: true } | { toolChoice: true }>, value: unknown): boolean {
  if ("toolChoice" in member) {
    return isObject(value) || ["auto", "none", "required"].includes(value as string);
  }
  if (!isObject(value)) {
    return false;
  }
  if ("reasoning" in member) {
    return Object.keys(value).length === 1 && ["low", "medium", "high"].includes(value.effort as string);
  }
  return "texts" in member ? Object.values(value).every((each) => typeof each === "string" && each.isWellFormed()) : true;
}

/** An OAuth exchange: a code (and its verifier), or a renewal's refresh token, never both (connectors rule 106). */
function isGrant(body: Members): boolean {
  if (body.grant === "authorization_code") {
    return Object.hasOwn(body, "code") && !Object.hasOwn(body, "refresh_token");
  }
  return Object.hasOwn(body, "refresh_token") && !Object.hasOwn(body, "code") && !Object.hasOwn(body, "code_verifier");
}

export function isGatewayRole(role: string): role is GatewayRole {
  return (gatewayRoles as readonly string[]).includes(role);
}

/** Whether `name` is a member of `table` on a tunnel of `minor`. */
function listed(table: Table, name: string, minor: number): boolean {
  const since = table.since !== undefined && Object.hasOwn(table.since, name) ? (table.since[name] as number) : 0;
  return since <= minor && (Object.hasOwn(table.required, name) || Object.hasOwn(table.optional, name));
}

/** Whether every member of `members` is one `table` lists on a tunnel of `minor`. */
function onlyListed(members: Members, table: Table, minor: number): boolean {
  return Object.keys(members).every((name) => listed(table, name, minor));
}

/** Whether `members` hold every required member and each member is what its row says. */
function fitsRow(members: Members, table: Table): boolean {
  for (const [name, member] of Object.entries(table.required)) {
    if (!Object.hasOwn(members, name) || !fits(member, members[name])) {
      return false;
    }
  }
  return Object.entries(members).every(([name, value]) => !Object.hasOwn(table.optional, name) || fits(table.optional[name] as Member, value));
}

/**
 * Checks a request's role, `params` and body (rule 27's order): the role (`unknown_role`); the params as an object and the body as its row's
 * form, a JSON object with no member name twice at any depth or the bytes themselves (`invalid_body`); a member no row lists, in `params` or at
 * the top of the body (`gateway_field`); then each member's type and limits, a required one missing included (`invalid_body`). `body` is the
 * body's text for a JSON role and is not read for a role of bytes.
 */
export function checkGatewayBody(role: string, params: unknown, body: string | undefined, minor = COMPLETED): CheckedBody {
  if (!isGatewayRole(role) || (ROWS[role].since ?? 0) > minor) {
    return { ok: false, code: "unknown_role" };
  }
  const row = ROWS[role];
  if (!isObject(params)) {
    return { ok: false, code: "invalid_body" };
  }
  if (row.body === "bytes") {
    return checkMembers(params, row.params, minor) ?? { ok: true, role: "transcription", params, bytes: true };
  }
  const json = jsonBody(body);
  if (json === undefined) {
    return { ok: false, code: "invalid_body" };
  }
  if (!onlyListed(params, row.params, minor) || !onlyListed(json, row.body, minor)) {
    return { ok: false, code: "gateway_field" };
  }
  const refused = checkMembers(params, row.params, minor) ?? checkMembers(json, row.body, minor);
  if (refused !== undefined) {
    return refused;
  }
  return row.body.grant === true && !isGrant(json) ? { ok: false, code: "invalid_body" } : { ok: true, role, params, json };
}

/** A JSON body's object, read as rule 27 reads one: no member name twice at any depth, numbers with fractions; undefined for any other text. */
function jsonBody(body: string | undefined): Members | undefined {
  const parsed = body === undefined ? undefined : parseStrictJson(body, { fractions: true });
  return parsed?.ok === true && isObject(parsed.value) ? parsed.value : undefined;
}

/** `gateway_field` for a member `table` doesn't list, then `invalid_body` for one that isn't what it says; undefined when all are. */
function checkMembers(members: Members, table: Table, minor: number): { readonly ok: false; readonly code: GatewayBodyCode } | undefined {
  if (!onlyListed(members, table, minor)) {
    return { ok: false, code: "gateway_field" };
  }
  return fitsRow(members, table) ? undefined : { ok: false, code: "invalid_body" };
}
