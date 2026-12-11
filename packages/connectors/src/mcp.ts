// A native connection whose provider's tools are an MCP server's (connectors spec, rules 110 and 112): one made for one call, as a native
// connection is. It keeps the native connection's refusals and its token handling and speaks MCP's Streamable HTTP through it: the server's
// origin is an `api` origin of the definition, so the access token goes there and nowhere else, and a redirect is never followed. Nothing the
// server answers is more than outside content: it is read member by member, capped, and left for a mapper to make words of.
import { CallFailure, type ConnectionView, type ProviderRequest, type ProviderResponse } from "./connection.ts";
import { levelAllows } from "./definition.ts";
import type { McpBinding } from "./entry.ts";

/** The MCP revision this client speaks; the server answers the one it uses, and a client keeps to the revisions it knows. */
export const MCP_PROTOCOL = "2025-06-18";
const KNOWN_PROTOCOLS: readonly string[] = ["2025-06-18", "2025-03-26"];
/** The most time one tool call takes from its first message to its answer, whatever the server does (rule 112). */
export const MCP_DEADLINE_MS = 25_000;
/** The most characters of a tool's text kept (rule 112): the rest is cut, and the answer says it was. */
export const MCP_MAX_TEXT = 100_000;
/** The most text parts of one answer read. */
const MAX_PARTS = 64;
/** The most characters of the server's own error text kept. It is never shown. */
const MAX_ERROR = 300;

/**
 * What an MCP tool answered: whether it ran, its text and the JSON that text is when it is (or the server's structured content), and the
 * server's own error text when it didn't. Both are outside content, as a provider's answer is. `unsupported` says the connection has no such
 * tool, which is ours to say and nothing the server did.
 */
export interface McpAnswer {
  readonly successful: boolean;
  readonly data: { readonly mcp: { readonly text: string; readonly json?: unknown; readonly truncated: boolean } } | undefined;
  readonly error: string | undefined;
  readonly unsupported?: true;
  /** Always true: the answer is an MCP server's, which a handler's words for a failure may differ for. */
  readonly viaMcp: true;
}

/** A tool call as a handler asks for it: our name of the tool, and, when it has one for MCP, the version of its definitions and its arguments. */
export interface McpToolCall {
  readonly name: string;
  readonly mcp?: { readonly version: string; readonly arguments: Readonly<Record<string, unknown>>; readonly repeat?: true } | undefined;
}

/** What a native connection lends: the provider's calls with the access token, renewed as rule 24 says. */
export interface TokenCaller {
  call(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResponse>;
}

export class McpConnection implements ConnectionView {
  readonly id: string;
  readonly provider: string;
  readonly label: string;
  readonly level: ConnectionView["level"];
  readonly #allow: readonly ConnectionView["level"][] | undefined;
  readonly #binding: McpBinding;
  readonly #native: TokenCaller;

  constructor(view: ConnectionView, binding: McpBinding, native: TokenCaller) {
    this.id = view.id;
    this.provider = view.provider;
    this.label = view.label;
    this.level = view.level;
    this.#allow = view.allow === undefined ? undefined : Object.freeze([...view.allow]);
    this.#binding = binding;
    this.#native = native;
    Object.freeze(this);
  }

  /** A binding that rides on MCP takes no raw request: it is a handler's bug, `internal_error`, and nothing is sent. */
  async call(): Promise<ProviderResponse> {
    throw new CallFailure("internal_error", { unsent: true });
  }

  /**
   * Runs one of the binding's tools by our name (rule 112). A name the binding doesn't list, a tool class the connection doesn't allow
   * (rule 88) or a version that isn't the binding's is a handler's bug: `internal_error`, nothing sent. A tool with no MCP arguments (the
   * command line has none for it, such as a database query) answers `unsupported` without a message sent, whether the binding lists it or not.
   * A call that only repeats another's (a search the other backend needs twice) is answered empty, also without a message.
   */
  async tool(call: McpToolCall, signal: AbortSignal): Promise<McpAnswer> {
    const entry = this.#binding.tools.find((tool) => tool.name === call.name);
    if (call.mcp === undefined) {
      return { successful: false, data: undefined, error: undefined, unsupported: true, viaMcp: true };
    }
    if (entry === undefined || !(this.#allow?.includes(entry.class) ?? levelAllows(this.level, entry.class))) {
      throw new CallFailure("internal_error", { unsent: true });
    }
    if (call.mcp.version !== this.#binding.version) {
      throw new CallFailure("internal_error", { unsent: true });
    }
    if (call.mcp.repeat === true) {
      return { successful: true, data: { mcp: { text: "", truncated: false } }, error: undefined, viaMcp: true };
    }
    signal.throwIfAborted();
    const deadline = AbortSignal.timeout(MCP_DEADLINE_MS);
    try {
      return await runTool(this.#native, this.#binding.endpoint, entry.tool, call.mcp.arguments, AbortSignal.any([signal, deadline]));
    } catch (error) {
      // The caller stopping is theirs to see as it is; the deadline passing is the server not answering in time.
      signal.throwIfAborted();
      if (deadline.aborted) {
        throw new CallFailure("unavailable", { cause: error });
      }
      throw error;
    }
  }
}

type Rpc = Readonly<Record<string, unknown>>;

/** The three messages of one tool call: `initialize`, the `initialized` notification and `tools/call`, each posted once, never retried. */
async function runTool(native: TokenCaller, endpoint: string, tool: string, args: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<McpAnswer> {
  const init = await post(
    native,
    endpoint,
    {},
    request(1, "initialize", { protocolVersion: MCP_PROTOCOL, capabilities: {}, clientInfo: { name: "sylo", version: "1" } }),
    signal,
  );
  const hello = answerOf(init, 1);
  if (hello.kind !== "result") {
    return failed();
  }
  const agreed = text(member(hello.result, "protocolVersion"));
  const version = agreed !== undefined && KNOWN_PROTOCOLS.includes(agreed) ? agreed : MCP_PROTOCOL;
  const session: string | undefined = init.headers["mcp-session-id"];
  const headers: Record<string, string> = {
    "mcp-protocol-version": version,
    ...(session !== undefined && SESSION.test(session) ? { "mcp-session-id": session } : {}),
  };
  await post(native, endpoint, headers, { jsonrpc: "2.0", method: "notifications/initialized" }, signal);
  const called = await post(native, endpoint, headers, request(2, "tools/call", { name: tool, arguments: args }), signal);
  const done = answerOf(called, 2);
  if (done.kind !== "result") {
    return failed();
  }
  return resultOf(done.result);
}

const SESSION = /^[\x21-\x7e]{1,256}$/;

function request(id: number, method: string, params: Rpc): Rpc {
  return { jsonrpc: "2.0", id, method, params };
}

function failed(error?: string): McpAnswer {
  return { successful: false, data: undefined, error, viaMcp: true };
}

/** Posts one message with the access token, turning a status that says the call can't go on into a `CallFailure` in our own codes. */
async function post(
  native: TokenCaller,
  endpoint: string,
  extra: Readonly<Record<string, string>>,
  message: Rpc,
  signal: AbortSignal,
): Promise<ProviderResponse> {
  const response = await postRaw(native, endpoint, extra, message, signal);
  const { status } = response;
  if (status === 401) {
    // The native connection already renewed its token and sent again: the grant is gone, and the person connects again.
    throw new CallFailure("not_connected", { unsent: true });
  }
  if (status === 429) {
    throw new CallFailure("limit_reached");
  }
  if (status >= 500 || status === 0 || (status >= 300 && status < 400)) {
    throw new CallFailure("unavailable");
  }
  return response;
}

function postRaw(native: TokenCaller, endpoint: string, extra: Readonly<Record<string, string>>, message: Rpc, signal: AbortSignal): Promise<ProviderResponse> {
  return native.call(
    {
      method: "POST",
      url: endpoint,
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...extra },
      body: JSON.stringify(message),
    },
    signal,
  );
}

type Parsed = { readonly kind: "result"; readonly result: unknown } | { readonly kind: "error" } | { readonly kind: "refused" };

/** The message of `id` in an answer, which is JSON or an event stream of JSON messages; anything else (a status, a message of another id) is not it. */
function answerOf(response: ProviderResponse, id: number): Parsed {
  if (response.status !== 200 || response.truncated) {
    return { kind: "refused" };
  }
  const kind: string | undefined = response.headers["content-type"];
  const type = kind ?? "";
  const messages = type.includes("text/event-stream") ? streamMessages(response.text) : [parse(response.text)];
  const message = messages.find((each) => member(each, "id") === id);
  if (message === undefined) {
    return { kind: "refused" };
  }
  const result = member(message, "result");
  return member(message, "error") !== undefined || result === undefined ? { kind: "error" } : { kind: "result", result };
}

/** An event stream's `data` events, each parsed as JSON: events that aren't JSON are skipped. */
function streamMessages(body: string): unknown[] {
  const out: unknown[] = [];
  for (const event of body.replace(/\r\n?/g, "\n").split("\n\n")) {
    const data = event
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    const message = data === "" ? undefined : parse(data);
    if (message !== undefined) {
      out.push(message);
    }
  }
  return out;
}

function parse(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/** A `tools/call` result: its text parts joined, the JSON they are or the structured content, and `isError` as the tool not having run. */
function resultOf(result: unknown): McpAnswer {
  const parts = Array.isArray(member(result, "content")) ? (member(result, "content") as unknown[]).slice(0, MAX_PARTS) : [];
  const joined = parts
    .flatMap((part) => (member(part, "type") === "text" && typeof member(part, "text") === "string" ? [member(part, "text") as string] : []))
    .join("\n");
  if (member(result, "isError") === true) {
    return failed(joined.slice(0, MAX_ERROR));
  }
  const truncated = joined.length > MCP_MAX_TEXT;
  const kept = truncated ? joined.slice(0, MCP_MAX_TEXT) : joined;
  const parsed = truncated ? undefined : parse(joined);
  const json = typeof parsed === "object" && parsed !== null ? parsed : member(result, "structuredContent");
  return { successful: true, data: { mcp: { text: kept, ...(json === undefined ? {} : { json }), truncated } }, error: undefined, viaMcp: true };
}

function member(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Readonly<Record<string, unknown>>)[name] : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** What a server called itself in `initialize`: outside content, read as plain text and cut. */
export interface McpServerInfo {
  readonly name?: string;
  readonly title?: string;
}

/** A server that took `initialize` and `notifications/initialized`: the rest of a conversation with it, one message at a time. */
export interface McpSession {
  readonly serverInfo: McpServerInfo;
  /** One request and its answer's `result`; `undefined` when the server answered an error or nothing for this id. A failing status is a `CallFailure`. */
  request(method: string, params: Rpc, signal: AbortSignal): Promise<unknown>;
}

export type OpenedMcp =
  | { readonly kind: "open"; readonly session: McpSession }
  /** The server wants a sign-in: its `WWW-Authenticate` header, for the protected-resource document's address. */
  | { readonly kind: "unauthorized"; readonly authenticate: string | undefined }
  | { readonly kind: "refused" };

const MAX_SERVER_TEXT = 256;

function plainText(value: unknown): string | undefined {
  const raw = text(value);
  if (raw === undefined || !raw.isWellFormed()) {
    return undefined;
  }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is taken out.
  const cleaned = raw.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, " ").trim();
  return cleaned === "" ? undefined : [...cleaned].slice(0, MAX_SERVER_TEXT).join("");
}

/**
 * Opens a conversation with any MCP server (connectors spec, rule 125): `initialize` with no client capabilities, then the `initialized`
 * notification. `caller` decides whether a token rides along. A server's own requests or notifications are skipped, as rule 112 skips any message that is not the answer.
 */
export async function openMcp(caller: TokenCaller, endpoint: string, signal: AbortSignal): Promise<OpenedMcp> {
  const init = await postRaw(
    caller,
    endpoint,
    {},
    request(1, "initialize", { protocolVersion: MCP_PROTOCOL, capabilities: {}, clientInfo: { name: "sylo", version: "1" } }),
    signal,
  );
  if (init.status === 401) {
    return { kind: "unauthorized", authenticate: init.headers["www-authenticate"] };
  }
  if (init.status === 429) {
    throw new CallFailure("limit_reached");
  }
  if (init.status >= 500 || init.status === 0) {
    throw new CallFailure("unavailable");
  }
  const hello = answerOf(init, 1);
  if (hello.kind !== "result" || typeof hello.result !== "object" || hello.result === null) {
    return { kind: "refused" };
  }
  const agreed = text(member(hello.result, "protocolVersion"));
  const version = agreed !== undefined && KNOWN_PROTOCOLS.includes(agreed) ? agreed : MCP_PROTOCOL;
  const sessionId: string | undefined = init.headers["mcp-session-id"];
  const headers: Record<string, string> = {
    "mcp-protocol-version": version,
    ...(sessionId !== undefined && SESSION.test(sessionId) ? { "mcp-session-id": sessionId } : {}),
  };
  const info = member(hello.result, "serverInfo");
  const title = plainText(member(info, "title"));
  const name = plainText(member(info, "name"));
  await post(caller, endpoint, headers, { jsonrpc: "2.0", method: "notifications/initialized" }, signal);
  let next = 2;
  return {
    kind: "open",
    session: {
      serverInfo: { ...(name === undefined ? {} : { name }), ...(title === undefined ? {} : { title }) },
      async request(method, params, requestSignal) {
        const id = next++;
        const done = answerOf(await post(caller, endpoint, headers, request(id, method, params), requestSignal), id);
        return done.kind === "result" ? done.result : undefined;
      },
    },
  };
}

/** A `tools/call` result as the generic client reads it. */
export function readToolResult(result: unknown): McpAnswer {
  return resultOf(result);
}
