// A connector's entry and its checks (docs/specs/connectors/v1.md, rules 41 to 47): the backends a connector can use, our own client's
// definition for `native` and the Composio binding for `composio`, checked member by member (`checkConnector`, operation `check_connector`),
// and which backend new connections use (`chooseBackend`, operation `choose_backend`). Entries are data, so adding an app is a data change.
import type { RecordBackend } from "@sylo/protocol/connectors/record";
import { checkProvider, type PermissionLevel, type ProviderData, type ProviderDefinition, permissionLevels } from "./definition.ts";

export type Backend = RecordBackend;
export const backends: readonly Backend[] = Object.freeze(["native", "composio"]);

/** The provider's request that names the account through the proxy (rule 43): a GET, and the members of its JSON answer to read. */
export interface IdentityRequest {
  readonly url: string;
  readonly subject: string;
  readonly label: string;
}

/** One of Composio's tools a binding exposes (rule 44): our name for it, its slug at the binding's version, its class and its mapper. */
export interface ToolEntry {
  readonly name: string;
  readonly tool: string;
  /** The level a connection needs for it: `read`, `draft` (gate `write`) or `act` (gate `consequential`). */
  readonly class: PermissionLevel;
  /** With `act` exactly: the kind of action object its approval takes; `app` for a tool that fits none of the others. */
  readonly kind?: ToolKind;
  /** The mapper of the tool's answer and its version, `<connector>.<name>@<n>`. */
  readonly output: string;
}

/** The kinds of action object an `act` tool's approval may take (crypto objects spec, rules 76 and 213). */
export const toolKinds = ["send", "event", "delete", "share", "app"] as const;
export type ToolKind = (typeof toolKinds)[number];

export type ComposioVia =
  | { readonly kind: "proxy"; readonly api: readonly string[]; readonly identity: IdentityRequest }
  | { readonly kind: "tools"; readonly tools: readonly ToolEntry[] };

/** How a connector reaches its provider through Composio (rule 43). */
export interface ComposioBinding {
  readonly toolkit: string;
  /** Every call names it: Composio answers a call that names none with its latest tools. */
  readonly version: string;
  /**
   * `managed`: Composio's own OAuth app; `own`: ours, set up inside Composio. From 1.35 (rule 133), a generic entry's: `open`, an MCP server's open client
   * registration, and `key`, a key the person pastes.
   */
  readonly auth: "managed" | "own" | "open" | "key";
  readonly levels: readonly PermissionLevel[];
  readonly via: ComposioVia;
}

/** One of the provider's MCP tools a binding exposes (rule 111): our name for it, its name at the server, and its class. */
export interface McpToolEntry {
  /** The connector's `id`, `.`, and a name: the same name the Composio binding's tool of the same job has, so a command takes either. */
  readonly name: string;
  /** The tool's name at the MCP server: 1 to 64 characters from `a` to `z`, `0` to `9`, `_` and `-`, starting with a letter. */
  readonly tool: string;
  /** The level a connection needs for it: `read`, `draft` or `act`, one the native definition offers. */
  readonly class: PermissionLevel;
}

/**
 * How a native connection reaches the provider's tools over MCP (rule 110): a remote server on Streamable HTTP that the connection's access
 * token opens, its tools called by name. The server's origin is one of the native definition's `api` origins.
 */
export interface McpBinding {
  /** The one https URL the JSON-RPC messages are posted to. */
  readonly endpoint: string;
  /** The version of the tool set the command line's definitions were written for, as a Composio binding's `version` is written (rule 82). */
  readonly version: string;
  readonly tools: readonly McpToolEntry[];
}

/** A connector's data (rule 42): every member but its native definition's `account`, which is code. */
export interface ConnectorData {
  readonly id: string;
  readonly name: string;
  readonly serves: readonly string[];
  readonly native?: ProviderData;
  readonly composio?: ComposioBinding;
  /** From 1.21 (rule 110): with `native`, the connection's tools are the server's MCP tools instead of raw requests. */
  readonly mcp?: McpBinding;
  /**
   * From 1.21 (rule 115): a native connection made with this connector replaces the person's connections of it through `composio`, which are
   * ended once the new one is sealed.
   */
  readonly supersedes?: "composio";
  /** From 1.35 (rule 133): made from a catalogue row by `genericEntry`, with no hand-written tool; what lets `checkConnector` take an empty `tools`. */
  readonly generic?: true;
}

/** A connector as your Sylo and the apps take it: its native definition whole, `account` and all. */
export interface ConnectorEntry extends ConnectorData {
  readonly native?: ProviderDefinition;
}

export const connectorErrorCodes = ["invalid_connector", "pkce_required", "scopes_not_nested", "managed_unavailable"] as const;
export type ConnectorErrorCode = (typeof connectorErrorCodes)[number];
export type ConnectorCheck = { readonly ok: true } | { readonly ok: false; readonly code: ConnectorErrorCode };

/** The entry of a connector that has only our own client: its id, name and namespaces are the definition's. */
export function nativeEntry(definition: ProviderDefinition): ConnectorEntry {
  return Object.freeze({ id: definition.id, name: definition.name, serves: definition.namespaces, native: definition });
}

/** The backends an entry has, `native` first. */
export function backendsOf(entry: ConnectorData): Backend[] {
  return backends.filter((backend) => entry[backend] !== undefined);
}

/**
 * Checks an entry's data (rule 45) against `managed`, the toolkits Composio lists with a managed OAuth app: the first code that applies, of a
 * member missing, unlisted or outside its rule (`invalid_connector`); its native definition's own code from `check_provider`; a `managed`
 * binding for a toolkit with no managed app (`managed_unavailable`).
 */
export function checkConnector(entry: unknown, managed: readonly string[]): ConnectorCheck {
  if (!isValidEntry(entry)) {
    return { ok: false, code: "invalid_connector" };
  }
  if (entry.native !== undefined) {
    const native = checkProvider(entry.native);
    if (!native.ok) {
      return { ok: false, code: native.code === "invalid_provider" ? "invalid_connector" : native.code };
    }
  }
  if (entry.generic !== true && entry.composio?.auth === "managed" && !managed.includes(entry.composio.toolkit)) {
    return { ok: false, code: "managed_unavailable" };
  }
  return { ok: true };
}

export type ChosenBackend = Backend | "off";

/**
 * The backend new connections of a connector use (rule 47), given the backends its entry has and `CONNECTOR_<ID>`: unset or empty keeps to
 * `native` where the entry has it; a backend's exact name picks it where the entry has it; anything else connects nothing new.
 */
export function chooseBackend(offered: readonly Backend[], setting: string | undefined): ChosenBackend {
  const wanted = setting === undefined || setting === "" ? "native" : setting;
  return (offered as readonly string[]).includes(wanted) ? (wanted as Backend) : "off";
}

/** The edge's names for a connector's settings (rules 2, 43 and 47): `<ID>` is its id upper-cased, its hyphens written as underscores. */
export function backendSettingName(id: string): string {
  return `CONNECTOR_${settingId(id)}`;
}

/** The plain var holding the Composio auth config a connection at `level` is made with (rule 43). */
export function composioAuthSettingName(id: string, level: PermissionLevel): string {
  return `COMPOSIO_AUTH_${settingId(id)}_${level.toUpperCase()}`;
}

/** The plain var holding the fingerprint of the scopes the auth config of a connection at `level` carries (rule 71; `scopesHold` in ./scopes). */
export function composioScopesSettingName(id: string, level: PermissionLevel): string {
  return `COMPOSIO_SCOPES_${settingId(id)}_${level.toUpperCase()}`;
}

/** The tool name the person's change of a connection's permissions is approved under (rule 88), which no tool entry may take. */
export function permissionsTool(id: string): string {
  return `${id}.permissions`;
}

function settingId(id: string): string {
  return id.toUpperCase().replaceAll("-", "_");
}

const ENTRY_MEMBERS = new Set(["id", "name", "serves", "native", "composio", "mcp", "supersedes", "generic"]);
const GENERIC_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const MCP_MEMBERS = new Set(["endpoint", "version", "tools"]);
const MCP_TOOL_MEMBERS = new Set(["name", "tool", "class"]);
const MCP_TOOL = /^[a-z][a-z0-9_-]{0,63}$/;
const BINDING_MEMBERS = new Set(["toolkit", "version", "auth", "levels", "via"]);
const TOOL_MEMBERS = new Set(["name", "tool", "class", "kind", "output"]);
const NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const NAME_PART = "[a-z][a-z0-9]*(?:-[a-z0-9]+)*";
const TOOLKIT = /^[a-z][a-z0-9_]{0,63}$/;
const VERSION = /^[0-9]{8}_[0-9]{2}$/;
const TOOL_SLUG = /^[A-Z][A-Z0-9_]{0,127}$/;
const MAPPER = new RegExp(`^${NAME_PART}\\.${NAME_PART}@[1-9][0-9]{0,5}$`);
const MEMBER_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const HOST = "[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?";
const HTTPS_URL = new RegExp(`^https://${HOST}/[\\x21\\x22\\x24-\\x3e\\x40-\\x7e]*$`);
const HTTPS_ORIGIN = new RegExp(`^https://${HOST}$`);
const CONTROL = /\p{Cc}/u;

function isValidEntry(value: unknown): value is ConnectorData {
  if (!isRecord(value) || !Object.keys(value).every((member) => ENTRY_MEMBERS.has(member))) {
    return false;
  }
  const { id, name, serves, native, composio, mcp, supersedes, generic } = value;
  if (generic !== undefined) {
    return isGenericEntry(value);
  }
  if (!isName(id) || !isDisplayName(name) || !isDistinctList(serves, 1, 8, isName) || (native === undefined && composio === undefined)) {
    return false;
  }
  // The definition's own members are check_provider's; here only that it is this connector's own.
  const nativeOwn =
    native === undefined ||
    (isRecord(native) &&
      native.id === id &&
      native.name === name &&
      Array.isArray(native.namespaces) &&
      native.namespaces.length === serves.length &&
      native.namespaces.every((namespace, index) => namespace === serves[index]));
  return (
    nativeOwn &&
    (composio === undefined || isBinding(composio, id)) &&
    (mcp === undefined || isMcpBinding(mcp, id, native)) &&
    (supersedes === undefined || (supersedes === "composio" && native !== undefined && composio !== undefined))
  );
}

/**
 * Rule 133: a generic entry has an id of 2 to 32 characters, serves `app`, no native definition or MCP binding, and a binding of a sign-in kind with both
 * levels and no tool of its own.
 */
function isGenericEntry(value: Readonly<Record<string, unknown>>): boolean {
  const { id, name, serves, composio } = value;
  if (
    !hasExactly(value, ["id", "name", "serves", "composio", "generic"]) ||
    value.generic !== true ||
    !(typeof id === "string" && id.length >= 2 && id.length <= 32 && GENERIC_ID.test(id) && !id.startsWith("x-")) ||
    !isDisplayName(name) ||
    !(Array.isArray(serves) && serves.length === 1 && serves[0] === "app") ||
    !isRecord(composio) ||
    !hasExactly(composio, ["toolkit", "version", "auth", "levels", "via"])
  ) {
    return false;
  }
  const { toolkit, version, auth, levels, via } = composio;
  return (
    typeof toolkit === "string" &&
    TOOLKIT.test(toolkit) &&
    typeof version === "string" &&
    VERSION.test(version) &&
    (auth === "managed" || auth === "open" || auth === "key") &&
    Array.isArray(levels) &&
    levels.length === 2 &&
    levels[0] === "read" &&
    levels[1] === "act" &&
    isRecord(via) &&
    hasExactly(via, ["kind", "tools"]) &&
    via.kind === "tools" &&
    Array.isArray(via.tools) &&
    via.tools.length === 0
  );
}

/** Rule 110: an MCP binding needs the native definition, whose `api` holds the endpoint's origin and whose levels the tools keep to. */
function isMcpBinding(value: unknown, connector: string, native: unknown): boolean {
  if (!isRecord(value) || !Object.keys(value).every((member) => MCP_MEMBERS.has(member)) || !isRecord(native)) {
    return false;
  }
  const { endpoint, version, tools } = value;
  const { api, scopes } = native;
  const reaches = typeof endpoint === "string" && HTTPS_URL.test(endpoint);
  return (
    reaches &&
    Array.isArray(api) &&
    api.some((origin) => endpoint.startsWith(`${origin}/`)) &&
    typeof version === "string" &&
    VERSION.test(version) &&
    isRecord(scopes) &&
    Array.isArray(tools) &&
    tools.length >= 1 &&
    tools.length <= 64 &&
    tools.every((tool) => isMcpTool(tool, connector, scopes)) &&
    new Set(tools.map((tool: McpToolEntry) => tool.name)).size === tools.length
  );
}

function isMcpTool(value: unknown, connector: string, scopes: Readonly<Record<string, unknown>>): boolean {
  if (!isRecord(value) || !Object.keys(value).every((member) => MCP_TOOL_MEMBERS.has(member))) {
    return false;
  }
  const { name, tool } = value;
  const level = value.class;
  return (
    typeof name === "string" &&
    name.startsWith(`${connector}.`) &&
    isName(name.slice(connector.length + 1)) &&
    name !== permissionsTool(connector) &&
    typeof tool === "string" &&
    MCP_TOOL.test(tool) &&
    isLevel(level) &&
    scopes[level] !== undefined
  );
}

function isBinding(value: unknown, connector: string): boolean {
  if (!isRecord(value) || !Object.keys(value).every((member) => BINDING_MEMBERS.has(member))) {
    return false;
  }
  const { toolkit, version, auth, levels, via } = value;
  if (
    !(typeof toolkit === "string" && TOOLKIT.test(toolkit)) ||
    !(typeof version === "string" && VERSION.test(version)) ||
    (auth !== "managed" && auth !== "own") ||
    !isDistinctList(levels, 1, 3, isLevel) ||
    !levels.includes("read")
  ) {
    return false;
  }
  return isVia(via, connector, levels as readonly PermissionLevel[]);
}

function isVia(value: unknown, connector: string, levels: readonly PermissionLevel[]): boolean {
  if (!isRecord(value)) {
    return false;
  }
  if (value.kind === "proxy") {
    const { api, identity } = value;
    return (
      hasExactly(value, ["kind", "api", "identity"]) &&
      isDistinctList(api, 1, 8, (origin) => typeof origin === "string" && HTTPS_ORIGIN.test(origin)) &&
      isIdentity(identity, api as readonly string[])
    );
  }
  if (value.kind === "tools") {
    const { tools } = value;
    return (
      hasExactly(value, ["kind", "tools"]) &&
      Array.isArray(tools) &&
      tools.length >= 1 &&
      tools.length <= 64 &&
      tools.every((tool) => isTool(tool, connector, levels)) &&
      new Set(tools.map((tool: ToolEntry) => tool.name)).size === tools.length
    );
  }
  return false;
}

function isIdentity(value: unknown, api: readonly string[]): boolean {
  if (!isRecord(value) || !hasExactly(value, ["url", "subject", "label"])) {
    return false;
  }
  const { url, subject, label } = value;
  return (
    typeof url === "string" &&
    HTTPS_URL.test(url) &&
    api.some((origin) => url.startsWith(`${origin}/`)) &&
    typeof subject === "string" &&
    MEMBER_NAME.test(subject) &&
    typeof label === "string" &&
    MEMBER_NAME.test(label)
  );
}

function isTool(value: unknown, connector: string, levels: readonly PermissionLevel[]): boolean {
  if (!isRecord(value) || !Object.keys(value).every((member) => TOOL_MEMBERS.has(member))) {
    return false;
  }
  const { name, tool, kind, output } = value;
  const level = value.class;
  // `<id>.permissions` names the person's change of the connection's permissions, never a tool (rule 88).
  const ownName =
    typeof name === "string" && name.startsWith(`${connector}.`) && isName(name.slice(connector.length + 1)) && name !== permissionsTool(connector);
  return (
    ownName &&
    typeof tool === "string" &&
    TOOL_SLUG.test(tool) &&
    isLevel(level) &&
    levels.includes(level) &&
    (level === "act" ? typeof kind === "string" && (toolKinds as readonly string[]).includes(kind) : kind === undefined) &&
    typeof output === "string" &&
    MAPPER.test(output)
  );
}

function hasExactly(value: Readonly<Record<string, unknown>>, members: readonly string[]): boolean {
  const names = Object.keys(value);
  return names.length === members.length && members.every((member) => names.includes(member));
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLevel(value: unknown): value is PermissionLevel {
  return typeof value === "string" && (permissionLevels as readonly string[]).includes(value);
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

function isDistinctList(value: unknown, min: number, max: number, item: (entry: unknown) => boolean): value is unknown[] {
  return Array.isArray(value) && value.length >= min && value.length <= max && value.every(item) && new Set(value).size === value.length;
}
