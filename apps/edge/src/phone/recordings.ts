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
// - A part is at most 2 minutes of audio, about 1.9 MB (`PART_SEGMENTS`), so sealing its blob is one call of the crypto core's, inside what a
//   call takes. Rows are cut into 1 MB chunks, as one SQLite row holds at most 2 MB.
// - A longer part, from before recordings were cut as they came or from a relay of then, is kept like any other and cut here once the
//   conversation's key is held. No part that waits is ever dropped but with its call.
//
// Nothing here holds a key: sealing is the keys' (`SyloKeys`), and the only plaintext ever handled is none, since the part is sealed before it
// arrives. Logs carry the call's id, counts, sizes and codes.

import { checkHandedPart, checkParts, MAX_SEGMENTS_BATCH, type PartRecord, type PhoneCallApi, partBytes, type SealedSegment } from "@sylo/call/contract";
import { audioMs, PART_SEGMENTS, SEGMENT_BYTES } from "@sylo/call/recording";
import { CallTooLong } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { MAX_CALL_PARTS } from "@sylo/protocol/client/call";
import { drawId } from "../ids.ts";
import { errorName, type Log } from "../log.ts";
import type { BlobContext } from "../sealed-store.ts";
import type { BackendAnswer } from "../sylo-backend.ts";
import type { LiveIntent, SyloKeys } from "../sylo-keys.ts";

/** A part's first bytes, which hold its header whole (crypto objects spec, rule 170). */
const PART_HEAD_BYTES = 4096;
/** What a cut of a longer part is given: its header, and as many whole segments as a part holds, each with its map and tag. */
const CUT_BYTES = PART_HEAD_BYTES + PART_SEGMENTS * (SEGMENT_BYTES + 256);
/** Why a part wasn't cut that may be cut later: its epoch's key isn't held, or its call's record isn't readable here yet. */
const CUT_LATER: readonly string[] = Object.freeze(["wrong_recipient", "scope_not_granted", "no_record"]);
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
export interface PartPlace {
  readonly id: string;
  readonly blob: string;
  readonly scope: "conversation";
  readonly offsetMs: number;
  readonly lengthMs: number;
}

export interface KeptPart extends PartPlace {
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
  cutRecordingPart: SyloKeys["cutRecordingPart"];
}

/** A part waiting here to be stored, as its row holds it. `code` says why it couldn't be cut, once it was tried. */
interface WaitingPart extends Omit<PartPlace, "id" | "scope"> {
  readonly call: string;
  readonly part: string;
  readonly sequence: number;
  readonly size: number;
  readonly state: string;
  readonly code: string | null;
}

/** A part left whole, with why: the crypto core's code, or `length`, `parts` or `no_record`. Undoes what was written of the cut. */
class NotCut extends Error {
  readonly code: string;

  constructor(code: string) {
    super(`a part wasn't cut: ${code}`);
    this.name = "NotCut";
    this.code = code;
  }
}

/** The backend's part the recordings use: `SyloBackend` meets it. */
export interface RecordingBackend {
  putBlob(intent: LiveIntent, id: string, envelope: Uint8Array): Promise<BackendAnswer<unknown>>;
}

export interface RecordingsHost {
  readonly storage: Pick<DurableObjectStorage, "sql" | "transactionSync">;
  /** The call's own object, or undefined where calls have none bound. */
  readonly phoneCall: (call: string) => Pick<PhoneCallApi, "end" | "parts" | "segments" | "purge"> | undefined;
  readonly keys: RecordingKeys | undefined;
  readonly backend: RecordingBackend | undefined;
  /** A live intent naming the conversation, registered with the backend, or undefined while none is held. */
  readonly intent: () => Promise<LiveIntent | undefined>;
  /** Whether the call's record can be read now and names the part: a cut of one it doesn't would only be undone. */
  readonly partNamed: (call: string, part: string) => boolean;
  /** Has the call's record name `into` in place of the part it was cut from, in the write that is under way: false when it can't be. */
  readonly partCut: (call: string, part: string, into: readonly PartPlace[]) => boolean;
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
    host.storage.sql.exec(SCHEMA);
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
    return this.#host.storage.sql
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
    const row = this.#host.storage.sql.exec("SELECT blob FROM call_parts WHERE call = ? AND part = ? AND state = 'waiting'", call, part).toArray()[0];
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
    const sql = this.#host.storage.sql;
    if (sql.exec("SELECT 1 FROM call_parts WHERE call = ? AND part = ?", call, part.id).toArray().length > 0) {
      return true;
    }
    if (sql.exec("SELECT 1 FROM call_parts WHERE blob = ?", part.blob).toArray().length > 0) {
      this.#host.log("phone.recording", { call, op: "refused", sequence: part.sequence, why: "blob_taken" });
      return false;
    }
    this.#keep(call, part, bytes.length);
    this.#writeChunks(part.blob, "part", bytes);
    return true;
  }

  /** Lets go of a call's parts here (the call was deleted): answers the blobs the backend holds of them, for the caller to delete there. */
  forget(call: string): readonly string[] {
    const sql = this.#host.storage.sql;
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
    if (keys === undefined || backend === undefined || !keys.holds("conversation") || this.#waiting().length === 0) {
      return;
    }
    const intent = await this.#host.intent();
    if (intent === undefined) {
      return;
    }
    const waiting = this.#waiting();
    for (let row = waiting.shift(); row !== undefined; row = waiting.shift()) {
      const { call, blob, sequence } = row;
      try {
        if (row.state === "waiting" && !this.#sealed(keys, row)) {
          if (this.#cutOrPassed(keys, row)) {
            waiting.splice(0, waiting.length, ...this.#waiting().filter((each) => each.call > call || (each.call === call && each.sequence >= sequence)));
          }
          continue;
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

  /** The parts not stored yet, in order, but those that can never be cut to fit. */
  #waiting(): WaitingPart[] {
    return this.#host.storage.sql
      .exec("SELECT * FROM call_parts WHERE state IN ('waiting', 'sealed') ORDER BY call, sequence")
      .toArray()
      .map((row) => ({
        call: text(row.call),
        part: text(row.part),
        blob: text(row.blob),
        sequence: integer(row.sequence),
        offsetMs: integer(row.offset_ms),
        lengthMs: integer(row.length_ms),
        size: integer(row.size),
        state: text(row.state),
        code: row.code === null ? null : text(row.code),
      }))
      .filter((row) => row.code === null || CUT_LATER.includes(row.code));
  }

  /** Copies one part's segments in batches and keeps the part if they make what its record says. */
  async #take(call: string, object: Pick<PhoneCallApi, "segments">, part: PartRecord): Promise<boolean> {
    const sql = this.#host.storage.sql;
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
    const blob = drawId();
    this.#keep(call, { id: part.id, blob, sequence: part.sequence, offsetMs: part.offsetMs, lengthMs: part.lengthMs }, bytes.length);
    this.#writeChunks(blob, "part", bytes);
    return true;
  }

  /** Seals a waiting part as its blob's envelope and keeps the envelope in its place, so every try sends the same bytes. */
  #seal(keys: RecordingKeys, blob: string): void {
    const envelope = keys.seal(partBlobContext(blob), this.#readChunks(blob, "part"));
    const { sql } = this.#host.storage;
    sql.exec("DELETE FROM call_part_chunks WHERE blob = ? AND kind = 'part'", blob);
    this.#writeChunks(blob, "envelope", envelope);
    sql.exec("UPDATE call_parts SET state = 'sealed' WHERE blob = ?", blob);
  }

  /** Whether a waiting part was sealed; one no single call of the core takes is not, and is cut from then on. */
  #sealed(keys: RecordingKeys, row: WaitingPart): boolean {
    if (row.code !== null) {
      return false;
    }
    try {
      this.#seal(keys, row.blob);
      return true;
    } catch (error) {
      if (error instanceof CallTooLong) {
        return false;
      }
      throw error;
    }
  }

  /**
   * Cuts a part too long for one call of the core, kept from before a call's recording was cut as it came, into parts that each fit one: the
   * core opens its segments and seals them again a few at a time, and the call's record names the new parts in its place, all in one write. One
   * that can't be cut stays whole and marked with why, and holds back no other. Answers whether it was cut.
   */
  #cut(keys: RecordingKeys, row: WaitingPart): boolean {
    const { storage } = this.#host;
    if (!this.#host.partNamed(row.call, row.part)) {
      this.#leftWhole(row, "no_record");
      return false;
    }
    try {
      storage.transactionSync(() => {
        const into = this.#cutPieces(keys, row);
        const [others] = storage.sql.exec("SELECT count(*) AS n FROM call_parts WHERE call = ? AND part != ? AND state != 'failed'", row.call, row.part);
        if (integer(others?.n) + into.length > MAX_CALL_PARTS) {
          throw new NotCut("parts");
        }
        storage.sql.exec("DELETE FROM call_part_chunks WHERE blob = ?", row.blob);
        storage.sql.exec("DELETE FROM call_parts WHERE blob = ?", row.blob);
        storage.sql.exec("UPDATE call_parts SET sequence = sequence + ? WHERE call = ? AND sequence > ?", into.length - 1, row.call, row.sequence);
        for (const [index, { place, size }] of into.entries()) {
          this.#keep(row.call, { ...place, sequence: row.sequence + index }, size);
        }
        const places = into.map(({ place }) => place);
        if (!this.#host.partCut(row.call, row.part, places)) {
          throw new NotCut("no_record");
        }
      });
      this.#host.log("phone.recording", { call: row.call, op: "cut", sequence: row.sequence, size: row.size });
      return true;
    } catch (error) {
      if (!(error instanceof NotCut)) {
        throw error;
      }
      this.#leftWhole(row, error.code);
      return false;
    }
  }

  /** Marks a part that wasn't cut with why, and logs it once for each why. */
  #leftWhole(row: WaitingPart, code: string): void {
    if (row.code === code) {
      return;
    }
    this.#host.storage.sql.exec("UPDATE call_parts SET code = ? WHERE blob = ?", code, row.blob);
    this.#host.log("phone.recording", { call: row.call, op: "cut", outcome: "kept", sequence: row.sequence, size: row.size, code });
  }

  /** `#cut`, where one that throws is logged and left as it was for the next pass, so the parts after it are still stored. */
  #cutOrPassed(keys: RecordingKeys, row: WaitingPart): boolean {
    try {
      return this.#cut(keys, row);
    } catch (error) {
      this.#host.log("phone.recording", { call: row.call, op: "cut", outcome: "failed", sequence: row.sequence, size: row.size, error: errorName(error) });
      return false;
    }
  }

  /** The parts a longer one makes, in order, each written as it is made: their places on the call's timeline and their sizes. */
  #cutPieces(keys: RecordingKeys, row: WaitingPart): { readonly place: PartPlace; readonly size: number }[] {
    const part = decodeBase64url(row.part) ?? new Uint8Array();
    const head = this.#readChunks(row.blob, "part", 0, PART_HEAD_BYTES);
    const into: { readonly place: PartPlace; readonly size: number }[] = [];
    let [at, first, offsetMs] = [0, 0, row.offsetMs];
    while (at < row.size) {
      const data = this.#readChunks(row.blob, "part", at, at + CUT_BYTES);
      const cut = keys.cutRecordingPart({ call: row.call, part, head, data, first, most: PART_SEGMENTS });
      if (!cut.ok) {
        throw new NotCut(cut.code);
      }
      const place: PartPlace = { id: encodeBase64url(cut.part), blob: drawId(), scope: "conversation", offsetMs, lengthMs: audioMs(cut.audio) };
      this.#writeChunks(place.blob, "part", cut.bytes);
      into.push({ place, size: cut.bytes.length });
      at += cut.used;
      first += cut.segments;
      offsetMs += place.lengthMs;
    }
    if (offsetMs !== row.offsetMs + row.lengthMs) {
      throw new NotCut("length");
    }
    return into;
  }

  /** A waiting part's row; its bytes are written apart. */
  #keep(call: string, part: Omit<PartPlace, "scope"> & { readonly sequence: number }, size: number): void {
    this.#host.storage.sql.exec(
      "INSERT INTO call_parts (call, part, sequence, offset_ms, length_ms, blob, size, state) VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting')",
      call,
      part.id,
      part.sequence,
      part.offsetMs,
      part.lengthMs,
      part.blob,
      size,
    );
  }

  /** Puts a sealed part's blob; false when the backend can't take it now, so the pass stops and the next one tries again. */
  async #put(backend: RecordingBackend, intent: LiveIntent, call: string, blob: string): Promise<boolean> {
    const envelope = this.#readChunks(blob, "envelope");
    const answer = await backend.putBlob(intent, blob, envelope);
    const sql = this.#host.storage.sql;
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
      this.#host.storage.sql.exec(
        "INSERT INTO call_part_chunks (blob, kind, idx, bytes) VALUES (?, ?, ?, ?)",
        blob,
        kind,
        idx,
        bytes.subarray(at, at + CHUNK_BYTES),
      );
    }
  }

  /** What is kept of a part or its envelope, or its bytes from `from` up to `to`, reading only the chunks that hold them. */
  #readChunks(blob: string, kind: "part" | "envelope", from = 0, to = Number.MAX_SAFE_INTEGER): Uint8Array {
    const [first, last] = [Math.floor(from / CHUNK_BYTES), Math.floor((to - 1) / CHUNK_BYTES)];
    const rows = this.#host.storage.sql
      .exec("SELECT bytes FROM call_part_chunks WHERE blob = ? AND kind = ? AND idx BETWEEN ? AND ? ORDER BY idx", blob, kind, first, last)
      .toArray();
    const read = joined(
      rows.map((row) => {
        if (!(row.bytes instanceof ArrayBuffer)) {
          throw new TypeError("expected a blob column");
        }
        return new Uint8Array(row.bytes);
      }),
    );
    return read.subarray(from - first * CHUNK_BYTES, to - first * CHUNK_BYTES);
  }
}
