// Finding out what a custom address is (connectors spec, rule 121): an MCP server with no sign-in, or one behind OAuth whose protected-resource
// and authorization-server documents (RFC 9728, RFC 8414, OpenID discovery) say where to sign in. Everything read is untrusted: each URL passes
// `customOrigin` before a request goes to it, no redirect is followed, and a bad document ends the probe with nothing kept.
import { type ApiFetch, CallFailure } from "../connection.ts";
import { type McpServerInfo, openMcp } from "../mcp.ts";
import { endpointCaller } from "./caller.ts";
import { customOrigin, parseUrl } from "./origin.ts";
import { type ListedTools, listTools } from "./tools.ts";

/** The most documents a probe reads, the most bytes of each, and how long each may take. */
export const MAX_DOCUMENTS = 3;
export const MAX_DOCUMENT_BYTES = 65_536;
export const DOCUMENT_TIMEOUT_MS = 10_000;
/** The most requests for documents, those that found nothing included. */
const MAX_LOOKUPS = 6;
const MAX_SCOPES = 64;

export interface CustomDeps {
  readonly fetch: ApiFetch;
  /** Sylo's own hosts in this environment, which no custom URL may name. */
  readonly own: readonly string[];
}

export interface OauthDiscovery {
  readonly issuer: string;
  readonly authorize: string;
  readonly token: string;
  readonly revoke?: string;
  /** The server's dynamic registration endpoint (RFC 7591), when it has one. */
  readonly registration?: string;
  /** Whether the server takes a client identified by a metadata document's URL. */
  readonly clientIdMetadata: boolean;
  readonly scopes: readonly string[];
  /** The resource (RFC 8707) the token is for. */
  readonly resource: string;
}

export type ProbeFailure = "invalid_flag_value" | "not_mcp" | "unavailable";

export type Probed =
  | {
      readonly ok: true;
      /** The endpoint as accepted, which the person's tap and every later call use. */
      readonly endpoint: string;
      readonly auth: { readonly kind: "none" } | ({ readonly kind: "oauth" } & OauthDiscovery);
      /** Known only for a server that answered without a sign-in. */
      readonly serverInfo: McpServerInfo | undefined;
      readonly tools: Extract<ListedTools, { ok: true }> | undefined;
    }
  | { readonly ok: false; readonly code: ProbeFailure };

class Ended extends Error {}

/** Posts `initialize` with no token (rule 121): `200` with a server's answer is no sign-in; `401` leads to the documents; anything else is not an MCP server. */
export async function probe(url: string, deps: CustomDeps, signal: AbortSignal): Promise<Probed> {
  const checked = customOrigin(url, deps.own);
  if (!checked.ok) {
    return { ok: false, code: "invalid_flag_value" };
  }
  const endpoint = checked.url.href;
  const caller = endpointCaller({ fetch: deps.fetch, endpoint });
  try {
    const opened = await openMcp(caller, endpoint, AbortSignal.any([signal, AbortSignal.timeout(DOCUMENT_TIMEOUT_MS)]));
    if (opened.kind === "refused") {
      return { ok: false, code: "not_mcp" };
    }
    if (opened.kind === "open") {
      const listed = await listTools(endpoint, caller, signal, opened.session);
      return { ok: true, endpoint, auth: { kind: "none" }, serverInfo: opened.session.serverInfo, tools: listed.ok ? listed : undefined };
    }
    const oauth = await discover(endpoint, opened.authenticate, deps, signal);
    return { ok: true, endpoint, auth: { kind: "oauth", ...oauth }, serverInfo: undefined, tools: undefined };
  } catch (error) {
    signal.throwIfAborted();
    return { ok: false, code: failureOf(error) };
  }
}

function failureOf(error: unknown): ProbeFailure {
  if (error instanceof Ended) {
    return "not_mcp";
  }
  return error instanceof CallFailure && error.code !== "unavailable" ? "not_mcp" : "unavailable";
}

const RESOURCE_METADATA = 'resource_metadata="';
const SCOPE = /^[\x21\x23-\x5b\x5d-\x7e]{1,512}$/;
function metadataAddress(header: string): string | undefined {
  const start = header.toLowerCase().indexOf(RESOURCE_METADATA);
  if (start === -1) {
    return undefined;
  }
  const from = start + RESOURCE_METADATA.length;
  const end = header.indexOf('"', from);
  return end === -1 || end - from > 2048 ? undefined : header.slice(from, end);
}

type Document = Readonly<Record<string, unknown>>;

/** Reads documents for one probe: each address is checked before anything is sent, and the probe's budget of lookups and documents is spent here. */
function documentReader(deps: CustomDeps, signal: AbortSignal): (address: string) => Promise<Document | undefined> {
  const budget = { lookups: 0, documents: 0 };
  return async (address) => {
    const checked = customOrigin(address, deps.own);
    if (!checked.ok || budget.lookups >= MAX_LOOKUPS || budget.documents >= MAX_DOCUMENTS) {
      throw new Ended();
    }
    budget.lookups += 1;
    const caller = endpointCaller({ fetch: deps.fetch, endpoint: checked.url.href, maxBytes: MAX_DOCUMENT_BYTES });
    const answer = await caller.call(
      { method: "GET", url: checked.url.href, headers: { accept: "application/json" } },
      AbortSignal.any([signal, AbortSignal.timeout(DOCUMENT_TIMEOUT_MS)]),
    );
    if (answer.truncated) {
      throw new Ended();
    }
    if (answer.status !== 200) {
      return undefined;
    }
    const parsed = parseObject(answer.text);
    if (parsed === undefined) {
      throw new Ended();
    }
    budget.documents += 1;
    return parsed;
  };
}

async function firstDocument(read: (address: string) => Promise<Document | undefined>, addresses: readonly string[]): Promise<Document> {
  for (const address of addresses) {
    const found = await read(address);
    if (found !== undefined) {
      return found;
    }
  }
  throw new Ended();
}

async function discover(endpoint: string, authenticate: string | undefined, deps: CustomDeps, signal: AbortSignal): Promise<OauthDiscovery> {
  const read = documentReader(deps, signal);
  const base = parseUrl(endpoint);
  const path = base.pathname === "/" ? "" : base.pathname;
  const named = authenticate === undefined ? undefined : metadataAddress(authenticate);
  const resource = await firstDocument(read, [
    ...(named === undefined ? [] : [named]),
    `${base.origin}/.well-known/oauth-protected-resource${path}`,
    `${base.origin}/.well-known/oauth-protected-resource`,
  ]);
  const resourceUrl = typeof resource.resource === "string" ? customOrigin(resource.resource, deps.own) : customOrigin(endpoint, deps.own);
  const servers = resource.authorization_servers;
  const issuer = Array.isArray(servers) && typeof servers[0] === "string" ? servers[0] : undefined;
  const issuerUrl = issuer === undefined ? undefined : customOrigin(issuer, deps.own);
  if (!resourceUrl.ok || resourceUrl.url.origin !== base.origin || issuer === undefined || issuerUrl === undefined || !issuerUrl.ok) {
    throw new Ended();
  }
  const issuerPath = issuerUrl.url.pathname === "/" ? "" : issuerUrl.url.pathname;
  const meta = await firstDocument(read, [
    `${issuerUrl.url.origin}/.well-known/oauth-authorization-server${issuerPath}`,
    `${issuerUrl.url.origin}${issuerPath}/.well-known/openid-configuration`,
  ]);
  return oauthOf(resource, meta, issuer, resourceUrl.url.href, deps.own);
}

/** The sign-in a server's two documents describe, or the end of the probe: its issuer is the one asked, it takes S256 and its endpoints pass `customOrigin`. */
function oauthOf(resource: Document, meta: Document, issuer: string, resourceId: string, own: readonly string[]): OauthDiscovery {
  const methods = meta.code_challenge_methods_supported;
  const authorize = endpointOf(meta.authorization_endpoint, own);
  const token = endpointOf(meta.token_endpoint, own);
  if (meta.issuer !== issuer || !Array.isArray(methods) || !methods.includes("S256") || authorize === undefined || token === undefined) {
    throw new Ended();
  }
  const revoke = endpointOf(meta.revocation_endpoint, own);
  const registration = endpointOf(meta.registration_endpoint, own);
  const asked = Array.isArray(resource.scopes_supported) ? resource.scopes_supported : meta.scopes_supported;
  const scopes = Array.isArray(asked) ? asked.filter((each): each is string => typeof each === "string" && SCOPE.test(each)) : [];
  return {
    issuer,
    authorize,
    token,
    ...(revoke === undefined ? {} : { revoke }),
    ...(registration === undefined ? {} : { registration }),
    clientIdMetadata: meta.client_id_metadata_document_supported === true,
    scopes: [...new Set(scopes)].slice(0, MAX_SCOPES),
    resource: resourceId,
  };
}

function endpointOf(value: unknown, own: readonly string[]): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const checked = customOrigin(value, own);
  return checked.ok ? checked.url.href : undefined;
}

function parseObject(body: string): Document | undefined {
  try {
    const value: unknown = JSON.parse(body);
    if (Array.isArray(value) || typeof value !== "object" || value === null) {
      return undefined;
    }
    return value as Document;
  } catch {
    return undefined;
  }
}
