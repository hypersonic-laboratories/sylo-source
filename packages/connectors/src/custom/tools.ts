// A custom server's tool list (connectors spec, rules 126 and 127): `tools/list` read page by page into the snapshot a person's Sylo calls from.
// Every member is the server's own words: a name that is not a plain identifier or a schema too large leaves the tool out, text is cut, and class
// comes from the server's annotation alone, never from a description.

import type { CustomToolEntry } from "@sylo/protocol/connectors/custom-record";
import { CallFailure } from "../connection.ts";
import { type McpSession, openMcp, type TokenCaller } from "../mcp.ts";

/** The most pages, tools, bytes of answers, characters of a description and bytes of a schema read. */
export const MAX_PAGES = 5;
export const MAX_TOOLS = 128;
export const MAX_LIST_BYTES = 2_097_152;
export const MAX_DESCRIPTION = 1000;
export const MAX_SCHEMA_BYTES = 8192;
const TOOL_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const encoder = new TextEncoder();

export type ListedTools =
  | { readonly ok: true; readonly tools: readonly CustomToolEntry[]; readonly hash: string; readonly more: boolean }
  | { readonly ok: false; readonly code: "not_mcp" | "unavailable" | "not_connected" | "limit_reached" };

/** `read` only for a tool whose annotation says `readOnlyHint` true and not `destructiveHint`; every other tool is `act` (rule 127). */
export function classify(tool: { readonly annotations?: unknown }): "read" | "act" {
  const notes = tool.annotations;
  if (typeof notes !== "object" || notes === null) {
    return "act";
  }
  const hints = notes as Readonly<Record<string, unknown>>;
  return hints.readOnlyHint === true && hints.destructiveHint !== true ? "read" : "act";
}

const FAILURES = { internal_error: "unavailable", not_connected: "not_connected", limit_reached: "limit_reached", unavailable: "unavailable" } as const;

async function sessionOf(
  endpoint: string,
  call: TokenCaller,
  signal: AbortSignal,
  open: McpSession | undefined,
): Promise<McpSession | Extract<ListedTools, { ok: false }>> {
  if (open !== undefined) {
    return open;
  }
  const opened = await openMcp(call, endpoint, signal);
  if (opened.kind === "open") {
    return opened.session;
  }
  return { ok: false, code: opened.kind === "unauthorized" ? "not_connected" : "not_mcp" };
}

/** Reads the tool list of `endpoint` through `call` (which holds the token, if any), over a session already open or a new one. */
export async function listTools(endpoint: string, call: TokenCaller, signal: AbortSignal, open?: McpSession): Promise<ListedTools> {
  try {
    const session = await sessionOf(endpoint, call, signal, open);
    if ("ok" in session) {
      return session;
    }
    const read = await readPages(session, signal);
    return read === undefined ? { ok: false, code: "not_mcp" } : await finish(read.tools, read.more);
  } catch (error) {
    signal.throwIfAborted();
    return { ok: false, code: error instanceof CallFailure ? FAILURES[error.code] : "unavailable" };
  }
}

/** Up to five pages of `tools/list`; `undefined` when the first page is not a tool list, and `more` when a cap stopped the reading. */
async function readPages(session: McpSession, signal: AbortSignal): Promise<{ readonly tools: CustomToolEntry[]; readonly more: boolean } | undefined> {
  const tools: CustomToolEntry[] = [];
  let cursor: string | undefined;
  let bytes = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const result = await session.request("tools/list", cursor === undefined ? {} : { cursor }, signal);
    const listed = pageOf(result);
    if (listed === undefined) {
      return page === 0 ? undefined : { tools, more: true };
    }
    bytes += encoder.encode(JSON.stringify(result)).length;
    if (bytes > MAX_LIST_BYTES) {
      return { tools, more: true };
    }
    keep(tools, listed.tools);
    cursor = listed.next;
    if (cursor === undefined) {
      return { tools, more: false };
    }
  }
  return { tools, more: true };
}

function pageOf(result: unknown): { readonly tools: readonly unknown[]; readonly next: string | undefined } | undefined {
  const listed = typeof result === "object" && result !== null ? (result as { tools?: unknown; nextCursor?: unknown }) : undefined;
  if (listed === undefined || !Array.isArray(listed.tools)) {
    return undefined;
  }
  const next = listed.nextCursor;
  return { tools: listed.tools, next: typeof next === "string" && next.length > 0 && next.length <= 2048 ? next : undefined };
}

function keep(kept: CustomToolEntry[], raws: readonly unknown[]): void {
  for (const raw of raws) {
    const entry = normalize(raw);
    if (entry !== undefined && kept.length < MAX_TOOLS && !kept.some((each) => each.tool === entry.tool)) {
      kept.push(entry);
    }
  }
}

async function finish(tools: CustomToolEntry[], more: boolean): Promise<ListedTools> {
  return { ok: true, tools, hash: await hashTools(tools), more };
}

/** The snapshot's hash: SHA-256 of the tools in name order with their members in name order, so the same list always hashes the same. */
export async function hashTools(tools: readonly CustomToolEntry[]): Promise<string> {
  const ordered = tools.toSorted(byName);
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(canonical(ordered)));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function byName(a: CustomToolEntry, b: CustomToolEntry): number {
  if (a.tool === b.tool) {
    return 0;
  }
  return a.tool < b.tool ? -1 : 1;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Readonly<Record<string, unknown>>;
    return `{${Object.keys(record)
      .sort()
      .filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function cut(raw: unknown, max: number): string | undefined {
  if (typeof raw !== "string" || !raw.isWellFormed()) {
    return undefined;
  }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is taken out.
  const cleaned = raw.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "").trim();
  return [...cleaned].slice(0, max).join("");
}

function normalize(raw: unknown): CustomToolEntry | undefined {
  if (typeof raw !== "object" || raw === null) {
    return undefined;
  }
  const tool = raw as Readonly<Record<string, unknown>>;
  const name = tool.name;
  const schema = tool.inputSchema;
  if (typeof name !== "string" || !TOOL_NAME.test(name) || typeof schema !== "object" || schema === null || Array.isArray(schema)) {
    return undefined;
  }
  const json = JSON.stringify(schema);
  if (encoder.encode(json).length > MAX_SCHEMA_BYTES) {
    return undefined;
  }
  const title = cut(tool.title, 256)?.replace(/\s+/g, " ");
  return {
    tool: name,
    ...(title === undefined || title === "" ? {} : { title }),
    description: cut(tool.description, MAX_DESCRIPTION) ?? "",
    schema: JSON.parse(json) as never,
    class: classify(tool),
    spends: false,
  };
}
