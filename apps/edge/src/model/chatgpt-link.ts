// The person's ChatGPT sign-in on your Sylo's side (client protocol, rules 940 to 943): one sealed row, `own_link`, in the person's own object, apart from
// the model record (whose saved connections hold keys) and from the Vault. It holds the client id OpenAI issued, this object's own host id, the access and
// refresh tokens and what the row on the Model screen shows (a masked account, the plan's name). Sealed to `core`; beside it in the clear only its version,
// when it was kept and whether ChatGPT signed Sylo out.
//
// A refresh runs in this object only, when a call is about to use the token, once at a time (a second caller waits on the first), and seals and saves the
// new refresh token before the new access token is used: OpenAI's refresh tokens rotate, and a rotated token lost to a crash would sign the person out.
// One refresh that fails for good signs Sylo out (rule 943); a failure of the network keeps the tokens. No token is in a frame, a log line or an error.
//
// A refresh, and a sign-out it brings, saves only to the row it started from: if the person removed ChatGPT or signed in again while OpenAI was answering,
// the answer is dropped (and its new refresh token revoked at OpenAI, best effort) rather than put back over what the person did since. A removal, or a
// sign-in replaced by another, revokes the refresh token it held at OpenAI the same way; none of it holds up the removal.

import { CHATGPT_CODE_URL, LINK_CODE_MS, type LinkReason, type LinkRoute, maskedAccount } from "@sylo/protocol/client/model";
import type { RecordContext } from "../sealed-store.ts";
import type { SyloKeys } from "../sylo-keys.ts";
import { ModelCallError } from "./errors.ts";
import type { FetchFn } from "./request.ts";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS own_link (
    provider TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    at INTEGER NOT NULL,
    signed_out INTEGER NOT NULL DEFAULT 0,
    sealed BLOB NOT NULL
  );
`;

/** OpenAI's sign-in host and the addresses on it (rule 941): constants, never an address from a frame. */
const ISSUER = "https://auth.openai.com";
/** The token endpoint of OpenAI's Sign in with ChatGPT (the `local` route) and the resource its tokens are for. */
const SIWC_TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`;
const SIWC_RESOURCE = "https://api.openai.com/v1";
/** The scope without which a sign-in does not allow plan use (rule 942). */
export const PLAN_USE_SCOPE = "chatgpt.tokens.use.direct";
/** The device-code route (rule 941): the Codex CLI's public client id and its endpoints. Only where the deployment allows the route. */
// biome-ignore lint/security/noSecrets: a public OAuth client id, published in OpenAI's open-source Codex CLI; not a secret.
const CODE_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const CODE_START_URL = `${ISSUER}/api/accounts/deviceauth/usercode`;
const CODE_POLL_URL = `${ISSUER}/api/accounts/deviceauth/token`;
const CODE_TOKEN_URL = `${ISSUER}/oauth/token`;
const CODE_REDIRECT = `${ISSUER}/deviceauth/callback`;
/** Where a refresh token is revoked (RFC 7009), beside each route's token endpoint. */
const SIWC_REVOKE_URL = `${ISSUER}/api/accounts/oauth/revoke`;
const CODE_REVOKE_URL = `${ISSUER}/oauth/revoke`;
/** A token is refreshed this long before it runs out, so no call starts on one about to. */
const REFRESH_EARLY_MS = 5 * 60_000;
/** The refusals that say a refresh token will never work again (OpenAI's Errors and recovery page). */
const TERMINAL: readonly string[] = Object.freeze([
  "invalid_grant",
  "invalid_refresh_token",
  "token_expired",
  "refresh_token_expired",
  "refresh_token_invalidated",
  "refresh_token_reused",
]);
/** Plans whose ChatGPT sign-in does not include use in another app (rule 944). */
const INELIGIBLE_PLANS: readonly string[] = Object.freeze(["free", "go", "guest"]);
const PLAN_NAMES: Readonly<Record<string, string>> = Object.freeze({
  plus: "Plus",
  pro: "Pro",
  team: "Business",
  business: "Business",
  enterprise: "Enterprise",
  edu: "Edu",
});

/** What the sealed row holds. */
export interface LinkRecord {
  readonly route: LinkRoute;
  readonly clientId: string;
  /** This object's own host id (OpenAI's `ext_agent_host_id`): made once, kept across sign-ins, never a device's. */
  readonly hostId: string;
  readonly accessToken?: string;
  readonly refreshToken?: string;
  readonly idToken?: string;
  readonly expiresAt: number;
  readonly scope: string;
  readonly account?: string;
  readonly plan?: string;
  /** The ChatGPT account id the device-code route names on each call. */
  readonly accountId?: string;
}

/** What the Model screen's row shows of the sign-in: never a token. */
export interface LinkView {
  readonly account?: string;
  readonly plan?: string;
  readonly signedOut: boolean;
}

export interface LinkHost {
  readonly storage: DurableObjectStorage;
  readonly keys: Pick<SyloKeys, "holds" | "seal" | "open">;
  readonly fetch: FetchFn;
  now(): number;
}

/** A sign-in that ended, for the device that started it (rule 941). */
export type LinkEnd = { readonly ok: true } | { readonly ok: false; readonly reason: LinkReason };

function context(version: number): RecordContext {
  return { use: "record", scope: "core", kind: "model-link", id: "chatgpt", version };
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** A JWT's claims, read without checking its signature: only for what a row shows and when the token runs out, never to trust who it is. */
export function claimsOf(token: string | undefined): Record<string, unknown> {
  const part = token?.split(".")[1];
  if (part === undefined) {
    return {};
  }
  try {
    const padded = part
      .replace(/-/g, "+")
      .replace(/_/g, "/")
      .padEnd(Math.ceil(part.length / 4) * 4, "=");
    return record(JSON.parse(atob(padded)));
  } catch {
    return {};
  }
}

/** The plan and account of a sign-in, from its ID token and access token: the masked email, the plan's name, the account id, whether the plan qualifies. */
function whoOf(idToken: string | undefined, accessToken: string): { account?: string; plan?: string; accountId?: string; eligible: boolean } {
  const id = claimsOf(idToken);
  const access = claimsOf(accessToken);
  const auth = record(id["https://api.openai.com/auth"] ?? access["https://api.openai.com/auth"]);
  const profile = record(access["https://api.openai.com/profile"]);
  const email = text(id.email) ?? text(profile.email);
  const planType = typeof auth.chatgpt_plan_type === "string" ? auth.chatgpt_plan_type.toLowerCase() : undefined;
  const account = email === undefined ? undefined : maskedAccount(email);
  const plan = planType === undefined ? undefined : PLAN_NAMES[planType];
  const accountId = typeof auth.chatgpt_account_id === "string" && /^[\w-]{1,100}$/.test(auth.chatgpt_account_id) ? auth.chatgpt_account_id : undefined;
  return {
    ...(account === undefined ? {} : { account }),
    ...(plan === undefined ? {} : { plan }),
    ...(accountId === undefined ? {} : { accountId }),
    eligible: planType === undefined || !INELIGIBLE_PLANS.includes(planType),
  };
}

/** When a token runs out: its `exp`, else what the sign-in said, else an hour. */
function expiryOf(accessToken: string, expiresIn: number | undefined, now: number): number {
  const exp = claimsOf(accessToken).exp;
  if (typeof exp === "number" && Number.isFinite(exp)) {
    return exp * 1000;
  }
  return now + (expiresIn ?? 3600) * 1000;
}

function form(fields: Record<string, string>): RequestInit {
  return { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString(), redirect: "manual" };
}

function json(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), redirect: "manual" };
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    return record(await response.json());
  } catch {
    return {};
  }
}

/** The person's ChatGPT sign-in, as one object's instance holds it. */
export class ChatGptLink {
  readonly #host: LinkHost;
  readonly #sql: SqlStorage;
  /** The refresh running now, which a second caller waits on (single flight): in this object's memory only. */
  #refreshing: Promise<string> | undefined;
  #opened: { readonly version: number; readonly link: LinkRecord } | undefined;
  /** The device-code sign-ins waiting, by the op that started them: in memory only, so a code is never stored. */
  readonly #waiting = new Map<string, { readonly stop: AbortController }>();
  /**
   * How many sign-ins were made in this object (a refresh is not one). A refresh, or a code, that began under an earlier count is out of date whatever
   * version the row stands at now: a removal followed by a new sign-in puts the version back to 1.
   */
  #epoch = 0;
  /**
   * A refresh OpenAI answered that could not be sealed (the keys went in that moment): held here, in this object's memory only and never stored, until
   * the next call seals it, so the rotated refresh token is not lost and the spent one is not sent again. A removal clears it.
   */
  #unsealed: { readonly link: LinkRecord; readonly version: number; readonly epoch: number } | undefined;

  constructor(host: LinkHost) {
    this.#host = host;
    this.#sql = host.storage.sql;
    this.#sql.exec(SCHEMA);
  }

  /** How many sign-ins were made in this object (a refresh is not one): a check that began under one and ends under another was of a sign-in that is gone. */
  get signIns(): number {
    return this.#epoch;
  }

  /** The sign-in as kept, or undefined when there is none or the keys that open it aren't held. */
  open(): LinkRecord | undefined {
    const row = this.#sql.exec("SELECT version, sealed FROM own_link WHERE provider = 'chatgpt'").toArray()[0];
    if (row === undefined || !this.#host.keys.holds("core") || !(row.sealed instanceof ArrayBuffer)) {
      return undefined;
    }
    const version = Number(row.version);
    if (this.#opened?.version === version) {
      return this.#opened.link;
    }
    try {
      const link = JSON.parse(new TextDecoder().decode(this.#host.keys.open(context(version), new Uint8Array(row.sealed)))) as LinkRecord;
      this.#opened = { version, link };
      return link;
    } catch {
      return undefined;
    }
  }

  /** Whether a sign-in is kept that can make a call: it has tokens and ChatGPT has not signed Sylo out. */
  holds(): boolean {
    const link = this.open();
    return link?.accessToken !== undefined && link.refreshToken !== undefined && !this.signedOut();
  }

  /** Whether ChatGPT signed Sylo out (rule 943): from the clear column, so it reads with no keys held. */
  signedOut(): boolean {
    const row = this.#sql.exec("SELECT signed_out FROM own_link WHERE provider = 'chatgpt'").toArray()[0];
    return row !== undefined && Number(row.signed_out) === 1;
  }

  view(): LinkView | undefined {
    const link = this.open();
    if (link === undefined) {
      return undefined;
    }
    return {
      ...(link.account === undefined ? {} : { account: link.account }),
      ...(link.plan === undefined ? {} : { plan: link.plan }),
      signedOut: this.signedOut(),
    };
  }

  /** The route a kept sign-in was made by, which names the address its calls go to. */
  route(): LinkRoute | undefined {
    return this.open()?.route;
  }

  /** The headers a call carries beyond the token: the account id, on the device-code route. */
  extraHeaders(): [string, string][] {
    const link = this.open();
    return link?.route === "code" && link.accountId !== undefined ? [["chatgpt-account-id", link.accountId]] : [];
  }

  /**
   * The access token for a call (rule 943): the kept one while it has more than five minutes left, else a fresh one. `force` refreshes whatever is left,
   * for the one retry after a 401. Throws a `ModelCallError` of kind `signed_out` when there is nothing to refresh or a refresh fails for good, and of kind
   * `down` when OpenAI can't be reached (the tokens are kept).
   */
  async token(force = false): Promise<string> {
    this.#flush();
    const link = this.open();
    if (link?.accessToken === undefined || link.refreshToken === undefined || this.signedOut()) {
      throw signedOutError();
    }
    if (!force && link.expiresAt - this.#host.now() > REFRESH_EARLY_MS) {
      return link.accessToken;
    }
    const from = { version: this.#opened?.version ?? 0, epoch: this.#epoch };
    this.#refreshing ??= this.#refresh(link, from).finally(() => {
      this.#refreshing = undefined;
    });
    return this.#refreshing;
  }

  /** The access token of the sign-in kept now, for a refresh that found it replaced meanwhile; signed out when there is none. */
  #current(): string {
    const link = this.open();
    if (link?.accessToken === undefined || link.refreshToken === undefined || this.signedOut()) {
      throw signedOutError();
    }
    return link.accessToken;
  }

  /** Seals a refresh the keys went before, once they are back. A save it finds out of date is dropped and its refresh token revoked. */
  #flush(): void {
    const held = this.#unsealed;
    if (held === undefined) {
      return;
    }
    let saved: "kept" | "stale";
    try {
      saved = this.#save(held.link, false, held);
    } catch (error) {
      throw unsavedError(error);
    }
    this.#unsealed = undefined;
    if (saved === "stale") {
      this.#revoke(held.link);
    }
  }

  async #refresh(link: LinkRecord, from: Started): Promise<string> {
    const fields: Record<string, string> = { grant_type: "refresh_token", client_id: link.clientId, refresh_token: link.refreshToken ?? "" };
    if (link.route === "local") {
      fields.resource = SIWC_RESOURCE;
    }
    const response = await this.#host
      .fetch(link.route === "local" ? SIWC_TOKEN_URL : CODE_TOKEN_URL, form(fields))
      .catch(
        (error: unknown) => new ModelCallError("network", "Your ChatGPT sign-in couldn't be refreshed", { retryable: true, problem: "down", cause: error }),
      );
    if (response instanceof ModelCallError) {
      throw response;
    }
    const body = await readJson(response);
    if (!response.ok) {
      if (TERMINAL.includes(refusalCode(body)) || response.status === 401) {
        // Signed out only if the row is still the one this refresh began from: a sign-in made since is not the one OpenAI refused.
        if (this.#signOut(link, from) === "stale") {
          return this.#current();
        }
        throw signedOutError();
      }
      throw new ModelCallError("http", `Your ChatGPT sign-in couldn't be refreshed (HTTP ${response.status})`, {
        status: response.status,
        retryable: response.status >= 500,
        problem: "down",
      });
    }
    const fresh = refreshed(link, body, this.#host.now());
    if (fresh?.accessToken === undefined) {
      throw new ModelCallError("http", "Your ChatGPT sign-in refresh had no token", { retryable: true, problem: "down" });
    }
    // Sealed and saved before the new access token is handed out: the old refresh token is spent the moment OpenAI answered. If the keys went in that
    // moment it is held in memory until they are back, and this call fails as `down`.
    let saved: "kept" | "stale";
    try {
      saved = this.#save(fresh, false, from);
    } catch (error) {
      this.#unsealed = { link: fresh, ...from };
      throw unsavedError(error);
    }
    if (saved === "stale") {
      // The person removed ChatGPT, or signed in again, while OpenAI answered: what they did stands, and the refresh token made now is no one's.
      this.#revoke(fresh);
      return this.#current();
    }
    return fresh.accessToken;
  }

  /** ChatGPT signed Sylo out (rule 943): the tokens go, the client id and host id stay so the next sign-in names the same registration. */
  #signOut(link: LinkRecord, from: Started): "kept" | "stale" {
    const { accessToken: _a, refreshToken: _r, ...kept } = link;
    try {
      return this.#save(kept, true, from);
    } catch {
      // The keys went: the row stays as it was, and the next refresh finds the same refusal.
      return "kept";
    }
  }

  /** Saves `link` only if the row is still the one a refresh began from (same version, no sign-in or removal since). */
  #save(link: LinkRecord, signedOut: boolean, from: Started): "kept" | "stale" {
    const version = this.#rowVersion();
    if (version === undefined || version !== from.version || this.#epoch !== from.epoch) {
      return "stale";
    }
    this.#put(link, signedOut, version + 1);
    return "kept";
  }

  /** A sign-in a person made: it replaces whatever is kept, and the refresh token it replaces is revoked at OpenAI. */
  #keep(link: LinkRecord): void {
    const previous = this.open();
    this.#put(link, false, (this.#rowVersion() ?? 0) + 1);
    this.#epoch += 1;
    this.#unsealed = undefined;
    if (previous?.refreshToken !== undefined && previous.refreshToken !== link.refreshToken) {
      this.#revoke(previous);
    }
  }

  #rowVersion(): number | undefined {
    const row = this.#sql.exec("SELECT version FROM own_link WHERE provider = 'chatgpt'").toArray()[0];
    return row === undefined ? undefined : Number(row.version);
  }

  #put(link: LinkRecord, signedOut: boolean, version: number): void {
    const sealed = this.#host.keys.seal(context(version), new TextEncoder().encode(JSON.stringify(link)));
    this.#sql.exec(
      `INSERT INTO own_link (provider, version, at, signed_out, sealed) VALUES ('chatgpt', ?, ?, ?, ?)
       ON CONFLICT (provider) DO UPDATE SET version = excluded.version, at = excluded.at, signed_out = excluded.signed_out, sealed = excluded.sealed`,
      version,
      this.#host.now(),
      signedOut ? 1 : 0,
      sealed.slice().buffer,
    );
    this.#opened = { version, link };
  }

  /** This object's host id: the kept one, else a new one, made once. */
  #hostId(): string {
    return this.open()?.hostId ?? `urn:uuid:${crypto.randomUUID()}`;
  }

  /**
   * A sign-in a device ran on its own loopback address (rule 942): checked for plan use and against OpenAI before it is kept. The device's host id is not
   * taken: this object keeps its own, as OpenAI's guidance for a sign-in moved to a server says.
   */
  async give(frame: { clientId: string; accessToken: string; refreshToken: string; idToken?: string; scope: string; expiresIn?: number }): Promise<LinkEnd> {
    if (!frame.scope.split(" ").includes(PLAN_USE_SCOPE)) {
      return { ok: false, reason: "no_plan_use" };
    }
    if (frame.clientId === "dynamic_agent_client") {
      return { ok: false, reason: "bad_sign_in" };
    }
    const who = whoOf(frame.idToken, frame.accessToken);
    if (!who.eligible) {
      return { ok: false, reason: "not_eligible" };
    }
    const tried = await this.#tryToken(frame.accessToken);
    if (tried !== undefined) {
      return { ok: false, reason: tried };
    }
    const now = this.#host.now();
    this.#keep({
      route: "local",
      clientId: frame.clientId,
      hostId: this.#hostId(),
      accessToken: frame.accessToken,
      refreshToken: frame.refreshToken,
      ...(frame.idToken === undefined ? {} : { idToken: frame.idToken }),
      expiresAt: expiryOf(frame.accessToken, frame.expiresIn, now),
      scope: frame.scope,
      ...(who.account === undefined ? {} : { account: who.account }),
      ...(who.plan === undefined ? {} : { plan: who.plan }),
    });
    return { ok: true };
  }

  /** One list of the models the token runs, which proves it before it is kept: a refusal reads as the sign-in's trouble. */
  async #tryToken(accessToken: string): Promise<LinkReason | undefined> {
    let response: Response;
    try {
      response = await this.#host.fetch(`${SIWC_RESOURCE}/models`, { method: "GET", headers: { authorization: `Bearer ${accessToken}` }, redirect: "manual" });
    } catch {
      return "provider_down";
    }
    await response.body?.cancel();
    if (response.ok) {
      return undefined;
    }
    if (response.status === 401) {
      return "bad_sign_in";
    }
    if (response.status === 403) {
      return "not_eligible";
    }
    return "provider_down";
  }

  /**
   * Starts a device-code sign-in (rule 941): OpenAI's code for the device to show, then a wait on it in this object, told through `onEnd` once. Only where
   * the deployment allows the `code` route.
   */
  async startCode(opId: string, onEnd: (end: LinkEnd) => void): Promise<{ code: string; expiresAt: number } | LinkReason> {
    if (this.#waiting.size >= 3) {
      return "busy";
    }
    let response: Response;
    try {
      response = await this.#host.fetch(CODE_START_URL, json({ client_id: CODE_CLIENT_ID }));
    } catch {
      return "provider_down";
    }
    const body = await readJson(response);
    const deviceAuthId = typeof body.device_auth_id === "string" ? body.device_auth_id : undefined;
    const code = typeof body.user_code === "string" ? body.user_code : undefined;
    if (!response.ok || deviceAuthId === undefined || code === undefined || !/^[A-Z0-9]{3,6}-[A-Z0-9]{3,6}$/.test(code)) {
      return "provider_down";
    }
    const interval = Math.min(Math.max(Number(body.interval) || 5, 1), 30) * 1000;
    const expiresAt = this.#host.now() + LINK_CODE_MS;
    const stop = new AbortController();
    this.#waiting.set(opId, { stop });
    void this.#waitOn(deviceAuthId, code, interval, expiresAt, stop.signal, this.#epoch)
      .catch((): LinkEnd => ({ ok: false, reason: "unavailable" }))
      .then((end) => {
        this.#waiting.delete(opId);
        onEnd(end);
      });
    return { code, expiresAt };
  }

  /** Stops a device-code sign-in a device started: true when one was waiting. */
  cancel(opId: string): boolean {
    const waiting = this.#waiting.get(opId);
    waiting?.stop.abort();
    return waiting !== undefined;
  }

  async #waitOn(deviceAuthId: string, code: string, interval: number, expiresAt: number, signal: AbortSignal, epoch: number): Promise<LinkEnd> {
    while (this.#host.now() < expiresAt) {
      await pause(interval, signal);
      if (signal.aborted) {
        return { ok: false, reason: "cancelled" };
      }
      let response: Response;
      try {
        response = await this.#host.fetch(CODE_POLL_URL, json({ device_auth_id: deviceAuthId, user_code: code }));
      } catch {
        continue;
      }
      if (response.status === 403 || response.status === 404) {
        await response.body?.cancel();
        continue;
      }
      const body = await readJson(response);
      // A cancel or a removal that came while OpenAI answered ends the wait here, approved or not: nothing is kept for a sign-in the person stopped.
      if (signal.aborted) {
        return { ok: false, reason: "cancelled" };
      }
      if (!response.ok) {
        return { ok: false, reason: body.error === "access_denied" ? "denied" : "provider_down" };
      }
      return this.#exchange(body, signal, epoch);
    }
    return { ok: false, reason: "expired" };
  }

  async #exchange(approved: Record<string, unknown>, signal: AbortSignal, epoch: number): Promise<LinkEnd> {
    const authCode = text(approved.authorization_code);
    const verifier = text(approved.code_verifier);
    if (authCode === undefined || verifier === undefined) {
      return { ok: false, reason: "provider_down" };
    }
    let response: Response;
    try {
      response = await this.#host.fetch(
        CODE_TOKEN_URL,
        form({ grant_type: "authorization_code", code: authCode, redirect_uri: CODE_REDIRECT, client_id: CODE_CLIENT_ID, code_verifier: verifier }),
      );
    } catch {
      return { ok: false, reason: "provider_down" };
    }
    const body = await readJson(response);
    const made = response.ok ? codeRecord(body, this.#hostId(), this.#host.now()) : undefined;
    if (made === undefined) {
      return { ok: false, reason: "provider_down" };
    }
    if (made === "not_eligible") {
      return { ok: false, reason: "not_eligible" };
    }
    // Nothing waits between this check and the save: a cancel or removal that came while OpenAI answered, or a sign-in a device handed over since, wins.
    if (signal.aborted || this.#epoch !== epoch) {
      this.#revoke(made);
      return { ok: false, reason: "cancelled" };
    }
    this.#keep(made);
    return { ok: true };
  }

  /**
   * The person removed the connection, or the account went: the sign-in goes, any wait stops, and a refresh in flight finds the row gone and drops its
   * answer. The refresh token it held is revoked at OpenAI, best effort, without holding the removal up.
   */
  forget(): void {
    const previous = this.open();
    const unsealed = this.#unsealed;
    for (const waiting of this.#waiting.values()) {
      waiting.stop.abort();
    }
    this.#waiting.clear();
    this.#sql.exec("DELETE FROM own_link");
    this.#opened = undefined;
    this.#unsealed = undefined;
    if (previous !== undefined) {
      this.#revoke(previous);
    }
    if (unsealed !== undefined) {
      this.#revoke(unsealed.link);
    }
  }

  /**
   * Revokes a refresh token at OpenAI (RFC 7009), best effort: nothing waits on it, and a failure is not told to anyone. The token goes in this one request
   * to OpenAI's host and nowhere else.
   */
  #revoke(link: Pick<LinkRecord, "route" | "clientId" | "refreshToken">): void {
    if (link.refreshToken === undefined) {
      return;
    }
    const fields = { token: link.refreshToken, token_type_hint: "refresh_token", client_id: link.clientId };
    try {
      this.#host
        .fetch(link.route === "local" ? SIWC_REVOKE_URL : CODE_REVOKE_URL, link.route === "local" ? form(fields) : json(fields))
        .then(
          (response) => response.body?.cancel(),
          () => undefined,
        )
        .catch(() => undefined);
    } catch {
      // A fetch that throws at once is the same as one that fails.
    }
  }

  /** The keys went: nothing opened stays in memory. A wait on a code goes on; its end is kept once keys are held again. */
  dropped(): void {
    this.#opened = undefined;
  }
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** The code of a refused refresh: OAuth's `error`, or an `error` object's `code`. */
function refusalCode(body: Record<string, unknown>): string {
  return text(body.error) ?? text(record(body.error).code) ?? "";
}

/** The record after a refresh OpenAI answered: the rotated tokens and their end; undefined when the answer has no access token. */
function refreshed(link: LinkRecord, body: Record<string, unknown>, now: number): LinkRecord | undefined {
  const accessToken = text(body.access_token);
  if (accessToken === undefined) {
    return undefined;
  }
  const idToken = text(body.id_token);
  return {
    ...link,
    accessToken,
    refreshToken: text(body.refresh_token) ?? link.refreshToken ?? "",
    ...(idToken === undefined ? {} : { idToken }),
    expiresAt: expiryOf(accessToken, typeof body.expires_in === "number" ? body.expires_in : undefined, now),
    scope: text(body.scope) ?? link.scope,
  };
}

/** The record a device-code sign-in makes from OpenAI's token answer, `not_eligible` for a plan that doesn't include this, undefined for an answer short of tokens. */
function codeRecord(body: Record<string, unknown>, hostId: string, now: number): LinkRecord | "not_eligible" | undefined {
  const accessToken = text(body.access_token);
  const refreshToken = text(body.refresh_token);
  if (accessToken === undefined || refreshToken === undefined) {
    return undefined;
  }
  const idToken = text(body.id_token);
  const who = whoOf(idToken, accessToken);
  if (!who.eligible) {
    return "not_eligible";
  }
  return {
    route: "code",
    clientId: CODE_CLIENT_ID,
    hostId,
    accessToken,
    refreshToken,
    ...(idToken === undefined ? {} : { idToken }),
    expiresAt: expiryOf(accessToken, typeof body.expires_in === "number" ? body.expires_in : undefined, now),
    scope: text(body.scope) ?? "",
    ...(who.account === undefined ? {} : { account: who.account }),
    ...(who.plan === undefined ? {} : { plan: who.plan }),
    ...(who.accountId === undefined ? {} : { accountId: who.accountId }),
  };
}

/** Where a refresh began: the row's version and the sign-in count then. */
interface Started {
  readonly version: number;
  readonly epoch: number;
}

/** A refresh OpenAI answered that could not be saved now (the keys went): the tokens are kept in memory, and the call is `down`, to be tried again. */
function unsavedError(cause: unknown): ModelCallError {
  return new ModelCallError("network", "Your ChatGPT sign-in couldn't be saved just now", { retryable: true, problem: "down", cause });
}

function signedOutError(): ModelCallError {
  return new ModelCallError("http", "ChatGPT signed Sylo out", { status: 401, problem: "signed_out" });
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/** The page a device code is entered on, re-exported for the frame that names it. */
export const CODE_PAGE = CHATGPT_CODE_URL;
