// When each client connection was last heard from: a frame it sent, or a keepalive the runtime answered for it (client protocol, rule 44). A connection that
// died with no close (a phone that left Wi-Fi and was locked, its goodbye lost on the dead network) goes silent, and past `CLIENT_SILENT_MS` it is no one watching.
import { readDeployment } from "./env.ts";

/**
 * How long a client's open connection may go with no frame and no answered keepalive before it counts as gone. Every app pings every 30 s whatever else it hears and
 * waits as long for the answer, so a healthy one is never this quiet: two missed pings and a margin, as a computer's connection is given (`HOST_SILENT_MS`).
 */
export const CLIENT_SILENT_MS = 75_000;

/** Whether a silent connection counts as gone: everywhere but a local deployment with `CLIENT_SILENCE=off` (the edge tests, which move the clock by days). */
export function clientSilenceOn(env: { readonly SYLO_ENV?: string | undefined; readonly CLIENT_SILENCE?: string | undefined }): boolean {
  return !(readDeployment(env.SYLO_ENV) === "local" && env.CLIENT_SILENCE === "off");
}

export class ClientsHeard {
  /** In memory only: an object that woke from hibernation has the runtime's keepalive times, and gives a connection with none the benefit of the doubt. */
  readonly #heardAt = new WeakMap<WebSocket, number>();
  /** Where a connection had no time: when its benefit of the doubt runs from. Never read as heard. */
  readonly #assumedAt = new WeakMap<WebSocket, number>();
  readonly #answeredAt: (socket: WebSocket) => Date | null;
  readonly #on: boolean;

  /** `answeredAt` is when the runtime last answered the connection's exact keepalive on its own (`getWebSocketAutoResponseTimestamp`); `on` false counts none silent. */
  constructor(answeredAt: (socket: WebSocket) => Date | null, on = true) {
    this.#answeredAt = answeredAt;
    this.#on = on;
  }

  /** A frame came on `socket`. */
  heard(socket: WebSocket, at = Date.now()): void {
    this.#heardAt.set(socket, at);
  }

  /** Whether nothing has been heard on `socket` for `CLIENT_SILENT_MS` as of `now`; one with no time yet is given the benefit of the doubt from `now`. */
  silent(socket: WebSocket, now = Date.now()): boolean {
    const at = this.silentAt(socket, now);
    return at !== undefined && now >= at;
  }

  /** When `socket` turns silent if nothing more is heard on it; none while silence counts for nothing. One with no time yet is given the benefit of the doubt from `now`. */
  silentAt(socket: WebSocket, now = Date.now()): number | undefined {
    if (!this.#on) {
      return undefined;
    }
    let heard = this.lastHeard(socket) ?? this.#assumedAt.get(socket);
    if (heard === undefined) {
      heard = now;
      this.#assumedAt.set(socket, now);
    }
    return heard + CLIENT_SILENT_MS;
  }

  /** When a frame or an answered keepalive last came on `socket`; none known (the benefit of the doubt is not one). */
  lastHeard(socket: WebSocket): number | undefined {
    const heard = Math.max(this.#heardAt.get(socket) ?? 0, this.#answeredAt(socket)?.getTime() ?? 0);
    return heard === 0 ? undefined : heard;
  }

  /** Whether a frame or an answered keepalive came on `socket` after `at`. */
  heardAfter(socket: WebSocket, at: number): boolean {
    return (this.lastHeard(socket) ?? 0) > at;
  }

  /** Nothing is known heard on `socket` since `at` at the latest: a connection with no time has its benefit of the doubt run from then, not from a later look. */
  quietSince(socket: WebSocket, at: number): void {
    if (this.lastHeard(socket) === undefined && (this.#assumedAt.get(socket) ?? Number.POSITIVE_INFINITY) > at) {
      this.#assumedAt.set(socket, at);
    }
  }
}
