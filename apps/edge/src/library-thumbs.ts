// The Library's stored thumbnails on the wire (client protocol, rules 1002 to 1009). One desk in front of the two places a thumbnail is kept, a file's
// (beside its record, at the backend) and a document's (beside its body, in this object's storage): it takes the grant, the shape of the picture and
// the minute's allowances first, hands what is left to the item's own desk, and answers on the asking connection. It never draws, decodes or resizes
// a thumbnail: it reads the first bytes of one to see what it is.
//
// A thumbnail is the person's content: it goes only to the person's own connections and into sealed storage. What is logged is a kind, an outcome, a
// code and a count, never an id or a byte of it.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import {
  type LibraryItem,
  type LibraryThumbFrame,
  type LibraryThumbPutFrame,
  type LibraryThumbsGetFrame,
  THUMB_PUTS_PER_MINUTE,
  THUMB_RENDERER_NEWEST,
  type ThumbMime,
  thumbBytesProblem,
} from "@sylo/protocol/client/library-thumbs";
import { type Log, logEvent } from "./log.ts";

/** What a put hands the item's desk, already checked as a thumbnail (rule 1004). */
export interface ThumbPut {
  readonly id: string;
  readonly of: string;
  readonly r: number;
  readonly mime: ThumbMime;
  readonly w: number;
  readonly h: number;
  readonly bytes: Uint8Array;
  /** A video's length in ms, as the putting device read it (capability `drive_media`); kept unread. */
  readonly ms?: number;
}

/** What a desk answers a put with when it is not done: the codes of rule 1004 that depend on the item. */
export type ThumbPutRefusal = "no_keys" | "busy" | "not_found" | "stale";

/** What a desk answers a read with: the thumbnail as stored, or why there is none (rule 1005). */
export type ThumbRead =
  | { readonly of: string; readonly r: number; readonly mime: ThumbMime; readonly bytes: Uint8Array }
  | { readonly code: "none" | "no_keys" | "busy" };

/** An item's own desk: the files desk, and the documents' desk. */
export interface ThumbHolder {
  /** Stores the thumbnail of the item, or says why not. `done` for one no newer than the one held, which changes nothing. */
  putThumb(socket: WebSocket, put: ThumbPut): Promise<"done" | ThumbPutRefusal>;
  readThumb(socket: WebSocket, id: string): Promise<ThumbRead>;
}

export interface LibraryThumbHost {
  /** The desk of a person's files: none while the Sylo keeps none. */
  readonly files: ThumbHolder | undefined;
  readonly documents: ThumbHolder | undefined;
  /** Whether the connection may put and read thumbnails: a full device always, a browser only under its own live grant that names `files` (rule 1007). */
  readonly mayUse: (socket: WebSocket) => boolean;
  /** Whose allowances a connection's are counted with: a browser's grant, none for a device's, which has its own (rule 1006). */
  readonly readKey?: (socket: WebSocket) => string | undefined;
  readonly now: () => number;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  readonly failed: (error: unknown) => void;
  readonly log?: Log;
}

const MINUTE_MS = 60_000;
/** How many thumbnails are read from the backend at once while a batch is answered. */
const AT_ONCE = 6;

/** At most `limit` in any minute, counted in memory; takes `count` together or none. */
class Minute {
  readonly #limit: number;
  #taken: number[] = [];

  constructor(limit: number) {
    this.#limit = limit;
  }

  take(now: number, count: number): boolean {
    this.#taken = this.#taken.filter((at) => now - at < MINUTE_MS);
    if (this.#taken.length + count > this.#limit) {
      return false;
    }
    for (let each = 0; each < count; each += 1) {
      this.#taken.push(now);
    }
    return true;
  }
}

export class LibraryThumbDesk {
  readonly #host: LibraryThumbHost;
  readonly #log: Log;
  readonly #puts = new WeakMap<WebSocket, Minute>();
  /** The minutes of a browser's grant, shared by all its connections: a second tab or a reconnect does not start a fresh minute. */
  readonly #grantPuts = new Map<string, Minute>();

  constructor(host: LibraryThumbHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** A put (rules 1003 and 1004): answered with one `library_thumb_result` on the sending connection. */
  async put(socket: WebSocket, frame: LibraryThumbPutFrame): Promise<void> {
    const code = await this.#put(socket, frame);
    this.#host.sendTo(
      socket,
      code === undefined
        ? { type: "library_thumb_result", opId: frame.opId, outcome: "done" }
        : { type: "library_thumb_result", opId: frame.opId, outcome: "refused", code },
    );
    this.#log("library_thumb.put", { kind: frame.item.kind, ...(code === undefined ? { outcome: "done" } : { outcome: "refused", code }) });
  }

  async #put(socket: WebSocket, frame: LibraryThumbPutFrame): Promise<"no_keys" | "invalid" | "busy" | "not_found" | "stale" | undefined> {
    if (!this.#host.mayUse(socket)) {
      return "no_keys";
    }
    // The minute is spent first, so a refused picture costs what a kept one does and decoding is never free to a connection that keeps sending bad ones.
    if (!this.#minute(socket, this.#puts, this.#grantPuts, THUMB_PUTS_PER_MINUTE).take(this.#host.now(), 1)) {
      return "busy";
    }
    const bytes = decodeBase64url(frame.data);
    if (bytes === undefined || frame.r > THUMB_RENDERER_NEWEST || thumbBytesProblem({ mime: frame.mime, bytes, w: frame.w, h: frame.h }) !== undefined) {
      return "invalid";
    }
    const holder = this.#holder(frame.item);
    if (holder === undefined) {
      return "no_keys";
    }
    try {
      const answer = await holder.putThumb(socket, {
        id: frame.item.id,
        of: frame.of,
        r: frame.r,
        mime: frame.mime,
        w: frame.w,
        h: frame.h,
        bytes,
        ...(frame.ms === undefined ? {} : { ms: frame.ms }),
      });
      return answer === "done" ? undefined : answer;
    } catch (error) {
      this.#host.failed(error);
      return "busy";
    }
  }

  /** A read of up to 24 items (rule 1005): one `library_thumb` for each, in the order asked. */
  async get(socket: WebSocket, frame: LibraryThumbsGetFrame): Promise<void> {
    const answers = await this.#answers(socket, frame);
    for (const [index, answer] of answers.entries()) {
      const item = frame.items[index] as LibraryItem;
      this.#host.sendTo(socket, thumbFrame(frame.requestId, item, answer));
    }
    const told = answers.filter((answer) => !("code" in answer)).length;
    this.#log("library_thumb.get", {
      items: frame.items.length,
      thumbnails: told,
      none: answers.filter((answer) => "code" in answer && answer.code === "none").length,
    });
  }

  async #answers(socket: WebSocket, frame: LibraryThumbsGetFrame): Promise<ThumbRead[]> {
    if (!this.#host.mayUse(socket)) {
      return frame.items.map(() => ({ code: "no_keys" }) as const);
    }
    const out: ThumbRead[] = [];
    for (let from = 0; from < frame.items.length; from += AT_ONCE) {
      const group = frame.items.slice(from, from + AT_ONCE);
      // A grant that ended while the batch was read stops it here: what is left is not read, and is `no_keys` (rule 1007).
      out.push(
        ...(this.#host.mayUse(socket) ? await Promise.all(group.map((item) => this.#read(socket, item))) : group.map(() => ({ code: "no_keys" }) as const)),
      );
    }
    return out;
  }

  async #read(socket: WebSocket, item: LibraryItem): Promise<ThumbRead> {
    const holder = this.#holder(item);
    if (holder === undefined) {
      return { code: "none" };
    }
    try {
      return await holder.readThumb(socket, item.id);
    } catch (error) {
      this.#host.failed(error);
      return { code: "busy" };
    }
  }

  #holder(item: LibraryItem): ThumbHolder | undefined {
    return item.kind === "file" ? this.#host.files : this.#host.documents;
  }

  #minute(socket: WebSocket, own: WeakMap<WebSocket, Minute>, grants: Map<string, Minute>, limit: number): Minute {
    const key = this.#host.readKey?.(socket);
    let minute = key === undefined ? own.get(socket) : grants.get(key);
    if (minute === undefined) {
      minute = new Minute(limit);
      if (key === undefined) {
        own.set(socket, minute);
      } else {
        grants.set(key, minute);
      }
    }
    return minute;
  }
}

function thumbFrame(requestId: string, item: LibraryItem, answer: ThumbRead): LibraryThumbFrame {
  if ("code" in answer) {
    return { type: "library_thumb", requestId, item, code: answer.code };
  }
  return { type: "library_thumb", requestId, item, of: answer.of, r: answer.r, mime: answer.mime, data: encodeBase64url(answer.bytes) };
}
