// The key page's connection to its own Sylo's edge (client protocol, rules 1077 and 1078): the role `vault`, which carries the person's sign-in requests
// to the page while it is unlocked and nothing else. It proves the device with the background key, unlocks with the unlock statement the person's passkey
// check signed and a resume proof over this connection's challenge, and then hears the open requests. A connection that drops
// is opened again with a new proof and a new resume over the new challenge, with no new passkey check, until the lock or the statement's end.
//
// This module carries frames and decides nothing about them: `signin` goes to the fill engine (`fill.ts`), `files_result` and `error` to the Locked relay
// (`locked-relay.ts`), `device_removed` and the end of the statement go to the page, and the frames it sends besides its own protocol are the engine's answer and the relay's.

import { decodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { decodeServerFrame, encodeClientFrame } from "@sylo/protocol/client/codec";
import {
  type ClientFrame,
  PING_WIRE,
  type ServerFrame,
  type SigninAnswerFrame,
  type SigninDeclineFrame,
  type SigninHoldFrame,
} from "@sylo/protocol/client/frames";
import { toBase64url } from "./bytes.ts";

export const SUBPROTOCOL = "sylo";
const BEARER_PREFIX = "sylo.bearer.";
const CLOSE_NORMAL = 1000;
/** The wait before the first retry, and the most it grows to, in milliseconds (DESIGN-3 3.2). */
export const BACKOFF_FIRST_MS = 1_000;
export const BACKOFF_MOST_MS = 60_000;
export const KEEPALIVE_MS = 30_000;
/** A proof the server refuses for good: the device is not (or no longer) one the head lists, or its key is retired. */
const FINAL_REFUSALS: ReadonlySet<string> = new Set(["wrong_device", "unknown_key"]);

/** What the connection needs of the unlocked vault. */
export interface ConnectionVault {
  statement(): Uint8Array;
  resume(aud: Uint8Array, challenge: Uint8Array): Promise<Uint8Array>;
  connectionProof(aud: Uint8Array, challenge: Uint8Array): Promise<Uint8Array>;
  tokens(): Promise<{ readonly edgeToken: string }>;
}

/** The part of a WebSocket the connection uses. */
export interface SocketLike {
  readonly readyState: number;
  onopen: (() => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  send(text: string): void;
  close(code?: number, reason?: string): void;
}

export interface ConnectionDeps {
  /** The edge's origin as a WebSocket URL's: `wss://host`. */
  readonly edge: string;
  readonly createSocket: (url: string, protocols: readonly string[]) => SocketLike;
  /** The id of the activation key object `welcome` carried (crypto objects spec, rule 296): what the proof and the resume are made for. */
  readonly activationId: (key: Uint8Array) => Uint8Array | undefined;
  /** The capabilities this build has code for besides `web_vault`. */
  readonly caps: readonly string[];
  /** A `signin` frame, from the open connection of an unlocked page. */
  readonly onFrame: (frame: ServerFrame) => void;
  /** A `files_result` or `error` frame, with the text it was read from, from the open connection of an unlocked page: the answer to a frame the page relayed, if it is one. */
  readonly onAnswer?: (frame: ServerFrame, wire: string) => void;
  /** The open connection closed without the page ending it (it will open again): what was sent on it will never be answered. */
  readonly onClosed?: () => void;
  /** The server took the statement: the connection is unlocked until `until`. */
  readonly onReady?: (until: number) => void;
  /** The server says this device is no longer one of the person's (`device_removed`): the page wipes without sending. */
  readonly onRemoved: () => void;
  /** The server will not take this unlock any more (spent, ended, or locked elsewhere): the page locks. */
  readonly onLocked: () => void;
  /** A refusal that no retry changes (`wrong_device`, `unknown_key`). */
  readonly onRefused?: (code: string) => void;
  readonly setTimeout: (run: () => void, ms: number) => unknown;
  readonly clearTimeout: (timer: unknown) => void;
  /** Where a failure is told by its code alone. */
  readonly log?: (code: string) => void;
}

const OPEN = 1;

export class VaultConnection {
  readonly #vault: ConnectionVault;
  readonly #deps: ConnectionDeps;
  #socket: SocketLike | undefined;
  #attempt = 0;
  #stopped: boolean = false;
  #unlocked: boolean = false;
  #backoff = BACKOFF_FIRST_MS;
  #retry: unknown;
  #ping: unknown;

  constructor(vault: ConnectionVault, deps: ConnectionDeps) {
    this.#vault = vault;
    this.#deps = deps;
  }

  /** Whether the server has taken this connection's unlock and it is open. */
  get ready(): boolean {
    return this.#unlocked && this.#socket?.readyState === OPEN;
  }

  start(): void {
    void this.#connect();
  }

  /** The lock: `vault_lock` is sent, which spends the statement for every connection of the device, and the socket closes. Nothing is opened again. */
  stop(): void {
    this.#stopped = true;
    this.#attempt += 1;
    this.#clearTimers();
    const socket = this.#socket;
    this.#socket = undefined;
    const was = this.#unlocked;
    this.#unlocked = false;
    if (socket === undefined) {
      return;
    }
    socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
    try {
      if (was && socket.readyState === OPEN) {
        socket.send(encodeClientFrame({ type: "vault_lock" }));
      }
      socket.close(CLOSE_NORMAL);
    } catch {
      // Already closing.
    }
  }

  /** The engine's answer, or its word on a request (`signin_hold`). False where the connection isn't open and unlocked: neither is ever held back to be sent later. */
  send(frame: SigninAnswerFrame | SigninDeclineFrame | SigninHoldFrame): boolean {
    const socket = this.#socket;
    if (!this.ready || socket === undefined) {
      return false;
    }
    try {
      socket.send(encodeClientFrame(frame));
      return true;
    } catch {
      return false;
    }
  }

  /** One frame's wire text, which the caller has checked (`locked-relay.ts`). False where the connection isn't open and unlocked: never held back to be sent later. */
  sendWire(wire: string): boolean {
    const socket = this.#socket;
    if (!this.ready || socket === undefined) {
      return false;
    }
    try {
      socket.send(wire);
      return true;
    } catch {
      return false;
    }
  }

  #clearTimers(): void {
    this.#deps.clearTimeout(this.#retry);
    this.#deps.clearTimeout(this.#ping);
    this.#retry = undefined;
    this.#ping = undefined;
  }

  async #connect(): Promise<void> {
    const attempt = this.#attempt;
    if (this.#stopped) {
      return;
    }
    let token: string;
    try {
      token = (await this.#vault.tokens()).edgeToken;
    } catch {
      this.#deps.log?.("token_unavailable");
      this.#later(attempt);
      return;
    }
    if (this.#stopped || attempt !== this.#attempt) {
      return;
    }
    let socket: SocketLike;
    try {
      socket = this.#deps.createSocket(`${this.#deps.edge}/connect?role=vault`, [SUBPROTOCOL, `${BEARER_PREFIX}${token}`]);
    } catch {
      this.#deps.log?.("socket_not_made");
      this.#later(attempt);
      return;
    }
    this.#socket = socket;
    this.#unlocked = false;
    let audience: Uint8Array | undefined;
    let challenge: Uint8Array | undefined;
    let unlockSent = false;
    const alive = (): boolean => !this.#stopped && attempt === this.#attempt && this.#socket === socket;
    const say = (frame: ClientFrame): void => {
      if (alive() && socket.readyState === OPEN) {
        socket.send(encodeClientFrame(frame));
      }
    };
    const abandon = (code: string): void => {
      this.#deps.log?.(code);
      if (alive()) {
        socket.close(CLOSE_NORMAL);
      }
    };
    // the proof over this connection's challenge, for the audience the welcome's activation key names
    const prove = async (): Promise<void> => {
      if (audience === undefined || challenge === undefined) {
        abandon("welcome_unreadable");
        return;
      }
      try {
        const proof = await this.#vault.connectionProof(audience, challenge);
        say({ type: "vault_proof", proof: toBase64url(proof) });
      } catch {
        abandon("proof_failed");
      }
    };
    // the unlock: the statement, and a resume proof over this connection's challenge, with no new passkey check
    const unlock = async (): Promise<void> => {
      if (audience === undefined || challenge === undefined) {
        return;
      }
      try {
        const resume = await this.#vault.resume(audience, challenge);
        say({ type: "vault_unlock", statement: toBase64url(this.#vault.statement()), resume: toBase64url(resume) });
      } catch {
        abandon("resume_failed");
      }
    };
    socket.onopen = () => {
      say({
        type: "hello",
        minor: CAPS_MINOR,
        afterSeq: 0,
        caps: ["web_vault", ...this.#deps.caps, "no_gates"],
      });
    };
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one frame handler for one connection, a case for each frame it hears.
    socket.onmessage = (event) => {
      if (!alive() || typeof event.data !== "string") {
        return;
      }
      const decoded = decodeServerFrame(event.data);
      if (!decoded.ok) {
        return;
      }
      const frame = decoded.frame;
      switch (frame.type) {
        case "welcome": {
          const key = frame.activationKey === undefined ? undefined : decodeBase64url(frame.activationKey);
          audience = key === undefined ? undefined : this.#deps.activationId(key);
          challenge = frame.challenge === undefined ? undefined : decodeBase64url(frame.challenge);
          void prove();
          return;
        }
        case "vault_state":
          if (frame.unlocked) {
            this.#unlocked = true;
            this.#backoff = BACKOFF_FIRST_MS;
            this.#schedulePing(socket);
            this.#deps.onReady?.(frame.until ?? 0);
          } else if (this.#unlocked || unlockSent) {
            // locked after being unlocked (the statement ended, or a lock reached it from another connection), or the unlock was refused: this unlock is over
            this.#end();
            this.#deps.onLocked();
          } else {
            unlockSent = true;
            void unlock();
          }
          return;
        case "vault_refused":
          this.#deps.log?.(`refused:${frame.code}`);
          if (FINAL_REFUSALS.has(frame.code)) {
            this.#end();
            this.#deps.onRefused?.(frame.code);
          }
          return;
        case "device_removed":
          this.#end();
          this.#deps.onRemoved();
          return;
        case "signin":
          if (this.#unlocked) {
            this.#deps.onFrame(frame);
          }
          return;
        case "files_result":
        case "error":
          if (this.#unlocked) {
            this.#deps.onAnswer?.(frame, event.data);
          }
          return;
        default:
      }
    };
    socket.onerror = () => undefined;
    socket.onclose = () => {
      if (!alive()) {
        return;
      }
      this.#unlocked = false;
      this.#socket = undefined;
      this.#deps.onClosed?.();
      this.#clearTimers();
      this.#later(attempt);
    };
  }

  #schedulePing(socket: SocketLike): void {
    this.#deps.clearTimeout(this.#ping);
    this.#ping = this.#deps.setTimeout(() => {
      if (this.#socket === socket && socket.readyState === OPEN) {
        socket.send(PING_WIRE);
        this.#schedulePing(socket);
      }
    }, KEEPALIVE_MS);
  }

  /** Ends this connection for good: no retry. The page is told by the caller. */
  #end(): void {
    this.#stopped = true;
    this.#attempt += 1;
    this.#clearTimers();
    const socket = this.#socket;
    this.#socket = undefined;
    this.#unlocked = false;
    if (socket !== undefined) {
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
      try {
        socket.close(CLOSE_NORMAL);
      } catch {
        // Already closing.
      }
    }
  }

  #later(attempt: number): void {
    if (this.#stopped || attempt !== this.#attempt) {
      return;
    }
    const wait = this.#backoff;
    this.#backoff = Math.min(this.#backoff * 2, BACKOFF_MOST_MS);
    this.#retry = this.#deps.setTimeout(() => {
      if (!this.#stopped && attempt === this.#attempt) {
        void this.#connect();
      }
    }, wait);
  }
}
