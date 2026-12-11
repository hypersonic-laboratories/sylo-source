// A device adds a file to the Drive (client protocol, capability `drive_folders`): `file_put` parts of at most 64 KiB, cut into the Drive's 1 MiB pieces as they come,
// each sealed and stored as it completes, then the record last (rule 772's order). The object never holds more than one piece and one part, checks the whole file's
// SHA-256 at the end, and lets an upload that goes quiet for two minutes go, deleting its pieces. The bytes are kept as sent: no conversion.
// With `drive_big_files` a file may be up to 5 GiB: each stored piece is told to the device (`file_put_ack`), which keeps only a few MiB sent beyond it, and `admit` ends an upload
// that sends more than the window allows before its frames are queued, so a fast or hostile device never piles a file up in the object.
import { createHash } from "node:crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { LockedUpload } from "@sylo/protocol/client/drive-locked";
import type { FilePutFrame } from "@sylo/protocol/client/files";
import {
  FILE_PART_BYTES,
  FILE_PIECE_BYTES,
  fileNameOf,
  MAX_DRIVE_FILE_BYTES,
  MAX_FILE_BYTES,
  MAX_OPEN_UPLOADS,
  UPLOAD_ADMIT_BYTES,
} from "@sylo/protocol/client/files";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { drawId } from "../ids.ts";
import type { LiveIntent } from "../sylo-keys.ts";
import { HEAD_BYTES, kindOfUpload } from "./upload-media.ts";

/** How long an upload may go without a part before it is let go and its pieces deleted (rule 552). */
export const UPLOAD_IDLE_MS = 120_000;
/** How many finished uploads are remembered, to answer a part sent again after the answer was lost. */
const REMEMBERED = 50;
/** How long an upload the window ended keeps its entry, so frames already on the wire are dropped. */
const ENDED_FLOW_MS = 60_000;

type Code = "no_keys" | "busy" | "unavailable" | "not_found" | "full" | "invalid" | "limit_reached";

/** What the desk lends an upload: keys, the backend, the tree and the record. */
export interface UploadHost {
  now(): number;
  /** A live intent naming `files` for this connection: its own grant for a browser, a device's sub-intent else; none when no key came in time. */
  intent(socket: WebSocket): Promise<LiveIntent | undefined>;
  /** Whether the connection speaks `drive_big_files`: a file past `MAX_FILE_BYTES`, acks, and the admission window. */
  bigFiles(socket: WebSocket): boolean;
  /** Whether a file of `total` bytes would be kept, asked once before the first part is taken. */
  room(total: number, name: string): Promise<"ok" | "full" | "unavailable">;
  /** The folder an upload names, checked before it begins: `not_found` for one no folder has, `limit_reached` for one that is full. */
  folderOk(folder: string | undefined): "ok" | "not_found" | "limit_reached";
  /** Seals and stores one blob, noted as pending first so a crash leaves it to be found and deleted. */
  putBlob(intent: LiveIntent, id: string, plaintext: Uint8Array): Promise<"ok" | "full" | "unavailable">;
  /** Deletes blobs stored for an upload that did not finish. */
  dropBlobs(intent: LiveIntent, ids: readonly string[]): Promise<void>;
  /** Writes the record last and tells the devices. */
  keep(
    intent: LiveIntent,
    done: UploadDone,
    socket: WebSocket,
  ): Promise<{ readonly ok: true; readonly id: string; readonly name: string } | { readonly ok: false; readonly code: Code }>;
  /** With a locked upload: writes its record last (the pieces are already stored and are sealed for Locked on the device; nothing here reads them). */
  keepLocked(
    intent: LiveIntent,
    done: { readonly locked: LockedUpload; readonly total: number; readonly sha256: string; readonly pieces: readonly string[] },
    socket: WebSocket,
  ): Promise<{ readonly ok: true; readonly id: string } | { readonly ok: false; readonly code: Code }>;
  sendTo(socket: WebSocket, frame: ServerFrame): void;
  log(event: "files.upload", fields: Record<string, string | number>): void;
  failed(error: unknown): void;
  /** How long an upload may go without a part before it is let go; `UPLOAD_IDLE_MS` without it. */
  readonly idleMs?: number;
}

/** What an upload came to, for the desk to write as a record. */
export interface UploadDone {
  readonly name: string;
  readonly folder: string | undefined;
  readonly media: string;
  readonly size: number;
  readonly sha256: string;
  readonly pieces: readonly string[];
  readonly words: { readonly blob: string; readonly chars: number; readonly cut: boolean } | undefined;
  readonly details: { readonly w?: number; readonly h?: number; readonly taken?: number; readonly pages?: number };
}

interface Open {
  readonly opId: string;
  readonly socket: WebSocket;
  readonly intent: LiveIntent;
  readonly total: number;
  /** The whole's SHA-256: from part 1, or from the last part when part 1 had none (`drive_big_files`). */
  sha256: string | undefined;
  readonly name: string;
  readonly folder: string | undefined;
  /** Set for an upload already sealed for Locked: its name, folder and details are inside the seal, none is read here. */
  readonly locked: LockedUpload | undefined;
  readonly reported: {
    readonly w?: number | undefined;
    readonly h?: number | undefined;
    readonly taken?: number | undefined;
    readonly pages?: number | undefined;
  };
  readonly parts: number;
  next: number;
  received: number;
  chunks: Uint8Array[];
  buffered: number;
  readonly pieces: string[];
  head: Uint8Array;
  whole: Uint8Array | undefined;
  readonly hash: ReturnType<typeof createHash>;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Set once the record write has begun: from then the pieces belong to the record, and a close or an idle timer must not delete them. */
  committing: boolean;
  /** A part is being stored: the idle timer waits for it, so a slow backend never lets go of pieces a write is still adding to. */
  busy: boolean;
  /** Bytes sealed and stored so far: what `file_put_ack` tells. */
  stored: number;
  /** Ended by `admit` (the window was passed): a piece a store still in flight finishes is deleted, and nothing more is said to the device. */
  dead: boolean;
}

/** What `admit` knows of an upload on a connection that speaks `drive_big_files`: the data bytes admitted before the queue and the ones stored since. */
interface Flow {
  readonly socket: WebSocket;
  admitted: number;
  stored: number;
  ended: boolean;
}

/** The earliest date a photo is believed to have been taken (1990-01-01), and a day: a date later than now plus a day is dropped. */
const MIN_TAKEN = 631_152_000_000;
const DAY_MS = 86_400_000;

export class UploadDesk {
  readonly #host: UploadHost;
  readonly #open = new Map<string, Open>();
  /** The answer to each finished upload, by connection and `opId`, so a part sent again after a lost answer is answered as it was. */
  readonly #answered = new Map<string, ServerFrame>();
  readonly #sockets = new WeakMap<WebSocket, number>();
  #nextSocket = 1;
  /** Uploads' admission windows, by connection and `opId`. */
  readonly #flows = new Map<string, Flow>();
  /** The most data bytes ever admitted and not yet stored on one upload, for the test that proves a device cannot pile a file up in the queue. */
  peakAdmitted = 0;
  /** The most bytes ever held at once for uploads (their chunks not yet cut into a piece), for the test that proves a file is never held whole. */
  peakHeld = 0;

  constructor(host: UploadHost) {
    this.#host = host;
  }

  /** How many uploads are open on a connection. */
  #count(socket: WebSocket): number {
    return [...this.#open.values()].filter((each) => each.socket === socket).length;
  }

  #key(socket: WebSocket, opId: string): string {
    let id = this.#sockets.get(socket);
    if (id === undefined) {
      id = this.#nextSocket;
      this.#nextSocket += 1;
      this.#sockets.set(socket, id);
    }
    return `${id}:${opId}`;
  }

  /**
   * Called for each `file_put` as it arrives, before it is queued (capability `drive_big_files`): false when the frame is to be dropped. A device keeps at most four MiB
   * sent beyond the last `stored` it was told; past `UPLOAD_ADMIT_BYTES` unstored the upload ends `busy` and its pieces are deleted, so the queue never holds more.
   */
  admit(socket: WebSocket, frame: FilePutFrame): boolean {
    if (!this.#host.bigFiles(socket)) {
      return true;
    }
    const key = this.#key(socket, frame.opId);
    let flow = this.#flows.get(key);
    if (frame.part === 1) {
      // a fourth upload is refused `busy` by `put`; it gets no window of its own
      const open = [...this.#flows.values()].filter((each) => each.socket === socket && !each.ended).length;
      if (open >= MAX_OPEN_UPLOADS && flow === undefined) {
        return true;
      }
      flow = { socket, admitted: 0, stored: 0, ended: false };
      this.#flows.set(key, flow);
    }
    if (flow === undefined) {
      // a later part of an upload nothing knows is dropped before the queue; one of a finished upload is answered again by `put`
      return this.#answered.has(key);
    }
    if (flow.ended) {
      return false;
    }
    const admitted = flow.admitted + Math.floor((frame.data.length * 3) / 4);
    if (admitted - flow.stored <= UPLOAD_ADMIT_BYTES) {
      flow.admitted = admitted;
      this.peakAdmitted = Math.max(this.peakAdmitted, admitted - flow.stored);
      return true;
    }
    flow.ended = true;
    // late frames of an ended upload are dropped for a minute, then its entry goes
    setTimeout(() => {
      if (this.#flows.get(key) === flow) {
        this.#flows.delete(key);
      }
    }, ENDED_FLOW_MS);
    this.#endBusy(key, socket, frame.opId).catch((error: unknown) => this.#host.failed(error));
    return false;
  }

  /** An upload that sent past its window: told `busy` once, its pieces deleted. */
  async #endBusy(key: string, socket: WebSocket, opId: string): Promise<void> {
    const open = this.#open.get(key);
    this.#refuse(socket, opId, "busy");
    this.#remember(key, { type: "files_result", opId, outcome: "refused", code: "busy" });
    if (open !== undefined) {
      open.dead = true;
      await this.#drop(key, open);
    }
  }

  /** Takes one part. Frames of a connection are handed here in order, one at a time. */
  async put(socket: WebSocket, frame: FilePutFrame): Promise<void> {
    const key = this.#key(socket, frame.opId);
    if (this.#flows.get(key)?.ended === true) {
      return;
    }
    const before = this.#answered.get(key);
    if (before !== undefined) {
      this.#host.sendTo(socket, before);
      return;
    }
    try {
      const refusal = frame.part === 1 ? await this.#begin(socket, frame, key) : undefined;
      if (refusal !== undefined) {
        return void this.#refuse(socket, frame.opId, refusal);
      }
      const held = this.#open.get(key);
      if (held === undefined) {
        return void this.#refuse(socket, frame.opId, "unavailable");
      }
      const outcome = await this.#take(held, frame);
      if (outcome !== undefined && !held.dead) {
        await this.#drop(key, held);
        this.#refuse(socket, frame.opId, outcome);
      }
    } catch (error) {
      this.#host.failed(error);
      const held = this.#open.get(key);
      if (held !== undefined) {
        await this.#drop(key, held);
      }
      if (this.#flows.get(key)?.ended !== true) {
        this.#refuse(socket, frame.opId, "unavailable");
      }
    }
  }

  async #begin(socket: WebSocket, frame: FilePutFrame, key: string): Promise<Code | undefined> {
    const again = this.#open.get(key);
    if (again !== undefined) {
      await this.#drop(key, again, true);
    }
    if (this.#count(socket) >= MAX_OPEN_UPLOADS) {
      return "busy";
    }
    const total = frame.total as number;
    const name = fileNameOf(frame.name as string);
    // past `MAX_FILE_BYTES` only a connection that speaks `drive_big_files` uploads (it is also the only one the frame schema lets name it), and never a locked file, sealed whole on the device
    const most = this.#host.bigFiles(socket) && frame.locked === undefined ? MAX_DRIVE_FILE_BYTES : MAX_FILE_BYTES;
    if (name === undefined || total > most) {
      return "invalid";
    }
    const folderCheck = frame.locked === undefined ? this.#host.folderOk(frame.folder) : "ok";
    if (folderCheck !== "ok") {
      return folderCheck;
    }
    const room = await this.#host.room(total, name);
    if (room !== "ok") {
      return room;
    }
    // the key is asked for exactly as a device's read asks (rule 103); with none in time the device retries when keys come
    const intent = await this.#host.intent(socket);
    if (intent === undefined) {
      return "no_keys";
    }
    const open: Open = {
      opId: frame.opId,
      socket,
      intent,
      total,
      sha256: frame.sha256,
      name,
      folder: frame.folder,
      locked: frame.locked,
      reported: { w: frame.w, h: frame.h, taken: frame.taken, pages: frame.pages },
      parts: frame.parts,
      next: 1,
      received: 0,
      chunks: [],
      buffered: 0,
      pieces: [],
      head: new Uint8Array(0),
      whole: undefined,
      hash: createHash("sha256"),
      timer: undefined,
      committing: false,
      busy: false,
      stored: 0,
      dead: false,
    };
    this.#open.set(key, open);
    this.#arm(key, open);
    return undefined;
  }

  #arm(key: string, open: Open): void {
    if (open.timer !== undefined) {
      clearTimeout(open.timer);
    }
    open.timer = setTimeout(() => {
      this.#letGo(key, open).catch((error: unknown) => this.#host.failed(error));
    }, this.#host.idleMs ?? UPLOAD_IDLE_MS);
  }

  /** An upload that went quiet: its pieces are deleted and the device is told. */
  async #letGo(key: string, open: Open): Promise<void> {
    if (this.#open.get(key) !== open || open.committing) {
      return;
    }
    if (open.busy) {
      this.#arm(key, open);
      return;
    }
    await this.#drop(key, open);
    this.#refuse(open.socket, open.opId, "unavailable");
    this.#host.log("files.upload", { outcome: "let_go", pieces: open.pieces.length });
  }

  async #take(open: Open, frame: FilePutFrame): Promise<Code | undefined> {
    const key = this.#key(open.socket, open.opId);
    this.#arm(key, open);
    open.busy = true;
    try {
      return await this.#store(open, key, frame);
    } finally {
      open.busy = false;
      if (this.#open.get(key) === open) {
        this.#arm(key, open);
      }
    }
  }

  async #store(open: Open, key: string, frame: FilePutFrame): Promise<Code | undefined> {
    if (frame.part !== open.next || frame.parts !== open.parts) {
      return "unavailable";
    }
    const bytes = decodeBase64url(frame.data);
    const last = frame.part === open.parts;
    if (frame.part > 1 && frame.sha256 !== undefined) {
      // on the last part only when part 1 had none: a second say-so is a mismatch, not a choice
      if (open.sha256 !== undefined) {
        return "invalid";
      }
      open.sha256 = frame.sha256;
    }
    const expected = last ? open.total - FILE_PART_BYTES * (open.parts - 1) : FILE_PART_BYTES;
    if (bytes === undefined || bytes.length !== Math.max(0, expected) || open.received + bytes.length > open.total) {
      return "unavailable";
    }
    open.next += 1;
    open.received += bytes.length;
    open.hash.update(bytes);
    if (open.head.length < HEAD_BYTES) {
      const joined = new Uint8Array(Math.min(HEAD_BYTES, open.head.length + bytes.length));
      joined.set(open.head);
      joined.set(bytes.subarray(0, joined.length - open.head.length), open.head.length);
      open.head = joined;
    }
    open.chunks.push(bytes);
    open.buffered += bytes.length;
    this.peakHeld = Math.max(this.peakHeld, this.#heldNow());
    while (open.buffered >= FILE_PIECE_BYTES) {
      const code = await this.#cut(open, FILE_PIECE_BYTES);
      if (code !== undefined) {
        return code;
      }
    }
    return last ? this.#finish(open, key) : undefined;
  }

  #heldNow(): number {
    return [...this.#open.values()].reduce((sum, each) => sum + each.buffered, 0);
  }

  /** Cuts `size` bytes off the front of what is buffered and stores them as the next piece. */
  async #cut(open: Open, size: number): Promise<Code | undefined> {
    const piece = new Uint8Array(size);
    let at = 0;
    while (at < size) {
      const chunk = open.chunks[0] as Uint8Array;
      const take = Math.min(chunk.length, size - at);
      piece.set(chunk.subarray(0, take), at);
      at += take;
      if (take === chunk.length) {
        open.chunks.shift();
      } else {
        open.chunks[0] = chunk.subarray(take);
      }
    }
    open.buffered -= size;
    if (open.total <= FILE_PIECE_BYTES && open.pieces.length === 0) {
      open.whole = piece;
    }
    const id = drawId();
    const stored = await this.#host.putBlob(open.intent, id, piece);
    if (stored !== "ok") {
      return stored;
    }
    if (open.dead) {
      // the window ended this upload while the piece was being stored: it is not kept
      await this.#host.dropBlobs(open.intent, [id]);
      return "busy";
    }
    open.pieces.push(id);
    open.stored += size;
    const flow = this.#flows.get(this.#key(open.socket, open.opId));
    if (flow !== undefined) {
      flow.stored = open.stored;
      this.#host.sendTo(open.socket, { type: "file_put_ack", opId: open.opId, stored: open.stored });
    }
    return undefined;
  }

  async #finish(open: Open, key: string): Promise<Code | undefined> {
    if (open.buffered > 0) {
      const code = await this.#cut(open, open.buffered);
      if (code !== undefined) {
        return code;
      }
    }
    const digest = encodeBase64url(new Uint8Array(open.hash.digest()));
    // the digest is checked before the record, and a wrong one deletes the pieces (the running SHA-256, not the device's say-so)
    if (open.received !== open.total || open.sha256 === undefined || digest !== open.sha256) {
      return "unavailable";
    }
    if (open.locked !== undefined) {
      return this.#finishLocked(open, key, open.locked, digest);
    }
    const kind = await kindOfUpload(open.head, open.name, open.whole);
    const words = kind.words;
    let wordsRef: UploadDone["words"];
    if (words !== undefined) {
      const blob = drawId();
      const stored = await this.#host.putBlob(open.intent, blob, new TextEncoder().encode(words.text));
      if (stored !== "ok") {
        return stored;
      }
      wordsRef = { blob, chars: [...words.text].length, cut: words.cut };
    }
    open.committing = true;
    if (open.timer !== undefined) {
      clearTimeout(open.timer);
    }
    const done: UploadDone = {
      name: open.name,
      folder: open.folder,
      media: kind.media,
      size: open.total,
      sha256: digest,
      pieces: [...open.pieces],
      words: wordsRef,
      details: this.#details(open, kind.media, kind.pages),
    };
    const kept = await this.#keep(open, done, wordsRef);
    if (!kept.ok) {
      return kept.code;
    }
    this.#open.delete(key);
    this.#flows.delete(key);
    this.#remember(key, { type: "files_result", opId: open.opId, outcome: "done", id: kept.id, name: kept.name });
    this.#host.sendTo(open.socket, { type: "files_result", opId: open.opId, outcome: "done", id: kept.id, name: kept.name });
    this.#host.log("files.upload", { outcome: "done", size: open.total, pieces: open.pieces.length });
    return undefined;
  }

  /** A locked upload's end: the record is written last, by the Locked desk, from the pieces as they were stored. */
  async #finishLocked(open: Open, key: string, locked: LockedUpload, digest: string): Promise<Code | undefined> {
    open.committing = true;
    if (open.timer !== undefined) {
      clearTimeout(open.timer);
    }
    let kept: Awaited<ReturnType<UploadHost["keepLocked"]>> | undefined;
    try {
      kept = await this.#host.keepLocked(open.intent, { locked, total: open.total, sha256: digest, pieces: [...open.pieces] }, open.socket);
    } finally {
      if (kept?.ok !== true) {
        open.committing = false;
      }
    }
    if (!kept.ok) {
      return kept.code;
    }
    this.#open.delete(key);
    this.#flows.delete(key);
    const answer: ServerFrame = { type: "files_result", opId: open.opId, outcome: "done", id: kept.id };
    this.#remember(key, answer);
    this.#host.sendTo(open.socket, answer);
    this.#host.log("files.upload", { outcome: "done_locked", size: open.total, pieces: open.pieces.length });
    return undefined;
  }

  /** Writes the record. Nothing was kept when it fails or throws, so the open upload is handed back to cleanup and the words blob goes with the pieces. */
  async #keep(open: Open, done: UploadDone, words: UploadDone["words"]): ReturnType<UploadHost["keep"]> {
    let kept: Awaited<ReturnType<UploadHost["keep"]>> | undefined;
    try {
      kept = await this.#host.keep(open.intent, done, open.socket);
    } finally {
      if (kept?.ok !== true) {
        open.committing = false;
        if (words !== undefined) {
          await this.#host.dropBlobs(open.intent, [words.blob]).catch((error: unknown) => this.#host.failed(error));
        }
      }
    }
    return kept;
  }

  /** What the device read of a picture or a video, kept when it is within bounds and the file is one; a PDF's pages as the reader found them, else the device's. */
  #details(open: Open, media: string, pages: number | undefined): UploadDone["details"] {
    const visual = media.startsWith("image/") || media.startsWith("video/");
    const { w, h, taken } = open.reported;
    const inside = (value: number | undefined): value is number => value !== undefined && Number.isInteger(value) && value >= 1 && value <= 65_535;
    const when = taken !== undefined && taken >= MIN_TAKEN && taken <= this.#host.now() + DAY_MS ? taken : undefined;
    const counted = pages ?? (media === "application/pdf" ? open.reported.pages : undefined);
    return {
      ...(visual && inside(w) && inside(h) ? { w, h } : {}),
      ...(visual && when !== undefined ? { taken: when } : {}),
      ...(counted !== undefined && Number.isInteger(counted) && counted >= 1 && counted <= 100_000 ? { pages: counted } : {}),
    };
  }

  async #drop(key: string, open: Open, keepFlow = false): Promise<void> {
    if (open.committing) {
      return;
    }
    if (!keepFlow && this.#flows.get(key)?.ended !== true) {
      this.#flows.delete(key);
    }
    if (open.timer !== undefined) {
      clearTimeout(open.timer);
    }
    this.#open.delete(key);
    open.chunks = [];
    open.buffered = 0;
    if (open.pieces.length > 0) {
      await this.#host.dropBlobs(open.intent, open.pieces);
    }
  }

  #refuse(socket: WebSocket, opId: string, code: Code): void {
    const answer: ServerFrame = { type: "files_result", opId, outcome: "refused", code };
    this.#host.sendTo(socket, answer);
    this.#host.log("files.upload", { outcome: "refused", code });
  }

  #remember(key: string, answer: ServerFrame): void {
    this.#answered.set(key, answer);
    if (this.#answered.size > REMEMBERED) {
      const oldest = this.#answered.keys().next().value;
      if (oldest !== undefined) {
        this.#answered.delete(oldest);
      }
    }
  }

  /** A connection closed: its uploads are dropped and their pieces deleted. */
  async closed(socket: WebSocket): Promise<void> {
    for (const [key, flow] of [...this.#flows]) {
      if (flow.socket === socket) {
        this.#flows.delete(key);
      }
    }
    for (const [key, open] of [...this.#open]) {
      if (open.socket === socket) {
        await this.#drop(key, open);
      }
    }
  }
}
