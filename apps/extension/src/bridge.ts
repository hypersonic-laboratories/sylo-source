// The edge's connection to the box's calls. The edge's bridge may open the box again on a socket that is still up (a Durable Object that woke has
// forgotten the pair it made, so it opens once more with no close before): that is the bridge re-opening, and the socket stays. Only the connection of
// the calls is new, which is how the box's protocol replaces one (rule 8): running calls keep running, and their answers go out on the new one.
import type { Calls, CallsSocket } from "../../browser/src/broker/calls.ts";

/** The WebSocket as far as the bridge needs it. */
export interface WireSocket {
  send(text: string): void;
  close(code: number): void;
}

const BOX_OPEN = '{"v":1,"type":"box_open"';
const BOX_CLOSE = '{"v":1,"type":"box_close"';

/** What the box-level frames of the edge do, once read. */
export interface WireHooks {
  /** A box_open arrived. */
  readonly opened?: () => void;
  /** The cloud's word that the link ended (`host_end`). */
  readonly ended?: () => void;
}

/** One WebSocket to the edge, and the connections of the calls on it, one at a time. */
export class Wire {
  readonly #calls: () => Calls;
  readonly #socket: WireSocket;
  readonly #hooks: WireHooks;
  readonly #hostEnd: string;
  /** The connection the calls know now; its handle stops talking once the bridge opens another. */
  #current: { readonly id: number; readonly callsSocket: CallsSocket & { retire(): void } } | undefined;
  #active: Calls | undefined;

  constructor(calls: () => Calls, socket: WireSocket, hostEnd: string, hooks: WireHooks = {}) {
    this.#calls = calls;
    this.#socket = socket;
    this.#hostEnd = hostEnd;
    this.#hooks = hooks;
  }

  /** Whether a connection of the calls is open on this socket. */
  get open(): boolean {
    return this.#current !== undefined;
  }

  /** A text message from the edge. */
  route(text: string): void {
    if (text.startsWith(BOX_OPEN)) {
      this.#open();
    } else if (text.startsWith(BOX_CLOSE)) {
      this.closed(1000);
    } else if (text.startsWith(this.#hostEnd)) {
      this.#hooks.ended?.();
    } else if (this.#current !== undefined) {
      this.#active?.receive(this.#current.id, text);
    }
  }

  /** The socket closed, or the bridge ended the connection of the calls. */
  closed(code: number): void {
    const current = this.#current;
    this.#current = undefined;
    if (current !== undefined) {
      current.callsSocket.retire();
      this.#active?.closed(current.id, code);
    }
  }

  #open(): void {
    const calls = this.#calls();
    const previous = this.#current;
    // The older connection is replaced by the calls themselves, which close its socket: that is this same socket, and it stays up.
    previous?.callsSocket.retire();
    let retired = false;
    const callsSocket = {
      send: (text: string): void => {
        if (!retired) {
          this.#socket.send(text);
        }
      },
      close: (code: number): void => {
        if (!retired) {
          this.#socket.close(code === 1000 ? 1000 : 4000 + (code % 1000));
        }
      },
      retire: (): void => {
        retired = true;
      },
    };
    this.#active = calls;
    this.#current = { id: calls.opened(callsSocket), callsSocket };
    this.#hooks.opened?.();
  }
}
