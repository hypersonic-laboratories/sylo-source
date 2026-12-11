// A provider for the tests, so no test reaches a real one: its definition, and its authorization server and API in memory. It checks what a real
// one would (the client's credentials, the redirect URI, PKCE, a code used once, bearer tokens) and hands out tokens that are canaries, so a test
// can look for them wherever they must never be. It stands in for a real provider too, such as Gmail, given that provider's definition, a test
// client, and an API to answer with.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { idTokenAccount } from "./account.ts";
import { pkceChallenge } from "./consent.ts";
import type { ExchangeAnswer, ProviderDefinition } from "./definition.ts";
import type { ConnectorEntry } from "./entry.ts";
import { parseForm } from "./form.ts";

export const FAKE_ORIGIN = "https://auth.example.com";
export const FAKE_API = "https://api.example.com";

/** A provider like Gmail, serving `mail`, at addresses no network has. */
export const FAKE_PROVIDER: ProviderDefinition = Object.freeze({
  id: "example-mail",
  name: "Example Mail",
  namespaces: ["mail"],
  client: "confidential",
  pkce: true,
  authorize: `${FAKE_ORIGIN}/authorize`,
  token: `${FAKE_ORIGIN}/token`,
  revoke: `${FAKE_ORIGIN}/revoke`,
  scopes: { read: ["openid", "mail.read"], draft: ["openid", "mail.read", "mail.draft"], act: ["openid", "mail.read", "mail.draft", "mail.send"] },
  params: [["access_type", "offline"]],
  refresh: "standard",
  api: [FAKE_API],
  account: async (answer: ExchangeAnswer) => idTokenAccount(answer),
} as const);

/** The fake provider as a connector of both backends: our own client, and Composio on our own app inside it, by the proxy. */
export const FAKE_CONNECTOR: ConnectorEntry = Object.freeze({
  id: FAKE_PROVIDER.id,
  name: FAKE_PROVIDER.name,
  serves: FAKE_PROVIDER.namespaces,
  native: FAKE_PROVIDER,
  composio: {
    toolkit: "example_mail",
    version: "20261001_00",
    auth: "own",
    levels: ["read", "draft", "act"],
    via: { kind: "proxy", api: [FAKE_API], identity: { url: `${FAKE_API}/v1/me`, subject: "id", label: "email" } },
  },
} as const);

/** The client the tests' edge holds for the fake provider: its `<ID>_CLIENT_ID` and `<ID>_CLIENT_SECRET`. */
export const FAKE_CLIENT = Object.freeze({ clientId: "example-client.apps.example.com", clientSecret: "fake-secret-7d1c" });

/** The client the tests' edge holds for Gmail, which only a fake Google takes: `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET`. */
export const FAKE_GMAIL_CLIENT = Object.freeze({ clientId: "gmail-client.apps.example.com", clientSecret: "fake-gmail-secret-2a6f" });

/** A request for the provider's API that carried a good bearer token: the account it's for, by subject, and the scopes it was granted. */
export interface FakeApiRequest {
  readonly url: string;
  readonly method: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  readonly subject: string;
  readonly scopes: readonly string[];
}

/** What the provider's API answers: a status, a JSON body, and any response headers (Slack's `x-oauth-scopes`). */
export interface FakeApiAnswer {
  readonly status: number;
  readonly json: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface FakeServerOptions {
  /** The provider's clock. */
  readonly now?: () => number;
  /** The provider it stands in for: its endpoints and `api` origins. The fake provider when absent. */
  readonly definition?: ProviderDefinition;
  /** The only client its token endpoint takes. `FAKE_CLIENT` when absent. */
  readonly client?: { readonly clientId: string; readonly clientSecret: string };
  /** Answers a request for the API whose token is good; when absent, an answer naming the account and the path asked for. */
  readonly api?: (request: FakeApiRequest) => FakeApiAnswer | Promise<FakeApiAnswer>;
}

/** A request as the fake took it, without its tokens: what a test checks was asked. */
export interface FakeRequest {
  readonly url: string;
  readonly method: string;
  /** A form's names, the token request's grant among them. */
  readonly names: readonly string[];
  readonly grant?: string;
}

interface Pending {
  readonly redirect: string;
  readonly challenge: string | undefined;
  readonly scopes: readonly string[];
}

interface Grant {
  readonly subject: string;
  readonly scopes: readonly string[];
}

interface Access extends Grant {
  readonly expires: number;
}

export interface FakeAnswer {
  readonly status: number;
  readonly headers: { forEach(callback: (value: string, name: string) => void): void };
  readonly body: { getReader(): FakeReader } | null;
  text(): Promise<string>;
}

interface FakeReader {
  read(): Promise<{ readonly done: false; readonly value: Uint8Array } | { readonly done: true; readonly value?: undefined }>;
  cancel(): Promise<void>;
}

/** What the person does on the fake's consent page. */
export type FakeConsent =
  | { readonly kind: "allow"; readonly email?: string; readonly subject?: string; readonly grant?: readonly string[] }
  | { readonly kind: "deny" };

export class FakeProviderServer {
  readonly requests: FakeRequest[] = [];
  /** The tokens revoked, refresh or access. */
  readonly revoked: string[] = [];
  /** While set, the token endpoint answers 503 to a renewal: the provider is down. */
  renewalsDown: boolean = false;
  /** While set, a renewal answers a new refresh token and spends the one it was given, as a provider that rotates them does. */
  rotateRefresh: boolean = false;
  /** With `rotateRefresh`, how long (by the provider's clock) a spent refresh token still gets the answer it got, in milliseconds; past it, the grant is dead. */
  graceMs: number = 0;
  /** The next this many answers of the token endpoint are lost on the way, after the provider acted on the request. */
  dropAnswers: number = 0;
  /** While set, the token endpoint refuses the client whatever it sends: a secret that expired, or a client deleted at the provider. */
  refuseClient: boolean = false;
  /** Spells the scopes an answer grants, as a provider that doesn't write them as the definition lists them does. */
  scopeAnswer: ((scopes: readonly string[]) => readonly string[]) | undefined;
  /** The clients that proved themselves at the token endpoint, as `id` and which of `form` and `basic` carried them: what a test checks. */
  readonly authentications: { readonly id: string; readonly by: "form" | "basic" }[] = [];
  /** Every token the fake ever issued: what must never show up anywhere else. */
  readonly issued: string[] = [];
  readonly #codes = new Map<string, Pending & Grant>();
  readonly #refresh = new Map<string, Grant>();
  readonly #spent = new Map<string, { readonly at: number; readonly access: string; readonly grant: Grant }>();
  readonly #access = new Map<string, Access>();
  readonly #emails = new Map<string, string>();
  readonly #now: () => number;
  readonly #definition: ProviderDefinition;
  readonly #client: { readonly clientId: string; readonly clientSecret: string };
  readonly #api: ((request: FakeApiRequest) => FakeApiAnswer | Promise<FakeApiAnswer>) | undefined;
  #count = 0;
  /** The lifetime of the access tokens it issues, in seconds. */
  accessLifetime = 3600;

  constructor(options: FakeServerOptions = {}) {
    this.#now = options.now ?? Date.now;
    this.#definition = options.definition ?? FAKE_PROVIDER;
    this.#client = options.client ?? FAKE_CLIENT;
    this.#api = options.api;
  }

  /**
   * The person on the consent page `url`: allowed, the browser goes to the redirect URI with a code and the state; refused, with
   * `error=access_denied`. Answers the query the provider would write, which the callback takes.
   */
  async consent(url: string, consent: FakeConsent = { kind: "allow" }): Promise<{ readonly redirect: string; readonly query: string }> {
    const params = new Map(parseForm(url.slice(url.indexOf("?") + 1)));
    const redirect = params.get("redirect_uri") ?? "";
    const state = params.get("state") ?? "";
    if (consent.kind === "deny") {
      return { redirect, query: `error=access_denied&state=${encodeURIComponent(state)}` };
    }
    const code = this.#mint("code");
    const asked = (params.get("scope") ?? "").split(this.#definition.scopeSeparator ?? " ");
    this.#codes.set(code, {
      redirect,
      challenge: params.get("code_challenge"),
      scopes: consent.grant ?? asked,
      subject: consent.subject ?? "subject-1",
    });
    this.#emails.set(code, consent.email ?? "ana@example.com");
    return { redirect, query: `state=${encodeURIComponent(state)}&code=${encodeURIComponent(code)}` };
  }

  /** Takes a request for its addresses, as the platform's fetch would hand it on. */
  readonly fetch = async (
    url: string,
    init: { readonly method: string; readonly headers?: Readonly<Record<string, string>>; readonly body?: string | Uint8Array },
  ): Promise<FakeAnswer> => {
    const form = typeof init.body === "string" ? parseForm(init.body) : [];
    const fields = new Map(form);
    const grant = fields.get("grant_type");
    this.requests.push({ url, method: init.method, names: form.map(([name]) => name), ...(grant === undefined ? {} : { grant }) });
    if (url === this.#definition.token) {
      const answer = await this.#token(fields, init.headers);
      if (this.dropAnswers > 0) {
        this.dropAnswers -= 1;
        throw new Error("connection lost");
      }
      return answer;
    }
    if (url === this.#definition.revoke) {
      return this.#revoke(fields, init.headers);
    }
    if (this.#definition.api.some((origin) => url.startsWith(`${origin}/`))) {
      return this.#answerApi(url, init);
    }
    return reply(404, { error: "not_found" });
  };

  /** Expires every access token it issued, as time passing would. */
  expireAccess(): void {
    for (const [token, entry] of this.#access) {
      this.#access.set(token, { ...entry, expires: 0 });
    }
  }

  /** Forgets every refresh token, as a person revoking the grant at the provider would: the next renewal is `invalid_grant`. */
  revokeAll(): void {
    this.#refresh.clear();
  }

  /** An access token for `subject` with `scopes`, as a consent and exchange elsewhere would have given: what a broker holding a grant sends. */
  grant(subject: string, scopes: readonly string[]): string {
    const access = this.#mint("access");
    this.#access.set(access, { expires: this.#now() + this.accessLifetime * 1000, subject, scopes });
    return access;
  }

  /** The client that proved itself, by the form or by HTTP Basic as the definition says; undefined when it didn't (RFC 6749 section 2.3.1). */
  #authenticated(fields: ReadonlyMap<string, string>, headers: Readonly<Record<string, string>> | undefined): boolean {
    if (this.#definition.tokenAuth !== "basic") {
      const proved = fields.get("client_id") === this.#client.clientId && fields.get("client_secret") === this.#client.clientSecret;
      if (proved) {
        this.authentications.push({ id: this.#client.clientId, by: "form" });
      }
      return proved;
    }
    const header = Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === "authorization")?.[1] ?? "";
    const decode = (text: string): string => decodeURIComponent(text.replaceAll("+", " "));
    const [id = "", secret = ""] = header.startsWith("Basic ") ? atob(header.slice(6)).split(":") : [];
    // Basic carries the client alone: a secret or id also in the form is a client that didn't follow the definition.
    const proved =
      decode(id) === this.#client.clientId && decode(secret) === this.#client.clientSecret && !fields.has("client_secret") && !fields.has("client_id");
    if (proved) {
      this.authentications.push({ id: this.#client.clientId, by: "basic" });
    }
    return proved;
  }

  #token(fields: ReadonlyMap<string, string>, headers: Readonly<Record<string, string>> | undefined): Promise<FakeAnswer> | FakeAnswer {
    if (this.refuseClient || !this.#authenticated(fields, headers)) {
      return reply(401, { error: "invalid_client" });
    }
    switch (fields.get("grant_type")) {
      case "authorization_code":
        return this.#exchange(fields);
      case "refresh_token":
        return this.#renew(fields);
      default:
        return reply(400, { error: "unsupported_grant_type" });
    }
  }

  async #exchange(fields: ReadonlyMap<string, string>): Promise<FakeAnswer> {
    const code = fields.get("code") ?? "";
    const pending = this.#codes.get(code);
    this.#codes.delete(code);
    const verifier = fields.get("code_verifier");
    const proved = pending?.challenge === undefined || (verifier !== undefined && (await pkceChallenge(verifier)) === pending.challenge);
    if (pending === undefined || pending.redirect !== fields.get("redirect_uri") || !proved) {
      return reply(400, { error: "invalid_grant" });
    }
    return this.#issue(pending, "exchange", this.#emails.get(code) ?? "ana@example.com");
  }

  #renew(fields: ReadonlyMap<string, string>): FakeAnswer {
    if (this.renewalsDown) {
      return reply(503, { error: "temporarily_unavailable" });
    }
    const given = fields.get("refresh_token") ?? "";
    const grant = this.#refresh.get(given);
    if (grant === undefined) {
      const spent = this.#spent.get(given);
      // A spent refresh token inside the grace gets what it got before; after it the whole grant is gone, as a replay ends it at a provider that says so.
      if (spent !== undefined && this.#now() - spent.at <= this.graceMs) {
        return this.#answer(spent.grant, spent.access, undefined);
      }
      if (spent !== undefined) {
        this.#refresh.clear();
      }
      return this.#dead();
    }
    if (!this.rotateRefresh) {
      return this.#issue(grant, "renew");
    }
    this.#refresh.delete(given);
    return this.#issue(grant, "rotate", undefined, given);
  }

  /** What the token endpoint answers a refresh token it won't take: the definition's own dead answer, or `invalid_grant` with `400`. */
  #dead(): FakeAnswer {
    const { statuses, errors } = this.#definition.deadGrant ?? { statuses: [400], errors: ["invalid_grant"] };
    const [status = 400] = statuses;
    const [error = "invalid_grant"] = errors;
    return reply(status, { error });
  }

  #issue(grant: Grant, kind: "exchange" | "renew" | "rotate", email = "ana@example.com", spends?: string): FakeAnswer {
    const access = this.#mint("access");
    if (spends !== undefined) {
      this.#spent.set(spends, { at: this.#now(), access, grant });
    }
    this.#access.set(access, { expires: this.#now() + this.accessLifetime * 1000, subject: grant.subject, scopes: grant.scopes });
    const refresh = kind === "renew" ? undefined : this.#mint("refresh");
    if (refresh !== undefined) {
      this.#refresh.set(refresh, grant);
    }
    return this.#answer(grant, access, refresh, kind === "exchange" ? email : undefined);
  }

  #answer(grant: Grant, access: string, refresh: string | undefined, idTokenEmail?: string): FakeAnswer {
    const claims =
      idTokenEmail === undefined ? undefined : encodeBase64url(new TextEncoder().encode(JSON.stringify({ sub: grant.subject, email: idTokenEmail })));
    return reply(200, {
      access_token: access,
      token_type: "Bearer",
      expires_in: this.accessLifetime,
      scope: (this.scopeAnswer?.(grant.scopes) ?? grant.scopes).join(this.#definition.scopeSeparator ?? " "),
      ...(refresh === undefined ? {} : { refresh_token: refresh }),
      ...(claims === undefined ? {} : { id_token: `e30.${claims}.c2ln` }),
    });
  }

  #revoke(fields: ReadonlyMap<string, string>, headers: Readonly<Record<string, string>> | undefined): FakeAnswer {
    if (this.#definition.tokenAuth === "basic" && !this.#authenticated(fields, headers)) {
      return reply(401, { error: "invalid_client" });
    }
    const token = fields.get("token") ?? "";
    this.revoked.push(token);
    this.#refresh.delete(token);
    this.#access.delete(token);
    return reply(200, {});
  }

  async #answerApi(
    url: string,
    init: { readonly method: string; readonly headers?: Readonly<Record<string, string>>; readonly body?: string | Uint8Array },
  ): Promise<FakeAnswer> {
    const bearer = Object.entries(init.headers ?? {}).find(([name]) => name.toLowerCase() === "authorization")?.[1] ?? "";
    const entry = this.#access.get(bearer.replace(/^Bearer /, ""));
    if (entry === undefined || entry.expires <= this.#now()) {
      return reply(401, { error: "invalid_token" });
    }
    if (this.#api === undefined) {
      // An answer that names the account and the path asked for, never the token.
      const path = url.slice(url.indexOf("/", "https://".length)).split("?")[0];
      return reply(200, { subject: entry.subject, path, messages: [{ id: "m1", subject: "Lunch on Friday" }] });
    }
    const request = {
      url,
      method: init.method,
      subject: entry.subject,
      scopes: entry.scopes,
      ...(init.headers === undefined ? {} : { headers: init.headers }),
      ...(init.body === undefined ? {} : { body: init.body }),
    };
    const answer = await this.#api(request);
    return reply(answer.status, answer.json, answer.headers);
  }

  #mint(kind: string): string {
    this.#count += 1;
    const token = `fake-${kind}-${this.#count}-${encodeBase64url(crypto.getRandomValues(new Uint8Array(9)))}`;
    this.issued.push(token);
    return token;
  }
}

function reply(status: number, json: unknown, extra: Readonly<Record<string, string>> = {}): FakeAnswer {
  const text = JSON.stringify(json);
  const bytes = new TextEncoder().encode(text);
  return {
    status,
    headers: {
      forEach: (callback) => {
        callback("application/json", "content-type");
        for (const [name, value] of Object.entries(extra)) {
          callback(value, name);
        }
      },
    },
    body: {
      getReader: () => {
        let done = false;
        return {
          read: async () => {
            if (done) {
              return { done: true };
            }
            done = true;
            return { done: false, value: bytes };
          },
          cancel: async () => undefined,
        };
      },
    },
    text: async () => text,
  };
}

// Composio's REST API (v3.1) in memory, beside the fake provider: connected accounts and auth configs, the proxy and tool calls, with failures
// and account states on demand. The proxy forwards to a fake provider with a credential of its own, which is a canary; so is the API key it
// takes. It is stricter than the real one where our rules are: it refuses a call naming no connected account or user, a proxied
// `Authorization`, an endpoint off the toolkit's origins, and a tool call without a `version`.

/**
 * The API key the fake takes: a canary, which must show up nowhere but the `x-api-key` header of a request to it. Low in entropy, so no
 * secret scan takes it for a real one.
 */
export const FAKE_COMPOSIO_KEY = "fake-composio-key-aaaa2222bbbb";
/** Where the fake's Connect Links point, at an address no network has. */
export const FAKE_COMPOSIO_LINK = "https://connect.composio.example.com";
/** The client secret an auth config of ours holds, which Composio's answers carry partly hidden: a canary too. */
export const FAKE_COMPOSIO_CLIENT_SECRET = "fake-composio-secret-cccc3333dddd";

const PREFIX = "/api/v3.1";

export type FakeComposioStatus = "INITIALIZING" | "INITIATED" | "ACTIVE" | "EXPIRED" | "FAILED" | "INACTIVE" | "REVOKED";
export type FakeComposioOp = "proxy" | "execute" | "link" | "get" | "list" | "delete" | "auth_config" | "configs" | "make_config";

/** A toolkit the fake serves: the origins its proxy reaches, and whether Composio has a managed OAuth app for it. */
export interface FakeComposioToolkit {
  readonly slug: string;
  readonly api: readonly string[];
  readonly managed: boolean;
}

/** The provider behind the proxy: its API, and a way to have a token for an account, as a grant Composio holds would. */
export interface FakeComposioUpstream {
  fetch(url: string, init: { readonly method: string; readonly headers?: Readonly<Record<string, string>>; readonly body?: string }): Promise<FakeAnswer>;
  grant(subject: string, scopes: readonly string[]): string;
}

export interface FakeComposioAccount {
  readonly id: string;
  readonly user: string;
  readonly toolkit: string;
  readonly authConfig: string;
  status: FakeComposioStatus;
  readonly subject: string;
  readonly scopes: readonly string[];
  readonly alias: string | undefined;
  /** The credential the proxy sends the provider: a canary. Absent until the account is ACTIVE. */
  credential: string | undefined;
  /** Where the browser goes once consent ends, as `/link` was given it. */
  readonly callback: string | undefined;
}

export interface FakeComposioConfig {
  readonly id: string;
  readonly toolkit: string;
  readonly managed: boolean;
  enabled: boolean;
  /** What it is called at Composio, its authentication scheme and when it was made, for the listing a generic connect reads. */
  readonly name?: string;
  readonly scheme?: string;
  readonly created?: number;
}

/**
 * A failure the next call of an op meets: an error status (with `Retry-After` in seconds for a 429), a call that never answers until the
 * caller gives up (nothing reaches the provider), one that reaches the provider and then never answers (a slow answer after a send left),
 * or a 200 whose body isn't Composio's answer.
 */
export type FakeComposioFailure =
  | { readonly kind: "status"; readonly status: number; readonly slug?: string; readonly retryAfter?: string }
  | { readonly kind: "timeout" }
  | { readonly kind: "after-send" }
  | { readonly kind: "malformed" };

/** A tool the fake runs: its version, and what it answers for the account it runs for. */
export interface FakeComposioTool {
  readonly toolkit: string;
  readonly version: string;
  run(args: Readonly<Record<string, unknown>>, account: FakeComposioAccount): { readonly data: unknown } | { readonly error: string };
}

/** A request as the fake took it: the op, whether its key was the canary, and its JSON body or query; what a test checks was asked. */
export interface FakeComposioRequest {
  readonly op: FakeComposioOp | "other";
  readonly method: string;
  readonly path: string;
  readonly key: boolean;
  readonly body: unknown;
  readonly query: readonly (readonly [string, string])[];
}

export interface FakeComposioOptions {
  readonly upstream: FakeComposioUpstream;
  readonly toolkits: readonly FakeComposioToolkit[];
  readonly now?: () => number;
}

type Init = {
  readonly method: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  readonly signal?: AbortSignal;
};

export class FakeComposio {
  readonly requests: FakeComposioRequest[] = [];
  /** Accounts deleted through the API, with whether revocation at the provider was asked for. */
  readonly deleted: { readonly id: string; readonly revoke: boolean }[] = [];
  readonly accounts = new Map<string, FakeComposioAccount>();
  readonly configs = new Map<string, FakeComposioConfig>();
  readonly #upstream: FakeComposioUpstream;
  readonly #toolkits: ReadonlyMap<string, FakeComposioToolkit>;
  readonly #tools = new Map<string, FakeComposioTool>();
  readonly #failures = new Map<FakeComposioOp, FakeComposioFailure[]>();
  readonly #now: () => number;
  #count = 0;

  constructor(options: FakeComposioOptions) {
    this.#upstream = options.upstream;
    this.#toolkits = new Map(options.toolkits.map((toolkit) => [toolkit.slug, toolkit]));
    this.#now = options.now ?? Date.now;
  }

  /** Adds an auth config for `toolkit`: Composio's managed app where the toolkit has one, unless `managed` says otherwise. */
  authConfig(
    toolkit: string,
    options: {
      readonly id?: string;
      readonly managed?: boolean;
      readonly enabled?: boolean;
      readonly name?: string;
      readonly scheme?: string;
      readonly created?: number;
    } = {},
  ): string {
    const id = options.id ?? this.#id("ac");
    this.configs.set(id, {
      id,
      toolkit,
      managed: options.managed ?? this.#toolkits.get(toolkit)?.managed ?? false,
      enabled: options.enabled ?? true,
      ...(options.name === undefined ? {} : { name: options.name }),
      ...(options.scheme === undefined ? {} : { scheme: options.scheme }),
      ...(options.created === undefined ? {} : { created: options.created }),
    });
    return id;
  }

  /** An account already connected (or in `status`) for `user`, as a finished consent leaves one. */
  connect(account: {
    /** Its id, where a test names one; a new one when absent. */
    readonly id?: string;
    readonly user: string;
    readonly authConfig: string;
    readonly subject: string;
    readonly scopes: readonly string[];
    readonly status?: FakeComposioStatus;
    readonly alias?: string;
  }): string {
    const config = this.configs.get(account.authConfig);
    if (config === undefined) {
      throw new Error("no such auth config");
    }
    const id = account.id ?? this.#id("ca");
    const status = account.status ?? "ACTIVE";
    this.accounts.set(id, {
      id,
      user: account.user,
      toolkit: config.toolkit,
      authConfig: config.id,
      status,
      subject: account.subject,
      scopes: account.scopes,
      alias: account.alias,
      credential: status === "ACTIVE" ? this.#upstream.grant(account.subject, account.scopes) : undefined,
      callback: undefined,
    });
    return id;
  }

  /**
   * The person ends consent for the account `/link` made: it turns ACTIVE for `subject`, or FAILED. Gives where Composio sends the browser:
   * the callback URL, its own query kept, with `status` and `connected_account_id` appended.
   */
  finish(id: string, outcome: { readonly subject: string; readonly scopes: readonly string[] } | "failed"): string {
    const account = this.accounts.get(id);
    if (account === undefined || account.callback === undefined) {
      throw new Error("no account waiting for consent");
    }
    if (outcome === "failed") {
      account.status = "FAILED";
    } else {
      this.accounts.set(id, {
        ...account,
        status: "ACTIVE",
        subject: outcome.subject,
        scopes: outcome.scopes,
        credential: this.#upstream.grant(outcome.subject, outcome.scopes),
      });
    }
    const join = account.callback.includes("?") ? "&" : "?";
    return `${account.callback}${join}status=${outcome === "failed" ? "failed" : "success"}&connected_account_id=${encodeURIComponent(id)}`;
  }

  /** Moves an account to `status`, as a refused refresh or a revocation at the provider would. */
  setStatus(id: string, status: FakeComposioStatus): void {
    const account = this.accounts.get(id);
    if (account !== undefined) {
      account.status = status;
    }
  }

  /** Deletes an account behind our back, as someone in Composio's dashboard could. */
  forget(id: string): void {
    this.accounts.delete(id);
  }

  /** The next `times` calls of `op` meet `failure`. */
  fail(op: FakeComposioOp, failure: FakeComposioFailure, times = 1): void {
    const queue = this.#failures.get(op) ?? [];
    this.#failures.set(op, [...queue, ...Array.from({ length: times }, () => failure)]);
  }

  /** Registers a tool the fake runs at one version. */
  tool(slug: string, tool: FakeComposioTool): void {
    this.#tools.set(slug, tool);
  }

  /** Every credential the proxy sent the provider: canaries, like the key. */
  credentials(): string[] {
    return [...this.accounts.values()].flatMap((account) => (account.credential === undefined ? [] : [account.credential]));
  }

  /** Takes a request for Composio's API, as the platform's fetch would hand it on; any origin, since only the path names an endpoint. */
  readonly fetch = async (url: string, init: Init): Promise<FakeAnswer> => {
    const rest = url.slice(url.indexOf("/", "https://".length));
    const mark = rest.indexOf("?");
    const path = mark === -1 ? rest : rest.slice(0, mark);
    const query = mark === -1 ? [] : parseForm(rest.slice(mark + 1));
    const op = opOf(init.method, path);
    const key = headerOf(init.headers, "x-api-key") === FAKE_COMPOSIO_KEY;
    const body = parseJson(typeof init.body === "string" ? init.body : undefined);
    this.requests.push({ op, method: init.method, path, key, body, query });
    if (!key) {
      // As the real one does: its message echoes a part of the key it was sent, which is why no message of Composio's is ever passed on.
      const sent = headerOf(init.headers, "x-api-key") ?? "";
      return composioProblem(401, "Invalid API key", 401, `Invalid API key: ${sent.slice(0, 3)}**${sent.slice(-4)}`);
    }
    if (op === "other") {
      return composioProblem(404, "Not_Found", 404);
    }
    const failure = this.#failures.get(op)?.shift();
    if (failure !== undefined && failure.kind !== "after-send") {
      return this.#failed(failure, init.signal);
    }
    return this.#route(op, path, query, body, { hangAfterSend: failure !== undefined, signal: init.signal });
  };

  #route(
    op: FakeComposioOp,
    path: string,
    query: readonly (readonly [string, string])[],
    body: unknown,
    options: { readonly hangAfterSend: boolean; readonly signal: AbortSignal | undefined },
  ): FakeAnswer | Promise<FakeAnswer> {
    switch (op) {
      case "proxy":
        return this.#proxy(body, options.hangAfterSend, options.signal);
      case "execute":
        return this.#execute(path.slice(`${PREFIX}/tools/execute/`.length), body);
      case "link":
        return this.#link(body);
      case "get":
        return this.#get(idOf(path));
      case "list":
        return this.#list(query);
      case "delete":
        return this.#delete(
          idOf(path),
          query.some(([name, value]) => name === "revoke_on_delete" && value === "true"),
        );
      case "auth_config":
        return this.#config(idOf(path));
      case "configs":
        return this.#listConfigs(query);
      case "make_config":
        return this.#makeConfig(body);
      default:
        return composioProblem(404, "Not_Found", 404);
    }
  }

  async #failed(failure: Exclude<FakeComposioFailure, { kind: "after-send" }>, signal: AbortSignal | undefined): Promise<FakeAnswer> {
    switch (failure.kind) {
      case "status":
        return composioProblem(failure.status, failure.slug ?? `Fake_${failure.status}`, failure.status, "failed on demand", failure.retryAfter);
      case "malformed":
        return composioAnswer(200, ["not", "an", "answer"]);
      case "timeout":
        return hang(signal);
    }
  }

  async #proxy(body: unknown, hangAfterSend: boolean, signal: AbortSignal | undefined): Promise<FakeAnswer> {
    const found = this.#owned(body);
    if (!found.ok) {
      return found.answer;
    }
    const { account } = found;
    const request = this.#request(account, body);
    if (!request.ok) {
      return request.answer;
    }
    if (account.status === "EXPIRED" || account.status === "REVOKED") {
      return composioAnswer(200, { data: { error: { code: 401, status: "UNAUTHENTICATED" } }, status: 401, headers: { "content-type": "application/json" } });
    }
    if (account.status !== "ACTIVE" || account.credential === undefined) {
      return composioProblem(422, "ConnectedAccount_InvalidState", 607);
    }
    const headers = { ...request.headers, authorization: `Bearer ${account.credential}` };
    const reached = await this.#upstream.fetch(request.url, { method: request.method, headers, ...(request.body === undefined ? {} : { body: request.body }) });
    if (hangAfterSend) {
      return hang(signal);
    }
    const text = await reached.text();
    const replied: Record<string, string> = {};
    reached.headers.forEach((value, name) => {
      replied[name] = value;
    });
    return composioAnswer(200, { data: parseJson(text) ?? text, status: reached.status, headers: replied });
  }

  /** The provider's request a proxy call describes, refused when it leaves the toolkit's origins or carries its own `Authorization`. */
  #request(
    account: FakeComposioAccount,
    body: unknown,
  ):
    | { readonly ok: true; readonly url: string; readonly method: string; readonly headers: Record<string, string>; readonly body: string | undefined }
    | { readonly ok: false; readonly answer: FakeAnswer } {
    const { endpoint, method, parameters } = (body ?? {}) as Readonly<Record<string, unknown>>;
    const toolkit = this.#toolkits.get(account.toolkit);
    if (typeof endpoint !== "string" || typeof method !== "string" || !toolkit?.api.some((origin) => endpoint.startsWith(`${origin}/`))) {
      return { ok: false, answer: composioProblem(400, "Proxy_EndpointNotAllowed", 1400) };
    }
    const params = Array.isArray(parameters) ? (parameters as readonly Readonly<Record<string, unknown>>[]) : [];
    if (params.some((param) => param.type === "header" && String(param.name).toLowerCase() === "authorization")) {
      return { ok: false, answer: composioProblem(400, "Proxy_AuthorizationNotAllowed", 1401) };
    }
    const query = params
      .filter((param) => param.type === "query")
      .map((param) => `${encodeURIComponent(String(param.name))}=${encodeURIComponent(String(param.value))}`);
    const url = query.length === 0 ? endpoint : `${endpoint}${endpoint.includes("?") ? "&" : "?"}${query.join("&")}`;
    const headers: Record<string, string> = {};
    for (const param of params.filter((each) => each.type === "header")) {
      headers[String(param.name).toLowerCase()] = String(param.value);
    }
    const sent = sentBody(body);
    if (sent.content !== undefined) {
      headers["content-type"] = sent.type;
    }
    return { ok: true, url, method, headers, body: sent.content };
  }

  #execute(slug: string, body: unknown): FakeAnswer {
    const version = (body as { readonly version?: unknown } | undefined)?.version;
    if (typeof version !== "string" || !/^[0-9]{8}_[0-9]{2}$/.test(version)) {
      return composioProblem(400, "Fake_VersionRequired", 1801);
    }
    const found = this.#owned(body);
    if (!found.ok) {
      return found.answer;
    }
    const tool = this.#tools.get(slug);
    if (tool === undefined || tool.toolkit !== found.account.toolkit) {
      return composioProblem(404, "Tool_NotFound", 1802);
    }
    if (tool.version !== version) {
      return composioProblem(400, "ActionExecute_InvalidVersion", 1803);
    }
    if (found.account.status !== "ACTIVE") {
      return composioProblem(422, "ConnectedAccount_InvalidState", 607);
    }
    const args = (body as { readonly arguments?: unknown }).arguments;
    const ran = tool.run(typeof args === "object" && args !== null ? (args as Readonly<Record<string, unknown>>) : {}, found.account);
    const logId = this.#id("log");
    return "error" in ran
      ? composioAnswer(200, { data: {}, error: ran.error, successful: false, session_info: null, log_id: logId })
      : composioAnswer(200, { data: ran.data, error: null, successful: true, session_info: null, log_id: logId });
  }

  #link(body: unknown): FakeAnswer {
    const { auth_config_id: authConfig, user_id: user, callback_url: callback, alias } = (body ?? {}) as Readonly<Record<string, unknown>>;
    if (typeof authConfig !== "string" || typeof user !== "string") {
      return composioProblem(400, "Fake_MissingIds", 1400);
    }
    const config = this.configs.get(authConfig);
    if (config === undefined) {
      return composioProblem(404, "Auth_Config_NotFound", 302);
    }
    if (!config.enabled) {
      return composioProblem(400, "Auth_Config_Disabled", 303);
    }
    const id = this.#id("ca");
    this.accounts.set(id, {
      id,
      user,
      toolkit: config.toolkit,
      authConfig,
      status: "INITIATED",
      subject: "",
      scopes: [],
      alias: typeof alias === "string" ? alias : undefined,
      credential: undefined,
      callback: typeof callback === "string" ? callback : undefined,
    });
    const token = this.#id("lt");
    const expires = new Date(this.#now() + 10 * 60_000).toISOString();
    return composioAnswer(201, { link_token: token, redirect_url: `${FAKE_COMPOSIO_LINK}/link/${token}`, expires_at: expires, connected_account_id: id });
  }

  #get(id: string): FakeAnswer {
    const account = this.accounts.get(id);
    return account === undefined ? composioProblem(404, "ConnectedAccount_ResourceNotFound", 606) : composioAnswer(200, this.#shape(account));
  }

  #list(query: readonly (readonly [string, string])[]): FakeAnswer {
    // Composio's own client writes a list comma-separated; repeated names and `[]` are taken too.
    const values = (name: string): string[] => query.filter(([key]) => key === name || key === `${name}[]`).flatMap(([, value]) => value.split(","));
    const one = (name: string): string | undefined => query.find(([key]) => key === name)?.[1];
    const users = values("user_ids");
    if (users.length === 0) {
      return composioProblem(400, "Fake_UserRequired", 1400);
    }
    const matches = (name: string, value: string): boolean => values(name).length === 0 || values(name).includes(value);
    const found = [...this.accounts.values()].filter(
      (account) =>
        users.includes(account.user) &&
        matches("connected_account_ids", account.id) &&
        matches("toolkit_slugs", account.toolkit) &&
        matches("auth_config_ids", account.authConfig) &&
        matches("statuses", account.status),
    );
    const limit = Math.max(1, Math.min(100, Number(one("limit") ?? 20) || 20));
    const start = Number(one("cursor") ?? 0) || 0;
    const page = found.slice(start, start + limit);
    const next = start + limit < found.length ? String(start + limit) : null;
    return composioAnswer(200, {
      items: page.map((account) => this.#shape(account)),
      next_cursor: next,
      total_pages: Math.ceil(found.length / limit),
      current_page: Math.floor(start / limit) + 1,
      total_items: found.length,
    });
  }

  #delete(id: string, revoke: boolean): FakeAnswer {
    if (!this.accounts.delete(id)) {
      return composioProblem(404, "ConnectedAccount_ResourceNotFound", 606);
    }
    this.deleted.push({ id, revoke });
    return composioAnswer(200, revoke ? { success: true, revoke_job_id: this.#id("job") } : { success: true });
  }

  /** `GET /auth_configs?toolkit_slug=`: the configs of the toolkits named, with their names, schemes and ages. */
  #listConfigs(query: readonly (readonly [string, string])[]): FakeAnswer {
    const slugs = query.filter(([name]) => name === "toolkit_slug").flatMap(([, value]) => value.split(","));
    const found = [...this.configs.values()].filter((config) => slugs.length === 0 || slugs.includes(config.toolkit));
    return composioAnswer(200, {
      items: found.map((config) => ({
        id: config.id,
        name: config.name ?? `${config.toolkit} auth`,
        toolkit: { slug: config.toolkit },
        auth_scheme: config.scheme ?? "OAUTH2",
        is_composio_managed: config.managed,
        status: config.enabled ? "ENABLED" : "DISABLED",
        created_at: new Date(config.created ?? 0).toISOString(),
      })),
      next_cursor: null,
      total_pages: 1,
      current_page: 1,
      total_items: found.length,
    });
  }

  /** `POST /auth_configs`: one of the two bodies a generic connect sends; a body with credentials, or any other, is refused as Composio would a malformed one. */
  #makeConfig(body: unknown): FakeAnswer {
    const { toolkit, auth_config: made } = (body ?? {}) as Readonly<Record<string, unknown>>;
    const slug = typeof toolkit === "object" && toolkit !== null ? (toolkit as Readonly<Record<string, unknown>>).slug : undefined;
    const config = (made ?? {}) as Readonly<Record<string, unknown>>;
    if (typeof slug !== "string" || typeof config.name !== "string" || "credentials" in config) {
      // biome-ignore lint/security/noSecrets: a made-up error name, not a secret.
      return composioProblem(400, "Fake_BadAuthConfig", 1400);
    }
    const known = this.#toolkits.get(slug);
    if (config.type === "use_composio_managed_auth" && known?.managed !== true) {
      // biome-ignore lint/security/noSecrets: a Composio error name, not a secret.
      return composioProblem(400, "Toolkit_NoManagedAuth", 1400);
    }
    if (config.type !== "use_composio_managed_auth" && !(config.type === "use_custom_auth" && config.authScheme === "DCR_OAUTH")) {
      // biome-ignore lint/security/noSecrets: a made-up error name, not a secret.
      return composioProblem(400, "Fake_BadAuthConfig", 1400);
    }
    const id = this.authConfig(slug, {
      managed: config.type === "use_composio_managed_auth",
      name: config.name,
      scheme: config.type === "use_composio_managed_auth" ? "OAUTH2" : "DCR_OAUTH",
      created: this.#now(),
    });
    return composioAnswer(201, {
      toolkit: { slug },
      auth_config: { id, auth_scheme: "OAUTH2", is_composio_managed: config.type === "use_composio_managed_auth", managed_app_id: null },
    });
  }

  #config(id: string): FakeAnswer {
    const config = this.configs.get(id);
    if (config === undefined) {
      return composioProblem(404, "Auth_Config_NotFound", 302);
    }
    return composioAnswer(200, {
      id: config.id,
      uuid: `00000000-0000-4000-8000-${config.id.slice(-12).padStart(12, "0")}`,
      type: config.managed ? "default" : "custom",
      toolkit: { slug: config.toolkit, logo: "https://logos.example.com/toolkit.png" },
      name: `${config.toolkit} auth`,
      auth_scheme: "OAUTH2",
      is_composio_managed: config.managed,
      credentials: config.managed ? {} : { client_id: "own-client.apps.example.com", client_secret: FAKE_COMPOSIO_CLIENT_SECRET },
      status: config.enabled ? "ENABLED" : "DISABLED",
      no_of_connections: [...this.accounts.values()].filter((account) => account.authConfig === config.id).length,
      tool_access_config: {},
    });
  }

  /** The account a proxy or tool call names, which must be named with its user: the fake refuses a call naming either alone. */
  #owned(body: unknown): { readonly ok: true; readonly account: FakeComposioAccount } | { readonly ok: false; readonly answer: FakeAnswer } {
    const { connected_account_id: id, user_id: user } = (body ?? {}) as Readonly<Record<string, unknown>>;
    if (typeof id !== "string" || typeof user !== "string") {
      return { ok: false, answer: composioProblem(400, "Fake_MissingIds", 1400) };
    }
    const account = this.accounts.get(id);
    if (account === undefined) {
      return { ok: false, answer: composioProblem(404, "ConnectedAccount_ResourceNotFound", 606) };
    }
    if (account.user !== user) {
      return { ok: false, answer: composioProblem(400, "ConnectedAccount_UserMismatch", 608) };
    }
    return { ok: true, account };
  }

  #shape(account: FakeComposioAccount): Readonly<Record<string, unknown>> {
    const config = this.configs.get(account.authConfig);
    const at = new Date(this.#now()).toISOString();
    return {
      toolkit: { slug: account.toolkit },
      auth_config: { id: account.authConfig, auth_scheme: "OAUTH2", is_composio_managed: config?.managed ?? false, is_disabled: config?.enabled === false },
      id: account.id,
      word_id: null,
      alias: account.alias ?? null,
      status: account.status,
      created_at: at,
      updated_at: at,
      state: { authScheme: "OAUTH2", val: { status: account.status } },
      data: {},
      status_reason: account.status === "EXPIRED" ? "refresh token revoked by the provider for ana@example.com" : null,
      is_disabled: false,
    };
  }

  #id(prefix: string): string {
    this.#count += 1;
    return `${prefix}_fake${String(this.#count).padStart(6, "0")}`;
  }
}

// Composio's endpoints the fake answers, by method and path; anything else is no call of ours.
const ENDPOINTS: readonly (readonly [string, RegExp, FakeComposioOp])[] = [
  ["POST", /^\/api\/v3\.1\/tools\/execute\/proxy$/, "proxy"],
  ["POST", /^\/api\/v3\.1\/tools\/execute\/[A-Z][A-Z0-9_]*$/, "execute"],
  ["POST", /^\/api\/v3\.1\/connected_accounts\/link$/, "link"],
  ["GET", /^\/api\/v3\.1\/connected_accounts$/, "list"],
  ["GET", /^\/api\/v3\.1\/connected_accounts\/[A-Za-z0-9_-]+$/, "get"],
  ["DELETE", /^\/api\/v3\.1\/connected_accounts\/[A-Za-z0-9_-]+$/, "delete"],
  ["GET", /^\/api\/v3\.1\/auth_configs\/[A-Za-z0-9_-]+$/, "auth_config"],
  ["GET", /^\/api\/v3\.1\/auth_configs$/, "configs"],
  ["POST", /^\/api\/v3\.1\/auth_configs$/, "make_config"],
];

function opOf(method: string, path: string): FakeComposioOp | "other" {
  return ENDPOINTS.find(([verb, pattern]) => verb === method && pattern.test(path))?.[2] ?? "other";
}

function idOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function headerOf(headers: Readonly<Record<string, string>> | undefined, name: string): string | undefined {
  return Object.entries(headers ?? {}).find(([key]) => key.toLowerCase() === name)?.[1];
}

/** The provider's body a proxy call carries: `body` as JSON, or `binary_body` as base64 with its type. */
function sentBody(body: unknown): { readonly content: string | undefined; readonly type: string } {
  const { body: json, binary_body: binary } = (body ?? {}) as Readonly<Record<string, unknown>>;
  if (json !== undefined && json !== null) {
    return { content: JSON.stringify(json), type: "application/json" };
  }
  return binaryOf(binary);
}

/** `binary_body`'s base64 as the text it holds, with its type; none when it isn't one. */
function binaryOf(binary: unknown): { readonly content: string | undefined; readonly type: string } {
  const { base64, content_type: type } = (typeof binary === "object" && binary !== null ? binary : {}) as Readonly<Record<string, unknown>>;
  if (typeof base64 !== "string") {
    return { content: undefined, type: "" };
  }
  const bytes = decodeBase64url(base64.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, ""));
  return { content: new TextDecoder().decode(bytes ?? new Uint8Array()), type: typeof type === "string" ? type : "application/octet-stream" };
}

function parseJson(text: string | undefined): unknown {
  if (text === undefined) {
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Waits until `signal` aborts, as a call nobody answers does; one with no signal never ends. */
function hang(signal: AbortSignal | undefined): Promise<FakeAnswer> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

function composioProblem(status: number, slug: string, code: number, message = slug, retryAfter?: string): FakeAnswer {
  return composioAnswer(status, { error: { message, code, slug, status, request_id: "00000000-0000-4000-8000-000000000000", suggested_fix: "" } }, retryAfter);
}

function composioAnswer(status: number, json: unknown, retryAfter?: string): FakeAnswer {
  const text = JSON.stringify(json);
  const bytes = new TextEncoder().encode(text);
  const headers: [string, string][] = [["content-type", "application/json"]];
  if (retryAfter !== undefined) {
    headers.push(["retry-after", retryAfter]);
  }
  return {
    status,
    headers: {
      forEach: (callback) => {
        for (const [name, value] of headers) {
          callback(value, name);
        }
      },
    },
    body: {
      getReader: () => {
        let done = false;
        return {
          read: async () => {
            if (done) {
              return { done: true };
            }
            done = true;
            return { done: false, value: bytes };
          },
          cancel: async () => undefined,
        };
      },
    },
    text: async () => text,
  };
}
