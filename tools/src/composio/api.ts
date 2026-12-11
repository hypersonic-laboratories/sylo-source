// Composio's REST API (v3.1) for the maintainers' Composio commands (docs/ops/composio.md), run by hand: not the Worker's metered adapter
// (apps/edge/src/connectors/composio/), which is the only path a person's Sylo takes. The key goes only into `x-api-key`; nothing of Composio's
// answers' words is ever passed on, as an error's message can echo a part of the key: failures carry the status and the error's slug alone.
import { readFileSync } from "node:fs";

export const COMPOSIO_API = "https://backend.composio.dev/api/v3.1";

/** Pages of a list read at most: a staging project holds a few dozen auth configs and accounts. */
const MAX_PAGES = 20;
const TIMEOUT_MS = 30_000;
const SLUG = /^[A-Za-z0-9_.]{1,64}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** A request Composio refused or couldn't answer: its HTTP status (0 when nothing came back) and its error's slug, never its message. */
export class ComposioApiError extends Error {
  override readonly name = "ComposioApiError";
  readonly status: number;
  readonly slug: string | undefined;

  constructor(what: string, failure: { readonly status: number; readonly slug?: string | undefined; readonly cause?: unknown }) {
    const { status, slug } = failure;
    super(`${what}: ${status === 0 ? "no answer from Composio" : `Composio answered ${status}`}${slug === undefined ? "" : ` (${slug})`}`, {
      cause: failure.cause,
    });
    this.status = status;
    this.slug = slug;
  }
}

export interface AuthConfig {
  readonly id: string;
  readonly toolkit: string;
  readonly managed: boolean;
  readonly enabled: boolean;
  /** The config's name in the project, as made ("sylo-slack-read"); empty when Composio gave none. */
  readonly name: string;
  /** The scopes of its credentials' `scopes`, which for Slack are the bot's and for the rest the user's, when Composio echoes any (a comma or space separated string, or a list). */
  readonly scopes?: readonly string[];
  /** The scopes of its credentials' `user_scopes`, which only Slack has, when Composio echoes any. */
  readonly userScopes?: readonly string[];
}

export interface ConnectedAccount {
  readonly id: string;
  /** Composio's user id the account was made under; empty where the list didn't say. */
  readonly user: string;
  readonly toolkit: string;
  readonly status: string;
  readonly authConfig: string;
}

/** What a list of something the key may not be allowed to read came to: a count, or the status that refused it. */
export type Listing = { readonly readable: true; readonly count: number } | { readonly readable: false; readonly status: number };

export interface ToolAnswer {
  readonly successful: boolean;
  readonly data: unknown;
}

export interface ComposioApi {
  authConfigs(): Promise<AuthConfig[]>;
  accounts(filter: { readonly user?: string; readonly toolkits?: readonly string[]; readonly statuses?: readonly string[] }): Promise<ConnectedAccount[]>;
  /** Counts what a list path holds, telling a refusal for lack of permission (401, 403) from an answer. */
  count(path: string): Promise<Listing>;
  execute(
    tool: string,
    request: { readonly account: ConnectedAccount; readonly version: string; readonly arguments: Readonly<Record<string, unknown>> },
  ): Promise<ToolAnswer>;
  /** A GET through the proxy: the provider's status, and its body for the caller to read, never to print. */
  proxyGet(account: ConnectedAccount, url: string): Promise<{ readonly status: number; readonly data: unknown }>;
  deleteAccount(account: ConnectedAccount): Promise<void>;
}

/** The key from `COMPOSIO_API_KEY`, or from a `.dev.vars` file's line of that name; never printed. */
export function keyFrom(environ: NodeJS.ProcessEnv, devVars: string | undefined): string | undefined {
  if (devVars !== undefined) {
    let text: string;
    try {
      text = readFileSync(devVars, "utf8");
    } catch {
      return undefined;
    }
    const line = text.split(/\r?\n/).find((each) => /^\s*COMPOSIO_API_KEY\s*=/.test(each));
    const value = line
      ?.slice(line.indexOf("=") + 1)
      .trim()
      .replace(/^(["'])(.*)\1$/, "$2");
    return value === undefined || value === "" ? undefined : value;
  }
  const value = environ.COMPOSIO_API_KEY?.trim();
  return value === undefined || value === "" ? undefined : value;
}

export function composioApi(key: string, fetchFn: Fetch = fetch): ComposioApi {
  return new ComposioRest(key, fetchFn);
}

type Query = readonly (readonly [string, string])[];

class ComposioRest implements ComposioApi {
  readonly #key: string;
  readonly #fetch: Fetch;

  constructor(key: string, fetchFn: Fetch) {
    this.#key = key;
    this.#fetch = fetchFn;
  }

  async authConfigs(): Promise<AuthConfig[]> {
    const items = await this.#pages("listing auth configs", "/auth_configs", [
      ["show_disabled", "true"],
      ["limit", "200"],
    ]);
    return items.map(authConfigOf).filter((config) => config !== undefined);
  }

  async accounts(filter: {
    readonly user?: string;
    readonly toolkits?: readonly string[];
    readonly statuses?: readonly string[];
  }): Promise<ConnectedAccount[]> {
    // Lists go comma-separated, as the adapter and Composio's own client write them.
    const lists: [string, readonly string[]][] = [
      ["user_ids", filter.user === undefined ? [] : [filter.user]],
      ["toolkit_slugs", filter.toolkits ?? []],
      ["statuses", filter.statuses ?? []],
    ];
    const query: [string, string][] = [
      ["limit", "100"],
      ...lists.filter(([, values]) => values.length > 0).map(([name, values]): [string, string] => [name, values.join(",")]),
    ];
    const items = await this.#pages("listing connected accounts", "/connected_accounts", query);
    return items.map(accountOf).filter((account) => account !== undefined);
  }

  async count(path: string): Promise<Listing> {
    let json: unknown;
    try {
      json = await this.#call(`listing ${path}`, "GET", path, []);
    } catch (error) {
      if (error instanceof ComposioApiError && (error.status === 401 || error.status === 403)) {
        return { readable: false, status: error.status };
      }
      throw error;
    }
    const count = countOf(json);
    if (count === undefined) {
      throw new ComposioApiError(`listing ${path}: an answer of an unknown shape`, { status: 200 });
    }
    return { readable: true, count };
  }

  async execute(
    tool: string,
    request: { readonly account: ConnectedAccount; readonly version: string; readonly arguments: Readonly<Record<string, unknown>> },
  ): Promise<ToolAnswer> {
    const body = { ...accountMembers(request.account), version: request.version, arguments: request.arguments };
    const json = await this.#call(`running ${tool}`, "POST", `/tools/execute/${tool}`, [], body);
    if (!isRecord(json)) {
      throw new ComposioApiError(`running ${tool}: an answer of an unknown shape`, { status: 200 });
    }
    return { successful: json.successful === true, data: json.data };
  }

  async proxyGet(account: ConnectedAccount, url: string): Promise<{ readonly status: number; readonly data: unknown }> {
    const body = { ...accountMembers(account), endpoint: url, method: "GET" };
    const json = await this.#call("a request through the proxy", "POST", "/tools/execute/proxy", [], body);
    if (!isRecord(json) || typeof json.status !== "number") {
      throw new ComposioApiError("a request through the proxy: an answer of an unknown shape", { status: 200 });
    }
    return { status: json.status, data: json.data };
  }

  async deleteAccount(account: ConnectedAccount): Promise<void> {
    await this.#call("deleting a connected account", "DELETE", `/connected_accounts/${encodeURIComponent(account.id)}`, []);
  }

  async #call(what: string, method: string, path: string, query: Query, body?: unknown): Promise<unknown> {
    const url = new URL(`${COMPOSIO_API}${path}`);
    for (const [name, value] of query) {
      url.searchParams.append(name, value);
    }
    const headers: Record<string, string> = { "x-api-key": this.#key, accept: "application/json" };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
    }
    let response: Response;
    try {
      response = await this.#fetch(url.toString(), {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new ComposioApiError(what, { status: 0, cause: error });
    }
    const json = parse(await response.text());
    if (!response.ok) {
      throw new ComposioApiError(what, { status: response.status, slug: slugOf(json) });
    }
    return json;
  }

  async #pages(what: string, path: string, query: Query): Promise<unknown[]> {
    const items: unknown[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const json = await this.#call(what, "GET", path, cursor === undefined ? query : [...query, ["cursor", cursor]]);
      if (!isRecord(json) || !Array.isArray(json.items)) {
        throw new ComposioApiError(`${what}: an answer of an unknown shape`, { status: 200 });
      }
      items.push(...json.items);
      cursor = typeof json.next_cursor === "string" && json.next_cursor !== "" ? json.next_cursor : undefined;
      if (cursor === undefined) {
        return items;
      }
    }
    throw new ComposioApiError(`${what}: more than ${MAX_PAGES} pages`, { status: 200 });
  }
}

/** The account a call goes through, and its user where the list named one: never left for Composio to pick. */
function accountMembers(account: ConnectedAccount): Readonly<Record<string, string>> {
  return { connected_account_id: account.id, ...(account.user === "" ? {} : { user_id: account.user }) };
}

function countOf(json: unknown): number | undefined {
  if (Array.isArray(json)) {
    return json.length;
  }
  if (isRecord(json) && typeof json.total_items === "number") {
    return json.total_items;
  }
  return isRecord(json) && Array.isArray(json.items) ? json.items.length : undefined;
}

function authConfigOf(json: unknown): AuthConfig | undefined {
  if (!isRecord(json) || typeof json.id !== "string" || !ID.test(json.id) || !isRecord(json.toolkit) || typeof json.toolkit.slug !== "string") {
    return undefined;
  }
  const credentials = isRecord(json.credentials) ? json.credentials : {};
  const scopes = scopeList(credentials.scopes);
  const userScopes = scopeList(credentials.user_scopes);
  return {
    id: json.id,
    toolkit: json.toolkit.slug,
    managed: json.is_composio_managed === true,
    enabled: json.status === "ENABLED",
    name: typeof json.name === "string" ? json.name : "",
    ...(scopes === undefined ? {} : { scopes }),
    ...(userScopes === undefined ? {} : { userScopes }),
  };
}

/** One field of a config's `credentials` as a list of scopes; undefined where Composio shows none. The two fields are never merged: they are two grants. */
function scopeList(value: unknown): string[] | undefined {
  let list: unknown[] = [];
  if (typeof value === "string") {
    list = value.split(/[\s,]+/u);
  } else if (Array.isArray(value)) {
    list = value;
  }
  const scopes = list.filter((scope): scope is string => typeof scope === "string" && scope !== "");
  return scopes.length === 0 ? undefined : scopes;
}

function accountOf(json: unknown): ConnectedAccount | undefined {
  if (!isRecord(json) || typeof json.id !== "string" || !ID.test(json.id) || typeof json.status !== "string" || !isRecord(json.toolkit)) {
    return undefined;
  }
  const { toolkit } = json;
  const config = isRecord(json.auth_config) && typeof json.auth_config.id === "string" ? json.auth_config.id : "";
  const user = typeof json.user_id === "string" && ID.test(json.user_id) ? json.user_id : "";
  return typeof toolkit.slug === "string" ? { id: json.id, user, toolkit: toolkit.slug, status: json.status, authConfig: config } : undefined;
}

function slugOf(json: unknown): string | undefined {
  const error = isRecord(json) ? json.error : undefined;
  return isRecord(error) && typeof error.slug === "string" && SLUG.test(error.slug) ? error.slug : undefined;
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
