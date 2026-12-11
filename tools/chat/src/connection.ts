import { randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { WireMessage } from "@sylo/protocol/client/codec";
import type { ChatSession, Step } from "@sylo/protocol/client/session";

/** The subprotocol a client offers, beside its token, and the only one the server answers with. */
export const SUBPROTOCOL = "sylo";
const BEARER_PREFIX = "sylo.bearer.";
const KEEPALIVE_MS = 30_000;
// After each failed attempt, in milliseconds; a restart (1001) is retried at once.
const BACKOFF_MS: readonly number[] = [500, 1000, 2000, 4000, 8000, 15_000, 30_000];
const RESTART_DELAY_MS = 250;
const PROBE_TIMEOUT_MS = 10_000;
const CLOSE_NORMAL = 1000;
const CLOSE_RESTARTING = 1001;
const CLOSE_ABNORMAL = 1006;

export type ConnectionStatus =
  | { readonly kind: "connecting"; readonly attempt: number }
  | {
      readonly kind: "retrying";
      readonly delayMs: number;
      /** Whether the socket had opened: if not, `httpStatus` is what the upgrade got, when the server could be reached. */
      readonly wasOpened: boolean;
      readonly closeCode: number;
      readonly httpStatus: number | undefined;
    }
  /** The server turned the upgrade down for good (400 or 401): retrying can't help, so the connection stops. */
  | { readonly kind: "refused"; readonly httpStatus: number }
  /** The server answered with another subprotocol: it isn't your Sylo's edge. */
  | { readonly kind: "wrong_protocol" };

export interface ConnectionOptions {
  readonly url: string;
  /** The token to offer, or how to get one for each attempt: a session token is renewed as it nears its end. */
  readonly token: string | (() => Promise<string>);
  readonly session: ChatSession;
  readonly onStep: (step: Step) => void;
  readonly onStatus: (status: ConnectionStatus) => void;
  /** How often an idle connection is pinged; silence for twice this long counts as a dead connection. */
  readonly keepaliveMs?: number;
  readonly backoffMs?: readonly number[];
  readonly random?: () => number;
}

/**
 * Holds one WebSocket to your Sylo at a time and opens another after every close, waiting longer after each failure, until it's stopped or meets a
 * newer protocol. The session decides what goes over it.
 */
export class Connection {
  readonly #options: ConnectionOptions;
  readonly #session: ChatSession;
  readonly #keepaliveMs: number;
  readonly #backoffMs: readonly number[];
  readonly #random: () => number;
  #socket: WebSocket | undefined;
  #failures = 0;
  #lastHeardAt = 0;
  #retryTimer: NodeJS.Timeout | undefined;
  #keepaliveTimer: NodeJS.Timeout | undefined;
  /** Wakes the session when the next op it keeps is to be given up (client protocol, rule 174): it has no clock of its own. */
  #giveUpTimer: NodeJS.Timeout | undefined;
  #isStopped: boolean = false;
  /** The token the latest attempt offered. */
  #token = "";

  constructor(options: ConnectionOptions) {
    this.#options = options;
    this.#session = options.session;
    this.#keepaliveMs = options.keepaliveMs ?? KEEPALIVE_MS;
    this.#backoffMs = options.backoffMs ?? BACKOFF_MS;
    this.#random = options.random ?? randomFraction;
  }

  get isStopped(): boolean {
    return this.#isStopped;
  }

  start(): void {
    this.#connect();
  }

  /** Sends what a step asks for and hands its events on. Everything the session produces goes through here. */
  apply(step: Step): void {
    const socket = this.#socket;
    for (const frame of step.frames) {
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(frame);
      }
    }
    if (step.events.some((event) => event.kind === "welcome")) {
      this.#failures = 0;
    }
    this.#options.onStep(step);
    this.#armGiveUp();
    if (this.#session.isOutdated || this.#session.hasEnded) {
      this.stop();
    } else if (step.shouldReconnect) {
      this.#abandon();
    }
  }

  /**
   * Sets the one timer for the earliest op the session is to give up, so its words leave the session when their sender said they
   * would, with a socket open or none: every step may have made, settled or given up an op, so every step sets it again.
   */
  #armGiveUp(): void {
    clearTimeout(this.#giveUpTimer);
    this.#giveUpTimer = undefined;
    const at = this.#session.nextGiveUpAt;
    if (at !== undefined && !this.#isStopped) {
      this.#giveUpTimer = setTimeout(() => this.apply(this.#session.timePassed()), Math.max(0, at - Date.now()));
    }
  }

  stop(): void {
    this.#isStopped = true;
    clearTimeout(this.#retryTimer);
    clearTimeout(this.#giveUpTimer);
    clearInterval(this.#keepaliveTimer);
    const socket = this.#socket;
    this.#socket = undefined;
    socket?.close(CLOSE_NORMAL);
  }

  #connect(): void {
    this.#options.onStatus({ kind: "connecting", attempt: this.#failures + 1 });
    const { token } = this.#options;
    if (typeof token === "string") {
      this.#open(token);
      return;
    }
    // A token that can't be had now (the backend is away) is retried like a connection that couldn't be made.
    token().then(
      (current) => {
        if (!this.#isStopped) {
          this.#open(current);
        }
      },
      () => {
        if (!this.#isStopped) {
          this.#retry({ delayMs: this.#backoff(), wasOpened: false, closeCode: 0, httpStatus: undefined });
        }
      },
    );
  }

  #open(token: string): void {
    this.#token = token;
    const socket = new WebSocket(this.#options.url, [SUBPROTOCOL, `${BEARER_PREFIX}${token}`]);
    socket.binaryType = "arraybuffer";
    this.#socket = socket;
    let isOpened = false;
    socket.addEventListener("open", () => {
      if (socket !== this.#socket) {
        return;
      }
      isOpened = true;
      if (socket.protocol !== SUBPROTOCOL) {
        this.stop();
        this.#options.onStatus({ kind: "wrong_protocol" });
        return;
      }
      this.#lastHeardAt = Date.now();
      this.#keepaliveTimer = setInterval(() => this.#tick(), this.#keepaliveMs);
      this.apply(this.#session.connected());
    });
    socket.addEventListener("message", (event) => {
      if (socket === this.#socket) {
        this.#lastHeardAt = Date.now();
        this.apply(this.#session.received(wireOf(event.data)));
      }
    });
    socket.addEventListener("close", (event) => {
      if (socket === this.#socket) {
        this.#socket = undefined;
        this.#closed(event.code, isOpened);
      }
    });
  }

  #closed(code: number, wasOpened: boolean): void {
    clearInterval(this.#keepaliveTimer);
    this.apply(this.#session.disconnected());
    if (this.#isStopped) {
      return;
    }
    if (wasOpened) {
      this.#retry({ delayMs: code === CLOSE_RESTARTING ? RESTART_DELAY_MS : this.#backoff(), wasOpened, closeCode: code, httpStatus: undefined });
      return;
    }
    // The WebSocket API hides why a handshake failed; asking again over plain HTTP tells a refused token from a server that's away.
    probeUpgrade(this.#options.url, [SUBPROTOCOL, `${BEARER_PREFIX}${this.#token}`]).then(
      (httpStatus) => {
        if (this.#isStopped) {
          return;
        }
        if (httpStatus === 400 || httpStatus === 401) {
          this.stop();
          this.#options.onStatus({ kind: "refused", httpStatus });
          return;
        }
        this.#retry({ delayMs: this.#backoff(), wasOpened, closeCode: code, httpStatus });
      },
      () => this.#retry({ delayMs: this.#backoff(), wasOpened, closeCode: code, httpStatus: undefined }),
    );
  }

  #retry(retry: Omit<Extract<ConnectionStatus, { kind: "retrying" }>, "kind">): void {
    this.#failures += 1;
    this.#options.onStatus({ kind: "retrying", ...retry });
    this.#retryTimer = setTimeout(() => this.#connect(), retry.delayMs);
  }

  #backoff(): number {
    const base = this.#backoffMs[Math.min(this.#failures, this.#backoffMs.length - 1)] ?? 0;
    return Math.round(base * (0.8 + 0.4 * this.#random()));
  }

  #tick(): void {
    if (Date.now() - this.#lastHeardAt > 2 * this.#keepaliveMs) {
      this.#abandon();
    } else {
      this.apply(this.#session.keepalive());
    }
  }

  /** Gives up on the current socket without waiting for its close handshake, which a dead connection never finishes, and opens another. */
  #abandon(): void {
    const socket = this.#socket;
    if (socket !== undefined) {
      this.#socket = undefined;
      socket.close(CLOSE_NORMAL);
      this.#closed(CLOSE_ABNORMAL, true);
    }
  }
}

/** The HTTP status a WebSocket upgrade gets, or undefined when the server can't be reached. */
export function probeUpgrade(url: string, protocols: readonly string[]): Promise<number | undefined> {
  const target = new URL(url);
  const isSecure = target.protocol === "wss:";
  target.protocol = isSecure ? "https:" : "http:";
  return new Promise((resolve) => {
    const request = (isSecure ? httpsRequest : httpRequest)(target, {
      timeout: PROBE_TIMEOUT_MS,
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": randomBytes(16).toString("base64"),
        "sec-websocket-protocol": protocols.join(", "),
      },
    });
    request.on("upgrade", (response, socket) => {
      socket.destroy();
      resolve(response.statusCode);
    });
    request.on("response", (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    request.on("timeout", () => request.destroy());
    request.on("error", () => resolve(undefined));
    request.end();
  });
}

function wireOf(data: unknown): WireMessage {
  if (typeof data === "string" || data instanceof ArrayBuffer) {
    return data;
  }
  return new Uint8Array(0);
}

function randomFraction(): number {
  const [value = 0] = crypto.getRandomValues(new Uint32Array(1));
  return value / 2 ** 32;
}
