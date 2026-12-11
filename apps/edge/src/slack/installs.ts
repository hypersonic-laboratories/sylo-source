// Each workspace's bot token, and the only code that touches one or calls Slack's API.
// - `sealToken` seals a token with AES-GCM under the edge-only `SLACK_TOKEN_KEY`, with the workspace's `team_id` as associated data, so the stored row
//   holds no usable token and a row read under another `team_id` does not open.
// - `teamBot(deps, teamId)` is the only function that opens a sealed token. It returns a `TeamBot`, whose token lives in a module-private map, not on
//   the object: a bot that is logged, serialised or spread shows its team and nothing else.
// - `slackApi(bot, method, args)` is the only caller of `slack.com` with a bot token, and takes nothing but a `TeamBot`. `exchangeCode` is the other
//   caller of the one fixed base, before any bot exists, with the app's client credentials. Both go through `callSlack`.

import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";

/** The one base every call goes to: fixed, never built from input. */
const SLACK_API = "https://slack.com/api/";
const METHOD = /^[a-z]+(?:\.[a-zA-Z0-9]+)+$/u;
const TEAM = /^T[A-Z0-9]{2,20}$/u;
const IV_BYTES = 12;
const encoder = new TextEncoder();

/** A stored install: what `slack_installs` holds, the token sealed. */
export interface InstallRow {
  readonly teamId: string;
  readonly teamName: string;
  readonly appId: string;
  readonly botUserId: string;
  /** The bot token sealed by `sealToken`, base64url. */
  readonly botTokenCt: string;
  readonly scopes: readonly string[];
  readonly installedAt: number;
}

/** Where installs and the install flow's single-use states are kept (the backend's `slack_installs`; see `apps/api/src/v1/slack-install.ts`). */
export interface InstallStore {
  get(teamId: string): Promise<InstallRow | undefined>;
  /** Stores an install under its own `teamId`, replacing that workspace's row and no other. */
  put(row: InstallRow): Promise<void>;
  /** Deletes a workspace's install. */
  remove(teamId: string): Promise<void>;
  /** Remembers a state's hash until `expiresAt` (ms). */
  issueState(hash: string, expiresAt: number): Promise<void>;
  /** True once, and only while it has not expired: the state is gone after. */
  takeState(hash: string, now: number): Promise<boolean>;
}

/**
 * A workspace's bot, as `teamBot` opened it. The token is a private field: a bot that is logged, serialised or spread shows its team and nothing
 * else, and the private constructor makes the class nominal, so no look-alike object type-checks as one.
 */
export class TeamBot {
  readonly teamId: string;
  readonly #token: string;
  private constructor(teamId: string, token: string) {
    this.teamId = teamId;
    this.#token = token;
  }
  /** Only `teamBot` calls this, with a token it just opened (a test greps for a second caller). */
  static issue(teamId: string, token: string): TeamBot {
    return new TeamBot(teamId, token);
  }
  /** Only `slackApi` calls this. */
  static tokenOf(bot: TeamBot): string {
    return bot.#token;
  }
}

async function aesKey(raw: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** Seals a bot token for a workspace: base64url of a fresh 12-byte IV and the ciphertext, the `teamId` bound as associated data. */
export async function sealToken(tokenKey: Uint8Array, teamId: string, token: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(teamId) }, await aesKey(tokenKey), encoder.encode(token));
  const out = new Uint8Array(IV_BYTES + sealed.byteLength);
  out.set(iv);
  out.set(new Uint8Array(sealed), IV_BYTES);
  return encodeBase64url(out);
}

/** The one place a sealed token is opened, and only as the workspace it was sealed for. Undefined when there is no install or it does not open. */
export async function teamBot(deps: { readonly store: InstallStore; readonly tokenKey: Uint8Array }, teamId: string): Promise<TeamBot | undefined> {
  if (!TEAM.test(teamId)) {
    return undefined;
  }
  const row = await deps.store.get(teamId);
  const sealed = row === undefined || row.teamId !== teamId ? undefined : decodeBase64url(row.botTokenCt);
  if (sealed === undefined || sealed.length <= IV_BYTES) {
    return undefined;
  }
  try {
    const opened = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: sealed.subarray(0, IV_BYTES), additionalData: encoder.encode(teamId) },
      await aesKey(deps.tokenKey),
      sealed.subarray(IV_BYTES),
    );
    return TeamBot.issue(teamId, new TextDecoder().decode(opened));
  } catch {
    return undefined;
  }
}

export type SlackFetch = (url: string, init: RequestInit) => Promise<Response>;

/** What Slack's Web API answers: `ok`, then either `error` or the method's fields. */
export type SlackAnswer = { readonly ok: boolean; readonly error?: string } & Readonly<Record<string, unknown>>;

async function callSlack(method: string, headers: Record<string, string>, body: string, send: SlackFetch): Promise<SlackAnswer> {
  if (!METHOD.test(method)) {
    throw new RangeError("not a Slack method name");
  }
  const response = await send(`${SLACK_API}${method}`, { method: "POST", headers, body, redirect: "error" });
  const parsed: unknown = response.ok ? await response.json().catch(() => undefined) : undefined;
  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && typeof Reflect.get(parsed, "ok") === "boolean") {
    return parsed as SlackAnswer;
  }
  return { ok: false, error: "bad_response" };
}

/** Calls a Web API method as a workspace's bot: the only call that carries a bot token, and it takes nothing but the `TeamBot`. */
export async function slackApi(bot: TeamBot, method: string, args: Readonly<Record<string, unknown>>, send: SlackFetch = fetch): Promise<SlackAnswer> {
  const token = TeamBot.tokenOf(bot);
  return callSlack(method, { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8" }, JSON.stringify(args), send);
}

/** `openid.connect.token`: Sign in with Slack's code, exchanged server-side with the app's client credentials. The answer's `id_token` is verified by `identity.ts`. */
export function exchangeIdentity(
  client: { readonly clientId: string; readonly clientSecret: string },
  code: string,
  redirectUri: string,
  send: SlackFetch = fetch,
): Promise<SlackAnswer> {
  const basic = btoa(`${client.clientId}:${client.clientSecret}`);
  return callSlack(
    "openid.connect.token",
    { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded" },
    new URLSearchParams({ code, redirect_uri: redirectUri, grant_type: "authorization_code" }).toString(),
    send,
  );
}

/** `oauth.v2.access`: the install's code, exchanged server-side with the app's client credentials. The answer holds the new token: the caller seals it and drops it. */
export function exchangeCode(
  client: { readonly clientId: string; readonly clientSecret: string },
  code: string,
  redirectUri: string,
  send: SlackFetch = fetch,
): Promise<SlackAnswer> {
  const basic = btoa(`${client.clientId}:${client.clientSecret}`);
  return callSlack(
    "oauth.v2.access",
    { authorization: `Basic ${basic}`, "content-type": "application/x-www-form-urlencoded" },
    new URLSearchParams({ code, redirect_uri: redirectUri }).toString(),
    send,
  );
}
