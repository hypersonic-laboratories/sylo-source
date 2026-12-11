// A call's recording as the person's Sylo keeps it: taken from the call's own `PhoneCall` object once the call ends, checked, kept in this
// object's storage and sent to the backend as the person's blobs, one blob a part, the way other sealed writes wait for an intent.
//
// - **Taking the parts.** `collect` ends the call's object, reads its parts and their sealed segments, and checks each part's segments make
//   exactly the part the object said (`checkHandedPart`: count, order, part, sizes, and the length to the millisecond). A part that doesn't is
//   refused and never kept: parts are unauthenticated by design, so nothing may use one whose id and length the record doesn't vouch for. The
//   parts that pass are kept here, the object is told to purge, and the call's record (the calls desk's) names each by id, blob, place and
//   length, which a device checks again when it opens one (`checkOpenedPart`).
// - **Storing them.** A part's bytes are already sealed to the person's `conversation` public key. Each goes to the backend as a blob, the
//   envelope of rule 47 of the backend API spec under the blob context `{use: "blob", scope: "conversation", id}`, sealed with the
//   conversation's key while a session or grant holds it, and put under that intent. Until then the part waits here. The envelope is sealed
//   once and kept until the backend took it, so a retry sends the same bytes, which the backend answers as it did the first time.
// - Rows are cut into 1 MB chunks: a 15-minute part is about 14.4 MB, and one SQLite row holds at most 2 MB.
//
// Nothing here holds a key: sealing is the keys' (`SyloKeys`), and the only plaintext ever handled is none, since the part is sealed before it
// arrives. Logs carry the call's id, counts, sizes and codes.

import { checkHandedPart, checkParts, MAX_SEGMENTS_BATCH, type PartRecord, type PhoneCallApi, partBytes, type SealedSegment } from "@sylo/call/contract";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { drawId } from "../ids.ts";
import { errorName, type Log } from "../log.ts";
import type { BlobContext } from "../sealed-store.ts";
import type { BackendAnswer } from "../sylo-backend.ts";
import type { LiveIntent } from "../sylo-keys.ts";

/** The most bytes one blob holds (backend API spec, rule 47): a part past it can't be stored. */
export const MAX_BLOB_BYTES = 67_108_864;
/** The bytes of one stored chunk, under SQLite's 2 MB a row. */
export const CHUNK_BYTES = 1_048_576;
/** Codes the backend won't change its mind on for these bytes: the part is given up on, and the reason logged. */
const FINAL_CODES: readonly string[] = Object.freeze([
  "invalid_envelope",
  "wrong_context",
  "wrong_epoch",
  "not_authenticated",
  "quota_exceeded",
  "blob_exists",
]);

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS call_parts (
    call TEXT NOT NULL,
    part TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    offset_ms INTEGER NOT NULL,
    length_ms INTEGER NOT NULL,
    blob TEXT NOT NULL UNIQUE,
    size INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('waiting', 'sealed', 'stored', 'failed')),
    code TEXT,
    PRIMARY KEY (call, part)
  );
  CREATE TABLE IF NOT EXISTS call_part_chunks (
    blob TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('part', 'envelope')),
    idx INTEGER NOT NULL,
    bytes BLOB NOT NULL,
    PRIMARY KEY (blob, kind, idx)
  );
`;

/** A part as the call's record names it: its id, its blob, the blob's scope, and its place on the call's timeline. */
export interface KeptPart {
  readonly id: string;
  readonly blob: string;
  readonly scope: "conversation";
  readonly offsetMs: number;
  readonly lengthMs: number;
  /** Whether the backend holds its blob yet: until it does, a device can't fetch it. */
  readonly stored: boolean;
}

/** What `collect` took: the parts kept, in order, and how many it refused. */
export interface CollectedRecording {
  readonly parts: readonly KeptPart[];
  readonly refused: number;
}

/** The keys' part the recordings use: `SyloKeys` meets it. */
export interface RecordingKeys {
  holds(scope: "conversation"): boolean;
  seal(ctx: BlobContext, plaintext: Uint8Array): Uint8Array;
}

/** The backend's part the recordings use: `SyloBackend` meets it. */
export interface RecordingBackend {
  putBlob(intent: LiveIntent, id: string, envelope: Uint8Array): Promise<BackendAnswer<unknown>>;
}

export interface RecordingsHost {
  readonly sql: SqlStorage;
  /** The call's own object, or undefined where calls have none bound. */
  readonly phoneCall: (call: string) => Pick<PhoneCallApi, "end" | "parts" | "segments" | "purge"> | undefined;
  readonly keys: RecordingKeys | undefined;
  readonly backend: RecordingBackend | undefined;
  /** A live intent naming the conversation, registered with the backend, or undefined while none is held. */
  readonly intent: () => Promise<LiveIntent | undefined>;
  readonly log: Log;
}

/** The blob context a part's blob is sealed under (backend API spec, rule 47). */
export function partBlobContext(blob: string): BlobContext {
  return { use: "blob", scope: "conversation", id: blob };
}

function text(value: SqlStorageValue | undefined): string {
  if (typeof value !== "string") {
    throw new TypeError("expected a text column");
  }
  return value;
}

function integer(value: SqlStorageValue | undefined): number {
  if (typeof value !== "number") {
    throw new TypeError("expected an integer column");
  }
  return value;
}

function joined(pieces: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
  let at = 0;
  for (const piece of pieces) {
    out.set(piece, at);
    at += piece.length;
  }
  return out;
}

/** The person's call recordings, between the call's object and the backend (see the file's comment). */
export class CallRecordings {
  readonly #host: RecordingsHost;
  #flushing: Promise<void> | undefined;

  constructor(host: RecordingsHost) {
    this.#host = host;
    host.sql.exec(SCHEMA);
  }

  /**
   * Ends the call's object, takes its parts that check, keeps them here and has the object purge. Safe to call again after a restart: a part
   * already kept is kept once, and with the object purged, it answers what is kept. Then stores what it can, while an intent is held.
   */
  async collect(call: string): Promise<CollectedRecording> {
    const object = this.#host.phoneCall(call);
    let refused = 0;
    if (object !== undefined) {
      await object.end();
      const parts = (await object.parts()).filter((part) => part.segments > 0);
      const problem = checkParts(parts);
      if (problem === undefined) {
        for (const part of parts) {
          refused += (await this.#take(call, object, part)) ? 0 : 1;
        }
      } else {
        refused = parts.length;
        this.#host.log("phone.recording", { call, op: "refused", why: problem, parts: parts.length });
      }
      await object.purge();
    }
    const kept = this.parts(call);
    this.#host.log("phone.recording", { call, op: "collect", parts: kept.length, refused });
    await this.flush();
    return { parts: this.parts(call), refused };
  }

  /** The parts kept for a call, in order. */
  parts(call: string): readonly KeptPart[] {
    return this.#host.sql
      .exec("SELECT part, blob, offset_ms, length_ms, state FROM call_parts WHERE call = ? AND state != 'failed' ORDER BY sequence", call)
      .toArray()
      .map((row) => ({
        id: text(row.part),
        blob: text(row.blob),
        scope: "conversation" as const,
        offsetMs: integer(row.offset_ms),
        lengthMs: integer(row.length_ms),
        stored: row.state === "stored",
      }));
  }

  /** A waiting part's bytes as its call's object sealed them, for a relay to hand to the person's computer (the home spec, rule 62). */
  partBytes(call: string, part: string): Uint8Array | undefined {
    const row = this.#host.sql.exec("SELECT blob FROM call_parts WHERE call = ? AND part = ? AND state = 'waiting'", call, part).toArray()[0];
    return row === undefined ? undefined : this.#readChunks(text(row.blob), "part");
  }

  /**
   * At home, a part the relay handed over (the home spec, rule 62): kept here as `collect` keeps one, under the blob id the call's record names,
   * and stored as the person's blob as soon as an intent is held. Taking the same part again keeps it once.
   */
  adopt(
    call: string,
    part: { readonly id: string; readonly blob: string; readonly sequence: number; readonly offsetMs: number; readonly lengthMs: number },
    bytes: Uint8Array,
  ): boolean {
    const sql = this.#host.sql;
    if (sql.exec("SELECT 1 FROM call_parts WHERE call = ? AND part = ?", call, part.id).toArray().length > 0) {
      return true;
    }
    if (bytes.length > MAX_BLOB_BYTES || sql.exec("SELECT 1 FROM call_parts WHERE blob = ?", part.blob).toArray().length > 0) {
      this.#host.log("phone.recording", { call, op: "refused", sequence: part.sequence, why: bytes.length > MAX_BLOB_BYTES ? "too_large" : "blob_taken" });
      return false;
    }
    sql.exec(
      "INSERT INTO call_parts (call, part, sequence, offset_ms, length_ms, blob, size, state) VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting')",
      call,
      part.id,
      part.sequence,
      part.offsetMs,
      part.lengthMs,
      part.blob,
      bytes.length,
    );
    this.#writeChunks(part.blob, "part", bytes);
    return true;
  }

  /** Lets go of a call's parts here (the call was deleted): answers the blobs the backend holds of them, for the caller to delete there. */
  forget(call: string): readonly string[] {
    const sql = this.#host.sql;
    const rows = sql.exec("DELETE FROM call_parts WHERE call = ? RETURNING blob, state", call).toArray();
    for (const row of rows) {
      sql.exec("DELETE FROM call_part_chunks WHERE blob = ?", text(row.blob));
    }
    return rows.filter((row) => row.state === "stored").map((row) => text(row.blob));
  }

  /** Stores every waiting part while the conversation's key and an intent are held; one pass at a time. */
  flush(): Promise<void> {
    this.#flushing ??= this.#flush().finally(() => {
      this.#flushing = undefined;
    });
    return this.#flushing;
  }

  async #flush(): Promise<void> {
    const { keys, backend } = this.#host;
    const waiting = this.#host.sql.exec("SELECT call, blob, state FROM call_parts WHERE state IN ('waiting', 'sealed') ORDER BY call, sequence").toArray();
    if (waiting.length === 0 || keys === undefined || backend === undefined || !keys.holds("conversation")) {
      return;
    }
    const intent = await this.#host.intent();
    if (intent === undefined) {
      return;
    }
    for (const row of waiting) {
      const call = text(row.call);
      const blob = text(row.blob);
      try {
        if (row.state === "waiting") {
          this.#seal(keys, blob);
        }
        if (!(await this.#put(backend, intent, call, blob))) {
          return;
        }
      } catch (error) {
        this.#host.log("phone.recording", { call, op: "store", outcome: "failed", error: errorName(error) });
        return;
      }
    }
  }

  /** Copies one part's segments in batches and keeps the part if they make what its record says. */
  async #take(call: string, object: Pick<PhoneCallApi, "segments">, part: PartRecord): Promise<boolean> {
    const sql = this.#host.sql;
    if (sql.exec("SELECT 1 FROM call_parts WHERE call = ? AND part = ?", call, part.id).toArray().length > 0) {
      return true;
    }
    const segments: SealedSegment[] = [];
    while (segments.length < part.segments) {
      const batch = await object.segments(part.id, segments.length, MAX_SEGMENTS_BATCH);
      if (batch.length === 0) {
        break;
      }
      segments.push(...batch);
    }
    const problem = checkHandedPart(part, segments);
    const header = decodeBase64url(part.header);
    const sealed = segments.map((segment) => decodeBase64url(segment.sealed));
    if (problem !== undefined || header === undefined || sealed.some((segment) => segment === undefined)) {
      this.#host.log("phone.recording", { call, op: "refused", sequence: part.sequence, why: problem ?? "encoding" });
      return false;
    }
    const bytes = partBytes(header, sealed as Uint8Array[]);
    if (bytes.length > MAX_BLOB_BYTES) {
      this.#host.log("phone.recording", { call, op: "refused", sequence: part.sequence, why: "too_large" });
      return false;
    }
    const blob = drawId();
    sql.exec(
      "INSERT INTO call_parts (call, part, sequence, offset_ms, length_ms, blob, size, state) VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting')",
      call,
      part.id,
      part.sequence,
      part.offsetMs,
      part.lengthMs,
      blob,
      bytes.length,
    );
    this.#writeChunks(blob, "part", bytes);
    return true;
  }

  /** Seals a waiting part as its blob's envelope and keeps the envelope in its place, so every try sends the same bytes. */
  #seal(keys: RecordingKeys, blob: string): void {
    const envelope = keys.seal(partBlobContext(blob), this.#readChunks(blob, "part"));
    const sql = this.#host.sql;
    sql.exec("DELETE FROM call_part_chunks WHERE blob = ? AND kind = 'part'", blob);
    this.#writeChunks(blob, "envelope", envelope);
    sql.exec("UPDATE call_parts SET state = 'sealed' WHERE blob = ?", blob);
  }

  /** Puts a sealed part's blob; false when the backend can't take it now, so the pass stops and the next one tries again. */
  async #put(backend: RecordingBackend, intent: LiveIntent, call: string, blob: string): Promise<boolean> {
    const envelope = this.#readChunks(blob, "envelope");
    const answer = await backend.putBlob(intent, blob, envelope);
    const sql = this.#host.sql;
    if (answer.ok) {
      sql.exec("DELETE FROM call_part_chunks WHERE blob = ?", blob);
      sql.exec("UPDATE call_parts SET state = 'stored' WHERE blob = ?", blob);
      this.#host.log("phone.recording", { call, op: "store", outcome: "stored", size: envelope.length });
      return true;
    }
    if (FINAL_CODES.includes(answer.code)) {
      sql.exec("DELETE FROM call_part_chunks WHERE blob = ?", blob);
      sql.exec("UPDATE call_parts SET state = 'failed', code = ? WHERE blob = ?", answer.code, blob);
      this.#host.log("phone.recording", { call, op: "store", outcome: "given_up", code: answer.code });
      return true;
    }
    this.#host.log("phone.recording", { call, op: "store", outcome: "held", code: answer.code });
    return false;
  }

  #writeChunks(blob: string, kind: "part" | "envelope", bytes: Uint8Array): void {
    for (let at = 0, idx = 0; at < bytes.length; at += CHUNK_BYTES, idx++) {
      this.#host.sql.exec("INSERT INTO call_part_chunks (blob, kind, idx, bytes) VALUES (?, ?, ?, ?)", blob, kind, idx, bytes.subarray(at, at + CHUNK_BYTES));
    }
  }

  #readChunks(blob: string, kind: "part" | "envelope"): Uint8Array {
    const rows = this.#host.sql.exec("SELECT bytes FROM call_part_chunks WHERE blob = ? AND kind = ? ORDER BY idx", blob, kind).toArray();
    return joined(
      rows.map((row) => {
        if (!(row.bytes instanceof ArrayBuffer)) {
          throw new TypeError("expected a blob column");
        }
        return new Uint8Array(row.bytes);
      }),
    );
  }
}
