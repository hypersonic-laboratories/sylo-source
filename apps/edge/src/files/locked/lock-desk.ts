// The Locked folder in the object (client protocol, change `drive_locked`; spec: the person's own Drive, section on Locked). The one module that writes a locked record from a
// plain one (`putIn`, which refuses without a presence-signed `lock-put` naming exactly those items) and the one that holds an item key (`opened`, in instance fields, for one piece
// of work). The lock's secret `ls` is never here: it stays on the person's devices. Writing into Locked needs only the lock's public key; reading needs an opening, which a device
// signs after a fresh check and which names one work and ten minutes at most.
//
// A locked item is a file's record or a folder's record whose plaintext has the locked form; a file's is in `files`, a folder's in `folders`. A move across the lock's boundary is
// made in two steps: every item's new blobs are stored and read back first (nothing visible changes), then every record swaps in one transaction, so a refusal or a crash at any
// item leaves every item as it was.
//
// Nothing here logs a name, a key or a path: ids, counts and codes only.

import { createHash } from "node:crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { LockedItem, LockInfo, LockInfoRecord } from "@sylo/protocol/client/drive-locked";
import type { LockPasswordRecord } from "@sylo/protocol/client/drive-locked-pw";
import { FILE_PIECE_BYTES, type FileRecord, fileRecordSchema } from "@sylo/protocol/client/files";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { drawId } from "../../ids.ts";
import type { RecordContext } from "../../sealed-store.ts";
import type { LiveIntent, LockCore } from "../../sylo-keys.ts";
import { paddedLength, padForBlob, unpadFromBlob } from "../docs-pad.ts";
import { classOfMedia } from "../drive-usage.ts";
import { fileBlobContext, fileContext, sha256Of } from "../file-record.ts";
import type { FileRow, FileRows } from "../file-rows.ts";
import { encodeFolderRecord, type FolderRecord, folderContext, isFolderId } from "../folder-record.ts";
import { foldName, RESERVED_FOLDER } from "../folder-tree.ts";
import {
  decodeLocked,
  decodeLockInfo,
  encodeLocked,
  encodeLockInfo,
  LOCK_INFO_ID,
  type LockedRecord,
  lockedBesideContext,
  lockedInnerContext,
  lockInfoContext,
  textOf,
} from "./locked-record.ts";

/** Bytes of base64url text, or undefined for text that isn't. */
const b64 = (text: string): Uint8Array | undefined => decodeBase64url(text) ?? undefined;

const encoder = new TextEncoder();

/** What a refusal says, as a `files_result` code. */
export type LockCode = "no_keys" | "busy" | "unavailable" | "not_found" | "full" | "invalid" | "limit_reached";
export type LockResult = { readonly ok: true } | { readonly ok: false; readonly code: LockCode };

const REFUSED: LockResult = Object.freeze({ ok: false, code: "invalid" } as const);
const refuse = (code: LockCode): LockResult => ({ ok: false, code });

/** The most an opening's keys live: the statement's window (rule 305). */
export const OPEN_MAX_MS = 600_000;
/** The most items (files and folders, a folder's subtree counted) one move takes. */
const MOVE_MAX = 500;
/** The most locked items and folders at all: the one limit the object can enforce on a tree it can't read. */
const LOCKED_MAX = 10_000;
/** The most openings a person's Sylo may ask for in a day. */
export const OPENINGS_PER_DAY = 10;
/** The journal's marker for a plain item on its way into Locked, in `folder_ops` beside the folder deletes' items (which are ids and never start with it). */
export const LOCK_OP = "lock:";
/** The journal's marker for the old blobs of a file that crossed the lock's boundary, until its new record is at the backend. */
const LOCK_OLD = "lockold:";

/** The files desk's parts the lock needs, given by the desk so this module reads and writes only through them. */
export interface LockSeams {
  readonly rows: FileRows;
  readonly keys: {
    holds(scope: "files"): boolean;
    seal(ctx: RecordContext, plaintext: Uint8Array): Uint8Array;
    open(ctx: RecordContext, envelope: Uint8Array): Uint8Array;
  };
  readonly now: () => number;
  readonly log: (event: "lock.put" | "lock.put_refused" | "lock.opened" | "lock.open_refused", fields: Record<string, number>) => void;
  readonly intent: () => Promise<LiveIntent | undefined>;
  /** A plain file's record, the person's own and readable under `files` alone; undefined for an app's, a locked or a gone one. */
  readonly plain: (id: string) => FileRecord | undefined;
  /** A plain folder's record; undefined for a locked or a gone one. */
  readonly plainFolder: (id: string) => FolderRecord | undefined;
  /** The person's folder a plain file sits in, resolved through the tree (a version 1 record's `path` included). */
  readonly folderOf: (id: string) => string | undefined;
  /** A plain folder's subtree, bottom up: the files at every depth and each folder (itself last); undefined for one that is not a plain folder. */
  readonly subtree: (id: string) => { readonly files: string[]; readonly folders: string[] } | undefined;
  /** A blob's plaintext as `files` opens it; throws when it can't be read. */
  readonly readBlob: (intent: LiveIntent, blob: string) => Promise<Uint8Array>;
  /** Seals `plaintext` under `files` and stores it as the blob `blob`, noted to be found should a crash come before its record names it. */
  readonly putBlob: (intent: LiveIntent, blob: string, plaintext: Uint8Array) => Promise<"ok" | "full" | "unavailable">;
  readonly sync: (intent: LiveIntent, id: string) => Promise<boolean>;
  readonly deleteBlobs: (intent: LiveIntent, blobs: readonly string[]) => Promise<void>;
  /** Deletes a record at the backend (true when it is gone there); `kind` is the record's kind. */
  readonly deleteRecord: (intent: LiveIntent, id: string, row: { readonly synced: boolean; readonly version: number }, kind: string) => Promise<boolean>;
  /** The person's folders: the name a file is given in `folder` (a clash gets " (2)"), or a refusal. */
  readonly place: (folder: string | undefined, name: string) => { readonly ok: true; readonly name: string } | { readonly ok: false; readonly code: LockCode };
  readonly gone: (id: string) => boolean;
  /** Tells every connection of the person a file or folder is gone from the plain list (it is in Locked now) or is there (it came out). */
  readonly tellGone: (id: string) => void;
  /** `beside`: what `beside` gave for the file when it went in. */
  readonly tellFile: (id: string, record: FileRecord, beside: Uint8Array | undefined) => void;
  /** What another desk keeps of a plain file (a song's track), as bytes that go into Locked with it and come out with it; that desk lets go of its own at `tellGone`. */
  readonly beside: (id: string) => Uint8Array | undefined;
  readonly tellFolder: (id: string) => void;
  /** Counts one request to open Locked against the account's day; false at the limit. */
  readonly opening: () => boolean;
  /** Room for a locked item's bytes, asked once before a locked upload takes a piece. */
  readonly room: (bytes: number) => Promise<"ok" | "full" | "unavailable">;
}

/** What the lock checks of a statement, and what an opening gives: the core's, through the pinned chain and this activation. */
export interface LockPorts {
  readonly core: LockCore;
  readonly account: Uint8Array;
  /** `proved`: the device the frame's connection proved, the one a web passkey's statement verifies for; none from any other connection, which a web passkey's statement never passes (rule 250). */
  readonly verifyPut: (input: { statement: Uint8Array; lock: Uint8Array; kid: Uint8Array; items: readonly string[]; proved?: Uint8Array }) => {
    readonly ok: boolean;
  };
  readonly openReleases: (input: {
    statement: Uint8Array;
    lock: Uint8Array;
    kid: Uint8Array;
    work: string;
    releases: readonly { item: string; sealed: Uint8Array }[];
    proved?: Uint8Array;
  }) =>
    | { readonly ok: true; readonly exp: number; readonly keys: readonly { readonly item: string; readonly ik: Uint8Array }[] }
    | { readonly ok: false; readonly code: string };
}

interface Opening {
  readonly exp: number;
  readonly keys: Map<string, Uint8Array>;
  readonly timer: ReturnType<typeof setTimeout>;
}

type Kind = "file" | "folder";

/** An item as the working copy holds it, by whichever table its kind lives in. */
interface Stored {
  readonly kind: Kind;
  readonly version: number;
  readonly synced: boolean;
  readonly sealed: Uint8Array;
}

/** One item's new record, built and its new blobs stored and read back, waiting for the swap. Its plaintext is sealed at the swap, at the version the row has then. */
interface Prepared {
  readonly id: string;
  readonly kind: Kind;
  readonly base: number;
  readonly plaintext: Uint8Array;
  readonly columns: { readonly bytes: number; readonly class: "files" | "photos" } | undefined;
  readonly old: readonly string[];
  /** Whether what was sealed of the file from another desk is still what that desk keeps. */
  readonly isAsKept?: () => boolean;
  /** What another desk kept of the file, sealed under its item key: written to the row with the record, or taken out of it by a move out. */
  readonly beside?: Uint8Array;
  readonly after: () => void;
}

/** The lock's public record with its ids and key as bytes. */
interface Target {
  readonly info: LockInfo;
  readonly lock: Uint8Array;
  readonly kid: Uint8Array;
  readonly lp: Uint8Array;
}

class Changed extends Error {}

/** An item inside Locked, opened: its name and place and the two layers of its record. */
interface InnerNode {
  readonly name: string;
  readonly parent: string | undefined;
  readonly inner: Inner;
  readonly outer: LockedRecord;
}

/** The record of an item inside Locked as a device wrote it (its members beyond those the object reads): the object reads these only during a move out, with the released key. */
interface Inner {
  name?: unknown;
  parent?: unknown;
  at?: unknown;
  changed?: unknown;
  pieces?: unknown;
  words?: { blob?: unknown } | undefined;
  thumb?: { blob?: unknown } | undefined;
  plainSize?: unknown;
  plainSha256?: unknown;
  /** The ids a device that sealed the pieces itself bound each piece to (it can't know the blob ids the object draws). */
  pieceIds?: unknown;
  /** The plaintext bytes of each piece but the last, when a device sealed the pieces itself so each sealed piece is one stored piece long. */
  pieceBytes?: unknown;
}

const sameText = (left: unknown, right: unknown): boolean => left === right;
const emptyDigest = async (): Promise<string> => textOf(await sha256Of(new Uint8Array(0)));
const zeros = (bytes: Uint8Array, length: number): Uint8Array => {
  const padded = new Uint8Array(length);
  padded.set(bytes);
  return padded;
};

const sameBytes = (one: Uint8Array | undefined, other: Uint8Array | undefined): boolean =>
  one === undefined || other === undefined ? one === other : one.length === other.length && one.every((byte, index) => byte === other[index]);

/** Every blob a locked item's record names. */
const blobsOf = ({ pieces, words, thumb }: LockedRecord): string[] => [...pieces, ...[words, thumb].filter((blob) => blob !== undefined)];

export class LockDesk {
  readonly #seams: LockSeams;
  readonly #ports: LockPorts;
  /** The item keys an opening released, by work: used only by commands of that work, zeroed by `end`, at `exp` or when the object sleeps. */
  readonly #opened = new Map<string, Opening>();
  /** The requests to open Locked that wait for the person's answer, by work: one pending at a time for a work. */
  readonly #asks = new Map<string, { readonly request: string; readonly answer: (answer: "opened" | "declined") => void }>();
  /** The id text a pending request went out under, to the work key it is for: a statement names the id text (the core takes no other), never the work key. */
  readonly #requests = new Map<string, string>();
  /** The ids of the moves out in progress: the only ids besides a pending request's that an opening may be taken under. */
  readonly #moves = new Set<string>();
  /** Items a move into Locked is writing now: a second move of the same item waits for the first (the journal's `lock:` row is its record across a crash). */
  readonly #busy = new Set<string>();

  constructor(seams: LockSeams, ports: LockPorts) {
    this.#seams = seams;
    this.#ports = ports;
  }

  // --- The lock's public record ---

  #record(): LockInfoRecord | undefined {
    const row = this.#seams.rows.get(LOCK_INFO_ID);
    if (row === undefined || !row.authed) {
      return undefined;
    }
    try {
      return decodeLockInfo(this.#seams.keys.open(lockInfoContext(row.version), row.sealed));
    } catch {
      return undefined;
    }
  }

  info(): LockInfo | undefined {
    const record = this.#record();
    return record === undefined
      ? undefined
      : { lock: record.lock, kid: record.kid, lp: record.lp, made: new Date(record.made).toISOString(), ...(record.pw === undefined ? {} : { pw: record.pw }) };
  }

  /**
   * The password wrap in the lock's public record: kept once the key-release Worker took the enrolment, dropped when the password was removed or the Worker turned it off. The wrap
   * opens nothing without the Worker's answer, so what the object and the backend hold of it tests no guess (crypto objects spec, rule 307).
   */
  async setPassword(pw: LockPasswordRecord | undefined): Promise<LockResult> {
    const record = this.#record();
    const held = this.#seams.rows.get(LOCK_INFO_ID);
    if (record === undefined || held === undefined) {
      return REFUSED;
    }
    const intent = await this.#seams.intent();
    if (intent === undefined || !this.#seams.keys.holds("files")) {
      return refuse("no_keys");
    }
    const { pw: _old, ...rest } = record;
    const version = held.synced ? held.version + 1 : held.version;
    this.#seams.rows.revised(
      LOCK_INFO_ID,
      version,
      this.#seams.keys.seal(lockInfoContext(version), encodeLockInfo({ ...rest, ...(pw === undefined ? {} : { pw }) })),
    );
    return (await this.#seams.sync(intent, LOCK_INFO_ID)) ? { ok: true } : refuse("unavailable");
  }

  /** A device sets Locked up: its public record is written once. The secret never comes here. */
  async setup(input: { readonly lock: string; readonly kid: string; readonly lp: string }): Promise<LockResult> {
    if (this.info() !== undefined) {
      return REFUSED;
    }
    const intent = await this.#seams.intent();
    if (intent === undefined || !this.#seams.keys.holds("files")) {
      return refuse("no_keys");
    }
    const made = this.#seams.now();
    const held = this.#seams.rows.get(LOCK_INFO_ID);
    if (held === undefined) {
      const sealed = this.#seams.keys.seal(lockInfoContext(1), encodeLockInfo({ v: 1, ...input, made }));
      this.#seams.rows.putStored({ id: LOCK_INFO_ID, at: made, bytes: 0, sealed, work: `lock:${LOCK_INFO_ID}`, class: "files" }, []);
      this.#seams.rows.workEnded(`lock:${LOCK_INFO_ID}`);
    } else {
      const version = held.synced ? held.version + 1 : held.version;
      this.#seams.rows.revised(LOCK_INFO_ID, version, this.#seams.keys.seal(lockInfoContext(version), encodeLockInfo({ v: 1, ...input, made })));
    }
    return (await this.#seams.sync(intent, LOCK_INFO_ID)) ? { ok: true } : refuse("unavailable");
  }

  // --- What is locked, as the object sees it: the outer form and nothing more ---

  #stored(id: string): Stored | undefined {
    if (isFolderId(id)) {
      const row = this.#seams.rows.folder(id);
      return row === undefined ? undefined : { kind: "folder", version: row.version, synced: row.synced, sealed: row.sealed };
    }
    const row: FileRow | undefined = id === LOCK_INFO_ID ? undefined : this.#seams.rows.get(id);
    return row === undefined || !row.authed ? undefined : { kind: "file", version: row.version, synced: row.synced, sealed: row.sealed };
  }

  #contextOf(kind: Kind, id: string, version: number): RecordContext {
    return kind === "folder" ? folderContext(id, version) : fileContext(id, version);
  }

  /** The locked form of an item (a file's or a folder's), or undefined for a plain, a gone or an unreadable one. */
  #locked(id: string): { readonly stored: Stored; readonly record: LockedRecord } | undefined {
    const stored = this.#stored(id);
    if (stored === undefined) {
      return undefined;
    }
    try {
      const record = decodeLocked(this.#seams.keys.open(this.#contextOf(stored.kind, id, stored.version), stored.sealed));
      return record === undefined ? undefined : { stored, record };
    } catch {
      return undefined;
    }
  }

  /** Every id that may be a locked item, files and folders. */
  #candidates(): string[] {
    return [...this.#seams.rows.all().map((row) => row.id), ...this.#seams.rows.folders().map((row) => row.id)].filter((id) => id !== LOCK_INFO_ID);
  }

  #lockedIds(): string[] {
    return this.#candidates().filter((id) => this.#locked(id) !== undefined);
  }

  /** Whether `id` is a locked item (by form, never by a flag). */
  isLocked(id: string): boolean {
    return this.#locked(id) !== undefined;
  }

  /**
   * A locked item's pieces as the device sealed them, one after the other, for `file_get`: the object opens only the outer `files` layer, so what leaves is still inner-sealed
   * and only a device with the item key can read it. Undefined for an id that is not locked; a folder has none.
   */
  async sealedBytes(intent: LiveIntent, id: string): Promise<Uint8Array | undefined> {
    const found = this.#locked(id);
    if (found === undefined) {
      return undefined;
    }
    const pieces: Uint8Array[] = [];
    for (const blob of found.record.pieces) {
      pieces.push(await this.#seams.readBlob(intent, blob));
    }
    const out = new Uint8Array(pieces.reduce((all, piece) => all + piece.length, 0));
    let at = 0;
    for (const piece of pieces) {
      out.set(piece, at);
      at += piece.length;
    }
    return out;
  }

  /** One page of locked items after `after`, for a device that holds the lock. */
  page(after: string | undefined, limit: number): { readonly info: LockInfo | undefined; readonly items: LockedItem[]; readonly next?: string } {
    const info = this.info();
    const items: LockedItem[] = [];
    let next: string | undefined;
    for (const id of this.#candidates().sort()) {
      if (after !== undefined && id <= after) {
        continue;
      }
      const found = this.#locked(id);
      if (found === undefined) {
        continue;
      }
      if (items.length === limit) {
        next = items[items.length - 1]?.id;
        break;
      }
      items.push({
        id,
        lock: found.record.locked.lock,
        kid: found.record.locked.kid,
        wrap: found.record.locked.wrap,
        sealed: found.record.locked.sealed,
        size: found.record.size,
        version: found.stored.version,
        at: new Date(found.record.at).toISOString(),
        ...(found.record.trashed === undefined ? {} : { trashed: found.record.trashed.at }),
      });
    }
    return { info, items, ...(next === undefined ? {} : { next }) };
  }

  /** The lock's public record with its ids and key as bytes; undefined while there is no lock. */
  #target(): Target | undefined {
    const info = this.info();
    const lock = info === undefined ? undefined : b64(info.lock);
    const kid = info === undefined ? undefined : b64(info.kid);
    const lp = info === undefined ? undefined : b64(info.lp);
    return info === undefined || lock === undefined || kid === undefined || lp === undefined ? undefined : { info, lock, kid, lp };
  }

  // --- Two steps for every move across the boundary: blobs first, one swap after ---

  /**
   * Stores `make(blob)` as a new blob and reads it back: what the backend holds must open to the same bytes before any record names it. `stored` is every blob this move wrote so far,
   * kept to delete should any step refuse or throw.
   */
  async #store(
    intent: LiveIntent,
    stored: string[],
    make: (blob: string) => Uint8Array,
  ): Promise<{ readonly blob: string; readonly digest: Uint8Array; readonly length: number } | LockCode> {
    const blob = drawId();
    const plaintext = make(blob);
    const answer = await this.#seams.putBlob(intent, blob, plaintext);
    if (answer !== "ok") {
      return answer;
    }
    stored.push(blob);
    let back: Uint8Array;
    try {
      back = await this.#seams.readBlob(intent, blob);
    } catch {
      return "unavailable";
    }
    const digest = await sha256Of(plaintext);
    const read = await sha256Of(back);
    return back.length === plaintext.length && read.every((byte, index) => byte === digest[index]) ? { blob, digest, length: plaintext.length } : "unavailable";
  }

  /** Swaps every prepared record in one transaction. A row, or a song, that changed since it was read refuses the whole move, so none is half done and no change is lost. */
  async #commit(intent: LiveIntent, prepared: readonly Prepared[], stored: readonly string[]): Promise<LockResult> {
    try {
      // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the swap of every record is one transaction, so its checks and writes stay in one callback.
      this.#seams.rows.atomic(() => {
        for (const item of prepared) {
          const now = this.#stored(item.id);
          if (now === undefined || now.version !== item.base || item.isAsKept?.() === false) {
            throw new Changed();
          }
          const version = now.synced ? now.version + 1 : now.version;
          const sealed = this.#seams.keys.seal(this.#contextOf(item.kind, item.id, version), item.plaintext);
          if (item.kind === "folder") {
            this.#seams.rows.reviseFolder(item.id, version, sealed);
          } else if (item.columns === undefined) {
            this.#seams.rows.revised(item.id, version, sealed);
          } else {
            this.#seams.rows.revisedAs(item.id, version, sealed, item.columns);
            this.#seams.rows.setBeside(item.id, item.beside);
          }
          this.#seams.rows.markGone(item.old.map((blob) => `${LOCK_OLD}${item.id}:${blob}`));
        }
        for (const blob of stored) {
          this.#seams.rows.adopted(blob);
        }
      });
    } catch (error) {
      if (error instanceof Changed) {
        await this.#seams.deleteBlobs(intent, stored);
        return refuse("busy");
      }
      throw error;
    }
    for (const item of prepared) {
      item.after();
    }
    for (const item of prepared) {
      await this.#settleOld(intent, item.id);
    }
    return { ok: true };
  }

  /** Sends the new record; once the backend has it, the old blobs go to the reaper and leave the journal. A send that fails leaves them in the journal for the next keys. */
  async #settleOld(intent: LiveIntent, id: string): Promise<void> {
    if (!(await this.#seams.sync(intent, id))) {
      return;
    }
    this.#releaseOld(id);
  }

  #releaseOld(id: string): void {
    const mine = this.#seams.rows.lockOld().filter((item) => item.startsWith(`${LOCK_OLD}${id}:`));
    this.#seams.rows.atomic(() => {
      this.#seams.rows.orphaned(
        mine.map((item) => item.slice(`${LOCK_OLD}${id}:`.length)),
        this.#seams.now(),
      );
      for (const item of mine) {
        this.#seams.rows.goneDone(item);
      }
    });
  }

  /** What a restart finds of a move in that a crash cut: a `lock:` mark whose record is locked is done, one whose record is plain was never swapped. Either way the mark goes; the blobs it left are the reaper's. */
  resume(): void {
    for (const item of this.#seams.rows.lockOps()) {
      if (!this.#busy.has(item.slice(LOCK_OP.length))) {
        this.#seams.rows.goneDone(item);
      }
    }
    // old blobs whose new record the backend has since taken go to the reaper now
    for (const id of new Set(this.#seams.rows.lockOld().map((item) => item.slice(LOCK_OLD.length).split(":")[0] as string))) {
      const row = this.#stored(id);
      if (row === undefined || row.synced) {
        this.#releaseOld(id);
      }
    }
  }

  // --- A move in: the one place a locked record is written from a plain one ---

  /**
   * Moves plain files and folders into Locked (a folder with its whole subtree). Refused unless `statement` is a presence-signed `lock-put` of a full device that names this lock, its
   * key id and exactly these items (`verifyPut`), so a model command, a forged frame or a hostile page can't put a file there. Each is re-sealed in place: its bytes padded and
   * inner-sealed under a new item key wrapped to the lock's public key, stored as new blobs and read back; then every record swaps in one transaction with the old blobs noted to be
   * deleted. A refusal or a crash before the swap leaves every item as it was; after it, every item is locked. Each item key is dropped as soon as its record is built.
   */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one move holds its checks, the blobs it stored and its journal marks across steps, so a refusal at any step undoes exactly those.
  async putIn(items: readonly string[], statement: Uint8Array, proved?: Uint8Array): Promise<LockResult> {
    const target = this.#target();
    if (target === undefined || items.length === 0 || new Set(items).size !== items.length) {
      return REFUSED;
    }
    if (!this.#ports.verifyPut({ statement, lock: target.lock, kid: target.kid, items, ...(proved === undefined ? {} : { proved }) }).ok) {
      this.#seams.log("lock.put_refused", { items: items.length });
      return REFUSED;
    }
    const nodes = this.#expand(items);
    if (nodes === undefined) {
      return refuse("not_found");
    }
    if (nodes.files.length + nodes.folders.length > MOVE_MAX || this.#lockedIds().length + nodes.files.length + nodes.folders.length > LOCKED_MAX) {
      return refuse("limit_reached");
    }
    const all = [...nodes.folders, ...nodes.files];
    if (all.some((id) => this.#busy.has(id))) {
      return refuse("not_found");
    }
    const intent = await this.#seams.intent();
    if (intent === undefined || !this.#seams.keys.holds("files")) {
      return refuse("no_keys");
    }
    const marks = all.map((id) => `${LOCK_OP}${id}`);
    this.#seams.rows.markGone(marks);
    for (const id of all) {
      this.#busy.add(id);
    }
    const stored: string[] = [];
    try {
      const moving = new Set(nodes.folders);
      const prepared: Prepared[] = [];
      for (const id of all) {
        const made = isFolderId(id)
          ? await this.#prepareFolderIn(id, target, moving, items)
          : await this.#prepareFileIn(intent, id, target, moving, items, stored);
        if (!("id" in made)) {
          await this.#seams.deleteBlobs(intent, stored);
          return refuse(made.code);
        }
        prepared.push(made);
      }
      const done = await this.#commit(intent, prepared, stored);
      if (done.ok) {
        this.#seams.log("lock.put", { items: all.length });
      }
      return done;
    } catch (error) {
      await this.#seams.deleteBlobs(intent, stored).catch(() => undefined);
      throw error;
    } finally {
      for (const id of all) {
        this.#busy.delete(id);
      }
      for (const mark of marks) {
        this.#seams.rows.goneDone(mark);
      }
    }
  }

  /** The files and folders a move in takes: each folder's subtree with it; undefined when any item is not a plain file or folder of the person's. */
  #expand(items: readonly string[]): { readonly files: string[]; readonly folders: string[] } | undefined {
    const files = new Set<string>();
    const folders = new Set<string>();
    for (const id of items) {
      if (isFolderId(id)) {
        const sub = this.#seams.subtree(id);
        if (sub === undefined || sub.folders.some((folder) => this.#seams.plainFolder(folder) === undefined)) {
          return undefined;
        }
        for (const file of sub.files) {
          files.add(file);
        }
        for (const folder of sub.folders) {
          folders.add(folder);
        }
      } else {
        files.add(id);
      }
    }
    return [...files].every((id) => this.#seams.plain(id) !== undefined) ? { files: [...files], folders: [...folders] } : undefined;
  }

  /** A folder's record in the locked form: its name, place and times sealed under a new item key. */
  async #prepareFolderIn(id: string, to: Target, moving: ReadonlySet<string>, tops: readonly string[]): Promise<Prepared | { readonly code: LockCode }> {
    const folder = this.#seams.plainFolder(id);
    const stored = this.#stored(id);
    if (folder === undefined || stored === undefined) {
      return { code: "not_found" };
    }
    const parent = folder.parent !== undefined && moving.has(folder.parent) && !tops.includes(id) ? folder.parent : undefined;
    const inner = { name: folder.name, ...(parent === undefined ? {} : { parent }), at: folder.at, changed: folder.changed };
    const sealed = this.#itemSealed(id, to, encoder.encode(JSON.stringify(inner)));
    if (sealed === undefined) {
      return { code: "invalid" };
    }
    const record: LockedRecord = {
      v: 1,
      locked: { lock: to.info.lock, kid: to.info.kid, wrap: textOf(sealed.wrap), sealed: textOf(sealed.inner) },
      size: 0,
      sha256: await emptyDigest(),
      pieces: [],
      at: folder.at,
    };
    return { id, kind: "folder", base: stored.version, plaintext: encodeLocked(record), columns: undefined, old: [], after: () => this.#seams.tellGone(id) };
  }

  /** Makes an item key, wraps it to the lock and seals `inner` under it; undefined when the core refuses. The key is zeroed before this returns. */
  #itemSealed(
    id: string,
    to: { readonly lock: Uint8Array; readonly kid: Uint8Array; readonly lp: Uint8Array },
    innerPlaintext: Uint8Array,
  ): { readonly wrap: Uint8Array; readonly inner: Uint8Array } | undefined {
    const core = this.#ports.core;
    const made = core.itemKey();
    if (!made.ok) {
      return undefined;
    }
    try {
      const wrapped = core.itemWrap({ lp: to.lp, account: this.#ports.account, lock: to.lock, kid: to.kid, item: id, ik: made.ik });
      const sealed = core.seal({ ik: made.ik, lock: to.lock, item: id, kid: to.kid, ctx: { ...lockedInnerContext(id) }, plaintext: innerPlaintext });
      return wrapped.ok && sealed.ok ? { wrap: wrapped.wrap, inner: sealed.sealed } : undefined;
    } finally {
      made.ik.fill(0);
    }
  }

  /** What another desk keeps of the file, padded and sealed under its item key. */
  #besideSealed(id: string, to: Target, ik: Uint8Array, kept: Uint8Array): Uint8Array {
    const sealed = this.#ports.core.seal({ ik, lock: to.lock, item: id, kid: to.kid, ctx: { ...lockedBesideContext(id) }, plaintext: padForBlob(kept) });
    if (!sealed.ok) {
      throw new Error("seal refused");
    }
    return sealed.sealed;
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one in-place re-seal holds the item key and the blobs it stored across its steps, so a refusal at any step deletes exactly those and no more.
  async #prepareFileIn(
    intent: LiveIntent,
    id: string,
    to: Target,
    moving: ReadonlySet<string>,
    tops: readonly string[],
    stored: string[],
  ): Promise<Prepared | { readonly code: LockCode }> {
    const plain = this.#seams.plain(id);
    const row = this.#stored(id);
    if (plain === undefined || row === undefined) {
      return { code: "not_found" };
    }
    const core = this.#ports.core;
    const made = core.itemKey();
    if (!made.ok) {
      return { code: "unavailable" };
    }
    const ik = made.ik;
    try {
      const wrapped = core.itemWrap({ lp: to.lp, account: this.#ports.account, lock: to.lock, kid: to.kid, item: id, ik });
      if (!wrapped.ok) {
        return { code: "invalid" };
      }
      const seal = (blob: string, plaintext: Uint8Array): Uint8Array => {
        const sealed = core.seal({ ik, lock: to.lock, item: id, kid: to.kid, ctx: { ...fileBlobContext(blob) }, plaintext });
        if (!sealed.ok) {
          throw new Error("seal refused");
        }
        return sealed.sealed;
      };
      const digests: Uint8Array[] = [];
      let size = 0;
      const pieces: string[] = [];
      for (const [index, old] of plain.pieces.entries()) {
        const bytes = await this.#seams.readBlob(intent, old);
        // the last piece is padded to a step (4 KiB times a power of two, at most a piece), so a small file's blob does not show its size
        const body = index === plain.pieces.length - 1 && bytes.length < FILE_PIECE_BYTES ? zeros(bytes, paddedLength(bytes.length)) : bytes;
        const put = await this.#store(intent, stored, (blob) => seal(blob, body));
        if (typeof put === "string") {
          return { code: put };
        }
        pieces.push(put.blob);
        digests.push(put.digest);
        size += put.length;
      }
      const extra = async (plaintext: Uint8Array | undefined): Promise<string | LockCode | undefined> => {
        if (plaintext === undefined) {
          return undefined;
        }
        const bytes = padForBlob(plaintext);
        const put = await this.#store(intent, stored, (next) => seal(next, bytes));
        return typeof put === "string" ? put : put.blob;
      };
      const words = await extra(plain.words && (await this.#seams.readBlob(intent, plain.words.blob)));
      const thumb = await extra(plain.thumb && (await this.#seams.readBlob(intent, plain.thumb.blob)));
      const kept = this.#seams.beside(id);
      for (const each of [words, thumb]) {
        if (each !== undefined && !stored.includes(each)) {
          return { code: each as LockCode };
        }
      }
      const parentFolder = this.#seams.folderOf(id);
      const parent = parentFolder !== undefined && moving.has(parentFolder) && !tops.includes(id) ? parentFolder : undefined;
      const { folder: _folder, path: _path, ...rest } = plain;
      const inner = {
        ...rest,
        pieces,
        ...(plain.words === undefined || words === undefined ? {} : { words: { ...plain.words, blob: words } }),
        ...(plain.thumb === undefined || thumb === undefined ? {} : { thumb: { ...plain.thumb, blob: thumb } }),
        ...(parent === undefined ? {} : { parent }),
        plainSize: plain.size,
        plainSha256: plain.sha256,
      };
      const innerSealed = core.seal({
        ik,
        lock: to.lock,
        item: id,
        kid: to.kid,
        ctx: { ...lockedInnerContext(id) },
        plaintext: encoder.encode(JSON.stringify(inner)),
      });
      if (!innerSealed.ok) {
        throw new Error("seal refused");
      }
      const beside = kept === undefined ? undefined : this.#besideSealed(id, to, ik, kept);
      // the sealed bytes the backend holds: each piece's padded, inner-sealed length (read back above), and the digest of the digests
      const joined = new Uint8Array(digests.length * 32);
      for (const [index, digest] of digests.entries()) {
        joined.set(digest, index * 32);
      }
      const record: LockedRecord = {
        v: 1,
        locked: { lock: to.info.lock, kid: to.info.kid, wrap: textOf(wrapped.wrap), sealed: textOf(innerSealed.sealed) },
        size,
        sha256: textOf(await sha256Of(joined)),
        pieces,
        ...(words === undefined ? {} : { words }),
        ...(thumb === undefined ? {} : { thumb }),
        at: plain.at,
      };
      const old = [...plain.pieces, ...(plain.words === undefined ? [] : [plain.words.blob]), ...(plain.thumb === undefined ? [] : [plain.thumb.blob])];
      return {
        id,
        kind: "file",
        base: row.version,
        plaintext: encodeLocked(record),
        columns: { bytes: record.size, class: "files" },
        old,
        isAsKept: () => sameBytes(this.#seams.beside(id), kept),
        ...(beside === undefined ? {} : { beside }),
        after: () => this.#seams.tellGone(id),
      };
    } finally {
      ik.fill(0);
    }
  }

  // --- Inside Locked: the device writes, the object keeps what it can't read ---

  /** A device's rewrite of a locked item's inner record (a rename or a place, a file's or a folder's): written as the next version, unread. Only an item that is already locked takes one. */
  async update(id: string, sealed: Uint8Array): Promise<LockResult> {
    const found = this.#locked(id);
    const info = this.info();
    if (found === undefined || info === undefined || sealed.length === 0 || found.record.locked.kid !== info.kid) {
      return refuse("not_found");
    }
    const intent = await this.#seams.intent();
    if (intent === undefined) {
      return refuse("no_keys");
    }
    const next: LockedRecord = { ...found.record, locked: { ...found.record.locked, sealed: textOf(sealed) } };
    const version = found.stored.synced ? found.stored.version + 1 : found.stored.version;
    const outer = this.#seams.keys.seal(this.#contextOf(found.stored.kind, id, version), encodeLocked(next));
    if (found.stored.kind === "folder") {
      this.#seams.rows.reviseFolder(id, version, outer);
    } else {
      this.#seams.rows.revised(id, version, outer);
    }
    await this.#seams.sync(intent, id);
    return { ok: true };
  }

  /**
   * Moves locked items to Trash (`at` set) or back (`at` undefined), writing only the outer form: `trashed` is in the envelope and never in `sealed`, so no key and no opening are
   * needed and the inner record, with its place, is untouched. All or nothing: every id must be a locked item that is (or is not) in Trash already, else `not_found`.
   */
  async trash(items: readonly string[], at: number | undefined): Promise<LockResult> {
    const found = items.map((id) => ({ id, found: this.#locked(id) }));
    if (found.some((each) => each.found === undefined || (each.found.record.trashed !== undefined) === (at !== undefined))) {
      return refuse("not_found");
    }
    const intent = await this.#seams.intent();
    if (intent === undefined) {
      return refuse("no_keys");
    }
    this.#seams.rows.atomic(() => {
      for (const each of found) {
        const held = each.found;
        if (held === undefined) {
          continue;
        }
        const { trashed: _trashed, ...rest } = held.record;
        const next: LockedRecord = at === undefined ? { ...rest, v: 1 } : { ...rest, v: 2, trashed: { at } };
        const version = held.stored.synced ? held.stored.version + 1 : held.stored.version;
        const outer = this.#seams.keys.seal(this.#contextOf(held.stored.kind, each.id, version), encodeLocked(next));
        if (held.stored.kind === "folder") {
          this.#seams.rows.reviseFolder(each.id, version, outer);
        } else {
          this.#seams.rows.revised(each.id, version, outer);
        }
        this.#seams.rows.setTrashed(each.id, at);
      }
    });
    for (const each of found) {
      await this.#seams.sync(intent, each.id);
    }
    return { ok: true };
  }

  /** The locked trash roots (by the outer form), for the empty of Locked's Trash and its sweep's mark. */
  trashedIds(): string[] {
    return this.#lockedIds().filter((id) => this.#locked(id)?.record.trashed !== undefined);
  }

  /**
   * A device makes a folder inside Locked: its record is written unread, after a `lock-put` that names it. The id is the device's (it wrapped the item key to it); one already used,
   * a lock with a different key id or no lock refuses.
   */
  async make(input: {
    readonly id: string;
    readonly wrap: Uint8Array;
    readonly sealed: Uint8Array;
    readonly statement: Uint8Array;
    readonly proved?: Uint8Array;
  }): Promise<LockResult> {
    const target = this.#target();
    if (target === undefined || !isFolderId(input.id) || this.#stored(input.id) !== undefined) {
      return REFUSED;
    }
    if (
      !this.#ports.verifyPut({
        statement: input.statement,
        lock: target.lock,
        kid: target.kid,
        items: [input.id],
        ...(input.proved === undefined ? {} : { proved: input.proved }),
      }).ok
    ) {
      this.#seams.log("lock.put_refused", { items: 1 });
      return REFUSED;
    }
    if (this.#lockedIds().length >= LOCKED_MAX) {
      return refuse("limit_reached");
    }
    const intent = await this.#seams.intent();
    if (intent === undefined || !this.#seams.keys.holds("files")) {
      return refuse("no_keys");
    }
    const at = this.#seams.now();
    const record: LockedRecord = {
      v: 1,
      locked: { lock: target.info.lock, kid: target.info.kid, wrap: textOf(input.wrap), sealed: textOf(input.sealed) },
      size: 0,
      sha256: await emptyDigest(),
      pieces: [],
      at,
    };
    this.#seams.rows.putFolder(input.id, at, this.#seams.keys.seal(folderContext(input.id, 1), encodeLocked(record)));
    await this.#seams.sync(intent, input.id);
    return { ok: true };
  }

  /**
   * A file a device sealed for Locked and uploaded (`file_put` with `locked`): its pieces are stored; this writes the record last. The statement must name this item; the id must be
   * unused; the stream must be whole pieces and a last one padded to a step. The object never sees what the pieces hold.
   */
  async keepUpload(input: {
    readonly id: string;
    readonly wrap: Uint8Array;
    readonly sealed: Uint8Array;
    readonly statement: Uint8Array;
    readonly total: number;
    readonly sha256: string;
    readonly pieces: readonly string[];
    /** The files one check put in together: the statement names all of them, and this one is among them. */
    readonly batch?: readonly string[];
    readonly proved?: Uint8Array;
  }): Promise<LockResult> {
    const target = this.#target();
    if (target === undefined || this.#stored(input.id) !== undefined || isFolderId(input.id)) {
      return REFUSED;
    }
    if (input.batch !== undefined && !input.batch.includes(input.id)) {
      return REFUSED;
    }
    if (
      !this.#ports.verifyPut({
        statement: input.statement,
        lock: target.lock,
        kid: target.kid,
        items: input.batch ?? [input.id],
        ...(input.proved === undefined ? {} : { proved: input.proved }),
      }).ok
    ) {
      this.#seams.log("lock.put_refused", { items: input.batch?.length ?? 1 });
      return REFUSED;
    }
    // The device pads and seals the pieces; the object can see only that the stream is whole pieces and a last one no longer than a piece.
    if (input.pieces.length === 0 || input.pieces.length !== Math.ceil(input.total / FILE_PIECE_BYTES)) {
      return REFUSED;
    }
    if (this.#lockedIds().length >= LOCKED_MAX) {
      return refuse("limit_reached");
    }
    const at = this.#seams.now();
    const record: LockedRecord = {
      v: 1,
      locked: { lock: target.info.lock, kid: target.info.kid, wrap: textOf(input.wrap), sealed: textOf(input.sealed) },
      size: input.total,
      sha256: input.sha256,
      pieces: [...input.pieces],
      at,
    };
    const sealed = this.#seams.keys.seal(fileContext(input.id, 1), encodeLocked(record));
    this.#seams.rows.putStored({ id: input.id, at, bytes: input.total, sealed, work: `upload:${input.id}`, class: "files" }, [...input.pieces]);
    this.#seams.rows.workEnded(`upload:${input.id}`);
    const intent = await this.#seams.intent();
    if (intent !== undefined) {
      await this.#seams.sync(intent, input.id);
    }
    return { ok: true };
  }

  /** The most a locked upload may take, for the desk to ask room for. */
  room(bytes: number): Promise<"ok" | "full" | "unavailable"> {
    return this.#seams.room(bytes);
  }

  /** Deletes locked items by id: the object needs no key, since the outer form names the blobs. Ids that are not locked are left to the desk's own delete. */
  async remove(items: readonly string[]): Promise<LockResult> {
    const intent = await this.#seams.intent();
    if (intent === undefined) {
      return refuse("no_keys");
    }
    for (const id of items) {
      const found = this.#locked(id);
      if (found === undefined) {
        return refuse("not_found");
      }
      const record = found.record;
      const blobs = blobsOf(record);
      const folder = found.stored.kind === "folder";
      if (!(await this.#seams.deleteRecord(intent, id, found.stored, folder ? "folder" : "file"))) {
        return refuse("unavailable");
      }
      if (folder) {
        this.#seams.rows.removeFolder(id);
      } else {
        this.#seams.rows.remove(id);
      }
      this.#seams.tellGone(id);
      await this.#seams.deleteBlobs(intent, blobs);
    }
    return { ok: true };
  }

  /** "Delete Locked folder": every locked item goes, and the lock's record with them, so a new lock can be made (a rotation: an old copy's key id and wrap are to a key no device holds). */
  async destroy(): Promise<LockResult> {
    const intent = await this.#seams.intent();
    if (intent === undefined) {
      return refuse("no_keys");
    }
    const removed = await this.remove(this.#lockedIds());
    if (!removed.ok) {
      return removed;
    }
    // The lock's record is not deleted but replaced by one that holds no lock, so a new lock is the record's next version (a deleted record's version can't be written again).
    const record = this.#seams.rows.get(LOCK_INFO_ID);
    if (record !== undefined) {
      const version = record.synced ? record.version + 1 : record.version;
      this.#seams.rows.revised(LOCK_INFO_ID, version, this.#seams.keys.seal(lockInfoContext(version), encoder.encode(JSON.stringify({ v: 1, none: true }))));
      await this.#seams.sync(intent, LOCK_INFO_ID);
    }
    this.endAll();
    return { ok: true };
  }

  // --- An opening: item keys for one piece of work ---

  /**
   * Takes an opening a device signed after the person's fresh check: the statement must be of a presence key of a full device, name this activation, this `request`, this lock and
   * these items, and be unexpired (`openReleases`); every release must open. Nothing opens otherwise. `request` is the id a `lock_open_request` went out under, which maps to the
   * work that asked while that ask waits (one id is one ask, never reused); any other id is its own work (a move out's id). The keys are held here for `work` and zeroed at `end(work)`, at the
   * statement's end (a timer, not only the next read) or when the keys of `files` are gone.
   */
  accept(request: string, statement: Uint8Array, releases: readonly { item: string; sealed: Uint8Array }[], proved?: Uint8Array): LockResult {
    const work = this.#requests.get(request) ?? request;
    const info = this.info();
    const lock = info === undefined ? undefined : b64(info.lock);
    const kid = info === undefined ? undefined : b64(info.kid);
    if (info === undefined || lock === undefined || kid === undefined || releases.length === 0) {
      return REFUSED;
    }
    const opened = this.#ports.openReleases({ statement, lock, kid, work: request, releases, ...(proved === undefined ? {} : { proved }) });
    if (!opened.ok) {
      this.#seams.log("lock.open_refused", { items: releases.length });
      return REFUSED;
    }
    this.end(work);
    const exp = Math.min(this.#seams.now() + OPEN_MAX_MS, opened.exp);
    const timer = setTimeout(() => this.end(work), Math.max(0, exp - this.#seams.now()) + 1);
    this.#opened.set(work, { exp, keys: new Map(opened.keys.map((key) => [key.item, key.ik])), timer });
    this.#seams.log("lock.opened", { items: opened.keys.length });
    return { ok: true };
  }

  /** Takes the opening a device signed for a request that is waiting now; an id no ask waits under (a late answer, a replay, any other id) opens and holds nothing. */
  acceptAsked(request: string, statement: Uint8Array, releases: readonly { item: string; sealed: Uint8Array }[], proved?: Uint8Array): LockResult {
    return this.#requests.has(request) ? this.accept(request, statement, releases, proved) : REFUSED;
  }

  /** Begins a move out under `opId`, which may not be a waiting request's id (it would open that request's work) nor a move already begun; false then. */
  beginMove(opId: string): boolean {
    if (this.#requests.has(opId) || this.#moves.has(opId) || this.#asks.has(opId) || this.#opened.has(opId)) {
      return false;
    }
    this.#moves.add(opId);
    return true;
  }

  /** Takes a move out's opening under its own begun `opId`; any other id opens nothing. */
  acceptMove(opId: string, statement: Uint8Array, releases: readonly { item: string; sealed: Uint8Array }[], proved?: Uint8Array): LockResult {
    return this.#moves.has(opId) ? this.accept(opId, statement, releases, proved) : REFUSED;
  }

  /** A move out is done or refused: its opening ends and its id is free. */
  endMove(opId: string): void {
    this.#moves.delete(opId);
    this.end(opId);
  }

  /**
   * Asks the person's devices to open Locked for `work` and waits for the answer, up to `waitMs`: `opened` once a device's opening is accepted, `declined` when one says not
   * now, `none` when none answers or no lock is set up, `limit` once ten requests were asked today. The words of the card are the app's, with the person's own last message quoted;
   * never the model's.
   */
  ask(work: string, said: string | undefined, tell: (frame: ServerFrame) => void, waitMs: number): Promise<"opened" | "declined" | "none" | "limit"> {
    if (this.info() === undefined || this.#asks.has(work)) {
      return Promise.resolve("none");
    }
    if (!this.#seams.opening()) {
      return Promise.resolve("limit");
    }
    return new Promise((resolve) => {
      const request = drawId();
      const timer = setTimeout(() => finish("none"), waitMs);
      const finish = (answer: "opened" | "declined" | "none"): void => {
        clearTimeout(timer);
        this.#asks.delete(work);
        this.#requests.delete(request);
        resolve(answer);
      };
      this.#asks.set(work, { request, answer: finish });
      this.#requests.set(request, work);
      tell({ type: "lock_open_request", request, ...(said === undefined ? {} : { said: said.slice(0, 2000) }) });
    });
  }

  /** A device answered a request: its opening was accepted, or the person said not now. An id no ask waits under is ignored. */
  answered(request: string, answer: "opened" | "declined"): void {
    const work = this.#requests.get(request);
    const ask = work === undefined ? undefined : this.#asks.get(work);
    if (ask?.request === request) {
      ask.answer(answer);
    }
  }

  /** The item key an opening for `work` released for `item`, while the opening lasts; none for any other work. */
  keyFor(work: string, item: string): Uint8Array | undefined {
    const opening = this.#opened.get(work);
    if (opening === undefined) {
      return undefined;
    }
    if (this.#seams.now() > opening.exp) {
      this.end(work);
      return undefined;
    }
    return opening.keys.get(item);
  }

  /** The ids an opening for `work` released keys for, while it lasts. */
  keysOf(work: string): string[] {
    const opening = this.#opened.get(work);
    if (opening !== undefined && this.#seams.now() > opening.exp) {
      this.end(work);
      return [];
    }
    return [...(opening?.keys.keys() ?? [])];
  }

  /** The turn's end (or the object going to sleep): every key of `work` is zeroed and forgotten. */
  end(work: string): void {
    const opening = this.#opened.get(work);
    if (opening === undefined) {
      return;
    }
    clearTimeout(opening.timer);
    for (const key of opening.keys.values()) {
      key.fill(0);
    }
    this.#opened.delete(work);
  }

  /** Every opening ends now. */
  endAll(): void {
    for (const work of [...this.#opened.keys()]) {
      this.end(work);
    }
  }

  /** Ends every opening that has passed its end, or whose `files` key is no longer held (called when keys change; a timer also ends each at its end). */
  sweep(): void {
    const keyed = this.#seams.keys.holds("files");
    for (const [work, opening] of [...this.#opened]) {
      if (!keyed || this.#seams.now() > opening.exp) {
        this.end(work);
      }
    }
  }

  /** Whether any opening is held now (a test and the object's sleep read it). */
  holding(): number {
    return this.#opened.size;
  }

  // --- Reading during an opening: what the keys released for one `work` open, for that work's commands alone ---

  /** One released item's inner record, opened with its key and read as a name and a place; undefined for one that does not open or read. Never kept. */
  #innerOf(work: string, id: string, target: Target): InnerNode | undefined {
    const found = this.#locked(id);
    const ik = this.keyFor(work, id);
    const sealed = found === undefined ? undefined : b64(found.record.locked.sealed);
    if (found === undefined || ik === undefined || sealed === undefined) {
      return undefined;
    }
    const opened = this.#ports.core.open({ ik, lock: target.lock, item: id, kid: target.kid, ctx: { ...lockedInnerContext(id) }, sealed });
    if (!opened.ok) {
      return undefined;
    }
    try {
      const inner = JSON.parse(new TextDecoder().decode(opened.plaintext)) as Inner;
      return typeof inner.name === "string"
        ? { name: inner.name, parent: typeof inner.parent === "string" ? inner.parent : undefined, inner, outer: found.record }
        : undefined;
    } catch {
      // a record that does not read is not shown
      return undefined;
    }
  }

  /** The inner records an opening for `work` released and that read as a name and a place. */
  #innerNodes(work: string, target: Target): Map<string, InnerNode> {
    const nodes = new Map<string, InnerNode>();
    for (const id of this.keysOf(work)) {
      const node = this.#innerOf(work, id, target);
      if (node !== undefined) {
        nodes.set(id, node);
      }
    }
    return nodes;
  }

  /**
   * The files an opening for `work` released, each as the record it would come out as and its place inside Locked (`Locked/Trips/a.txt`); nothing for any other work. A node
   * whose parent was not released sits at the top, as a name is never guessed. Read only here: the sealed inner records open with the released keys and are not kept.
   */
  opened(work: string): { readonly id: string; readonly record: FileRecord; readonly path: string }[] {
    const target = this.#target();
    if (target === undefined) {
      return [];
    }
    const nodes = this.#innerNodes(work, target);
    const pathOf = (id: string): string => {
      const names: string[] = [];
      for (let at = nodes.get(id)?.parent, hops = 0; at !== undefined && hops < 64; hops++) {
        const node = nodes.get(at);
        if (node === undefined) {
          break;
        }
        names.unshift(node.name);
        at = node.parent;
      }
      return ["Locked", ...names].join("/");
    };
    const out: { id: string; record: FileRecord; path: string }[] = [];
    for (const [id, node] of nodes) {
      if (isFolderId(id) || typeof node.inner.plainSize !== "number" || typeof node.inner.plainSha256 !== "string") {
        continue;
      }
      const { plainSize, plainSha256, parent: _parent, pieceIds: _ids, pieceBytes: _bytes, ...rest } = node.inner as Record<string, unknown>;
      const record = fileRecordSchema.safeParse({ ...rest, v: 2, pieces: node.outer.pieces, size: plainSize, sha256: plainSha256 });
      if (record.success) {
        out.push({ id, record: record.data, path: pathOf(id) });
      }
    }
    return out;
  }

  /** The words of a released file, from code point `from`, at most `max`, and how many there are; undefined when the work has no key for it or it has none. */
  async readWords(work: string, id: string, from: number, max: number): Promise<{ readonly text: string; readonly total: number } | undefined> {
    const target = this.#target();
    const found = this.#locked(id);
    const ik = this.keyFor(work, id);
    const blob = found?.record.words;
    const intent = await this.#seams.intent();
    if (target === undefined || found === undefined || ik === undefined || blob === undefined || intent === undefined) {
      return undefined;
    }
    const opened = this.#ports.core.open({
      ik,
      lock: target.lock,
      item: id,
      kid: target.kid,
      ctx: { ...fileBlobContext(blob) },
      sealed: await this.#seams.readBlob(intent, blob),
    });
    const plain = opened.ok ? unpadFromBlob(opened.plaintext) : undefined;
    if (plain === undefined) {
      return undefined;
    }
    const points = [...new TextDecoder().decode(plain)];
    return { text: points.slice(Math.max(0, from), Math.max(0, from) + Math.max(0, max)).join(""), total: points.length };
  }

  // --- A move out: the keys an opening released open the inner layer, and the bytes are sealed under `files` alone again ---

  /**
   * Moves locked items (and, for a folder, everything the opening released beneath it) back to the person's own folder `to`. The device opened Locked for `work` (the move's id) after a
   * fresh check and released each item's key; the object opens each inner layer, checks it against the outer record, stores plain blobs and reads them back, then swaps every record
   * in one transaction and notes the locked blobs to be deleted. Without the release nothing moves; a refusal at any item leaves every item locked.
   */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one move holds its checks, the blobs it stored and its journal marks across steps, so a refusal at any step undoes exactly those.
  async moveOut(work: string, items: readonly string[], to: string | undefined): Promise<LockResult> {
    const target = this.#target();
    if (target === undefined) {
      return REFUSED;
    }
    const intent = await this.#seams.intent();
    if (intent === undefined || !this.#seams.keys.holds("files")) {
      return refuse("no_keys");
    }
    for (const id of items) {
      if (this.#locked(id) === undefined) {
        return refuse("not_found");
      }
      if (this.keyFor(work, id) === undefined) {
        return REFUSED;
      }
    }
    // what each released item says of itself, and so which nodes come out with a folder
    const inners = new Map<string, Inner>();
    for (const id of this.keysOf(work)) {
      const found = this.#locked(id);
      const ik = this.keyFor(work, id);
      const sealed = found === undefined ? undefined : b64(found.record.locked.sealed);
      const opened =
        found === undefined || ik === undefined || sealed === undefined
          ? undefined
          : this.#ports.core.open({ ik, lock: target.lock, item: id, kid: target.kid, ctx: { ...lockedInnerContext(id) }, sealed });
      if (opened === undefined || !opened.ok) {
        if (items.includes(id)) {
          return REFUSED;
        }
        continue;
      }
      try {
        inners.set(id, JSON.parse(new TextDecoder().decode(opened.plaintext)) as Inner);
      } catch {
        if (items.includes(id)) {
          return REFUSED;
        }
      }
    }
    // A folder's children are named only inside their seals, so the object can't tell which locked item sits under it unless it can read every one: a folder comes out only
    // when the opening released a key that opened every item in Locked, so no child is left behind locked with a parent that is gone.
    if (items.some((id) => isFolderId(id)) && this.#lockedIds().some((id) => !inners.has(id))) {
      return REFUSED;
    }
    const members = new Set(items);
    for (let grew = true; grew; ) {
      grew = false;
      for (const [id, inner] of inners) {
        if (!members.has(id) && typeof inner.parent === "string" && members.has(inner.parent)) {
          members.add(id);
          grew = true;
        }
      }
    }
    if (members.size > MOVE_MAX) {
      return refuse("limit_reached");
    }
    const order = [...members].sort((a, b) => Number(isFolderId(b)) - Number(isFolderId(a)));
    // a folder coming out to the top may not take Locked's own name
    const used = new Set<string>(to === undefined && items.some((id) => isFolderId(id)) ? [RESERVED_FOLDER] : []);
    const stored: string[] = [];
    try {
      const prepared: Prepared[] = [];
      for (const id of order) {
        const inner = inners.get(id);
        const ik = this.keyFor(work, id);
        const found = this.#locked(id);
        if (inner === undefined || ik === undefined || found === undefined) {
          await this.#seams.deleteBlobs(intent, stored);
          return REFUSED;
        }
        const top = items.includes(id);
        if (typeof inner.name !== "string") {
          await this.#seams.deleteBlobs(intent, stored);
          return REFUSED;
        }
        const named = top ? this.#seams.place(to, inner.name) : { ok: true as const, name: inner.name };
        if (!named.ok) {
          await this.#seams.deleteBlobs(intent, stored);
          return named;
        }
        const name = top ? this.#unique(named.name, used) : named.name;
        const parent = !top && typeof inner.parent === "string" ? inner.parent : to;
        const made =
          found.stored.kind === "folder"
            ? this.#prepareFolderOut(id, found.stored, inner, name, parent)
            : await this.#prepareFileOut(intent, id, found, inner, ik, target, name, parent, stored);
        if (!("id" in made)) {
          await this.#seams.deleteBlobs(intent, stored);
          return refuse(made.code);
        }
        prepared.push(made);
      }
      return await this.#commit(intent, prepared, stored);
    } catch (error) {
      await this.#seams.deleteBlobs(intent, stored).catch(() => undefined);
      throw error;
    }
  }

  /** A name no other item moved out together took: a clash gets " (2)", " (3)", as the Drive's own cleaning does. */
  #unique(name: string, used: Set<string>): string {
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const tail = dot > 0 ? name.slice(dot) : "";
    let next = name;
    for (let count = 2; used.has(foldName(next)); count++) {
      next = `${stem} (${count})${tail}`;
    }
    used.add(foldName(next));
    return next;
  }

  #prepareFolderOut(id: string, stored: Stored, inner: Inner, name: string, parent: string | undefined): Prepared | { readonly code: LockCode } {
    const now = this.#seams.now();
    let plaintext: Uint8Array;
    try {
      plaintext = encodeFolderRecord({
        v: 1,
        name,
        ...(parent === undefined ? {} : { parent }),
        at: typeof inner.at === "number" ? inner.at : now,
        changed: now,
      });
    } catch {
      return { code: "invalid" };
    }
    return { id, kind: "folder", base: stored.version, plaintext, columns: undefined, old: [], after: () => this.#seams.tellFolder(id) };
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one in-place re-seal holds the item key and the blobs it stored across its steps, so a refusal at any step deletes exactly those and no more.
  async #prepareFileOut(
    intent: LiveIntent,
    id: string,
    found: { readonly stored: Stored; readonly record: LockedRecord },
    inner: Inner,
    ik: Uint8Array,
    target: { readonly lock: Uint8Array; readonly kid: Uint8Array },
    name: string,
    parent: string | undefined,
    stored: string[],
  ): Promise<Prepared | { readonly code: LockCode }> {
    const core = this.#ports.core;
    const outer = found.record;
    // The inner record names what the device meant; the outer record names what is stored. They must agree, or a forged inner could point a move at another item's blobs.
    const innerPieces = Array.isArray(inner.pieces) ? inner.pieces : [];
    const pieceIds = Array.isArray(inner.pieceIds) ? (inner.pieceIds as unknown[]) : undefined;
    if (
      (pieceIds === undefined
        ? innerPieces.length !== outer.pieces.length || innerPieces.some((piece, index) => !sameText(piece, outer.pieces[index]))
        : pieceIds.length !== outer.pieces.length || pieceIds.some((piece) => typeof piece !== "string")) ||
      (outer.words === undefined) !== (inner.words === undefined) ||
      (outer.words !== undefined && !sameText(inner.words?.blob, outer.words)) ||
      (outer.thumb === undefined) !== (inner.thumb === undefined) ||
      (outer.thumb !== undefined && !sameText(inner.thumb?.blob, outer.thumb)) ||
      typeof inner.plainSize !== "number" ||
      !Number.isInteger(inner.plainSize) ||
      inner.plainSize < 0 ||
      typeof inner.plainSha256 !== "string"
    ) {
      return { code: "invalid" };
    }
    const plainSize = inner.plainSize;
    const pieceBytes =
      typeof inner.pieceBytes === "number" && Number.isInteger(inner.pieceBytes) && inner.pieceBytes > 0 && inner.pieceBytes <= FILE_PIECE_BYTES
        ? inner.pieceBytes
        : FILE_PIECE_BYTES;
    const newPieces: string[] = [];
    const hash = createHash("sha256");
    let total = 0;
    for (const [index, old] of outer.pieces.entries()) {
      const bytes = await this.#seams.readBlob(intent, old);
      const ctxId = pieceIds === undefined ? old : (pieceIds[index] as string);
      const opened = core.open({ ik, lock: target.lock, item: id, kid: target.kid, ctx: { ...fileBlobContext(ctxId) }, sealed: bytes });
      if (!opened.ok) {
        return { code: "invalid" };
      }
      // every piece but the last is a whole piece; the last is padded to a step and cut back to what the record says
      const last = index === outer.pieces.length - 1;
      const keep = last ? plainSize - index * pieceBytes : pieceBytes;
      if (keep < 0 || opened.plaintext.length < keep || (last ? opened.plaintext.length !== paddedLength(keep) : opened.plaintext.length !== pieceBytes)) {
        return { code: "invalid" };
      }
      const body = opened.plaintext.subarray(0, keep);
      hash.update(body);
      total += body.length;
      const put = await this.#store(intent, stored, () => body);
      if (typeof put === "string") {
        return { code: put };
      }
      newPieces.push(put.blob);
    }
    if (total !== plainSize || textOf(new Uint8Array(hash.digest())) !== inner.plainSha256) {
      return { code: "invalid" };
    }
    const reseal = async (
      old: string | undefined,
      meta: { readonly blob?: unknown } | undefined,
    ): Promise<{ readonly blob: string } | undefined | LockCode> => {
      if (old === undefined || meta === undefined) {
        return undefined;
      }
      const opened = core.open({
        ik,
        lock: target.lock,
        item: id,
        kid: target.kid,
        ctx: { ...fileBlobContext(old) },
        sealed: await this.#seams.readBlob(intent, old),
      });
      const plain = opened.ok ? unpadFromBlob(opened.plaintext) : undefined;
      if (plain === undefined) {
        return "invalid";
      }
      const put = await this.#store(intent, stored, () => plain);
      return typeof put === "string" ? put : { blob: put.blob };
    };
    const words = await reseal(outer.words, inner.words);
    const thumb = await reseal(outer.thumb, inner.thumb);
    if (typeof words === "string" || typeof thumb === "string") {
      return { code: (typeof words === "string" ? words : thumb) as LockCode };
    }
    const kept = this.#seams.rows.beside(id);
    const opened =
      kept === undefined ? undefined : core.open({ ik, lock: target.lock, item: id, kid: target.kid, ctx: { ...lockedBesideContext(id) }, sealed: kept });
    // One that does not open was left by an earlier stay in Locked, under a key that is gone: nothing of it can come back.
    const beside = opened?.ok === true ? unpadFromBlob(opened.plaintext) : undefined;
    const { plainSize: _size, plainSha256: _digest, parent: _parent, pieceIds: _ids, pieceBytes: _bytes, ...rest } = inner as Record<string, unknown>;
    const out = {
      ...rest,
      v: 2,
      name,
      pieces: newPieces,
      size: plainSize,
      sha256: inner.plainSha256,
      ...(words === undefined ? {} : { words: { ...(inner.words as object), blob: words.blob } }),
      ...(thumb === undefined ? {} : { thumb: { ...(inner.thumb as object), blob: thumb.blob } }),
      ...(parent === undefined ? {} : { folder: parent }),
      changed: this.#seams.now(),
    };
    // The device wrote the inner record: it must read as a file's record before it is kept as one.
    const checked = fileRecordSchema.safeParse(out);
    if (!checked.success) {
      return { code: "invalid" };
    }
    const record = checked.data;
    return {
      id,
      kind: "file",
      base: found.stored.version,
      plaintext: encoder.encode(JSON.stringify(record)),
      columns: { bytes: record.size, class: classOfMedia(record.media) },
      old: blobsOf(outer),
      after: () => this.#seams.tellFile(id, record, beside),
    };
  }
}
