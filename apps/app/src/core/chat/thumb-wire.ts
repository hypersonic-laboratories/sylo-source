// The Library's stored thumbnails on the wire (client protocol, rules 1002 to 1009): the ONE place the app touches the thumbnail frames. The session does not
// carry them (it keeps the reference as it is sent and sends no thumbnail frame itself), so this taps the connection's socket: `wrap` sits around the socket
// factory, sends `library_thumb_put` and `library_thumbs_get` on the open socket and hears `library_thumb_result` and `library_thumb` as they pass to the session.
// A rename of a frame or a member is a change in this file; the rest of the app sees `ThumbWire` and `StoredThumbRef`.
//
//   const tap = createThumbTap(() => serverMinor);
//   const wire = tap.wire;           // wire.takes(), wire.put({...}), wire.get(items)
//   const socket = tap.wrap(factory);
import { decodeServerFrame, encodeClientFrame } from "@sylo/protocol/client/codec";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { LIBRARY_THUMB_MINOR, type LibraryItem, type ThumbMime, type ThumbRef } from "@sylo/protocol/client/library-thumbs";
import { newId } from "../platform/random.ts";
import type { SocketFactory, SocketLike } from "./connection.ts";

/** The reference a file or a document carries to its stored thumbnail. */
export type StoredThumbRef = ThumbRef;
export type ThumbItem = LibraryItem;
export type { ThumbMime };

/** One item's stored thumbnail as read: what it was made of, by which renderer, and the picture or text (base64url), or why there is none. */
export type ThumbRead = { of: string; r: number; mime: ThumbMime; data: string } | { code: "none" | "no_keys" | "busy" };

/** What a put came to: `done`, or the code it was refused with (`stale`: the item changed since the thumbnail was made of it). */
/** `unwritable`: this connection can not put at all (a browser companion, rule 253; or the server answered `device_required`). */
export type ThumbPutOutcome = "done" | "no_keys" | "busy" | "not_found" | "stale" | "invalid" | "unwritable";

/** `ms`: a video's length (sent only to a Sylo that said `drive_media`; dropped for one that did not, so the put still goes). */
export type ThumbPut = { item: ThumbItem; of: string; r: number; w: number; h: number; mime: ThumbMime; data: string; ms?: number };

export interface ThumbWire {
  /** The connection is open and speaks the minor that brought stored thumbnails. */
  takes(): boolean;
  /** A put could go now: it takes thumbnails, and this connection writes (a browser companion does not, and one a server refused `device_required` is not tried again). */
  canPut(): boolean;
  /** Puts a thumbnail; undefined when it could not be sent or no answer came. */
  put(thumb: ThumbPut): Promise<ThumbPutOutcome | undefined>;
  /** Reads the thumbnails of up to 24 items, one answer per item in order; undefined when it could not be asked or no answer came. */
  get(items: readonly ThumbItem[]): Promise<ThumbRead[] | undefined>;
}

const WAIT_MS = 30_000;

export function createThumbTap(serverMinor: () => number | undefined, options: { companion?: boolean; wait?: number; media?: () => boolean } = {}) {
  const wait = options.wait ?? WAIT_MS;
  let unwritable = options.companion === true;
  let current: SocketLike | undefined;
  const puts = new Map<string, (outcome: ThumbPutOutcome) => void>();
  const gets = new Map<string, { items: readonly ThumbItem[]; answers: (ThumbRead | undefined)[]; done: (reads: ThumbRead[]) => void }>();

  const heardRead = (frame: Extract<ServerFrame, { type: "library_thumb" }>): void => {
    const pending = gets.get(frame.requestId);
    if (pending === undefined) {
      return;
    }
    const at = pending.items.findIndex((item) => item.kind === frame.item.kind && item.id === frame.item.id);
    if (at < 0 || pending.answers[at] !== undefined) {
      return;
    }
    pending.answers[at] =
      frame.of !== undefined && frame.r !== undefined && frame.mime !== undefined && frame.data !== undefined
        ? { of: frame.of, r: frame.r, mime: frame.mime, data: frame.data }
        : { code: frame.code ?? "none" };
    if (pending.answers.every((answer) => answer !== undefined)) {
      pending.done(pending.answers as ThumbRead[]);
    }
  };

  /** A bare `device_required` while a put is out: the server says this connection does not write. Every put open is told so, and none is sent again. */
  const refused = (code: string): void => {
    if (code !== "device_required" || puts.size === 0) {
      return;
    }
    unwritable = true;
    for (const settle of [...puts.values()]) {
      settle("unwritable");
    }
  };

  /** Whether a message is worth decoding: a thumbnail frame, or (while a put is out) a refusal that may be its answer. */
  const worthHearing = (data: unknown): data is string =>
    typeof data === "string" && (data.includes('"library_thumb') || (puts.size > 0 && data.includes("device_required")));

  const hear = (data: unknown): void => {
    const decoded = worthHearing(data) ? decodeServerFrame(data) : undefined;
    if (decoded === undefined || !decoded.ok) {
      return;
    }
    const frame = decoded.frame;
    if (frame.type === "error") {
      refused(frame.code);
    } else if (frame.type === "library_thumb_result") {
      puts.get(frame.opId)?.(frame.outcome === "done" ? "done" : (frame.code ?? "invalid"));
    } else if (frame.type === "library_thumb") {
      heardRead(frame);
    }
  };

  const send = (text: string): boolean => {
    if (current === undefined || current.readyState !== 1) {
      return false;
    }
    current.send(text);
    return true;
  };

  const takes = (): boolean => current?.readyState === 1 && (serverMinor() ?? 0) >= LIBRARY_THUMB_MINOR;

  const wire: ThumbWire = {
    takes,
    canPut: () => takes() && !unwritable,
    put: (thumb) =>
      new Promise((resolve) => {
        if (unwritable) {
          return resolve("unwritable");
        }
        if (!takes()) {
          return resolve(undefined);
        }
        const opId = newId();
        const finish = (outcome: ThumbPutOutcome | undefined) => {
          clearTimeout(timer);
          puts.delete(opId);
          resolve(outcome);
        };
        const timer = setTimeout(() => finish(undefined), wait);
        puts.set(opId, finish);
        const { ms, ...rest } = thumb;
        const sent = send(encodeClientFrame({ type: "library_thumb_put", opId, ...rest, ...(ms === undefined || options.media?.() !== true ? {} : { ms }) }));
        if (!sent) {
          finish(undefined);
        }
      }),
    get: (items) =>
      new Promise((resolve) => {
        if (!takes() || items.length === 0) {
          return resolve(undefined);
        }
        const requestId = newId();
        const finish = (reads: ThumbRead[] | undefined) => {
          clearTimeout(timer);
          gets.delete(requestId);
          resolve(reads);
        };
        const timer = setTimeout(() => finish(undefined), wait);
        gets.set(requestId, { items, answers: items.map(() => undefined), done: finish });
        const sent = send(encodeClientFrame({ type: "library_thumbs_get", requestId, items: [...items] }));
        if (!sent) {
          finish(undefined);
        }
      }),
  };

  return {
    wire,
    /** The socket factory with the tap around every socket it makes. */
    wrap(factory: SocketFactory): SocketFactory {
      return (url, protocols) => {
        const raw = factory(url, protocols);
        current = raw;
        return new TappedSocket(raw, hear, () => {
          if (current === raw) {
            current = undefined;
          }
        });
      };
    },
  };
}

/** A socket that lets every frame through to the connection and lets the tap hear the thumbnail frames on the way. */
class TappedSocket implements SocketLike {
  readonly #raw: SocketLike;
  readonly #hear: (data: unknown) => void;
  readonly #closed: () => void;
  #onmessage: SocketLike["onmessage"] = null;
  #onclose: SocketLike["onclose"] = null;
  constructor(raw: SocketLike, hear: (data: unknown) => void, closed: () => void) {
    this.#raw = raw;
    this.#hear = hear;
    this.#closed = closed;
  }
  get readyState() {
    return this.#raw.readyState;
  }
  get protocol() {
    return this.#raw.protocol;
  }
  get waitsOnHome(): boolean {
    return this.#raw.waitsOnHome ?? false;
  }
  get routesViaHome(): boolean {
    return this.#raw.routesViaHome ?? false;
  }
  get provenByChannel(): boolean {
    return this.#raw.provenByChannel ?? false;
  }
  get channelGrant() {
    return this.#raw.channelGrant;
  }
  get onopen() {
    return this.#raw.onopen;
  }
  set onopen(handler) {
    this.#raw.onopen = handler;
  }
  get onerror() {
    return this.#raw.onerror;
  }
  set onerror(handler) {
    this.#raw.onerror = handler;
  }
  get onmessage() {
    return this.#onmessage;
  }
  set onmessage(handler) {
    this.#onmessage = handler;
    this.#raw.onmessage =
      handler === null
        ? null
        : (event) => {
            this.#hear(event.data);
            handler(event);
          };
  }
  get onclose() {
    return this.#onclose;
  }
  set onclose(handler) {
    this.#onclose = handler;
    this.#raw.onclose =
      handler === null
        ? null
        : (event) => {
            this.#closed();
            handler(event);
          };
  }
  send(data: string): void {
    this.#raw.send(data);
  }
  close(code?: number): void {
    this.#raw.close(code);
  }
}
