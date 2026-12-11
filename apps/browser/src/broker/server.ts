// The broker's port (the browser-box spec, rules 6 and 7): your Sylo's connection at `/sylo` and the views' at `/sylo/view/<id>`, each an
// upgrade checked before any WebSocket opens. A page's WebSocket always carries `Origin` and never the start's secret, so a page that reaches
// the port from inside the box gets 403 or 401 and nothing more.
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse, STATUS_CODES } from "node:http";
import type { Duplex } from "node:stream";
import { BOX_PATH, BOX_SUBPROTOCOL, VIEW_PATH_PREFIX } from "@sylo/protocol/box/ops";
import { MAX_FRAME_BYTES } from "@sylo/protocol/client/frames";
import type { BrokerLog, Calls } from "./calls.ts";
import { openWebSocket, type ServerWebSocket } from "./websocket.ts";

/** A view connection carries neko's signalling as it comes, which can be longer than a frame of ours. */
export const MAX_VIEW_MESSAGE = 1_048_576;
/** Past a frame's limit, a message still reaches the frame checks, which refuse it (rule 14): only far past it does the socket close. */
const MAX_SYLO_MESSAGE = MAX_FRAME_BYTES * 2;
const VIEW_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The views as the port sees them: whether one is open, and joining a connection to it (rule 55). */
export interface ViewConnections {
  /** `none` for a view that isn't open, `joined` for one that has a connection already. */
  state(view: string): "none" | "open" | "joined";
  join(view: string, socket: ServerWebSocket): void;
}

export interface BrokerServerOptions {
  readonly secret: string;
  readonly calls: Calls;
  readonly views: ViewConnections;
  readonly log: BrokerLog;
}

type Target = { readonly kind: "sylo" } | { readonly kind: "view"; readonly view: string };

/** The answer to an upgrade, in rule 7's order: the target it opens, or the status that refuses it. */
export function checkUpgrade(request: IncomingMessage, secret: string): Target | { readonly status: number } {
  const target = targetOf(request.url);
  if (target === undefined) {
    return { status: 404 };
  }
  if (request.headers.origin !== undefined) {
    return { status: 403 };
  }
  if (!holdsSecret(request.headers.authorization, secret)) {
    return { status: 401 };
  }
  return isUpgrade(request) ? target : { status: 400 };
}

function targetOf(url: string | undefined): Target | undefined {
  if (url === BOX_PATH) {
    return { kind: "sylo" };
  }
  const view = url?.startsWith(VIEW_PATH_PREFIX) === true ? url.slice(VIEW_PATH_PREFIX.length) : undefined;
  return view !== undefined && VIEW_ID.test(view) ? { kind: "view", view } : undefined;
}

// Compared as digests, so the time taken says nothing of the secret, its length included.
function holdsSecret(authorization: string | undefined, secret: string): boolean {
  const digest = (text: string): Buffer => createHash("sha256").update(text, "utf8").digest();
  return authorization !== undefined && timingSafeEqual(digest(authorization), digest(`Bearer ${secret}`));
}

function isUpgrade(request: IncomingMessage): boolean {
  const { headers } = request;
  const offered = (headers["sec-websocket-protocol"] ?? "").split(",").map((each) => each.trim());
  return (
    request.method === "GET" &&
    headers.upgrade?.toLowerCase() === "websocket" &&
    (headers.connection ?? "")
      .toLowerCase()
      .split(",")
      .some((each) => each.trim() === "upgrade") &&
    headers["sec-websocket-version"] === "13" &&
    typeof headers["sec-websocket-key"] === "string" &&
    offered.includes(BOX_SUBPROTOCOL)
  );
}

/** The broker's HTTP server: plain requests are refused as rule 7 says; an upgrade that passes opens your Sylo's connection or a view's. */
export function createBrokerServer(options: BrokerServerOptions): Server {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const checked = checkUpgrade(request, options.secret);
    response.writeHead("status" in checked ? checked.status : 400, { "content-type": "text/plain", connection: "close" }).end();
  });
  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => socket.destroy());
    const checked = checkUpgrade(request, options.secret);
    if ("status" in checked) {
      refuse(socket, checked.status);
      options.log("box.connection", { result: "refused", status: checked.status });
      return;
    }
    const key = request.headers["sec-websocket-key"] ?? "";
    if (checked.kind === "sylo") {
      openSylo(options, socket, head, key);
      return;
    }
    const state = options.views.state(checked.view);
    if (state !== "open") {
      refuse(socket, state === "none" ? 404 : 409);
      return;
    }
    options.views.join(checked.view, openWebSocket(socket, head, key, BOX_SUBPROTOCOL, MAX_VIEW_MESSAGE));
  });
  return server;
}

function openSylo(options: BrokerServerOptions, socket: Duplex, head: Buffer, key: string): void {
  const ws = openWebSocket(socket, head, key, BOX_SUBPROTOCOL, MAX_SYLO_MESSAGE);
  const id = options.calls.opened({ send: (text) => ws.send(text), close: (code) => ws.close(code) });
  ws.listen({ message: (data) => options.calls.receive(id, data), close: (code) => options.calls.closed(id, code) });
}

function refuse(socket: Duplex, status: number): void {
  socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ""}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}
