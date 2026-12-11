// A connection whose grant Composio holds (connectors spec, rules 41, 43 and 48): one made for one call, as a native connection is. It keeps
// a native connection's refusals and hands the provider's request to a `ComposioProxy`, which the edge's Composio adapter implements: that
// adapter adds the API key, meters the call and sends it to Composio's proxy, which adds the credential. No token is ever here.
import type { ComposioRecord, PermissionLevel } from "@sylo/protocol/connectors/record";
import { ownedReads } from "./allowlist/owned-reads.ts";
import { CallFailure, type ConnectionView, type ProviderRequest, type ProviderResponse } from "./connection.ts";
import { levelAllows } from "./definition.ts";
import type { ComposioBinding } from "./entry.ts";

const METHOD = /^(?:GET|HEAD|POST|PUT|PATCH|DELETE)$/;

/** The connected account a call goes through, as the connection's record names it: never left for Composio to pick. */
export type ComposioAccount = ComposioRecord["composio"];

/**
 * A provider request for Composio's proxy: the account it goes through, the toolkit version, and the request as the handler wrote it.
 * `connection` is our own id of the connection, which the adapter's audit line names in place of any of Composio's ids.
 */
export interface ProxyRequest {
  readonly account: ComposioAccount;
  readonly connection: string;
  readonly toolkit: string;
  readonly version: string;
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
}

/**
 * Sends a request through Composio's proxy and gives back the provider's status, headers and body as they came, capped as a native call's
 * are. It fails with a `CallFailure`: `unsent` only when nothing left for Composio. It never retries a request that may have left.
 */
export interface ComposioProxy {
  proxy(request: ProxyRequest, signal: AbortSignal): Promise<ProviderResponse>;
}

/** A call of one of Composio's tools (rule 58): the account, the toolkit's pinned version, the tool's slug and its arguments. */
export interface ToolRequest {
  readonly account: ComposioAccount;
  readonly connection: string;
  readonly toolkit: string;
  readonly version: string;
  readonly tool: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}

/**
 * What a tool answered: whether it ran successfully, its data, and the tool's own error when it didn't. Both are outside content, as a provider's
 * answer is: a mapper makes words of our own from them, and neither is ever logged.
 */
export interface ToolAnswer {
  readonly successful: boolean;
  readonly data: unknown;
  readonly error: string | undefined;
  /** Our own word that the connection has no such tool, for a tool only the connector's MCP server has; Composio was not asked. */
  readonly unsupported?: true;
}

/** What a read of a toolkit's catalogue asks for (rule 117): the tools matching `query`, or those of `slugs`, at the binding's pinned version. */
export interface ToolListRequest {
  readonly toolkit: string;
  readonly version: string;
  readonly query?: string;
  readonly slugs?: readonly string[];
  readonly limit: number;
  /** Rule 136: the listing is a generic connection's, so each tool's `changes` answer is read too. */
  readonly generic?: true;
}

/**
 * One tool of a toolkit's catalogue as the provider lists it: its slug and toolkit, its description and input schema (the provider's words,
 * outside content), and its hints, which our code alone turns into a class.
 */
export interface ToolListing {
  readonly slug: string;
  readonly toolkit: string;
  /** The provider's title of it, where it gives one. */
  readonly name?: string;
  readonly description: string;
  readonly schema: Readonly<Record<string, unknown>>;
  readonly readOnly: boolean;
  readonly destructive: boolean;
  readonly deprecated: boolean;
  /** The provider's other tags (its categories), which the check of what a tool costs reads beside its words. */
  readonly tags?: readonly string[];
  /**
   * Whether running it may spend money or start use that is billed (rule 117): the adapter's check of the tool, made once. Absent, or anything
   * but false, is yes: a tool no check cleared is never run.
   */
  readonly spends?: boolean;
  /**
   * Whether running it changes, creates, sends or deletes anything (rule 136), from the same background read as `spends`: only a plain no is false. Absent, or
   * anything but false, is yes, so a generic connection's tool is a `read` only where the provider's hint and this agree.
   */
  readonly changes?: boolean;
}

/** Runs one of Composio's tools for an account, failing as the proxy does (`CallFailure`); it never retries a tool that may have run. */
export interface ComposioTools {
  execute(request: ToolRequest, signal: AbortSignal): Promise<ToolAnswer>;
  /** From connectors 1.26: the toolkit's catalogue (rule 117), where the adapter reads it; a home's gateway doesn't, and its connections have none. */
  tools?(request: ToolListRequest, signal: AbortSignal): Promise<readonly ToolListing[]>;
}

/** A tool of a connection's catalogue as a handler gets it (rule 117): its slug, words, class and arguments' schema. */
export interface CatalogEntry {
  readonly slug: string;
  readonly summary: string;
  readonly class: PermissionLevel;
  readonly schema: Readonly<Record<string, unknown>>;
  /** Whether it may spend money or start billed use: the adapter's check, yes unless it said no. A connection never runs such a tool. */
  readonly spends: boolean;
}

/**
 * Whether `slug` is a read Sylo owns for a binding's toolkit at its pinned version (rule 117, from 1.34): what a Read account of a connector whose token can hold
 * more than its level may run, wherever it runs it (the connection's catalogue, a home's gateway). False where the toolkit has no list too, so the caller asks
 * `ownedReads` first when it needs to tell the two apart.
 */
export function isOwnedRead(binding: Pick<ComposioBinding, "toolkit" | "version">, slug: string): boolean {
  return ownedReads(binding.toolkit, binding.version)?.has(slug) === true;
}

/**
 * A catalogue tool's class (rule 117), from the provider's hints and the classes the connector offers: one marked read-only is `read`; one marked destructive
 * is `act`; any other change is the lowest change class offered, `draft` or else `act`. Never `read` without the hint. A class the connector doesn't offer
 * leaves the tool out (undefined): its connections can never run it.
 *
 * Where Sylo owns the toolkit's reads (`owned`, from 1.34: a toolkit whose token can hold more than its connection's level, so that the token bounds nothing),
 * the hint is only the second condition: a tool is a `read` only if its slug is on the owned list, and a tool the list does not name is a change however it is
 * tagged, which a Read connection can never run.
 */
export function catalogClass(
  listing: Pick<ToolListing, "readOnly" | "destructive" | "changes"> & { readonly slug?: string },
  offered: readonly PermissionLevel[],
  owned?: ReadonlySet<string>,
  generic = false,
): PermissionLevel | undefined {
  const listed = owned === undefined || (listing.slug !== undefined && owned.has(listing.slug));
  if (listing.readOnly && !listing.destructive && listed && settled(listing, generic)) {
    return offered.includes("read") ? "read" : undefined;
  }
  if (listing.destructive) {
    return offered.includes("act") ? "act" : undefined;
  }
  // A change the provider doesn't mark destructive, or a tool it calls a read that Sylo does not own as one: the lowest change class the connector offers.
  return (["draft", "act"] as const).find((cls) => offered.includes(cls));
}

/** From 1.35 (rule 136): a generic connection's tool is a `read` only when the background read also said plainly that running it changes nothing. */
function settled(listing: Pick<ToolListing, "changes">, generic: boolean): boolean {
  return !generic || listing.changes === false;
}

/** Composio as a connection reaches it: the proxy, and its tools. */
export type ComposioService = ComposioProxy & ComposioTools;

/** Where no Composio adapter is configured: every call fails `unavailable` before anything is sent. */
export const NO_COMPOSIO: ComposioService = Object.freeze({
  proxy: async (): Promise<ProviderResponse> => {
    throw new CallFailure("unavailable", { unsent: true });
  },
  execute: async (): Promise<ToolAnswer> => {
    throw new CallFailure("unavailable", { unsent: true });
  },
});

/** A tool call as a handler asks for it: our name of the tool, the toolkit version it was written for, and the tool's arguments. */
export interface ToolCall {
  readonly name: string;
  readonly version: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  /** Present when the tool has a form for the connector's own MCP server: Composio ignores it, and answers `unsupported` for a tool it doesn't list. */
  readonly mcp?: unknown;
  /** From 1.26: a tool of the toolkit's catalogue by its slug (rule 117); `name` is then `<connector>.<slug>`, and `version` is not read. */
  readonly slug?: string;
}

const SLUG = /^[A-Z][A-Z0-9_]{0,127}$/;

export class ComposioConnection implements ConnectionView {
  readonly id: string;
  readonly provider: string;
  readonly label: string;
  readonly level: ConnectionView["level"];
  /** The classes its calls may be of (rule 88), or undefined for those at or below its level. */
  readonly #allow: readonly ConnectionView["level"][] | undefined;
  readonly #binding: ComposioBinding;
  readonly #account: ComposioAccount;
  readonly #proxy: ComposioService;

  /** Whether the entry is a generic one (rule 133), whose tools' classes need the background read's second answer (rule 136). */
  readonly #generic: boolean;

  /** Whether a catalogue tool the adapter says may spend is run: set by the caller only in a mode with no gates; the account's ceiling and the metering still bound the money. */
  readonly #spendingTools: boolean;

  constructor(view: ConnectionView, binding: ComposioBinding, account: ComposioAccount, proxy: ComposioService, generic = false, spendingTools = false) {
    this.#generic = generic;
    this.#spendingTools = spendingTools;
    this.id = view.id;
    this.provider = view.provider;
    this.label = view.label;
    this.level = view.level;
    this.#allow = view.allow === undefined ? undefined : Object.freeze([...view.allow]);
    this.#binding = binding;
    this.#account = account;
    this.#proxy = proxy;
    Object.freeze(this);
  }

  /**
   * Sends `request` through Composio for this connection's account. A binding that rides on tools takes no raw request, and a request for
   * anywhere but the binding's `api` origins, or carrying its own `Authorization`, which Composio would let override its credential, is a
   * handler's bug: `internal_error`, and nothing is sent.
   */
  async call(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResponse> {
    const { via } = this.#binding;
    const headers = Object.keys(request.headers ?? {});
    const allowed =
      via.kind === "proxy" &&
      METHOD.test(request.method) &&
      via.api.some((origin) => request.url.startsWith(`${origin}/`)) &&
      !headers.some((name) => name.toLowerCase() === "authorization");
    if (!allowed) {
      throw new CallFailure("internal_error", { unsent: true });
    }
    // An upload of bytes (an email with files) goes through a native connection only: Composio's proxy takes a body as text, and nothing is sent.
    if (typeof request.body !== "string" && request.body !== undefined) {
      throw new CallFailure("unavailable", { unsent: true });
    }
    signal.throwIfAborted();
    return this.#proxy.proxy(
      {
        account: this.#account,
        connection: this.id,
        toolkit: this.#binding.toolkit,
        version: this.#binding.version,
        method: request.method,
        url: request.url,
        headers: request.headers ?? {},
        ...(request.body === undefined ? {} : { body: request.body }),
      },
      signal,
    );
  }
  /**
   * Runs one of the binding's tools by our name (connectors spec, rule 82), at the version it was written for. A tool the binding doesn't
   * list, a version that isn't the binding's, or a tool of a class the connection doesn't allow (rule 88) is a handler's bug:
   * `internal_error`, nothing sent.
   */
  async tool(call: ToolCall, signal: AbortSignal): Promise<ToolAnswer> {
    const { via, version, toolkit } = this.#binding;
    if (call.slug !== undefined) {
      return this.#catalogTool(call, call.slug, signal);
    }
    const entry = via.kind === "tools" ? via.tools.find((tool) => tool.name === call.name) : undefined;
    // A tool with a form for the connector's MCP server that this binding doesn't list is one only that server has (Notion's comment).
    if (entry === undefined && call.mcp !== undefined && call.version === version) {
      return { successful: false, data: undefined, error: undefined, unsupported: true };
    }
    if (entry === undefined || call.version !== version || !(this.#allow?.includes(entry.class) ?? levelAllows(this.level, entry.class))) {
      throw new CallFailure("internal_error", { unsent: true });
    }
    signal.throwIfAborted();
    return this.#proxy.execute({ account: this.#account, connection: this.id, toolkit, version, tool: entry.tool, arguments: call.arguments }, signal);
  }

  /**
   * The toolkit's catalogue (rule 117): its tools matching `query`, or the one `slug` names, at the binding's pinned version, each with the
   * class `catalogClass` gives it; a tool whose class the connector doesn't offer, a deprecated one and one of another toolkit are left out. A
   * binding without tools has none.
   */
  async catalog(ask: { readonly query?: string; readonly slug?: string; readonly limit: number }, signal: AbortSignal): Promise<CatalogEntry[]> {
    const { via, version, toolkit, levels } = this.#binding;
    if (via.kind !== "tools") {
      return [];
    }
    const list = this.#proxy.tools?.bind(this.#proxy);
    if (list === undefined) {
      throw new CallFailure("unavailable", { unsent: true });
    }
    if (ask.slug !== undefined && !SLUG.test(ask.slug)) {
      return [];
    }
    const limit = Math.max(1, Math.min(20, Math.trunc(ask.limit)));
    const listed = await list(
      {
        toolkit,
        version,
        limit,
        ...(this.#generic ? { generic: true as const } : {}),
        ...(ask.slug === undefined ? {} : { slugs: [ask.slug] }),
        ...(ask.query === undefined || ask.slug !== undefined ? {} : { query: ask.query }),
      },
      signal,
    );
    return listed.flatMap((listing) => {
      const cls = catalogClass(listing, levels, ownedReads(toolkit, version), this.#generic);
      const fits = listing.toolkit === toolkit && !listing.deprecated && SLUG.test(listing.slug) && (ask.slug === undefined || listing.slug === ask.slug);
      return cls === undefined || !fits
        ? []
        : [{ slug: listing.slug, summary: listing.description, class: cls, schema: listing.schema, spends: listing.spends !== false }];
    });
  }

  /**
   * A catalogue tool by slug (rule 117): its class read from the catalogue here, never the handler's, and refused as rule 82 refuses (a name that
   * isn't `<connector>.<slug>`, a slug the catalogue doesn't have, a class the connection doesn't allow, a tool that may spend money) with
   * `internal_error`, nothing sent.
   */
  async #catalogTool(call: ToolCall, slug: string, signal: AbortSignal): Promise<ToolAnswer> {
    const { toolkit, version } = this.#binding;
    if (!SLUG.test(slug) || call.name !== `${this.provider}.${slug}`) {
      throw new CallFailure("internal_error", { unsent: true });
    }
    const [entry] = await this.catalog({ slug, limit: 1 }, signal);
    const spendsHeld = entry?.spends === true && !this.#spendingTools;
    if (entry === undefined || entry.slug !== slug || spendsHeld || !(this.#allow?.includes(entry.class) ?? levelAllows(this.level, entry.class))) {
      throw new CallFailure("internal_error", { unsent: true });
    }
    signal.throwIfAborted();
    return this.#proxy.execute({ account: this.#account, connection: this.id, toolkit, version, tool: slug, arguments: call.arguments }, signal);
  }
}
