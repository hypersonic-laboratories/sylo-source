// How long a client's connection to a sealed Sylo goes before a device proves it, and what it would have been held to had it been made to wait for
// that proof: frames it would have waited with, and whether it would have been closed. Ids, counts, codes and durations only, never a frame's content,
// in Workers Logs alone: a line for every connection is no entry for the person's own record.
import type { ClientKind } from "./analytics/events.ts";
import { type Log, type LogFields, logEvent } from "./log.ts";
import { acceptedAtOf, deviceKindOfSocket, dropHelloClient, helloClientOf, isSynced, minorOf, phaseOf, setHelloClient } from "./sockets.ts";

/** How long a client's connection may go unproven from its accept: the 30 seconds crypto objects rule 52 gives a connection, as a vault connection has. */
export const CLIENT_PROOF_WAIT_MS = 30_000;
/** The most frames, and bytes of them, an unproven connection would be kept waiting with: `data_open` alone may take 64 channels a connection. */
export const UNPROVEN_FRAMES = 128;
export const UNPROVEN_BYTES = 256 * 1024;
/** The frames an unproven connection is answered: its greeting, the proof itself, the keepalive that is also the sync's barrier, and the public chain. */
export const TAKEN_UNPROVEN: readonly string[] = Object.freeze(["hello", "session", "ping", "heads_get"]);

/** How many frame types an end names, the most frequent first, each as `f_<type>: count`. */
const TOP_TYPES = 3;

interface Watched {
  frames: number;
  bytes: number;
  readonly types: Map<string, number>;
  sessions: number;
  refused?: string;
  fanout: number;
  overflowAt?: number;
  /** Counted only from when the object woke: what came before was counted by an instance that is gone. */
  readonly woke: boolean;
}

/** Where a connection's watch begins: at its accept, or as the object woke with it open, when what came before is gone. */
export type WatchedFrom = "accept" | "wake";
/** How a connection proved itself: a session intent it sent, or the home channel it came through. */
export type ProofVia = "session" | "channel";
/** Who ended a connection: its client, or this side (a removal, a restart, a reaped connection). */
export type EndedBy = "client" | "server";
/**
 * Who closed a connection first, read as its close is heard and before this side answers it: closed both ways already, this side closed it and the
 * client answered; closing only, the client closed it (or it dropped) and this side has yet to answer.
 */
export function closedFirstBy(socket: WebSocket): EndedBy {
  return socket.readyState === WebSocket.CLOSED ? "server" : "client";
}

/** What waiting for a proof would have done to a connection: closed it at the deadline, closed it for what it sent meanwhile, or neither. */
type WouldClose = "deadline" | "overflow" | "none";

/**
 * Watches each client connection to a sealed Sylo from its accept until a device proves it or it ends, and changes nothing about it: it is sent,
 * and takes, what it would be without this. Per object, in memory, with what must outlive hibernation (the accept time, the hello's client) kept in
 * the connection's attachment. Each of its steps reports what it throws and goes no further, so no accept, frame, session or close waits on it.
 */
export class ProofWatch {
  readonly #watched = new WeakMap<WebSocket, Watched>();
  readonly #now: () => number;
  readonly #log: Log;
  readonly #report: (error: unknown) => void;

  constructor(sides: { readonly now?: () => number; readonly log?: Log; readonly report?: (error: unknown) => void } = {}) {
    this.#now = sides.now ?? Date.now;
    this.#log = sides.log ?? logEvent;
    this.#report = sides.report ?? (() => undefined);
  }

  /** An unproven client's connection, watched from its accept, or from now when the object woke to find it open. */
  begin(socket: WebSocket, from: WatchedFrom): void {
    this.#guarded(() => {
      if (!this.#watched.has(socket)) {
        this.#watched.set(socket, counting(from));
      }
    });
  }

  /** An unproven connection's hello: the kind of client it named is kept with it. */
  hello(socket: WebSocket, client: ClientKind): void {
    this.#guarded(() => {
      if (this.#watched.has(socket)) {
        setHelloClient(socket, client);
      }
    });
  }

  /** A frame the connection sent, read and about to be handled: counted, by its type and size, when it is one an unproven connection would wait with. */
  frame(socket: WebSocket, type: string, message: string | ArrayBuffer): void {
    this.#guarded(() => {
      const watched = this.#watched.get(socket);
      if (watched === undefined) {
        return;
      }
      if (type === "session") {
        watched.sessions += 1;
      }
      if (TAKEN_UNPROVEN.includes(type)) {
        return;
      }
      watched.frames += 1;
      watched.bytes += typeof message === "string" ? new TextEncoder().encode(message).byteLength : message.byteLength;
      watched.types.set(type, (watched.types.get(type) ?? 0) + 1);
      if (watched.overflowAt === undefined && (watched.frames > UNPROVEN_FRAMES || watched.bytes > UNPROVEN_BYTES)) {
        watched.overflowAt = this.#now();
      }
    });
  }

  /** A session it sent was refused, with the code `openSession` gave. */
  refused(socket: WebSocket, code: string): void {
    this.#guarded(() => {
      const watched = this.#watched.get(socket);
      if (watched !== undefined) {
        watched.refused = code;
      }
    });
  }

  /** A frame of the fan-out went to the connection. */
  sent(socket: WebSocket): void {
    this.#guarded(() => {
      const watched = this.#watched.get(socket);
      if (watched !== undefined) {
        watched.fanout += 1;
      }
    });
  }

  /** The connection proved itself (`via`), on a Sylo that held keys or not (`warm`): logged once, no longer watched, and its hello's client let go. */
  proved(socket: WebSocket, proof: { readonly via: ProofVia; readonly warm: boolean }): void {
    this.#guarded(() => {
      const watched = this.#watched.get(socket);
      this.#watched.delete(socket);
      const now = this.#now();
      try {
        this.#log("client.proof", { ...this.#described(socket, watched, now), via: proof.via, warm: proof.warm });
      } finally {
        dropHelloClient(socket);
      }
    });
  }

  /** The connection ended never proven: logged once. */
  ended(socket: WebSocket, by: EndedBy): void {
    this.#guarded(() => {
      const watched = this.#watched.get(socket);
      this.#watched.delete(socket);
      const now = this.#now();
      this.#log("client.unproven_end", {
        ...this.#described(socket, watched, now),
        hello: phaseOf(socket) !== "hello",
        sessions: watched?.sessions ?? 0,
        refused: watched?.refused ?? "none",
        by,
        synced: isSynced(socket),
        fanout: watched?.fanout ?? 0,
      });
    });
  }

  #guarded(step: () => void): void {
    try {
      step();
    } catch (error) {
      this.#report(error);
    }
  }

  /** What both events say of a connection: how long since its accept, the client it is, what it sent meanwhile, and what waiting would have done. */
  #described(socket: WebSocket, watched: Watched | undefined, now: number): LogFields {
    const acceptedAt = acceptedAtOf(socket);
    const client = helloClientOf(socket);
    const top = [...(watched?.types ?? [])].sort((a, b) => b[1] - a[1]).slice(0, TOP_TYPES);
    return {
      ms: acceptedAt === undefined ? undefined : now - acceptedAt,
      kind: deviceKindOfSocket(socket) ?? "none",
      client: client ?? "none",
      store: client === "store",
      minor: phaseOf(socket) === "hello" ? undefined : minorOf(socket),
      frames: watched?.frames ?? 0,
      // The type is the field's name and the count its value: a log line holds counts, never words.
      ...Object.fromEntries(top.map(([type, count]) => [`f_${type}`, count])),
      would_close: wouldClose(watched, acceptedAt, now),
      // None is watched only when it proved at its accept, through a home channel: nothing to count, and no wake between.
      woke: watched?.woke === true,
    };
  }
}

/** Nothing counted yet, from a connection's accept or from the object's wake. */
function counting(from: WatchedFrom): Watched {
  return { frames: 0, bytes: 0, types: new Map(), sessions: 0, fanout: 0, woke: from === "wake" };
}

/** What a deadline counted from `acceptedAt`, and the bound on what waits, would have done by `now`: whichever came first. */
function wouldClose(watched: Watched | undefined, acceptedAt: number | undefined, now: number): WouldClose {
  const deadline = acceptedAt === undefined ? undefined : acceptedAt + CLIENT_PROOF_WAIT_MS;
  if (watched?.overflowAt !== undefined && (deadline === undefined || watched.overflowAt < deadline)) {
    return "overflow";
  }
  return deadline !== undefined && now >= deadline ? "deadline" : "none";
}
