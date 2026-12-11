// The person's Files as a client asks for them (client protocol, rules 767 to 780): a page of the list at a time, one file's bytes in parts, the
// storage in use and a delete, each answered once. The session owns one and hands it frames; the app's Files source reads what it tells. A file's
// bytes are held only while their parts come, and handed over whole: nothing here keeps a name, a folder or a byte afterwards.

import { decodeBase64url } from "../base64url.ts";
import { encodeClientFrame, FrameError } from "./codec.ts";
import type { LockedUpload, LockOpens } from "./drive-locked.ts";
import {
  FILE_PIECE_BYTES,
  FILES_MINOR,
  type FileBodyFrame,
  type FileFrame,
  type FileGoneFrame,
  type FilePutAckFrame,
  type FilesPageFrame,
  type FilesResultFrame,
  type FolderFrame,
  type FolderGoneFrame,
  fileRefSchema,
  filesPageFrameSchema,
  folderNodeSchema,
  MAX_FILE_BYTES,
  type UsageFrame,
} from "./files.ts";
import type { ChatEvent } from "./session.ts";

/** What the session tells of Files (`ChatEvent` lists each). */
export type FilesEvent = Extract<
  ChatEvent,
  { readonly kind: "files_page" | "file" | "file_gone" | "folder" | "folder_gone" | "files_result" | "file_put_ack" | "usage" | "file_body" }
>;

/** What the session lends: the connection as it stands, and where frames and events go. */
export interface FilesLink {
  readonly open: () => boolean;
  readonly minor: () => number;
  /** This is a browser's companion connection: it reads the Files as a device does, but deletes nothing (rule 779). */
  readonly companion: () => boolean;
  /** The connection speaks `app_folders`: it may keep, clear and copy an app's files. */
  readonly folders: () => boolean;
  /** The connection speaks `drive_folders`: it takes the folder frames, and a list names a folder. */
  readonly driveFolders: () => boolean;
  /** The connection speaks `drive_folders`: it takes a file in parts. */
  readonly driveUpload: () => boolean;
  /** The connection speaks `drive_trash`: it takes the Trash frames, and a list may name `"trash"`. */
  readonly driveTrash?: () => boolean;
  /** The connection speaks `doc_trash`: a move to Trash or a restore may name documents and pictures your Sylo made, and Trash lists them. */
  readonly docTrash?: () => boolean;
  /** The connection speaks `drive_big_files`: a file may pass 10 MiB, an upload is paced by `file_put_ack`, and a read may name pieces. */
  readonly driveBigFiles?: () => boolean;
  readonly send: (wire: string) => void;
  /** A browser's key page, attached as a relay: the frames that carry a statement go through it, on the connection that proved the passkey's device (client protocol, "The web relay"). */
  readonly relay?: () => ((wire: string) => void) | undefined;
  readonly tell: (event: FilesEvent) => void;
}

const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** How many fetches of a file's bytes may be open at once on a connection: each holds its parts until the last comes, up to 10 MiB. */
export const MAX_OPEN_FETCHES = 2;

type Read =
  | { readonly kind: "list" | "usage"; readonly type: string }
  | {
      readonly kind: "get";
      readonly type: string;
      readonly id: string;
      /** The most bytes this answer may hold: a file's, or a few pieces'. */
      readonly limit: number;
      parts: number | undefined;
      next: number;
      size: number;
      chunks: Uint8Array[];
    };

function parseObject(message: string): Record<string, unknown> | undefined {
  try {
    const raw: unknown = JSON.parse(message);
    return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** A `files_page` the codec refused, read again without the files that do not parse (undefined when it is no page even then). */
function withoutBadFiles(raw: Record<string, unknown>): FilesPageFrame | undefined {
  const { type, requestId, files, next, code, folders } = raw;
  if (!Array.isArray(files)) {
    return undefined;
  }
  // the envelope's own members are not the frame's: only what a page holds is read again
  const page = filesPageFrameSchema.safeParse({
    type,
    requestId,
    files: files.filter((each) => fileRefSchema.safeParse(each).success),
    ...(next === undefined ? {} : { next }),
    ...(code === undefined ? {} : { code }),
    // a folder node that does not parse is left out, as a file is
    ...(Array.isArray(folders) ? { folders: folders.filter((each) => folderNodeSchema.safeParse(each).success) } : {}),
  });
  return page.success ? page.data : undefined;
}

const USAGE_MEMBERS = ["local", "parts", "apps", "places", "overage", "docsInDrive", "trash"] as const;

/** The members a usage answer holds beside `used` and `limit`, as the frame carried them: each only when it was sent. */
function usageMembers(frame: UsageFrame): Pick<Extract<ChatEvent, { readonly kind: "usage" }>, (typeof USAGE_MEMBERS)[number]> {
  const held: Record<string, unknown> = {};
  for (const member of USAGE_MEMBERS) {
    if (frame[member] !== undefined) {
      held[member] = frame[member];
    }
  }
  return held;
}

export class HeldFiles {
  readonly #link: FilesLink;
  readonly #reads = new Map<string, Read>();
  /** The ops this connection has asked and not had answered: deletes, and with `app_folders` keeps, clears and copies, all answered by a `files_result`. */
  readonly #deletes = new Set<string>();
  /** The uploads into Locked this connection has begun (by `opId`): their later parts carry no `locked` member and take the same road as the first. */
  readonly #lockedUploads = new Set<string>();
  /** A server older than the one that lets a companion read Files refused a read `device_required`: none is sent again on this connection. */
  #barred = false;
  /** The server has answered a Files frame on this connection: it knows a companion may read. */
  #served = false;

  constructor(link: FilesLink) {
    this.#link = link;
  }

  /** Whether your Sylo keeps Files on this connection: it is open, its `welcome` said their minor, and no older server refused a read (rule 779). */
  get takes(): boolean {
    return this.#link.open() && this.#link.minor() >= FILES_MINOR && !this.#barred;
  }

  /** Asks for a page of the files, newest first, after `cursor` (rule 775). The answer is a `files_page` event. */
  list(requestId: string, cursor?: string, folder?: string): void {
    if (folder === "trash" && this.#link.open() && this.#link.driveTrash?.() !== true) {
      this.#tellNo("files_list", requestId, "unsupported");
      return;
    }
    if (folder !== undefined && this.#link.open() && !this.#link.driveFolders()) {
      this.#tellNo("files_list", requestId, "unsupported");
      return;
    }
    this.#ask({ type: "files_list", requestId, ...(cursor === undefined ? {} : { cursor }), ...(folder === undefined ? {} : { folder }) }, requestId, {
      kind: "list",
      type: "files_list",
    });
  }

  /** Asks for the person's storage (rule 780). The answer is a `usage` event. */
  usage(requestId: string): void {
    this.#ask({ type: "usage_get", requestId }, requestId, { kind: "usage", type: "usage_get" });
  }

  /**
   * Asks for one file's bytes (rule 777). The answer is one `file_body` event, the parts put together in order. With `pieces` (capability `drive_big_files`) it asks for
   * those pieces alone, a few at a time, and the answer is their bytes.
   */
  get(requestId: string, id: string, pieces?: { readonly from: number; readonly count: number }): void {
    if (pieces !== undefined && this.#link.open() && this.#link.driveBigFiles?.() !== true) {
      this.#tellNo("file_get", requestId, "unsupported");
      return;
    }
    // a third open fetch would hold up to 30 MiB of parts: it is turned away here, as a busy Sylo's would be
    if ([...this.#reads.values()].filter((read) => read.kind === "get").length >= MAX_OPEN_FETCHES) {
      this.#tellNo("file_get", requestId, "refused", "busy");
      return;
    }
    const limit = pieces === undefined ? MAX_FILE_BYTES : pieces.count * FILE_PIECE_BYTES;
    this.#ask({ type: "file_get", requestId, id, ...(pieces === undefined ? {} : { pieces }) }, requestId, {
      kind: "get",
      type: "file_get",
      id,
      limit,
      parts: undefined,
      next: 1,
      size: 0,
      chunks: [],
    });
  }

  /** Deletes a file for good (rule 778): the caller sends it once the person's Undo has passed. The answer is a `files_result` event. */
  delete(opId: string, id: string): void {
    // Deleting is a full device's alone (rule 253): a companion is told so here, as the server would, and sends nothing.
    if (this.#link.open() && this.#link.minor() >= FILES_MINOR && this.#link.companion()) {
      this.#tellNo("file_delete", opId, "refused", "device_required");
      return;
    }
    if (!this.#ask({ type: "file_delete", opId, id }, opId, undefined)) {
      return;
    }
    this.#deletes.add(opId);
  }

  /** Whether your Sylo takes the app folder frames on this connection: it takes Files and said `app_folders`, and this is a full device's connection. */
  get takesFolders(): boolean {
    return this.takes && this.#link.folders() && !this.#link.companion();
  }

  /** Moves an app's own files into the person's Files, as theirs (capability `app_folders`). The answer is a `files_result` event. */
  keepApp(opId: string, app: string): void {
    this.#op({ type: "app_files_keep", opId, app });
  }

  /** Deletes an app's files and saved items and leaves the app installed (capability `app_folders`). The answer is a `files_result` event. */
  clearApp(opId: string, app: string): void {
    this.#op({ type: "app_clear", opId, app });
  }

  /** Saves a copy of one file of an app's folder as the person's own (capability `app_folders`). The answer is a `files_result` event. */
  copy(opId: string, id: string): void {
    this.#op({ type: "file_copy", opId, id });
  }

  /** Whether your Sylo takes the folder frames on this connection: it takes Files and said `drive_folders` (a companion may make, move and rename, not delete). */
  get takesDriveFolders(): boolean {
    return this.takes && this.#link.driveFolders();
  }

  /** Whether your Sylo takes big files on this connection: it takes Files and said `drive_big_files`. */
  get takesBigFiles(): boolean {
    return this.takes && this.#link.driveBigFiles?.() === true;
  }

  /** Whether your Sylo takes an upload on this connection: it takes Files and said `drive_folders`. */
  get takesDriveUpload(): boolean {
    return this.takes && this.#link.driveUpload();
  }

  /** Makes a folder (capability `drive_folders`); the answer is a `files_result` event with the folder's `id` and `name`. */
  makeFolder(opId: string, name: string, parent?: string): void {
    this.#op({ type: "folder_make", opId, name, ...(parent === undefined ? {} : { parent }) });
  }

  /**
   * Moves files and folders into a folder, or to the top when `to` is left out (capability `drive_folders`). With `drive_locked`, `lock` moves them into Locked (`locked`
   * and the `lockPut` statement the check signed) or out of it (`opens`, the opening that releases their keys).
   */
  moveItems(opId: string, items: readonly string[], to?: string, lock?: { locked?: true; lockPut?: string; opens?: LockOpens }): void {
    this.#op({ type: "items_move", opId, items: [...items], ...(to === undefined ? {} : { to }), ...(lock ?? {}) });
  }

  /** The op `opId` of the Locked frames is sent by `HeldLocked`; its `files_result` is told here as any op's. False when that op is still pending: nothing is overwritten. */
  expect(opId: string): boolean {
    if (this.#deletes.has(opId)) {
      return false;
    }
    this.#deletes.add(opId);
    return true;
  }

  /** Renames a file or a folder (capability `drive_folders`); the result says the name used. */
  renameItem(opId: string, id: string, name: string): void {
    this.#op({ type: "item_rename", opId, id, name });
  }

  /** Deletes files and folders, a folder with all under it (capability `drive_folders`); a full device's alone, as rule 779 has it. */
  deleteItems(opId: string, items: readonly string[]): void {
    this.#op({ type: "items_delete", opId, items: [...items] });
  }

  /** Whether your Sylo takes the Trash frames on this connection: it takes Files and said `drive_trash`. */
  get takesDriveTrash(): boolean {
    return this.takes && this.#link.driveTrash?.() === true;
  }

  /** Whether a move to Trash or a restore may name documents and pictures on this connection: it takes Trash and said `doc_trash`. */
  get takesDocTrash(): boolean {
    return this.takesDriveTrash && this.#link.docTrash?.() === true;
  }

  /** Moves files and folders to Trash (capability `drive_trash`), and documents and pictures with `docs` (capability `doc_trash`); the answer is a `files_result` event. */
  trashItems(opId: string, items: readonly string[], docs?: readonly string[]): void {
    this.#op({ type: "items_trash", opId, items: [...items], ...(docs === undefined || docs.length === 0 ? {} : { docs: [...docs] }) });
  }

  /** Puts trash roots back where they were (capability `drive_trash`), documents and pictures with `docs` (capability `doc_trash`); the result says the name used for one item. */
  restoreItems(opId: string, items: readonly string[], docs?: readonly string[]): void {
    this.#op({ type: "items_restore", opId, items: [...items], ...(docs === undefined || docs.length === 0 ? {} : { docs: [...docs] }) });
  }

  /** Deletes every trash root for good (capability `drive_trash`); `locked` empties Locked's Trash instead of the plain one. */
  emptyTrash(opId: string, locked?: true): void {
    this.#op({ type: "trash_empty", opId, ...(locked === undefined ? {} : { locked }) });
  }

  /** Sends one part of a file to add (capability `drive_folders`); part 1 carries `first`. The one answer is a `files_result` event, told once for the whole file. */
  putFile(
    opId: string,
    part: number,
    parts: number,
    data: string,
    first?: {
      total: number;
      /** On part 1, or left out with `drive_big_files` and sent on the last part (`last`). */
      sha256?: string;
      name: string;
      folder?: string;
      kind?: "photo" | "file";
      w?: number;
      h?: number;
      taken?: number;
      pages?: number;
      /** With `drive_locked`: the upload is already sealed for Locked, and names nothing outside the seal. */
      locked?: LockedUpload;
    },
    /** With `drive_big_files`: the whole's SHA-256, sent on the last part when part 1 could not carry it (the file was read once). */
    last?: { sha256: string },
  ): void {
    if (first?.locked !== undefined) {
      this.#lockedUploads.add(opId);
    }
    this.#op({ type: "file_put", opId, part, parts, data, ...(first ?? {}), ...(last ?? {}) });
    if (part >= parts) {
      this.#lockedUploads.delete(opId);
    }
  }

  // An op that changes what the person holds: a full device's alone, and only where the Sylo said the capability that carries its frame.
  #op(
    frame: Extract<
      Parameters<typeof encodeClientFrame>[0],
      {
        readonly type:
          | "app_files_keep"
          | "app_clear"
          | "file_copy"
          | "folder_make"
          | "items_move"
          | "item_rename"
          | "items_delete"
          | "items_trash"
          | "items_restore"
          | "trash_empty"
          | "file_put";
      }
    >,
  ): void {
    let needs = this.#link.driveFolders();
    if (frame.type === "file_put") {
      needs = this.#link.driveUpload();
    } else if (frame.type === "items_trash" || frame.type === "items_restore" || frame.type === "trash_empty") {
      needs = this.#link.driveTrash?.() === true && (frame.type === "trash_empty" || frame.docs === undefined || this.#link.docTrash?.() === true);
    } else if (frame.type === "app_files_keep" || frame.type === "app_clear" || frame.type === "file_copy") {
      needs = this.#link.folders();
    }
    // making, moving, renaming and uploading are a browser's under a files grant; the rest change what the person holds and are a full device's
    const deviceOnly = frame.type !== "folder_make" && frame.type !== "items_move" && frame.type !== "item_rename" && frame.type !== "file_put";
    if (this.#link.open() && this.#link.minor() >= FILES_MINOR && this.#link.companion() && deviceOnly) {
      this.#tellNo(frame.type, frame.opId, "refused", "device_required");
      return;
    }
    if (this.#link.open() && this.#link.minor() >= FILES_MINOR && !needs) {
      this.#tellNo(frame.type, frame.opId, "unsupported");
      return;
    }
    const via = this.#road(frame);
    if (via === "refused") {
      return;
    }
    if (this.#ask(frame, frame.opId, undefined, via)) {
      this.#deletes.add(frame.opId);
    }
  }

  /** A statement a browser's passkey signed is accepted only on the key page's own connection: the relay, or a refusal (a hand-sent one is refused there). Undefined: this socket. */
  #road(frame: Parameters<typeof encodeClientFrame>[0] & { readonly opId: string }): ((wire: string) => void) | "refused" | undefined {
    if (!this.#link.companion() || !this.#carriesStatement(frame)) {
      return undefined;
    }
    const via = this.#link.relay?.();
    if (via === undefined) {
      // the parts after a refused first one are dropped quietly: the one answer was told with the first
      if (frame.type !== "file_put" || frame.part === 1) {
        this.#tellNo(frame.type, frame.opId, "refused", "device_required");
      }
      return "refused";
    }
    return via;
  }

  #carriesStatement(frame: Parameters<typeof encodeClientFrame>[0]): boolean {
    if (frame.type === "items_move") {
      return frame.locked !== undefined || frame.opens !== undefined;
    }
    return frame.type === "file_put" && (frame.locked !== undefined || this.#lockedUploads.has(frame.opId));
  }

  /** An op the relay could not hand to the key page: told as the answer it would have been. */
  relayRefused(opId: string, code: string): void {
    this.#lockedUploads.delete(opId);
    if (this.#deletes.delete(opId)) {
      this.#link.tell({ kind: "files_result", opId, outcome: "refused", code });
    }
  }

  // Returns whether the frame went. A refusal is told as the event the answer would have been, so a caller waits on one kind of event.
  #ask(frame: Parameters<typeof encodeClientFrame>[0], named: string, read: Read | undefined, via?: (wire: string) => void): boolean {
    let wire: string | undefined;
    if (REQUEST_ID.test(named)) {
      try {
        wire = encodeClientFrame(frame);
      } catch (error) {
        if (!(error instanceof FrameError)) {
          throw error;
        }
      }
    }
    if (wire === undefined) {
      this.#tellNo(frame.type, named, "refused", "malformed");
      return false;
    }
    if (!this.#link.open()) {
      this.#tellNo(frame.type, named, "offline");
      return false;
    }
    if (!this.takes) {
      this.#tellNo(frame.type, named, "unsupported");
      return false;
    }
    if (read !== undefined) {
      this.#reads.set(named, read);
    }
    (via ?? this.#link.send)(wire);
    return true;
  }

  #tellNo(type: string, named: string, outcome: "refused" | "offline" | "unsupported", code?: string): void {
    const why = code === undefined ? {} : { code };
    switch (type) {
      case "files_list":
        this.#link.tell({ kind: "files_page", requestId: named, outcome, ...why });
        break;
      case "usage_get":
        this.#link.tell({ kind: "usage", requestId: named, outcome, ...why });
        break;
      case "file_get":
        this.#link.tell({ kind: "file_body", requestId: named, outcome, ...why });
        break;
      default:
        this.#link.tell({ kind: "files_result", opId: named, outcome, ...why });
    }
  }

  /** A file kept or changed (rule 771). */
  fileFrame(frame: FileFrame): void {
    if (this.#link.minor() < FILES_MINOR) {
      return;
    }
    this.#served = true;
    this.#link.tell({ kind: "file", file: frame.file });
  }

  /** A folder made, renamed, moved or counted again (capability `drive_folders`). */
  folderFrame(frame: FolderFrame): void {
    if (this.#link.minor() < FILES_MINOR) {
      return;
    }
    this.#served = true;
    this.#link.tell({ kind: "folder", folder: frame });
  }

  /** A folder deleted, from this device or another. */
  folderGoneFrame(frame: FolderGoneFrame): void {
    if (this.#link.minor() < FILES_MINOR) {
      return;
    }
    this.#served = true;
    this.#link.tell({ kind: "folder_gone", id: frame.id });
  }

  /** A file deleted, from this device or another (rule 778). */
  goneFrame(frame: FileGoneFrame): void {
    if (this.#link.minor() < FILES_MINOR) {
      return;
    }
    this.#served = true;
    this.#link.tell({ kind: "file_gone", id: frame.id });
  }

  // An answer to a read or an op this connection didn't send, or already had answered, is dropped.
  pageFrame(frame: FilesPageFrame): void {
    if (this.#reads.get(frame.requestId)?.kind !== "list") {
      return;
    }
    this.#served = true;
    this.#reads.delete(frame.requestId);
    this.#link.tell(
      frame.code === undefined
        ? {
            kind: "files_page",
            requestId: frame.requestId,
            outcome: "answered",
            files: frame.files,
            ...(frame.next === undefined ? {} : { next: frame.next }),
            ...(frame.folders === undefined ? {} : { folders: frame.folders }),
            ...(frame.docs === undefined ? {} : { docs: frame.docs }),
          }
        : { kind: "files_page", requestId: frame.requestId, outcome: "refused", code: frame.code },
    );
  }

  usageFrame(frame: UsageFrame): void {
    if (this.#reads.get(frame.requestId)?.kind !== "usage") {
      return;
    }
    this.#served = true;
    this.#reads.delete(frame.requestId);
    this.#link.tell(
      frame.code !== undefined || frame.used === undefined || frame.limit === undefined
        ? { kind: "usage", requestId: frame.requestId, outcome: "refused", ...(frame.code === undefined ? {} : { code: frame.code }) }
        : {
            kind: "usage",
            requestId: frame.requestId,
            outcome: "answered",
            used: frame.used,
            limit: frame.limit,
            ...usageMembers(frame),
          },
    );
  }

  resultFrame(frame: FilesResultFrame): void {
    if (!this.#deletes.delete(frame.opId)) {
      return;
    }
    this.#link.tell({
      kind: "files_result",
      opId: frame.opId,
      outcome: frame.outcome,
      ...(frame.code === undefined ? {} : { code: frame.code }),
      ...(frame.id === undefined ? {} : { id: frame.id }),
      ...(frame.name === undefined ? {} : { name: frame.name }),
    });
  }

  /** The server kept `stored` bytes of an upload: told on, so a device sends no more than `UPLOAD_CREDIT_BYTES` beyond it (capability `drive_big_files`). */
  ackFrame(frame: FilePutAckFrame): void {
    this.#link.tell({ kind: "file_put_ack", opId: frame.opId, stored: frame.stored });
  }

  /**
   * One part of a file (rule 777). The parts must come 1, 2, 3 and so on to the last, of one count, and add up to no more than a file may be; a part out
   * of turn, a different count or bytes that are no base64url refuses the whole read as `gap` or `malformed` and drops what came, never a short file.
   */
  bodyFrame(frame: FileBodyFrame): void {
    const read = this.#reads.get(frame.requestId);
    if (read?.kind !== "get" || read.id !== frame.id) {
      return;
    }
    this.#served = true;
    const refuse = (code: string): void => {
      this.#reads.delete(frame.requestId);
      this.#link.tell({ kind: "file_body", requestId: frame.requestId, id: frame.id, outcome: "refused", code });
    };
    if (frame.code !== undefined) {
      refuse(frame.code);
      return;
    }
    const bytes = frame.data === undefined ? undefined : decodeBase64url(frame.data);
    if (bytes === undefined || frame.part === undefined || frame.parts === undefined) {
      refuse("malformed");
      return;
    }
    if (frame.part !== read.next || (read.parts !== undefined && read.parts !== frame.parts)) {
      refuse("gap");
      return;
    }
    read.parts = frame.parts;
    read.next += 1;
    read.size += bytes.length;
    read.chunks.push(bytes);
    if (read.size > read.limit) {
      refuse("too_large");
      return;
    }
    if (frame.part < frame.parts) {
      return;
    }
    const whole = new Uint8Array(read.size);
    let at = 0;
    for (const chunk of read.chunks) {
      whole.set(chunk, at);
      at += chunk.length;
    }
    this.#reads.delete(frame.requestId);
    this.#link.tell({ kind: "file_body", requestId: frame.requestId, id: frame.id, outcome: "answered", bytes: whole });
  }

  /**
   * The asker gave up (it timed out, or its screen went): the read's parts held so far are let go, and an answer that comes later is dropped like
   * any other that nobody waits for. There is no frame to tell your Sylo, which sends the rest of a file's parts regardless.
   */
  abandon(named: string): void {
    this.#reads.delete(named);
    this.#deletes.delete(named);
  }

  /**
   * A frame the codec refused that answers a read open here: a page is told without its bad files, any other as `malformed`, not left to time out.
   * Returns whether it was such an answer.
   */
  unreadable(message: string | ArrayBuffer | ArrayBufferView): boolean {
    const raw = typeof message === "string" && this.#reads.size > 0 ? parseObject(message) : undefined;
    const requestId = raw?.requestId;
    const read = typeof requestId === "string" ? this.#reads.get(requestId) : undefined;
    if (raw === undefined || typeof requestId !== "string" || read === undefined) {
      return false;
    }
    const answersIt =
      (raw.type === "files_page" && read.kind === "list") ||
      (raw.type === "usage" && read.kind === "usage") ||
      (raw.type === "file_body" && read.kind === "get");
    if (!answersIt) {
      return false;
    }
    const page = read.kind === "list" ? withoutBadFiles(raw) : undefined;
    if (page !== undefined) {
      this.pageFrame(page);
      return true;
    }
    this.#reads.delete(requestId);
    this.#tellNo(read.type, requestId, "refused", "malformed");
    return true;
  }

  /**
   * A server that doesn't know a companion may read Files (a build before it) refuses each read with a bare `device_required`, which names no request.
   * It answers in the order it was asked, so each such refusal is that of the OLDEST read open, which is refused as it; and the connection sends no more.
   * Only a connection the server has not yet answered a Files frame on is read so: once it has served one (a page, usage, a body, a file kept or gone) it
   * knows companions read, and a bare refusal is another frame's. Returns whether it was taken as a read's.
   */
  refusedAsDevicesOnly(): boolean {
    // A server that says `drive_folders` is newer than the change that lets a companion read, so a bare refusal is another frame's (a first Drive screen's Locked ask
    // arrives before the first list is answered) and must not turn the Files off for the connection.
    if (!this.#link.companion() || this.#served || this.#link.driveFolders()) {
      return false;
    }
    const oldest = this.#reads.entries().next();
    if (oldest.done === true) {
      return false;
    }
    const [requestId, read] = oldest.value;
    this.#barred = true;
    this.#reads.delete(requestId);
    this.#tellNo(read.type, requestId, "refused", "device_required");
    return true;
  }

  /** The connection closed: what it was asked and not answered is told `offline`, and never sent again. */
  disconnected(): void {
    for (const [requestId, read] of this.#reads) {
      this.#tellNo(read.type, requestId, "offline");
    }
    for (const opId of this.#deletes) {
      this.#tellNo("file_delete", opId, "offline");
    }
    this.#reads.clear();
    this.#deletes.clear();
    this.#barred = false;
    this.#served = false;
  }
}
