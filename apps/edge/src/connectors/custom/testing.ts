// A person's custom connectors in memory, for the tests of this folder: sealing is a reversible scramble, the backend takes every change and the "network" is a route
// that records every request, so a test can say what was sent where.
import type { ApiFetch, ApiResponse } from "@sylo/connectors/connection";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import type { SyloBackend } from "../../sylo-backend.ts";
import type { LiveIntent, SyloKeys } from "../../sylo-keys.ts";
import type { PermissionRaises } from "../connectors.ts";
import { CustomConnectors } from "./connect.ts";
import { CustomLimits } from "./limits.ts";
import { CustomRecords } from "./records.ts";
import { CustomStore } from "./store.ts";

export interface Seen {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | undefined;
}
export interface Reply {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

export const json = (status: number, body: unknown, headers: Record<string, string> = {}): Reply => ({
  status,
  body: typeof body === "string" ? body : JSON.stringify(body),
  headers: { "content-type": "application/json", ...headers },
});
const rpc = (id: unknown, result: unknown): string => JSON.stringify({ jsonrpc: "2.0", id, result });

/** The MCP server of the tests: `initialize`, the notification, one page of tools and a `tools/call` answered by `call`. */
export function mcpServer(options: {
  readonly tools: readonly unknown[];
  readonly call?: (seen: Seen) => string;
  readonly auth?: (seen: Seen) => Reply | undefined;
  readonly title?: string;
}) {
  return (seen: Seen): Reply | undefined => {
    const refused = options.auth?.(seen);
    if (refused !== undefined) {
      return refused;
    }
    const message = seen.body === undefined ? {} : (JSON.parse(seen.body) as { method?: string; id?: number });
    switch (message.method) {
      case "initialize":
        return json(
          200,
          rpc(message.id, { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "demo", title: options.title ?? "Demo server" } }),
          {
            "mcp-session-id": "s-1",
          },
        );
      case "notifications/initialized":
        return { status: 202 };
      case "tools/list":
        return json(200, rpc(message.id, { tools: options.tools }));
      case "tools/call":
        return json(200, rpc(message.id, { content: [{ type: "text", text: options.call?.(seen) ?? "ok" }] }));
      default:
        return undefined;
    }
  };
}

function asResponse(answer: Reply): ApiResponse {
  const bytes = new TextEncoder().encode(answer.body ?? "");
  return {
    status: answer.status,
    headers: {
      forEach: (callback) => {
        for (const [name, value] of Object.entries(answer.headers ?? {})) {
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
              return { done: true as const };
            }
            done = true;
            return { done: false as const, value: bytes };
          },
          cancel: async () => undefined,
        };
      },
    },
  };
}

const scramble = (bytes: Uint8Array): Uint8Array => bytes.map((byte) => byte ^ 0x5a);
const intentOf = (): LiveIntent =>
  ({ id: new Uint8Array(1), idText: "i", kind: "sub", bytes: new Uint8Array(1), exp: Number.MAX_SAFE_INTEGER, scopes: [] }) as unknown as LiveIntent;

export interface Harness {
  readonly custom: CustomConnectors;
  readonly store: CustomStore;
  readonly records: CustomRecords;
  readonly sent: ServerFrame[];
  readonly seen: Seen[];
  readonly logs: string[];
  /** What the backend was given, as text. */
  readonly changes: string[];
  /** Waits for work the object kept alive after an answer (the exchange a callback starts). */
  settled(): Promise<unknown>;
  /** Sets or clears the sub-intent a device would have signed. */
  intent(live: boolean): void;
}

export function harness(
  storage: DurableObjectStorage,
  route: (seen: Seen) => Reply | undefined,
  options: {
    readonly raises?: PermissionRaises;
    readonly offered?: boolean;
    readonly now?: () => number;
    readonly callback?: string;
  } = {},
): Harness {
  const seen: Seen[] = [];
  const sent: ServerFrame[] = [];
  const logs: string[] = [];
  const changes: string[] = [];
  const pending: Promise<unknown>[] = [];
  let live = true;
  const keys = {
    seal: (_ctx: unknown, plain: Uint8Array) => scramble(plain),
    open: (_ctx: unknown, envelope: Uint8Array) => scramble(envelope),
    sealToWait: (_ctx: unknown, plain: Uint8Array) => scramble(plain),
    sealWaiting: (_ctx: unknown, envelope: Uint8Array) => ({ ok: true as const, envelope }),
  } as unknown as SyloKeys;
  const backend = {
    listRecords: async () => ({ ok: true, body: { records: [], next: undefined } }),
    getRecord: async () => ({ ok: false, code: "not_found" }),
    changeset: async (_intent: unknown, body: Uint8Array) => {
      changes.push(new TextDecoder().decode(body));
      return { ok: true, body: {} };
    },
  } as unknown as SyloBackend;
  const store = new CustomStore(storage);
  const kv = storage.kv;
  const log = (event: string, fields: Record<string, number | string | boolean | undefined>): void => {
    logs.push(`${event} ${JSON.stringify(fields)}`);
  };
  const fetch: ApiFetch = async (url, init) => {
    const one: Seen = { url, method: init.method, headers: init.headers, body: typeof init.body === "string" ? init.body : undefined };
    seen.push(one);
    return asResponse(route(one) ?? json(404, {}));
  };
  const records = new CustomRecords({ store, keys, backend, register: async () => true, kv, log });
  const now = options.now ?? Date.now;
  const custom = new CustomConnectors({
    store,
    records,
    fetch,
    own: ["sylo.im", "edge.example.net"],
    callback: options.callback ?? "https://edge.example.net/oauth/callback",
    clientDocument: "https://edge.example.net/oauth/client.json",
    returnAddress: () => "https://app.example.net/return",
    offered: () => options.offered !== false,
    route: () => "route-1",
    raises: options.raises,
    liveIntent: () => (live ? intentOf() : undefined),
    awaitIntent: async () => intentOf(),
    limits: new CustomLimits(kv, now),
    now,
    sendTo: (_socket, frame) => sent.push(frame),
    broadcast: (frame) => sent.push(frame),
    keepAlive: (work) => {
      pending.push(work);
    },
    report: (error) => {
      throw error;
    },
    log,
  });
  return {
    custom,
    store,
    records,
    sent,
    seen,
    logs,
    changes,
    settled: () => Promise.all(pending),
    intent: (value) => {
      live = value;
    },
  };
}
