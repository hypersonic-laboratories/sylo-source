// A DevTools protocol client with no automation library, over the pipe Chrome was started with (`--remote-debugging-pipe`): commands go
// in on Chrome's file descriptor 3 and answers and events come out of its 4, each one JSON message ended by a NUL byte. Chrome then opens
// no DevTools port, so nothing else in the box can reach it over the network, and only its parent, the broker, holds the pipe's ends.
// Every command has a timeout, so an op always ends and the next call never waits on a Chrome that stopped answering.
import type { Readable, Writable } from "node:stream";

const DEFAULT_TIMEOUT_MS = 10_000;
/** What ends each message on the pipe, both ways. UTF-8 never holds it inside a character, so a split there never cuts one. */
const END = 0;

export interface CdpEvent {
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly sessionId?: string;
}

/** A command Chrome answered with an error, or that got no answer in time. */
export class CdpError extends Error {
  readonly method: string;
  readonly code: number | undefined;

  constructor(method: string, message: string, code?: number) {
    super(`${method}: ${message}`);
    this.name = "CdpError";
    this.method = method;
    this.code = code;
  }
}

interface Waiting {
  readonly method: string;
  resolve(result: unknown): void;
  reject(error: Error): void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export interface SendOptions {
  readonly sessionId?: string;
  readonly timeoutMs?: number;
}

/** What the driver needs of a DevTools client: the box's pipe, or another transport such as an extension's `chrome.debugger`. */
export type CdpClient = Pick<Cdp, "send" | "on" | "close" | "open">;

export class Cdp {
  readonly #toChrome: Writable;
  readonly #fromChrome: Readable;
  readonly #waiting = new Map<number, Waiting>();
  readonly #listeners = new Set<(event: CdpEvent) => void>();
  readonly closed: Promise<void>;
  #closed: () => void = () => undefined;
  #open: boolean = true;
  /** The start of a message whose end hasn't come yet. */
  #partial: Buffer[] = [];
  #next = 1;

  private constructor(toChrome: Writable, fromChrome: Readable) {
    this.#toChrome = toChrome;
    this.#fromChrome = fromChrome;
    this.closed = new Promise((resolve) => {
      this.#closed = resolve;
    });
    fromChrome.on("data", (chunk: Buffer | string) => this.#read(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk));
    // Chrome gone, or the pipe broken either way: every command waiting fails, and so does every later one.
    for (const stream of [fromChrome, toChrome]) {
      stream.once("close", () => this.#end());
      stream.on("error", () => this.#end());
    }
    fromChrome.once("end", () => this.#end());
  }

  /** The client over the two ends of Chrome's pipe the broker holds: the one Chrome reads (its descriptor 3) and the one it writes (its 4). */
  static overPipe(toChrome: Writable, fromChrome: Readable): Cdp {
    return new Cdp(toChrome, fromChrome);
  }

  get open(): boolean {
    return this.#open;
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, options: SendOptions = {}): Promise<T> {
    if (!this.#open) {
      return Promise.reject(new CdpError(method, "not connected to Chrome"));
    }
    const id = this.#next++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        reject(new CdpError(method, "Chrome didn't answer in time"));
      }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      this.#waiting.set(id, { method, resolve: (result) => resolve(result as T), reject, timer });
      const message = JSON.stringify({ id, method, params, ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }) });
      this.#toChrome.write(Buffer.concat([Buffer.from(message, "utf8"), Buffer.of(END)]));
    });
  }

  on(listener: (event: CdpEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Lets go of the pipe. Chrome closes itself once its end of the pipe closes, so this is for a Chrome that is stopping or gone. */
  close(): void {
    this.#toChrome.end();
    this.#fromChrome.destroy();
    this.#end();
  }

  #end(): void {
    if (!this.#open) {
      return;
    }
    this.#open = false;
    this.#partial = [];
    for (const waiting of this.#waiting.values()) {
      clearTimeout(waiting.timer);
      waiting.reject(new CdpError(waiting.method, "the connection to Chrome closed"));
    }
    this.#waiting.clear();
    this.#closed();
  }

  #read(chunk: Buffer): void {
    let rest = chunk;
    for (let end = rest.indexOf(END); end !== -1; end = rest.indexOf(END)) {
      const message = Buffer.concat([...this.#partial, rest.subarray(0, end)]).toString("utf8");
      this.#partial = [];
      rest = rest.subarray(end + 1);
      this.#message(message);
    }
    if (rest.length > 0) {
      this.#partial.push(rest);
    }
  }

  #message(text: string): void {
    const message = parseMessage(text);
    if (message === undefined) {
      return;
    }
    if (typeof message.id === "number") {
      this.#answer(message.id, message);
      return;
    }
    if (typeof message.method === "string") {
      const event: CdpEvent = {
        method: message.method,
        params: (message.params ?? {}) as Record<string, unknown>,
        ...(typeof message.sessionId === "string" ? { sessionId: message.sessionId } : {}),
      };
      for (const listener of this.#listeners) {
        listener(event);
      }
    }
  }

  #answer(id: number, message: Message): void {
    const waiting = this.#waiting.get(id);
    if (waiting === undefined) {
      return;
    }
    this.#waiting.delete(id);
    clearTimeout(waiting.timer);
    if (message.error === undefined) {
      waiting.resolve(message.result ?? {});
      return;
    }
    const code = typeof message.error.code === "number" ? message.error.code : undefined;
    waiting.reject(new CdpError(waiting.method, String(message.error.message ?? "failed"), code));
  }
}

interface Message {
  readonly id?: unknown;
  readonly result?: unknown;
  readonly error?: { readonly message?: unknown; readonly code?: unknown };
  readonly method?: unknown;
  readonly params?: unknown;
  readonly sessionId?: unknown;
}

function parseMessage(text: string): Message | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null ? (parsed as Message) : undefined;
  } catch {
    return undefined;
  }
}
