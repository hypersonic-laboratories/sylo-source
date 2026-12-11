// The person's logins between boxes (the browser-box spec, rules 44 to 47): the archive the box writes, which your Sylo never reads, with the
// addresses of the tabs it had, kept as one payload. An account's Sylo seals it in the crypto core to the `profile` scope, under a sub-intent a
// device signed, as a blob in the backend; only the blob's random id stays in the object's storage. A dev user's plaintext Sylo keeps it in its
// own storage, as it keeps everything.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { Log } from "../log.ts";
import type { BlobContext } from "../sealed-store.ts";
import type { BackendAnswer } from "../sylo-backend.ts";
import type { LiveIntent } from "../sylo-keys.ts";
import type { Kept } from "./life.ts";

/** What one save of the logins keeps: the box's archive in its format, and the tabs' addresses, the current one last. */
export interface KeptLogins {
  readonly format: string;
  readonly archive: Uint8Array;
  readonly tabs: readonly string[];
}

/**
 * What a load found: the logins kept last; `none`, nothing kept (or what was kept is gone or doesn't read, so a new save may replace it);
 * or `unavailable`, logins are kept but can't be had now, so nothing may replace them.
 */
export type LoadedLogins = ({ readonly outcome: "kept"; readonly logins: KeptLogins } | { readonly outcome: "none" | "unavailable" }) & {
  readonly timing?: LoadTiming;
};

/** What a load of the logins took, in milliseconds: the wait for the `profile` key, and the sealed blob's fetch with its opening. */
export interface LoadTiming {
  readonly keyMs: number;
  readonly fetchMs: number;
}

export interface LoginsVault {
  load(): Promise<LoadedLogins>;
  /** Whether logins are kept, by what the object holds and with no fetch: a start for a task then loads them, and its box starts Chrome with them. */
  kept?(): boolean;
  /** Keeps `logins` in place of those kept before. False when they couldn't be sealed or stored now, and the ones before stay. */
  save(logins: KeptLogins): Promise<boolean>;
}

/** The logins' payload: a line of JSON naming the format and the tabs, then the archive's bytes as they came. */
export function encodeLogins(logins: KeptLogins): Uint8Array {
  const head = new TextEncoder().encode(`${JSON.stringify({ format: logins.format, tabs: logins.tabs })}\n`);
  const payload = new Uint8Array(head.length + logins.archive.length);
  payload.set(head);
  payload.set(logins.archive, head.length);
  return payload;
}

export function decodeLogins(payload: Uint8Array): KeptLogins | undefined {
  const end = payload.indexOf(0x0a);
  if (end === -1) {
    return undefined;
  }
  let head: unknown;
  try {
    head = JSON.parse(new TextDecoder().decode(payload.subarray(0, end)));
  } catch {
    return undefined;
  }
  const { format, tabs } = (head ?? {}) as { format?: unknown; tabs?: unknown };
  if (typeof format !== "string" || !Array.isArray(tabs) || !tabs.every((tab) => typeof tab === "string") || end + 1 >= payload.length) {
    return undefined;
  }
  return { format, tabs, archive: payload.slice(end + 1) };
}

/** Where the object keeps the blob's id: content-free, a random id, so a restarted object finds the logins again. */
const POINTER_KEY = "box.logins";

export function loginsContext(id: string): BlobContext {
  return { use: "blob", scope: "profile", id };
}

/** What sealing the logins needs of your Sylo's keys and backend. */
export interface SealedLoginsParts {
  readonly keys: {
    liveFor(scope: "profile"): LiveIntent | undefined;
    seal(ctx: BlobContext, plaintext: Uint8Array): Uint8Array;
    open(ctx: BlobContext, envelope: Uint8Array): Uint8Array;
  };
  readonly backend: {
    putBlob(intent: LiveIntent, id: string, envelope: Uint8Array): Promise<BackendAnswer<unknown>>;
    getBlob(intent: LiveIntent, id: string): Promise<BackendAnswer<Uint8Array>>;
    deleteBlob(intent: LiveIntent, id: string, idem: string): Promise<BackendAnswer<unknown>>;
  };
  readonly kept: Kept;
  /** A live intent naming `profile`: one held, or one a device signs when asked, or undefined once asking took too long. */
  profile(): Promise<LiveIntent | undefined>;
  random(bytes: number): Uint8Array;
  readonly log: Log;
  failed(error: unknown): void;
  /** The clock the timings of a load are read from; absent, the system's. */
  now?(): number;
}

/** An account's logins: sealed by the crypto core to `profile`, kept as a blob in the backend, opened under a sub-intent naming it. */
export class SealedLogins implements LoginsVault {
  readonly #parts: SealedLoginsParts;

  constructor(parts: SealedLoginsParts) {
    this.#parts = parts;
  }

  async load(): Promise<LoadedLogins> {
    const parts = this.#parts;
    const id = this.#pointer();
    if (id === undefined) {
      return NONE;
    }
    const now = parts.now ?? Date.now;
    const began = now();
    const intent = await parts.profile();
    const keyMs = now() - began;
    if (intent === undefined) {
      parts.log("box.logins", { op: "load", outcome: "no_keys", key_ms: keyMs });
      return { ...UNAVAILABLE, timing: { keyMs, fetchMs: 0 } };
    }
    const answer = await parts.backend.getBlob(intent, id);
    const fetchMs = now() - began - keyMs;
    const timing = { keyMs, fetchMs };
    if (!answer.ok) {
      parts.log("box.logins", { op: "load", outcome: "refused", code: answer.code, key_ms: keyMs, fetch_ms: fetchMs });
      // A blob the backend doesn't have can't be overwritten by mistake: the next save starts afresh.
      return { ...(answer.code === "blob_not_found" ? NONE : UNAVAILABLE), timing };
    }
    let opened: Uint8Array;
    try {
      opened = parts.keys.open(loginsContext(id), answer.body);
    } catch (error) {
      parts.failed(error);
      parts.log("box.logins", { op: "load", outcome: "unopened", key_ms: keyMs, fetch_ms: fetchMs });
      return { ...UNAVAILABLE, timing };
    }
    const logins = decodeLogins(opened);
    const opening = { keyMs, fetchMs: now() - began - keyMs };
    parts.log("box.logins", {
      op: "load",
      outcome: logins === undefined ? "unreadable" : "loaded",
      size: answer.body.length,
      key_ms: opening.keyMs,
      fetch_ms: opening.fetchMs,
    });
    // A payload that opens and doesn't read is one nothing could ever load: a save may replace it.
    return logins === undefined ? { ...NONE, timing: opening } : { outcome: "kept", logins, timing: opening };
  }

  async save(logins: KeptLogins): Promise<boolean> {
    const parts = this.#parts;
    const intent = await parts.profile();
    if (intent === undefined) {
      parts.log("box.logins", { op: "save", outcome: "no_keys" });
      return false;
    }
    // A blob is written once: each save is a new one, and the one before goes once the new one is stored.
    const id = encodeBase64url(parts.random(16));
    let envelope: Uint8Array;
    try {
      envelope = parts.keys.seal(loginsContext(id), encodeLogins(logins));
    } catch (error) {
      parts.failed(error);
      parts.log("box.logins", { op: "save", outcome: "unsealed" });
      return false;
    }
    const put = await parts.backend.putBlob(intent, id, envelope);
    if (!put.ok) {
      parts.log("box.logins", { op: "save", outcome: "refused", code: put.code });
      return false;
    }
    const before = this.#pointer();
    parts.kept.put(POINTER_KEY, { id });
    parts.log("box.logins", { op: "save", outcome: "saved", size: envelope.length });
    if (before !== undefined) {
      const gone = await parts.backend.deleteBlob(intent, before, encodeBase64url(parts.random(16)));
      if (!gone.ok) {
        parts.log("box.logins", { op: "delete", outcome: "refused", code: gone.code });
      }
    }
    return true;
  }

  kept(): boolean {
    return this.#pointer() !== undefined;
  }

  #pointer(): string | undefined {
    const kept = this.#parts.kept.get(POINTER_KEY) as { id?: unknown } | undefined;
    return typeof kept?.id === "string" ? kept.id : undefined;
  }
}

const NONE: LoadedLogins = Object.freeze({ outcome: "none" });
const UNAVAILABLE: LoadedLogins = Object.freeze({ outcome: "unavailable" });

/** The pieces a dev user's logins are kept in: the object's values hold at most a few MiB each. */
const PLAIN_PART_BYTES = 1 << 20;
const PLAIN_KEY = "box.logins.plain";

/**
 * A dev user's plaintext Sylo, which only a deployment that takes dev tokens starts: its logins in its own storage, in the clear, as that
 * Sylo keeps its conversation.
 */
export class PlainLogins implements LoginsVault {
  readonly #kept: Kept;
  readonly #log: Log;

  constructor(kept: Kept, log: Log) {
    this.#kept = kept;
    this.#log = log;
  }

  kept(): boolean {
    return typeof this.#kept.get(PLAIN_KEY) === "number";
  }

  async load(): Promise<LoadedLogins> {
    const count = this.#kept.get(PLAIN_KEY);
    if (typeof count !== "number") {
      return NONE;
    }
    const pieces: Uint8Array[] = [];
    for (let at = 0; at < count; at++) {
      const piece = this.#kept.get(`${PLAIN_KEY}.${at}`);
      if (!(piece instanceof Uint8Array)) {
        return NONE;
      }
      pieces.push(piece);
    }
    const payload = new Uint8Array(pieces.reduce((total, piece) => total + piece.length, 0));
    let offset = 0;
    for (const piece of pieces) {
      payload.set(piece, offset);
      offset += piece.length;
    }
    this.#log("box.logins", { op: "load", outcome: "loaded", size: payload.length });
    const logins = decodeLogins(payload);
    return logins === undefined ? NONE : { outcome: "kept", logins };
  }

  async save(logins: KeptLogins): Promise<boolean> {
    const payload = encodeLogins(logins);
    const before = this.#kept.get(PLAIN_KEY);
    const count = Math.ceil(payload.length / PLAIN_PART_BYTES);
    for (let at = 0; at < count; at++) {
      // A copy of its own: a view would store the whole payload's buffer with every piece.
      this.#kept.put(`${PLAIN_KEY}.${at}`, payload.slice(at * PLAIN_PART_BYTES, (at + 1) * PLAIN_PART_BYTES));
    }
    this.#kept.put(PLAIN_KEY, count);
    for (let at = count; typeof before === "number" && at < before; at++) {
      this.#kept.delete(`${PLAIN_KEY}.${at}`);
    }
    this.#log("box.logins", { op: "save", outcome: "saved", size: payload.length });
    return true;
  }
}
