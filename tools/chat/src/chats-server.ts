// The routes two people's chats go over, as a scripted phone asks them (docs/specs/chats/v1.md, rule 37): its own person's object by a request proof, a chat's
// object by a pass, and the sockets of both. This module moves bytes and reads answers; what a phone makes of them is ./chats-side.ts. A pass goes in its header and
// nowhere else, and nothing here prints one, or a token, or an address with an account in it.
import { encodeBase64url } from "@sylo/protocol/base64url";
import {
  CHAT_PASS_HEADER,
  CHAT_PATH_PREFIX,
  CHATS_PROOF_HEADER,
  type ChatFrame,
  type ChatFreshAsk,
  type ChatKeysPage,
  type ChatListFrame,
  type ChatListPage,
  type ChatLogPage,
  type ChatPage,
  type ChatPassGiven,
  type ChatRefused,
  type ChatRemovalsPage,
  type ChatRowSet,
  type ChatSetAsk,
  type ChatTaken,
  OWN_CHATS_PATH_PREFIX,
} from "@sylo/protocol/chat";
import type { Prove } from "./people-backend.ts";

const REQUEST_TIMEOUT_MS = 20_000;
const CODE = /^[a-z_]{1,40}$/u;

/** What a route came to: its answer, or the status, the code and what the refusal says beside it (`network` when no answer came). */
export type ChatAnswer<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly said: Partial<ChatRefused>; readonly retryMs?: number };

/** A socket as a browser, Node and workerd have it. */
export interface PlainSocket {
  readonly readyState: number;
  addEventListener(type: string, listener: (event: { readonly data?: unknown; readonly code?: number }) => void): void;
  send(text: string): void;
  close(code?: number): void;
}

export interface ChatServerInput {
  /** The edge's origin. */
  readonly edge: string;
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** Opens a socket with these headers. */
  readonly open?: (url: string, headers: Readonly<Record<string, string>>) => Promise<PlainSocket>;
}

/** Node's own socket takes headers beside the address, which a browser's doesn't. */
function nodeSocket(url: string, headers: Readonly<Record<string, string>>): Promise<PlainSocket> {
  const socket = new WebSocket(url.replace(/^http/u, "ws"), { headers });
  return new Promise((resolve, reject) => {
    socket.addEventListener("open", () => resolve(socket as unknown as PlainSocket), { once: true });
    socket.addEventListener("error", () => reject(new SocketRefused()), { once: true });
  });
}

/** The server didn't open a socket. Node's says no more than that. */
export class SocketRefused extends Error {
  override readonly name = "SocketRefused";
}

/** A live socket: every frame it was sent, in order, and the code it was closed with. */
export class LiveSocket<F> {
  readonly frames: F[] = [];
  pongs = 0;
  closedWith: number | undefined;
  readonly #socket: PlainSocket;
  readonly #waiters = new Set<() => void>();

  constructor(socket: PlainSocket) {
    this.#socket = socket;
    socket.addEventListener("message", ({ data }) => {
      const text = String(data);
      if (text.startsWith("{")) {
        this.frames.push(JSON.parse(text) as F);
      } else {
        this.pongs += 1;
      }
      this.#wake();
    });
    socket.addEventListener("close", ({ code }) => {
      this.closedWith = code ?? 0;
      this.#wake();
    });
  }

  #wake(): void {
    for (const wake of [...this.#waiters]) {
      wake();
    }
  }

  /**
   * Waits until the server closed it: how long that took, or undefined when `ms` pass first. A socket of Node's tells of the close, and gives its code, only once the
   * connection under it ends too, which a server may leave open for a while; that it is closing it says at once.
   */
  async ends(ms: number): Promise<number | undefined> {
    const from = Date.now();
    while (this.closedWith === undefined && this.#socket.readyState < WebSocket.CLOSING) {
      if (Date.now() - from > ms) {
        return undefined;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return Date.now() - from;
  }

  send(text: string): void {
    this.#socket.send(text);
  }

  close(): void {
    this.#socket.close(1000);
  }

  /** The first thing `check` finds, tried now and after each frame; undefined when `ms` pass first. */
  until<T>(check: () => T | undefined, ms: number): Promise<T | undefined> {
    const found = check();
    if (found !== undefined) {
      return Promise.resolve(found);
    }
    return new Promise((resolve) => {
      const end = (value: T | undefined): void => {
        clearTimeout(timer);
        this.#waiters.delete(wake);
        resolve(value);
      };
      const wake = (): void => {
        const now = check();
        if (now !== undefined) {
          end(now);
        }
      };
      const timer = setTimeout(() => end(undefined), ms);
      this.#waiters.add(wake);
    });
  }
}

type Query = Readonly<Record<string, number | undefined>>;

function withQuery(path: string, query: Query): string {
  const given = Object.entries(query).flatMap(([name, value]) => (value === undefined ? [] : [`${name}=${value}`]));
  return given.length === 0 ? path : `${path}?${given.join("&")}`;
}

export class ChatServer {
  readonly #input: ChatServerInput;

  constructor(input: ChatServerInput) {
    this.#input = input;
  }

  async #ask<T>(method: string, target: string, headers: Readonly<Record<string, string>>, body?: Uint8Array<ArrayBuffer>): Promise<ChatAnswer<T>> {
    const type = body === undefined ? {} : { "content-type": "application/json" };
    let response: Response;
    try {
      const init = { method, headers: { ...headers, ...type }, ...(body === undefined ? {} : { body }), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) };
      response = await (this.#input.fetch ?? fetch)(`${this.#input.edge}${target}`, init);
    } catch {
      return { ok: false, status: 0, code: "network", said: {} };
    }
    const said: unknown = await response.json().catch(() => undefined);
    if (response.status === 200) {
      return { ok: true, value: said as T };
    }
    const refused = (typeof said === "object" && said !== null ? said : {}) as Partial<ChatRefused>;
    const code = typeof refused.error === "string" && CODE.test(refused.error) ? refused.error : "unexpected";
    const wait = Number(response.headers.get("retry-after") ?? Number.NaN);
    return { ok: false, status: response.status, code, said: refused, ...(Number.isFinite(wait) ? { retryMs: wait * 1000 } : {}) };
  }

  // The person's own object: each request carries a proof over exactly its method, target and body.

  #own<T>(prove: Prove, method: string, account: string, route: string, ask?: unknown): Promise<ChatAnswer<T>> {
    const target = `${OWN_CHATS_PATH_PREFIX}${account}/${route}`;
    const body = ask === undefined ? undefined : new TextEncoder().encode(JSON.stringify(ask));
    const proof = encodeBase64url(prove({ method, target, body: body ?? new Uint8Array() }));
    return this.#ask<T>(method, target, { [CHATS_PROOF_HEADER]: proof }, body);
  }

  pass(prove: Prove, account: string, other: string): Promise<ChatAnswer<ChatPassGiven>> {
    return this.#own(prove, "POST", account, "pass", { with: other });
  }

  list(prove: Prove, account: string): Promise<ChatAnswer<ChatListPage>> {
    return this.#own(prove, "GET", account, "list");
  }

  set(prove: Prove, account: string, change: ChatSetAsk): Promise<ChatAnswer<ChatRowSet>> {
    return this.#own(prove, "POST", account, "set", change);
  }

  /** The nudge a full device sends once the backend took a block, an unblock or a removal (rule 25, from 1.6): the own object asks the backend again. */
  fresh(prove: Prove, account: string): Promise<ChatAnswer<Record<string, never>>> {
    const ask: ChatFreshAsk = { fresh: true };
    return this.#own(prove, "POST", account, "set", ask);
  }

  async listLive(prove: Prove, account: string): Promise<LiveSocket<ChatListFrame>> {
    const target = `${OWN_CHATS_PATH_PREFIX}${account}/live`;
    const proof = encodeBase64url(prove({ method: "GET", target, body: new Uint8Array() }));
    return new LiveSocket(await (this.#input.open ?? nodeSocket)(`${this.#input.edge}${target}`, { [CHATS_PROOF_HEADER]: proof }));
  }

  // The chat's object: each request carries a pass.

  #get<T>(pass: string, chat: string, route: string, query: Query = {}): Promise<ChatAnswer<T>> {
    return this.#ask<T>("GET", withQuery(`${CHAT_PATH_PREFIX}${chat}/${route}`, query), { [CHAT_PASS_HEADER]: pass });
  }

  #post<T>(pass: string, chat: string, route: string, body: unknown): Promise<ChatAnswer<T>> {
    return this.#ask<T>("POST", `${CHAT_PATH_PREFIX}${chat}/${route}`, { [CHAT_PASS_HEADER]: pass }, new TextEncoder().encode(JSON.stringify(body)));
  }

  messages(pass: string, chat: string, query: Query = {}): Promise<ChatAnswer<ChatPage>> {
    return this.#get(pass, chat, "messages", query);
  }

  log(pass: string, chat: string, after: number): Promise<ChatAnswer<ChatLogPage>> {
    return this.#get(pass, chat, "log", { after });
  }

  keys(pass: string, chat: string, after: number): Promise<ChatAnswer<ChatKeysPage>> {
    return this.#get(pass, chat, "keys", { after });
  }

  removals(pass: string, chat: string, after: number): Promise<ChatAnswer<ChatRemovalsPage>> {
    return this.#get(pass, chat, "removals", { after });
  }

  /** Bytes in `body` go as base64url. */
  send(pass: string, chat: string, body: ChatSendWire): Promise<ChatAnswer<ChatTaken>> {
    return this.#post(pass, chat, "messages", body);
  }

  putEntries(pass: string, chat: string, entries: readonly Uint8Array[]): Promise<ChatAnswer<unknown>> {
    return this.#post(pass, chat, "log", { entries: entries.map(encodeBase64url) });
  }

  putRemoval(pass: string, chat: string, removal: Uint8Array): Promise<ChatAnswer<unknown>> {
    return this.#post(pass, chat, "removals", { removal: encodeBase64url(removal) });
  }

  async live(pass: string, chat: string): Promise<LiveSocket<ChatFrame>> {
    return new LiveSocket(await (this.#input.open ?? nodeSocket)(`${this.#input.edge}${CHAT_PATH_PREFIX}${chat}/live`, { [CHAT_PASS_HEADER]: pass }));
  }
}

/** `chatSendSchema` as its text has it: each part of bytes in base64url. */
export interface ChatSendWire {
  readonly id: string;
  readonly card: { readonly rotations: number; readonly n: number };
  readonly count: number;
  readonly epoch: number;
  readonly log: number;
  readonly envelope: string;
  readonly alert: string;
  readonly set?: string;
  readonly entries?: readonly string[];
}
