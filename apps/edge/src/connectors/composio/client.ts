// Composio's REST API (v3.1) for your Sylo, with plain `fetch` and no SDK (connectors spec, rules 57 to 66): the proxy and tool calls a
// `composio` connection makes, and the connected-account and auth-config calls that connect and remove one. It is the only code that holds
// the API key, which goes only into the `x-api-key` header of a request to Composio's API, and the only code that calls Composio at all.
//
// Every request is a paid call: data calls (proxy, tools) and links ask the person's caps and the account's day before they leave, every
// request that left is booked after, and each makes one content-free audit line. Nothing of Composio's answers' words is ever passed on: an
// error's message can echo a part of the key, and an account's status reason can name the person.
import type {
  ComposioAccount,
  ComposioProxy,
  ComposioTools,
  ProxyRequest,
  ToolAnswer,
  ToolListing,
  ToolListRequest,
  ToolRequest,
} from "@sylo/connectors/composio";
import { type ApiFetch, type ApiResponse, CALL_LIMITS, CallFailure, type ProviderResponse, readCapped } from "@sylo/connectors/connection";
import type { Log } from "../../log.ts";
import type { ToolCosts } from "../../model/cost-judge.ts";
import type { SpendGuard } from "../../model/spend.ts";
import { ComposioLimits, type DayStore } from "./limits.ts";

/** Composio's API, at the version every request names (v3.1, "the current version"; earlier ones answer 410). */
export const COMPOSIO_API = "https://backend.composio.dev/api/v3.1";

export interface ComposioEnv {
  /** Composio's project API key, a Worker secret: scoped to connected accounts, auth configs, tools and the proxy (docs/ops/secrets.md). */
  readonly COMPOSIO_API_KEY?: string;
}

/**
 * What one request to Composio is booked at, in USD, whatever it is: at or above list on Pro for the dearest kind, a proxied call through a
 * managed app with zero retention and IP allowlisting ($0.0003 base, $0.0002 proxy, $0.0002 managed app, $0.0001 each add-on). Management
 * calls (link, get, list, delete, auth config) are booked the same until Composio says they're free.
 */
export const COMPOSIO_PRICE_USD = 0.0009;

/** How long a management call waits for Composio; a data call waits as long as a native call does (`CALL_LIMITS`). */
const MANAGE_TIMEOUT_MS = 10_000;
/** The most a management answer is read to: a page of accounts is a few kilobytes. */
const MANAGE_MAX_BYTES = 256 * 1024;
/** A proxy answer carries the provider's body inside Composio's JSON, escaped where it was text: room for that around the provider's cap. */
const ENVELOPE_MAX_BYTES = 3 * CALL_LIMITS.maxBytes;
/** The one endpoint whose answer Composio stores as a file and the adapter reads from there: Gmail's batch, which answers a few messages in one request. */
const BATCH_ENDPOINT = "https://gmail.googleapis.com/batch/gmail/v1";
/** Where Composio keeps such a file, in short-lived signed links: a link to anywhere else is not followed. */
const FILE_HOST = /^(?:[a-z0-9-]{1,64}\.){1,3}r2\.cloudflarestorage\.com$/;
/** A 429 from Composio itself is waited out once inside a call when it asks for this long or less; otherwise the call fails. */
const RETRY_AFTER_MAX_MS = 2000;
/** Accounts a page of a list asks for, and the most pages read: a person's accounts at Composio are a handful. */
const LIST_PAGE = 50;
const LIST_PAGES = 10;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const VERSION = /^[0-9]{8}_[0-9]{2}$/;
const TOOL_SLUG = /^[A-Z][A-Z0-9_]{0,127}$/;
const TOOLKIT = /^[a-z][a-z0-9_]{0,63}$/;
const STATUS = /^[A-Z][A-Z_]{0,31}$/;
const CONFIG_NAME = /^sylo-g-[a-z][a-z0-9_]{0,63}-(?:managed|open|key)$/;

type Op = "proxy" | "execute" | "link" | "get" | "list" | "delete" | "auth_config" | "tools";

/** How long a read of a toolkit's catalogue is kept by a client, and the most reads kept: tool listings are the provider's, nothing of the person's. */
const TOOLS_KEEP_MS = 15 * 60_000;
const TOOLS_KEPT = 200;
/** The most of a catalogue's answer read: a page of tools with their schemas. */
const TOOLS_MAX_BYTES = 2 * 1024 * 1024;

/** A connected account as Composio describes it, without its status reason, alias or state, which can name the person. */
export interface ComposioAccountState {
  readonly id: string;
  /** `INITIALIZING`, `INITIATED`, `ACTIVE`, `EXPIRED`, `FAILED`, `INACTIVE`, `REVOKED`, or a status Composio adds later. */
  readonly status: string;
  readonly toolkit: string;
  readonly authConfig: string;
  /** Whether its auth config is Composio's managed app. */
  readonly managed: boolean;
  readonly configDisabled: boolean;
  readonly disabled: boolean;
}

/** An auth config as Composio describes it, without its credentials: an own app's are our client's, and stay at Composio. */
export interface ComposioAuthConfig {
  readonly id: string;
  readonly toolkit: string;
  readonly managed: boolean;
  readonly enabled: boolean;
}

/** An auth config of a toolkit as a listing shows it (connectors rule 134): its name, kind and age, never its credentials. */
export interface ComposioListedConfig extends ComposioAuthConfig {
  readonly name: string;
  /** Composio's authentication scheme: `OAUTH2`, `DCR_OAUTH`, `API_KEY` and so on; empty when the listing gave none. */
  readonly scheme: string;
  /** When it was made, ms since the epoch; zero when the listing gave none. */
  readonly created: number;
}

/** The auth config bodies a generic connect makes (rule 134): Composio's own app, or an MCP server's open registration; none holds a credential. */
export type ConfigKind = "managed" | "open";

/** A Connect Link: the account it made (`INITIATED` until consent ends), the URL the person opens, and when it expires (ms since the epoch). */
export interface ComposioLink {
  readonly account: string;
  readonly url: string;
  readonly expires: number;
}

/** Which of a user's accounts a list asks for; the user is always named, so Composio never lists another person's. */
export interface AccountFilter {
  readonly user: string;
  readonly accounts?: readonly string[];
  readonly toolkits?: readonly string[];
  readonly authConfigs?: readonly string[];
  readonly statuses?: readonly string[];
}

export interface ComposioHost {
  readonly log: Log;
  /** This object's storage, where the person's day of Composio calls is counted. */
  readonly kv: DayStore;
  readonly now: () => number;
  /** The Worker's fetch when absent. */
  readonly fetch?: ApiFetch;
  /** Waits out a `Retry-After`; a timer when absent. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** How long any request waits for Composio, in place of the data and management calls' own: for the tests. */
  readonly timeoutMs?: number;
  /** The person's caps, where one object makes a client for each call (the relay's gateway) and the minute's count must outlive each. */
  readonly limits?: ComposioLimits;
  /**
   * The check of whether a catalogue tool may spend money or start billed use (connectors spec, rule 117). Absent, no tool is cleared, and
   * every catalogue tool is listed as spending, which no connection runs.
   */
  readonly costs?: ToolCosts;
}

/**
 * What your Sylo's connections reach Composio through: this adapter in the cloud, or at home the gateway's Composio roles, which make the same
 * calls under the relay's own user (connectors spec, rule 107).
 */
export type ComposioPort = Pick<ComposioClient, "proxy" | "identify" | "execute" | "link" | "account" | "list" | "delete">;

/** What a generic connect finds or makes an auth config with (rule 134): the cloud adapter only. */
export type ComposioConfigs = Pick<ComposioClient, "authConfigsOf" | "makeAuthConfig">;

/**
 * The Composio adapter for one person's Sylo, or none where the key isn't set (calls then fail `unavailable`, sending nothing). Made in the
 * person's own Durable Object with the account's `guard`: it holds the key, the person's minute of calls and nothing else of theirs.
 */
/** Whether the deployment holds Composio's key, without handing it out: what the sync's `connectors` frame says is offered depends on it. */
export function composioKeyed(env: ComposioEnv): boolean {
  return (env.COMPOSIO_API_KEY?.trim() ?? "") !== "";
}

export function composioFromEnv(env: ComposioEnv, host: ComposioHost, guard: SpendGuard): ComposioClient | undefined {
  const key = env.COMPOSIO_API_KEY?.trim();
  return key === undefined || key === "" ? undefined : new ComposioClient(key, host, guard);
}

interface Answer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly bytes: Uint8Array;
  readonly truncated: boolean;
}

interface Spec {
  readonly op: Op;
  readonly method: "GET" | "POST" | "DELETE";
  readonly path: string;
  readonly query?: readonly (readonly [string, string])[];
  readonly body?: unknown;
  /** What the audit line names: the toolkit, our tool name or `proxy`, our connection id. Never one of Composio's ids. */
  readonly toolkit?: string;
  readonly tool?: string;
  readonly connection?: string;
}

/** What the audit line of one request says, filled in as the request goes. */
interface Audit {
  status: number;
  upstream: number;
  code: string;
  left: boolean;
  bytes: number;
  /** For a tool call whose envelope was read: whether the tool says it ran. A 200 with `false` is the tool's own failure, not the transport's. */
  answered?: boolean;
}

export class ComposioClient implements ComposioProxy, ComposioTools {
  readonly #key: string;
  readonly #host: ComposioHost;
  readonly #guard: SpendGuard;
  readonly #limits: ComposioLimits;
  readonly #fetch: ApiFetch;
  /** Catalogue reads this client made, by request: a help then a run of one tool read it once. */
  readonly #toolsKept = new Map<string, { readonly at: number; readonly tools: readonly ToolListing[] }>();

  constructor(key: string, host: ComposioHost, guard: SpendGuard) {
    this.#key = key;
    this.#host = host;
    this.#guard = guard;
    this.#limits = host.limits ?? new ComposioLimits(host.kv, host.now);
    this.#fetch = host.fetch ?? ((url, init) => fetch(url, init));
  }

  /**
   * Sends a provider's request through Composio's proxy (rule 57), exactly once, naming the record's connected account and user, and gives the
   * provider's status, headers and body back as they came, capped as a native call's are. A request that may have reached the provider is
   * never sent again; only Composio's own 429, which sent nothing on, is waited out once.
   */
  proxy(request: ProxyRequest, signal: AbortSignal): Promise<ProviderResponse> {
    return this.#proxy(request, signal, undefined);
  }

  /** The proxy call that names a just-connected account (rule 74): setup, held to the minute's cap alone, as the Connect Link before it was. */
  identify(request: ProxyRequest, signal: AbortSignal): Promise<ProviderResponse> {
    return this.#proxy(request, signal, "identity");
  }

  async #proxy(request: ProxyRequest, signal: AbortSignal, setup: "identity" | undefined): Promise<ProviderResponse> {
    const body = proxyBody(request);
    const spec: Spec = {
      op: "proxy",
      method: "POST",
      path: "/tools/execute/proxy",
      body,
      toolkit: request.toolkit,
      tool: "proxy",
      connection: request.connection,
    };
    const answered = await this.#data(
      spec,
      signal,
      (answer, audit) => {
        const envelope = parseJson(answer.bytes, answer.truncated);
        const status = isRecord(envelope) ? envelope.status : undefined;
        if (!isRecord(envelope) || typeof status !== "number" || !Number.isInteger(status) || status < 100 || status > 599) {
          throw new CallFailure("unavailable");
        }
        audit.upstream = status;
        // The provider refused Composio's credential: its grant is dead, as a native token that can't be renewed is, and nothing was done.
        if (status === 401) {
          throw new CallFailure("not_connected", { unsent: true });
        }
        return { response: providerAnswer(status, envelope), file: fileOf(envelope) };
      },
      setup,
    );
    // Gmail's batch answer comes as a file, which is read once, from the link Composio gives for it and nowhere else.
    const { response, file } = answered;
    if (file !== undefined && request.method === "POST" && request.url === BATCH_ENDPOINT && response.status >= 200 && response.status <= 299) {
      const text = await this.#read(file.url, signal);
      // The boundary of the parts is in the type of the answer, or else the file's.
      const type = /boundary=/i.test(file.type) ? file.type : (response.headers["content-type"] ?? file.type);
      return text === undefined ? response : { status: response.status, headers: { ...response.headers, "content-type": type }, text, truncated: false };
    }
    return response;
  }

  /**
   * The body of a file Composio holds for a call, read from its signed link without the key and without a redirect, to the cap of a native call. Not a
   * Composio request: nothing of the person's is sent, and the link is the proof of the grant. None where it can't be read, so the call is as if the
   * file had been left unread.
   */
  async #read(url: string, signal: AbortSignal): Promise<string | undefined> {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(this.#host.timeoutMs ?? CALL_LIMITS.timeoutMs)]);
    try {
      const response = await this.#fetch(url, { method: "GET", headers: {}, redirect: "manual", signal: deadline });
      if (response.status !== 200) {
        await response.body?.getReader().cancel();
        return undefined;
      }
      const { bytes, truncated } = await readCapped(response.body, CALL_LIMITS.maxBytes);
      return truncated ? undefined : new TextDecoder().decode(bytes);
    } catch {
      signal.throwIfAborted();
      return undefined;
    }
  }

  /** Runs one of Composio's tools (rule 58) at the binding's pinned version, which is always sent: Composio would run its latest without one. */
  async execute(request: ToolRequest, signal: AbortSignal): Promise<ToolAnswer> {
    if (!VERSION.test(request.version) || !TOOL_SLUG.test(request.tool) || !isAccount(request.account)) {
      throw new CallFailure("internal_error", { unsent: true });
    }
    const body = {
      connected_account_id: request.account.account,
      user_id: request.account.user,
      version: request.version,
      arguments: request.arguments,
    };
    const spec: Spec = {
      op: "execute",
      method: "POST",
      path: `/tools/execute/${request.tool}`,
      body,
      toolkit: request.toolkit,
      tool: request.tool,
      connection: request.connection,
    };
    return this.#data(spec, signal, (answer, audit) => {
      const envelope = parseJson(answer.bytes, answer.truncated);
      if (!isRecord(envelope) || typeof envelope.successful !== "boolean") {
        throw new CallFailure("unavailable");
      }
      audit.answered = envelope.successful;
      return { successful: envelope.successful, data: envelope.data, error: typeof envelope.error === "string" ? envelope.error : undefined };
    });
  }

  /**
   * A toolkit's catalogue (connectors spec, rule 117): the tools matching `query`, or the ones `slugs` names, at the binding's pinned version,
   * with their descriptions, input schemas and hints. Kept for 15 minutes by this client, since it names nothing of the person's; a management
   * call, booked as any request is and never refused by the day's cap.
   */
  async tools(request: ToolListRequest, signal: AbortSignal): Promise<readonly ToolListing[]> {
    if (!TOOLKIT.test(request.toolkit) || !VERSION.test(request.version) || !(request.slugs ?? []).every((slug) => TOOL_SLUG.test(slug))) {
      throw new CallFailure("internal_error", { unsent: true });
    }
    const limit = String(Math.max(1, Math.min(50, Math.trunc(request.limit))));
    const one = request.slugs?.length === 1 ? request.slugs[0] : undefined;
    const spec: Spec =
      one === undefined
        ? {
            op: "tools",
            method: "GET",
            path: "/tools",
            query: [
              ["toolkit_slug", request.toolkit],
              [`toolkit_versions[${request.toolkit}]`, request.version],
              ["limit", limit],
              ...(request.slugs === undefined ? [] : [["tool_slugs", request.slugs.join(",")] as const]),
              ...(request.query === undefined ? [] : [["query", request.query.slice(0, 200)] as const]),
            ],
            toolkit: request.toolkit,
          }
        : { op: "tools", method: "GET", path: `/tools/${one}`, query: [["version", request.version]], toolkit: request.toolkit, tool: one };
    const key = `${spec.path}${queryOf(spec.query)}`;
    const now = this.#host.now();
    const kept = this.#toolsKept.get(key);
    if (kept !== undefined && now - kept.at < TOOLS_KEEP_MS) {
      return kept.tools;
    }
    const listed = await this.#manage(
      spec,
      signal,
      (json) => (one === undefined ? toolPage(json) : toolOf(json).flatMap((tool) => [tool])),
      () => [],
      TOOLS_MAX_BYTES,
    );
    const { tools, whole } = await this.#costed(request, listed, signal);
    // A listing some tool of which the check couldn't clear or condemn is not kept: the check is asked again next time.
    if (!whole) {
      return tools;
    }
    if (this.#toolsKept.size >= TOOLS_KEPT) {
      const oldest = this.#toolsKept.keys().next().value;
      if (oldest !== undefined) {
        this.#toolsKept.delete(oldest);
      }
    }
    this.#toolsKept.set(key, { at: now, tools });
    return tools;
  }

  /**
   * Each tool with whether it may spend money or start billed use (rule 117), from the check: a tool it said no for is cleared, any other spends.
   * `whole` when the check answered for every tool.
   */
  async #costed(
    request: ToolListRequest,
    listed: readonly ToolListing[],
    signal: AbortSignal,
  ): Promise<{ readonly tools: readonly ToolListing[]; readonly whole: boolean }> {
    const asked = listed.map((tool) => ({
      slug: tool.slug,
      ...(tool.name === undefined ? {} : { name: tool.name }),
      description: tool.description,
      tags: tool.tags ?? [],
    }));
    const verdicts =
      this.#host.costs === undefined || asked.length === 0
        ? new Map<string, boolean>()
        : await this.#host.costs.spends(request.toolkit, request.version, asked, signal, request.generic === true).catch((error: unknown) => {
            if (signal.aborted) {
              throw error;
            }
            return new Map<string, boolean>();
          });
    // A generic toolkit's tools also carry the second answer (rule 136); one with none, or a yes, changes something, and is never a read.
    const changes = request.generic === true ? this.#host.costs?.changes?.(request.toolkit, request.version) : undefined;
    const tools = listed.map((tool) => ({
      ...tool,
      spends: verdicts.get(tool.slug) !== false,
      ...(request.generic === true ? { changes: changes?.get(tool.slug) !== false } : {}),
    }));
    return { tools, whole: listed.every((tool) => verdicts.has(tool.slug) && (request.generic !== true || changes?.has(tool.slug) === true)) };
  }

  /**
   * Makes a Connect Link for `user` with `authConfig` (rule 65): the account Composio made for it, the URL and its expiry. The browser comes
   * back to `callback`, Composio's `status` and `connected_account_id` appended to its query, which proves nothing until the account is read.
   */
  async link(
    request: { readonly user: string; readonly authConfig: string; readonly callback: string; readonly toolkit: string },
    signal: AbortSignal,
  ): Promise<ComposioLink> {
    if (!ID.test(request.user) || !ID.test(request.authConfig)) {
      throw new CallFailure("internal_error", { unsent: true });
    }
    const body = { auth_config_id: request.authConfig, user_id: request.user, callback_url: request.callback };
    const spec: Spec = { op: "link", method: "POST", path: "/connected_accounts/link", body, ...toolkitOf(request.toolkit) };
    // Connecting is the person's own setup, not a day of work: the minute's cap guards Composio's shared rate limit (and a link keeps its own day), but the
    // account's day of paid work (which a busy day of chat or browsing fills) never keep someone from adding an account.
    return this.#call(spec, signal, { timeoutMs: MANAGE_TIMEOUT_MS, maxBytes: MANAGE_MAX_BYTES, admitted: true, setup: "link" }, (answer) => {
      const json = parseJson(answer.bytes, answer.truncated);
      const account = isRecord(json) ? json.connected_account_id : undefined;
      const url = isRecord(json) ? json.redirect_url : undefined;
      const expires = isRecord(json) && typeof json.expires_at === "string" ? Date.parse(json.expires_at) : Number.NaN;
      if (typeof account !== "string" || !ID.test(account) || typeof url !== "string" || !url.startsWith("https://") || !Number.isFinite(expires)) {
        throw new CallFailure("unavailable");
      }
      return { account, url, expires };
    });
  }

  /** One connected account by id, or `undefined` when Composio has none. Composio's answer no longer names its user: `list` checks that. */
  async account(id: string, signal: AbortSignal): Promise<ComposioAccountState | undefined> {
    if (!ID.test(id)) {
      throw new CallFailure("internal_error", { unsent: true });
    }
    const spec: Spec = { op: "get", method: "GET", path: `/connected_accounts/${id}` };
    return this.#manage(
      spec,
      signal,
      (json) => accountState(json),
      () => undefined,
    );
  }

  /** Every account of `filter.user` that matches the rest of the filter, all pages read. */
  async list(filter: AccountFilter, signal: AbortSignal): Promise<ComposioAccountState[]> {
    const ids = [filter.user, ...(filter.accounts ?? []), ...(filter.authConfigs ?? [])];
    if (
      !ids.every((id) => ID.test(id)) ||
      !(filter.toolkits ?? []).every((slug) => TOOLKIT.test(slug)) ||
      !(filter.statuses ?? []).every((status) => STATUS.test(status))
    ) {
      throw new CallFailure("internal_error", { unsent: true });
    }
    const filters: [string, readonly string[] | undefined][] = [
      ["user_ids", [filter.user]],
      ["connected_account_ids", filter.accounts],
      ["toolkit_slugs", filter.toolkits],
      ["auth_config_ids", filter.authConfigs],
      ["statuses", filter.statuses],
    ];
    // Lists go comma-separated, as Composio's own client writes them; none of our ids holds a comma.
    const base = filters.flatMap(([name, values]) => (values === undefined || values.length === 0 ? [] : [[name, values.join(",")] as const]));
    const found: ComposioAccountState[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < LIST_PAGES; page += 1) {
      const query = [...base, ["limit", String(LIST_PAGE)] as const, ...(cursor === undefined ? [] : [["cursor", cursor] as const])];
      const spec: Spec = { op: "list", method: "GET", path: "/connected_accounts", query };
      const read = await this.#manage(spec, signal, (json) => accountPage(json), undefined);
      if (read === undefined) {
        throw new CallFailure("unavailable");
      }
      found.push(...read.items);
      if (read.next === undefined) {
        return found;
      }
      cursor = read.next;
    }
    throw new CallFailure("unavailable");
  }

  /**
   * Deletes a connected account at Composio, at once and for good (rule 65), revoking its grant at the provider too when `revoke` says so.
   * `gone` when Composio has no such account, which is as good as deleted.
   */
  async delete(id: string, options: { readonly revoke: boolean }, signal: AbortSignal): Promise<"deleted" | "gone"> {
    if (!ID.test(id)) {
      throw new CallFailure("internal_error", { unsent: true });
    }
    const query = options.revoke ? [["revoke_on_delete", "true"] as const] : [];
    const spec: Spec = { op: "delete", method: "DELETE", path: `/connected_accounts/${id}`, query };
    return this.#manage(
      spec,
      signal,
      (json) => (isRecord(json) && json.success === true ? "deleted" : undefined),
      () => "gone" as const,
    );
  }

  /** An auth config by id, without its credentials; `undefined` when Composio has none. */
  async authConfig(id: string, signal: AbortSignal): Promise<ComposioAuthConfig | undefined> {
    if (!ID.test(id)) {
      throw new CallFailure("internal_error", { unsent: true });
    }
    const spec: Spec = { op: "auth_config", method: "GET", path: `/auth_configs/${id}` };
    return this.#manage(
      spec,
      signal,
      (json) => authConfigOf(json),
      () => undefined,
    );
  }

  /**
   * The auth configs of one toolkit (rule 134), every page, each with its name, kind, status and age: for finding the one a generic connect uses. A listing is
   * read for those members alone, never for its credentials (rule 65).
   */
  async authConfigsOf(toolkit: string, signal: AbortSignal): Promise<ComposioListedConfig[]> {
    if (!TOOLKIT.test(toolkit)) {
      throw new CallFailure("internal_error", { unsent: true });
    }
    const found: ComposioListedConfig[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < LIST_PAGES; page += 1) {
      const query = [["toolkit_slug", toolkit] as const, ["limit", String(LIST_PAGE)] as const, ...(cursor === undefined ? [] : [["cursor", cursor] as const])];
      const spec: Spec = { op: "auth_config", method: "GET", path: "/auth_configs", query, toolkit };
      const read = await this.#manage(spec, signal, (json) => configPage(json), undefined);
      found.push(...read.items);
      if (read.next === undefined) {
        return found;
      }
      cursor = read.next;
    }
    throw new CallFailure("unavailable");
  }

  /**
   * Makes the auth config of `kind` for `toolkit`, named `name` (rule 134), and answers its id. The body is one of two fixed ones and holds no credential of
   * ours: Composio's managed app, or a custom one of the scheme `DCR_OAUTH`, which registers its own client with the MCP server at the person's connect.
   */
  async makeAuthConfig(request: { readonly toolkit: string; readonly name: string; readonly kind: ConfigKind }, signal: AbortSignal): Promise<string> {
    if (!TOOLKIT.test(request.toolkit) || !CONFIG_NAME.test(request.name)) {
      throw new CallFailure("internal_error", { unsent: true });
    }
    const authConfig =
      request.kind === "managed"
        ? { type: "use_composio_managed_auth", name: request.name }
        : { type: "use_custom_auth", authScheme: "DCR_OAUTH", name: request.name };
    const spec: Spec = {
      op: "auth_config",
      method: "POST",
      path: "/auth_configs",
      body: { toolkit: { slug: request.toolkit }, auth_config: authConfig },
      toolkit: request.toolkit,
    };
    return this.#manage(
      spec,
      signal,
      (json) => {
        const made = isRecord(json) && isRecord(json.auth_config) ? json.auth_config.id : undefined;
        return typeof made === "string" && ID.test(made) ? made : undefined;
      },
      undefined,
    );
  }

  /** A data call: refused before it leaves when the person's caps or the account's day say so, and waited for as long as a native call. */
  #data<T>(spec: Spec, signal: AbortSignal, read: (answer: Answer, audit: Audit) => T, setup?: "identity"): Promise<T> {
    return this.#call(
      spec,
      signal,
      { timeoutMs: CALL_LIMITS.timeoutMs, maxBytes: ENVELOPE_MAX_BYTES, admitted: true, ...(setup === undefined ? {} : { setup }) },
      read,
    );
  }

  /**
   * A management call: never refused by a cap, so connecting, removing and deleting a person's accounts can't be held up by a busy day, and
   * booked like any other. `missing` answers a 404; without it, a 404 fails as any other answer.
   */
  async #manage<T>(
    spec: Spec,
    signal: AbortSignal,
    read: (json: unknown) => T | undefined,
    missing: (() => T) | undefined,
    maxBytes = MANAGE_MAX_BYTES,
  ): Promise<T> {
    const answered = await this.#call(spec, signal, { timeoutMs: MANAGE_TIMEOUT_MS, maxBytes, admitted: false, missing: missing !== undefined }, (answer) => {
      if (answer.status === 404) {
        return { missing: true as const };
      }
      const value = read(parseJson(answer.bytes, answer.truncated));
      if (value === undefined) {
        throw new CallFailure("unavailable");
      }
      return { missing: false as const, value };
    });
    if (answered.missing) {
      return (missing as () => T)();
    }
    return answered.value;
  }

  /**
   * One request to Composio, and once more after its own 429 that asks to wait 2 seconds or less. `admitted` calls ask the caps and the
   * account's day first. Every request that may have left is booked, and makes one audit line however it ends.
   */
  async #call<T>(
    spec: Spec,
    signal: AbortSignal,
    options: {
      readonly timeoutMs: number;
      readonly maxBytes: number;
      readonly admitted: boolean;
      readonly setup?: "link" | "identity";
      readonly missing?: boolean;
    },
    read: (answer: Answer, audit: Audit) => T,
  ): Promise<T> {
    const first = await this.#send(spec, signal, options);
    const wait = this.#retryWait(first);
    if (wait === undefined) {
      return this.#finish(spec, first, options, read);
    }
    first.audit.code = "retry";
    this.#audit(spec, first.audit, first.started);
    await (this.#host.sleep ?? sleep)(wait, signal);
    return this.#finish(spec, await this.#send(spec, signal, options), options, read);
  }

  /** How long to wait before sending again: only after Composio's own 429, and only when it asks for 2 seconds or less. */
  #retryWait(answer: Answer): number | undefined {
    if (answer.status !== 429) {
      return undefined;
    }
    const wait = retryAfterMs(answer.headers["retry-after"], this.#host.now());
    return wait !== undefined && wait <= RETRY_AFTER_MAX_MS ? wait : undefined;
  }

  /** Reads an answer as its call does, failing as rule 60 says for any status but a 2xx (or a 404 the call takes), and makes its audit line. */
  #finish<T>(
    spec: Spec,
    answer: Answer & { readonly audit: Audit; readonly started: number },
    options: { readonly missing?: boolean },
    read: (answer: Answer, audit: Audit) => T,
  ): T {
    const { audit } = answer;
    try {
      const ok = (answer.status >= 200 && answer.status <= 299) || (answer.status === 404 && options.missing === true);
      if (!ok) {
        throw failureOf(spec.op, answer.status, answer.bytes);
      }
      const value = read(answer, audit);
      audit.code = "ok";
      return value;
    } catch (error) {
      audit.code = error instanceof CallFailure ? error.code : "error";
      audit.left = !(error instanceof CallFailure && error.unsent);
      throw error;
    } finally {
      this.#audit(spec, audit, answer.started);
    }
  }

  /** What stops an admitted request: for connecting an account, the minute's cap (and else the minute's, then the account's day. */
  #refusal(setup: "link" | "identity" | undefined): "minute" | "account" | undefined {
    if (setup !== undefined) {
      return this.#limits.setupRefusal(setup === "link");
    }
    return this.#limits.refusal() ?? (this.#guard.allows() ? undefined : "account");
  }

  /** Sends one request, after the caps when admitted; fails as `#call`'s callers do when nothing came back. */
  async #send(
    spec: Spec,
    signal: AbortSignal,
    options: { readonly timeoutMs: number; readonly maxBytes: number; readonly admitted: boolean; readonly setup?: "link" | "identity" },
  ): Promise<Answer & { readonly audit: Audit; readonly started: number }> {
    signal.throwIfAborted();
    const started = this.#host.now();
    const audit: Audit = { status: 0, upstream: 0, code: "ok", left: false, bytes: 0 };
    if (options.admitted) {
      const refused = this.#refusal(options.setup);
      if (refused !== undefined) {
        audit.code = `limit_${refused}`;
        this.#audit(spec, audit, started);
        throw new CallFailure("limit_reached", { unsent: true, limit: refused });
      }
      this.#limits.count();
    }
    const url = `${COMPOSIO_API}${spec.path}${queryOf(spec.query)}`;
    const headers: Record<string, string> = { "x-api-key": this.#key, accept: "application/json" };
    if (spec.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(this.#host.timeoutMs ?? options.timeoutMs)]);
    audit.left = true;
    // Booked once it may have left, whatever comes back: a request Composio took and failed may still be billed.
    this.#guard.record(COMPOSIO_PRICE_USD, 1);
    let response: ApiResponse;
    try {
      response = await this.#fetch(url, {
        method: spec.method,
        headers,
        ...(spec.body === undefined ? {} : { body: JSON.stringify(spec.body) }),
        redirect: "manual",
        signal: deadline,
      });
    } catch (error) {
      audit.code = signal.aborted ? "aborted" : "unavailable";
      this.#audit(spec, audit, started);
      signal.throwIfAborted();
      throw new CallFailure("unavailable", { cause: error });
    }
    audit.status = response.status;
    const answered: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      answered[name.toLowerCase()] = value;
    });
    try {
      const { bytes, truncated } = await readCapped(response.body, options.maxBytes);
      audit.bytes = bytes.length;
      return { status: response.status, headers: answered, bytes, truncated, audit, started };
    } catch (error) {
      audit.code = signal.aborted ? "aborted" : "unavailable";
      this.#audit(spec, audit, started);
      signal.throwIfAborted();
      throw new CallFailure("unavailable", { cause: error });
    }
  }

  /** The audit line: what was asked and how it ended, in codes and counts. No user, account, endpoint, argument or answer. */
  #audit(spec: Spec, audit: Audit, started: number): void {
    this.#host.log("composio.call", {
      op: spec.op,
      ...(spec.toolkit === undefined ? {} : { toolkit: spec.toolkit }),
      ...(spec.tool === undefined ? {} : { tool: spec.tool }),
      ...(spec.connection === undefined ? {} : { connection: spec.connection }),
      status: audit.status,
      ...(audit.upstream === 0 ? {} : { upstream: audit.upstream }),
      code: audit.code,
      ...(audit.answered === undefined ? {} : { answered: audit.answered }),
      left: audit.left,
      bytes: audit.bytes,
      ms: Math.max(0, this.#host.now() - started),
    });
  }
}

/** The proxy's body (rule 57): the account and user always, the absolute endpoint, the headers as parameters, and a JSON body or bytes. */
function proxyBody(request: ProxyRequest): Readonly<Record<string, unknown>> {
  const names = Object.keys(request.headers).map((name) => name.toLowerCase());
  if (!isAccount(request.account) || !request.url.startsWith("https://") || names.includes("authorization") || !VERSION.test(request.version)) {
    throw new CallFailure("internal_error", { unsent: true });
  }
  const type = Object.entries(request.headers).find(([name]) => name.toLowerCase() === "content-type")?.[1];
  // Composio sets the provider's content type from the body it sends; the others go as they were written.
  const parameters = Object.entries(request.headers)
    .filter(([name]) => name.toLowerCase() !== "content-type")
    .map(([name, value]) => ({ name, value, type: "header" }));
  return {
    connected_account_id: request.account.account,
    user_id: request.account.user,
    endpoint: request.url,
    method: request.method,
    ...(parameters.length === 0 ? {} : { parameters }),
    ...bodyOf(request.body, type),
  };
}

/** A body that is a JSON object or array goes as `body`, which Composio sends as JSON; any other as `binary_body`, in base64 with its type. */
function bodyOf(body: string | undefined, type: string | undefined): Readonly<Record<string, unknown>> {
  if (body === undefined) {
    return {};
  }
  const json = parseText(body);
  if (typeof json === "object" && json !== null) {
    return { body: json };
  }
  return { binary_body: { base64: base64Of(new TextEncoder().encode(body)), content_type: type ?? "text/plain; charset=utf-8" } };
}

/** The link of a file Composio holds for an answer, when it is one of its signed storage links over https, with the type the file says it is. */
function fileOf(envelope: Readonly<Record<string, unknown>>): { readonly url: string; readonly type: string } | undefined {
  const file = envelope.binary_data;
  if (!isRecord(file) || typeof file.url !== "string" || typeof file.content_type !== "string") {
    return undefined;
  }
  const url = URL.parse(file.url);
  return url?.protocol === "https:" && url.port === "" && url.username === "" && url.password === "" && FILE_HOST.test(url.hostname)
    ? { url: url.href, type: file.content_type.slice(0, 200) }
    : undefined;
}

/** The provider's answer from Composio's: `data` as the text it was (JSON written again, as JSON), capped at a native call's bytes. */
function providerAnswer(status: number, envelope: Readonly<Record<string, unknown>>): ProviderResponse {
  const headers: Record<string, string> = {};
  if (isRecord(envelope.headers)) {
    for (const [name, value] of Object.entries(envelope.headers)) {
      if (typeof value === "string") {
        headers[name.toLowerCase()] = value;
      }
    }
  }
  // A file comes as a link to Composio's storage: the answer here says it holds no body, and `#proxy` reads the one file it follows.
  if (envelope.binary_data !== undefined && envelope.binary_data !== null) {
    return { status, headers, text: "", truncated: true };
  }
  const { data } = envelope;
  const text = textOf(data);
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= CALL_LIMITS.maxBytes) {
    return { status, headers, text, truncated: false };
  }
  return { status, headers, text: new TextDecoder().decode(bytes.subarray(0, CALL_LIMITS.maxBytes)), truncated: true };
}

/** The provider's body as text: as it came where Composio kept it as text, written again as JSON where it parsed it, and none where it had none. */
function textOf(data: unknown): string {
  if (typeof data === "string") {
    return data;
  }
  return data === undefined || data === null ? "" : JSON.stringify(data);
}

/**
 * A failed answer from Composio itself as a call's failure (rule 60): `unsent` where Composio refused the request before anything reached the
 * provider (a 4xx), not where it may have (408, 413 and 5xx). Composio's words are never read but the slug of a 404, which says what is missing.
 */
function failureOf(op: Op, status: number, bytes: Uint8Array): CallFailure {
  switch (status) {
    case 400:
      return new CallFailure("internal_error", { unsent: true });
    case 404: {
      const slug = slugOf(bytes);
      const account = op === "proxy" || slug === undefined || slug.toLowerCase().includes("connectedaccount");
      return new CallFailure(account ? "not_connected" : "internal_error", { unsent: true });
    }
    case 422:
      return new CallFailure("not_connected", { unsent: true });
    case 429:
      return new CallFailure("limit_reached", { unsent: true });
    case 408:
    case 413:
      return new CallFailure("unavailable");
    default:
      return new CallFailure("unavailable", { unsent: status >= 400 && status < 500 });
  }
}

function slugOf(bytes: Uint8Array): string | undefined {
  const json = parseJson(bytes, false);
  const error = isRecord(json) ? json.error : undefined;
  return isRecord(error) && typeof error.slug === "string" ? error.slug : undefined;
}

function accountState(json: unknown): ComposioAccountState | undefined {
  if (!isRecord(json) || typeof json.id !== "string" || typeof json.status !== "string" || !isRecord(json.toolkit) || !isRecord(json.auth_config)) {
    return undefined;
  }
  const { toolkit, auth_config: config } = json;
  if (typeof toolkit.slug !== "string" || typeof config.id !== "string") {
    return undefined;
  }
  return {
    id: json.id,
    status: json.status,
    toolkit: toolkit.slug,
    authConfig: config.id,
    managed: config.is_composio_managed === true,
    configDisabled: config.is_disabled === true,
    disabled: json.is_disabled === true,
  };
}

function accountPage(json: unknown): { readonly items: ComposioAccountState[]; readonly next: string | undefined } | undefined {
  if (!isRecord(json) || !Array.isArray(json.items)) {
    return undefined;
  }
  const items = json.items.map(accountState);
  if (items.some((item) => item === undefined)) {
    return undefined;
  }
  const next = typeof json.next_cursor === "string" && json.next_cursor !== "" ? json.next_cursor : undefined;
  return { items: items as ComposioAccountState[], next };
}

function configPage(json: unknown): { readonly items: ComposioListedConfig[]; readonly next: string | undefined } | undefined {
  if (!isRecord(json) || !Array.isArray(json.items)) {
    return undefined;
  }
  const items: ComposioListedConfig[] = [];
  for (const item of json.items) {
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      !ID.test(item.id) ||
      typeof item.name !== "string" ||
      !isRecord(item.toolkit) ||
      typeof item.toolkit.slug !== "string"
    ) {
      return undefined;
    }
    const created = typeof item.created_at === "string" ? Date.parse(item.created_at) : Number.NaN;
    items.push({
      id: item.id,
      name: item.name,
      toolkit: item.toolkit.slug,
      managed: item.is_composio_managed === true,
      enabled: item.status === "ENABLED",
      scheme: typeof item.auth_scheme === "string" ? item.auth_scheme : "",
      created: Number.isFinite(created) ? created : 0,
    });
  }
  const next = typeof json.next_cursor === "string" && json.next_cursor !== "" ? json.next_cursor : undefined;
  return { items, next };
}

function authConfigOf(json: unknown): ComposioAuthConfig | undefined {
  if (!isRecord(json) || typeof json.id !== "string" || !isRecord(json.toolkit) || typeof json.toolkit.slug !== "string") {
    return undefined;
  }
  return { id: json.id, toolkit: json.toolkit.slug, managed: json.is_composio_managed === true, enabled: json.status === "ENABLED" };
}

function isAccount(account: ComposioAccount): boolean {
  return ID.test(account.account) && ID.test(account.user);
}

function toolkitOf(toolkit: string): { readonly toolkit?: string } {
  return TOOLKIT.test(toolkit) ? { toolkit } : {};
}

function queryOf(query: Spec["query"]): string {
  if (query === undefined || query.length === 0) {
    return "";
  }
  return `?${query.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join("&")}`;
}

/** `Retry-After` in ms: delta seconds, or an HTTP date; `undefined` when absent or neither. */
export function retryAfterMs(value: string | undefined, now: number): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (/^[0-9]{1,6}$/.test(value.trim())) {
    return Number(value.trim()) * 1000;
  }
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : undefined;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", aborted);
      resolve();
    }, ms);
    const aborted = (): void => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", aborted, { once: true });
  });
}

function parseJson(bytes: Uint8Array, truncated: boolean): unknown {
  return truncated ? undefined : parseText(new TextDecoder().decode(bytes));
}

function parseText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function base64Of(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A page of a toolkit's tools; undefined when it isn't one. */
function toolPage(json: unknown): ToolListing[] | undefined {
  if (!isRecord(json) || !Array.isArray(json.items)) {
    return undefined;
  }
  return json.items.flatMap((item) => toolOf(item));
}

/**
 * One tool as Composio lists it, or none when it isn't one: its hints from its tags (`readOnlyHint`, `destructiveHint`), and from any
 * annotations it carries the same way. A tool without the read-only hint is never read as one.
 */
function toolOf(item: unknown): ToolListing[] {
  if (!isRecord(item) || typeof item.slug !== "string" || !TOOL_SLUG.test(item.slug)) {
    return [];
  }
  const toolkit = isRecord(item.toolkit) && typeof item.toolkit.slug === "string" ? item.toolkit.slug : undefined;
  if (toolkit === undefined || !TOOLKIT.test(toolkit)) {
    return [];
  }
  const labels = Array.isArray(item.tags) ? item.tags.filter((tag): tag is string => typeof tag === "string") : [];
  const tags = labels.map((tag) => tag.toLowerCase());
  const notes = isRecord(item.annotations) ? item.annotations : {};
  const hinted = (name: string): boolean => tags.includes(name.toLowerCase()) || notes[name] === true;
  const schema = isRecord(item.input_parameters) ? item.input_parameters : {};
  const deprecated = item.is_deprecated === true || (isRecord(item.deprecated) && item.deprecated.is_deprecated === true);
  return [
    {
      slug: item.slug,
      toolkit,
      description: [item.description, item.name].find((words): words is string => typeof words === "string") ?? "",
      schema,
      ...(typeof item.name === "string" ? { name: item.name } : {}),
      readOnly: hinted("readOnlyHint"),
      destructive: hinted("destructiveHint"),
      deprecated,
      // Its categories, which the check of what it costs reads: the hints are ours to read, not the check's.
      tags: labels.filter((tag) => !/hint$/iu.test(tag)).slice(0, 16),
    },
  ];
}
