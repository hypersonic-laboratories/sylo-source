// The person's Files, on the wire and in your Sylo's tools (client protocol, rules 767 to 780). One desk over the working copy in this object's
// storage and the backend: it keeps a file (its pieces and words as blobs, then its record, all sealed under `files`), or lets it wait for a key
// in the staging area; it answers a device's list, fetch, delete and usage; it is what `sylo files` and a task's downloads reach; and it tells
// every connection of each change.
//
// Every byte the backend holds of a file is sealed and authenticated under `files`, so a write needs the scope's secret, held under an intent a
// device signed (a sub-intent, or a browser's grant) and asked for when none is held. A read of the backend is under that intent, logged in the
// person's Unlock Log by the backend. A file is the person's content: its name, folder, type, words and bytes go only to the person's own
// connections and into sealed storage; what is logged is a count, a size and a code.
import { CommandError } from "@sylo/cli/command";
import type { FileEntry, FileSave, FileSaved, Files, FileTrashed, LockedFiles } from "@sylo/cli/context";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type ArtifactRef, MAX_ARTIFACTS } from "@sylo/protocol/client/artifacts";
import type { DriveAppUsage, DrivePart, DrivePlace } from "@sylo/protocol/client/drive";
import type {
  LockDeleteFrame,
  LockedListFrame,
  LockedMakeFrame,
  LockedUpdateFrame,
  LockedUpload,
  LockOpenFrame,
  LockSetupFrame,
} from "@sylo/protocol/client/drive-locked";
import type {
  LockPasswordRecord,
  LockPwKeepFrame,
  LockPwOpenFrame,
  LockPwRemoveFrame,
  LockPwResultFrame,
  LockPwSetFrame,
  LockPwStateFrame,
} from "@sylo/protocol/client/drive-locked-pw";
import type {
  AppClearFrame,
  AppFilesKeepFrame,
  FileCopyFrame,
  FileDeleteFrame,
  FileGetFrame,
  FilePutFrame,
  FileRef,
  FilesListFrame,
  FolderMakeFrame,
  FolderNode,
  ItemRenameFrame,
  ItemsDeleteFrame,
  ItemsMoveFrame,
  ItemsRestoreFrame,
  ItemsTrashFrame,
  TrashEmptyFrame,
  UsageGetFrame,
} from "@sylo/protocol/client/files";
import {
  FILE_PART_BYTES,
  FILE_PIECE_BYTES,
  type FileRecord,
  fileNameOf,
  isDeepPath,
  isFilePath,
  MAX_FILE_BYTES,
  MAX_FILE_WORDS,
  MAX_FILES_PAGE,
  MAX_FILES_PAGE_BYTES,
  MAX_FILES_PAGE_FOLDERS,
  MAX_GET_PIECES,
  MAX_WAITING_BYTES,
  MAX_WAITING_FILES,
  MAX_WORK_FILE_BYTES,
  MAX_WORK_FILES,
} from "@sylo/protocol/client/files";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { ATTACH_PREVIEW_RENDERER, THUMB_MAX_BYTES, type ThumbRef, thumbBytesProblem } from "@sylo/protocol/client/library-thumbs";
import type { DocTrash } from "../artifacts.ts";
import { type AppSeal, AppSealRefused } from "../hub-apps/app-seal.ts";
import { APP_FILES_BYTES, APP_FILES_MAX, isHubAppId } from "../hub-apps/caps.ts";
import type { AppFilesStore, StoredFile, StoredRead } from "../hub-apps/files.ts";
import { drawId } from "../ids.ts";
import type { ThumbHolder, ThumbPut, ThumbPutRefusal, ThumbRead } from "../library-thumbs.ts";
import { type Log, type LogEvent, logEvent } from "../log.ts";
import type { Allowance } from "../notes.ts";
import { type BlobContext, type RecordContext, type Resealed, SealedStoreLocked } from "../sealed-store.ts";
import type { BackendAnswer } from "../sylo-backend.ts";
import type { LiveIntent } from "../sylo-keys.ts";
import { appLines, appsTotal, classOfMedia, driveParts, withAppData } from "./drive-usage.ts";
import {
  copyBound,
  decodeFileRecord,
  encodeFileRecord,
  entryOf,
  FILE_KIND,
  fileBlobContext,
  fileContext,
  isFileId,
  type Place,
  refOf,
  sealedBound,
  sha256Of,
  sha256Text,
} from "./file-record.ts";
import { type FileHead, type FileRow, type FileRows, WORDS_INDEX } from "./file-rows.ts";
import { FOLDER_KIND, isFolderId } from "./folder-record.ts";
import { FolderTree, foldName, TrashIndex, type TreeFile } from "./folder-tree.ts";
import { type FolderCode, Folders, TRASH_MS } from "./folders.ts";
import { LockDesk, type LockPorts, type LockResult, OPENINGS_PER_DAY } from "./locked/lock-desk.ts";
import type { LockPasswordPort, PwTry } from "./locked/lock-password.ts";
import { LOCK_INFO_ID, LOCK_INFO_KIND } from "./locked/locked-record.ts";
import { pastOf, refusesGrowth, type StorageOverageNow, type StorageSample } from "./storage-overage.ts";
import { appError, refusalOf } from "./storage-refusal.ts";
import { UploadDesk, type UploadDone } from "./uploads.ts";

/** Rows read from the working copy at a time while a page is filled. */
const PAGE_CHUNK = MAX_FILES_PAGE;

type Code = "no_keys" | "busy" | "unavailable" | "not_found" | "full";

/** The keys' part the desk uses: `SyloKeys` meets it. */
export interface FileKeys {
  holds(scope: "files" | "core"): boolean;
  seal(ctx: RecordContext | BlobContext, plaintext: Uint8Array): Uint8Array;
  sealToWait(ctx: RecordContext | BlobContext, plaintext: Uint8Array): Uint8Array;
  sealWaiting(ctx: RecordContext | BlobContext, envelope: Uint8Array): Resealed;
  open(ctx: RecordContext | BlobContext, envelope: Uint8Array): Uint8Array;
}

/** What the backend counts of the person's storage: the whole, and from 1.32 the share that is memory and the share that is files (backend API spec, rule 145). */
export interface BackendUsage {
  readonly used: number;
  readonly limit: number;
  readonly reserve?: number;
  readonly memory?: number;
  readonly files?: number;
  /** From 1.40: the bytes past the plan the person's balance carries (rule 145), which the backend's quota allows beyond `limit - reserve`. */
  readonly extra?: number;
}

/** The backend's part the desk uses: `SyloBackend` meets it. */
export interface FileBackend {
  putBlob(intent: LiveIntent, id: string, envelope: Uint8Array): Promise<BackendAnswer<unknown>>;
  getBlob(intent: LiveIntent, id: string): Promise<BackendAnswer<Uint8Array>>;
  deleteBlob(intent: LiveIntent, id: string, idem: string): Promise<BackendAnswer<unknown>>;
  changeset(intent: LiveIntent, body: Uint8Array): Promise<BackendAnswer<unknown>>;
  /** The bytes the person's records and blobs use, the plan's limit and the reserve the backend keeps for this object (backend API spec, rule 145). */
  usage?(intent: LiveIntent): Promise<BackendAnswer<BackendUsage>>;
}

/** What happened to a file: it went to Trash or came back, was deleted for good, or went into Locked or came out. */
export type FileGone = "trashed" | "restored" | "deleted" | "locked" | "unlocked";

export interface FilesDeskHost {
  /** Told in the write path that sends `file_gone` (or the trash that stands for it): a file went to Trash, came back, or was deleted for good. Music keeps its tracks in step. */
  readonly fileGone?: (id: string, why: FileGone, beside?: Uint8Array) => void;
  /** What Music keeps of a song's file, to go into Locked with it (`fileGone` then says `locked`) and to be given back when it comes out (`unlocked`, with these bytes). */
  readonly besideFile?: (id: string) => Uint8Array | undefined;
  readonly rows: FileRows;
  readonly keys: FileKeys;
  /**
   * The app seal, where this Sylo makes one (`hub-apps/app-seal.ts`): what a Hub app's own files keep (each piece, the words, a thumbnail and the record) is sealed under the app's folder key
   * inside the envelope, and never opens for another app or after the folder was cleared. None where it is not made: an app's files are sealed under `files` alone, as the person's are.
   */
  readonly appSeal?: AppSeal;
  readonly backend: FileBackend;
  /**
   * A live intent naming `files`, registered with the backend: one held, or one a device signs within a short wait; else undefined. Asked for a browser's
   * connection, it is that browser's own grant and no other, so what the browser reads is counted and logged under its grant and never drains a device's.
   */
  readonly intent: (socket?: WebSocket) => Promise<LiveIntent | undefined>;
  /** Whether the person's account lists an epoch of `files`: one made before Files lists none until a device adds it. */
  readonly listed: () => boolean;
  /**
   * Whether this connection may read now: a browser only under its own live grant that names `files`. Asked again when a queued read runs, so a read that waited
   * behind another past its grant's end is answered `no_keys` and never makes the person's devices a request.
   */
  readonly mayRead: (socket: WebSocket) => boolean;
  /** Whose reads a connection's are counted with: a browser's grant (all its connections share one allowance), none for a device's, which has its own. */
  readonly readKey?: (socket: WebSocket) => string | undefined;
  /** A live intent of any scope the backend counts the person's storage under: the session's, else the one naming `files`; a browser's is its own grant's. */
  readonly anyIntent: (socket?: WebSocket) => Promise<LiveIntent | undefined>;
  /**
   * Whether this object holds a session (the person's own device's keys), which is what a count is taken under. A session held with no usable intent is an outage (its
   * registration did not get through), so the room question answers unreachable; with none (a browser's grant alone, whose attachments wait to be stored, bounded) there is no
   * count to take and nothing to fail, so it answers as it always did. Where the host does not say, a key of `files` or `core` held counts as a session held.
   */
  readonly sessionHeld?: () => boolean;
  /**
   * What only this object holds of the person's, in bytes: their attachments and your Sylo's documents, pictures and thumbnails, each at its own size and whichever side holds
   * it (rule 780). The backend's count of the documents once they are blobs (`rows.docsBackend()`) is taken out of what it says, so this is what the person's total adds.
   */
  readonly localBytes: () => number;
  /**
   * Whether a save waits for room under the plan's storage, as in the cloud (the default). A place whose own disk is the limit has no such quota (the home
   * spec, rule 36): its store refuses a write only for the disk.
   */
  readonly quota?: boolean;
  /**
   * Whether the drive that holds a place's store is under the home spec's rule 36 line, where the plan's quota is not (`quota === false`): a save that grows the
   * Drive is refused for room then, as the place's own records are.
   */
  readonly diskLow?: () => boolean;
  /**
   * Storage kept past the plan (`StorageOverage`): looked at with every fresh count the backend gives, so what was kept is booked from the balance and the backend is told
   * what the balance carries. It reads a count and writes numbers; it never deletes. None where there is no backend quota (a home).
   */
  readonly overage?: {
    observe(sample: StorageSample): Promise<StorageOverageNow>;
  };
  /**
   * Whether this account's documents and pictures are held in the Drive (`drive_docs` is `flipped`, `docs-move.ts`): then no count of them is a limit, and the usage
   * answer says so to a connection that speaks `docs_in_drive` (client protocol, rule 430). Asked at each answer, so it follows a flip and a rollback live.
   */
  readonly docsInDrive?: () => boolean;
  /** What the Hub apps' saved items keep, for each app: the bytes of their records and how many items (`sealed-app-kv.ts`); none where there are none. */
  readonly appData?: () => readonly { readonly app: string; readonly bytes: number; readonly count: number }[];
  /**
   * The buckets a person brought and the disk beside them, as the usage answer lists them (change `drive_places`): none where this object keeps no
   * buckets, which is the cloud and a home with none set. The frame's lowering drops them for a connection that did not say `drive_places`.
   */
  readonly places?: () => Promise<readonly DrivePlace[]>;
  /**
   * What the Hub apps desk does with an app's folder when the person asks (the apps spec, rules 17 and 18): hands its files to the person, or clears its data. The
   * desk owns both, so the epoch, the lock and the one wipe are its own; `not_found` is an id the person's apps do not list. Without it both are `unavailable`.
   */
  readonly apps?: {
    readonly keep: (app: string) => Promise<"done" | "not_found" | "unavailable">;
    readonly clear: (app: string) => Promise<"done" | "not_found" | "unavailable">;
  };
  /**
   * Room may have returned: the changes the outbox parked for want of it (`Outbox.parked`) are offered to the send queue again. Asked after a delete, which frees room, and whenever a
   * fresh count shows room (the daily look, a balance that carries more); `immediately` offers them all, otherwise only those parked a while ago, so a backend that keeps refusing
   * them is asked no oftener than that. It sends nothing itself.
   */
  readonly freed?: (immediately: boolean) => void;
  /**
   * Whether the person's own folders are on (change `drive_folders`): staging and local only. Off, a folder is a `path` string in each file's record as it was, and nothing
   * of folders or uploads is written or answered.
   */
  readonly folders?: boolean;
  /**
   * What the Locked folder needs of the core and the pinned chain (change `drive_locked`): the lock operations, the account, the check of a move in and the opening of releases.
   * Without it the capability is not served. Staging and local only, as `folders` is.
   */
  readonly lock?: LockPorts;
  /** What the Locked folder's password needs of the key-release Worker (change `drive_locked`); none, and the capability is not served. Staging and local only. */
  readonly lockPassword?: LockPasswordPort;
  /** A frame to every full device (not a browser) that speaks `drive_locked`: the request to open Locked. */
  readonly askDevices?: (frame: ServerFrame) => void;
  /** How long an upload may go without a part before it is let go, in ms (two minutes without it); a test shortens it. */
  readonly uploadIdleMs?: number;
  /** A `folder` or `folder_gone` frame to every connection that speaks `drive_folders` and may read the Files. */
  readonly broadcastFolder?: (frame: ServerFrame) => void;
  /** Whether a connection speaks `drive_trash`: a delete of a live item is refused for it, and it is told a trash as the item with `trashed`. */
  readonly speaksTrash?: (socket: WebSocket) => boolean;
  /** Whether a connection speaks `doc_trash`: its Trash frames may name documents, and its list of Trash holds them. */
  readonly speaksDocTrash?: (socket: WebSocket) => boolean;
  /** The documents and pictures in Trash (capability `doc_trash`), as the documents' desk keeps them; none where this object keeps none. */
  readonly docs?: () => DocTrash | undefined;
  /** Whether a connection speaks `drive_big_files`: files past 10 MiB, uploads paced by acks and read by piece. */
  readonly speaksBigFiles?: (socket: WebSocket) => boolean;
  /**
   * A trash or a restore, told to every connection by what it speaks: `capable` to a connection that said `drive_trash` (a `file` or `folder` carrying `trashed`, or without it
   * for a restore), `older` to the rest (a `file_gone` or `folder_gone` at a trash, the items as they stand at a restore).
   */
  readonly broadcastTrash?: (capable: ServerFrame, older: readonly ServerFrame[]) => void;
  /** Asks the object's alarm to wake at `at` (ms): the next time something in Trash is due. */
  readonly wakeAt?: (at: number) => void;
  /** A `folder` frame to one connection, only when it speaks `drive_folders`. */
  readonly sendFolderTo?: (socket: WebSocket, frame: ServerFrame) => void;
  /** The id of the device a connection proved, as an upload names it; none for a browser. */
  readonly deviceOf?: (socket: WebSocket) => string | undefined;
  /** The device a key page's connection proved while it is unlocked (a web passkey's statement verifies for it alone, crypto objects rule 250); none for every other connection. */
  readonly provedOf?: (socket: WebSocket) => Uint8Array | undefined;
  readonly now: () => number;
  /** The minute's ops for the person: a delete takes one. */
  readonly ops: Allowance;
  readonly broadcast: (frame: ServerFrame) => void;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  readonly failed: (error: unknown) => void;
  /**
   * Marks up to `limit` documents kept before the Drive's bar that are pictures, reading each sealed record once with a key; answers how many it marked.
   * Without it, those documents count as Files.
   */
  readonly settlePictures?: (limit: number) => number;
  readonly log?: Log;
  /** What an attachment sent in a message holds, to keep it in the Library once keys come; none when it is gone. */
  readonly attached?: (att: string) => Promise<AttachedFile | undefined>;
  /**
   * Whether the attachment `att` is still held by the object. It goes in the same step as its message (rule 555), so an attachment held is one whose message is
   * not gone. It is a plain lookup of the row: it needs no key and opens no record, and throws only when the storage itself cannot be read. Without it, a release
   * is believed as it is told, and nothing is checked at keys.
   */
  readonly present?: (att: string) => Promise<boolean>;
  /** The ids of every attachment the object holds, by the same lookup; for the one-time sweep of what was kept before notes were made. */
  readonly heldIds?: () => Promise<readonly string[]>;
  /** What an attachment's reference says of it, without reading its bytes: whether it is a picture, and the size of what was sent. Throws when it cannot be read now. */
  readonly shapeOf?: (att: string) => Promise<{ readonly kind: "image" | "file"; readonly size: number } | undefined>;
  /** Whether the message `message` (a send's `clientMessageId`) is stored: a plain lookup that needs no key. Throws when it cannot be read. */
  readonly messageStored?: (message: string) => Promise<boolean>;
}

/** An attachment of a sent message, as the Library keeps it (rule 1010). */
export interface AttachedFile {
  readonly bytes: Uint8Array;
  readonly name: string;
  readonly media: string;
  /** The words a file was read as, when it was. */
  readonly words?: string;
  /** Whether those words are the cut start of a longer file (rule 553). */
  readonly cut?: boolean;
  /** A picture's own small preview (a WebP of at most 512 pixels), copied as the file's thumbnail. */
  readonly preview?: { readonly bytes: Uint8Array; readonly w: number; readonly h: number };
}

/** The work a file is saved or read in: a turn of the conversation or a background run. */
export interface FilesWork {
  /** `turn:<id>` or `run:<id>`. */
  readonly key: string;
  /** Whether the work is the person's own (a turn that answers them, or a task it started): only that work reads files it did not save. */
  readonly owners: () => boolean;
  /**
   * Whether the work reads what the person sent in their messages (a file whose source is `attachment`, rule 1010): only the person's own live turn does, as it
   * reads the attachments themselves (rule 556), and an approved step. A task never does, whatever it may read of the rest (rule 774).
   */
  readonly attached?: () => boolean;
  /**
   * Lab, Locked: whether the person's own typed or dictated words in this turn started the work and nothing from outside is in it, so it may ask the person's devices to open
   * Locked or to move something in. Absent or false: refused before any frame goes out (a routine, a task, a reaction, a card's outcome, an app's call, limited work).
   */
  readonly mayAskLocked?: () => boolean;
  /** The person's own last words to this turn, which the card that asks to open Locked quotes. */
  readonly said?: () => Promise<string | undefined>;
  /** Told when an opening for this work was accepted: the work is `locked_read` from then (its results and replies are kept out of memory, the journal and search). */
  readonly lockedRead?: () => void;
  /** The Hub app whose call started the work, when one did: what it keeps is that app's in the Drive's bar (the apps spec, rule 18), as `driveAppOf` says. */
  readonly app?: string;
  /** How many files and bytes the work may keep, in place of a task's (`MAX_WORK_FILES`): set only by this desk, for a Hub app's own files. */
  readonly caps?: { readonly files: number; readonly bytes: number };
}

/** The work key of a Hub app's own files (`app:` and its id): built only by `filesForApp`, from the id the desk loaded the app's sandbox for. */
const APP_WORK = "app:";

/** The most cards to move files into Locked one work raises. */
const LOCK_CARDS_PER_WORK = 5;

/** The work key of the files a pod app with the Drive capabilities saves: they are the person's own files, so it is none of `appWork`'s. */
const DRIVE_WORK = "drive:";

/** Whether a row belongs to a Hub app's own files: the person's work never lists or opens it (the Drive's list, on the wire, does). */
const appWork = (work: string | undefined): boolean => work?.startsWith(APP_WORK) === true;

/** How many files, and how many documents, a look at the storage reads the sealed record of for the class of those kept before the Drive's bar. */
const CLASSIFY_BATCH = 100;

/** The storage as it is counted now: the whole and the plan's limit. */
interface Counted {
  readonly used: number;
  readonly limit: number;
  /** The bytes past the plan the balance carries, which a save may use (rule 145). */
  readonly extra: number;
  /** What is kept past the plan, while something is: the bytes, their cost over 30 days, the balance and whether a save that grows waits. */
  readonly overage?: StorageOverageNow;
}

/** How long a count that said "ok" answers the next saves, in ms: `get_usage` is limited, and a message can carry eight attachments. A refusal never rests on a count this old. */
const COUNT_FRESH_MS = 10_000;

/** The storage as a look at it tells it: what is counted, its five parts in the bar's order and a line for each app. */
interface Broken extends Counted {
  readonly parts: DrivePart[];
  readonly apps: DriveAppUsage[];
}

/** The storage as `sylo files usage` tells it: what is counted and what the tasks and chats of the last days kept, one line for each day. */
export type DriveUsageNow = Broken & { readonly tasks: readonly { readonly day: string; readonly count: number; readonly bytes: number }[] };

/** The plan's limit when the backend can't say: Free's 5 GB (rule 780). */
const FREE_LIMIT = 5_000_000_000;

/** How many keys the one-time sweep of the files kept before notes tries to read an attachment it cannot, before it ends without releasing any. */
const LEGACY_SWEEP_TRIES = 5;
/** The most blobs one event deletes at the backend, and how soon the alarm continues with the rest. */
const BLOB_DELETE_BATCH = 500;
const BLOB_SWEEP_MS = 1000;

const NOT_FOUND = Object.freeze({ code: "not_found", message: "No file has that id.", hint: "sylo files list shows the files with their ids." });
const LOCKED = Object.freeze({
  code: "unavailable",
  message: "The person's files can't be opened right now: no device has said yes.",
  hint: "Tell the person, and try again once their app is open.",
});
const TOO_BIG_TO_READ = Object.freeze({
  code: "limit_reached",
  message: "That file is too big to read here (10 MB at most).",
  hint: "Tell the person; they can open it from their Drive.",
});
const UNREACHABLE = Object.freeze({
  code: "unavailable",
  message: "The person's files can't be reached right now.",
  hint: "Try again in a moment, or tell the person.",
});
const NO_FILES_YET = Object.freeze({
  code: "not_allowed",
  message: "This account keeps no Files yet, so nothing was kept.",
  hint: "Tell the person; Files start once Sylo is opened in the app.",
});
const FOLDER_FULL = Object.freeze({
  code: "limit_reached",
  message: "A folder can hold 10,000 items and 64 levels. Make a folder inside it.",
  hint: "Use another folder.",
});
const BAD_NAME = Object.freeze({
  code: "invalid_flag_value",
  message: "That name or folder can't be used: one line, no slash in a name, folders joined by /, at most 255 characters.",
  hint: "Pick a plainer name.",
});

/** What the Drive's one room question answers: room, none, or no way to tell now (a count that cannot be taken, which is not "full"). */
export type Room = "ok" | "full" | "unreachable";

/**
 * What an app's saved item asks (`sylo.kv`): true with room, false when the Drive is full, and a throw of the typed `unavailable` an app catches when no count can be taken, so
 * that an outage reads as unavailable to the app and not as a full Drive.
 */
export function appRoom(room: Room | undefined): boolean {
  if (room === "unreachable") {
    throw appError(refusalOf("unavailable"));
  }
  return room !== "full";
}

class Locked extends Error {}

/** The kind of a record in the `files` table: the lock's public record has its own, every other is a file's. */
function fileKindOf(id: string): string {
  return id === LOCK_INFO_ID ? LOCK_INFO_KIND : FILE_KIND;
}

/** Bytes of base64url text, or undefined for text that isn't. */
const b64 = (text: string): Uint8Array | undefined => decodeBase64url(text) ?? undefined;

/** A result of the password's, less its frame type and request. */
type LockPwResultOutcome = Omit<LockPwResultFrame, "type" | "requestId">;

/** The Worker's word on a try, as the frame says it. */
function pwFrame(tried: Exclude<PwTry, { readonly kind: "refused" }>): LockPwResultOutcome {
  switch (tried.kind) {
    case "ok":
      return { outcome: "ok", answer: tried.answer };
    case "wrong":
      return { outcome: "wrong", left: tried.left, ...(tried.seconds === undefined ? {} : { seconds: tried.seconds }) };
    case "wait":
      return { outcome: "wait", seconds: tried.seconds };
    case "off":
      return { outcome: "off" };
    case "not_set":
      return { outcome: "not_set" };
    case "stale":
      return { outcome: "stale" };
  }
}

type LockSeamsOf = ConstructorParameters<typeof LockDesk>[0];
/** A folder frame refused at the desk with the code its `files_result` carries. */
class FolderRefused extends Error {
  readonly code = "invalid";
}
const BAD_MOVE = Object.freeze({
  code: "invalid_flag_value",
  message: "That can't move there: a folder can't go into itself or a folder under it.",
  hint: "Pick another folder.",
});
class Unreachable extends Error {}
/** A whole read of a file past `MAX_FILE_BYTES`: the object opens such a file by piece for a device and never whole. */
class TooBigToRead extends Error {}
/** The pinned chain lists no `files` epoch (an account enrolled without the app): no Files exist for this person yet, which is no passing outage. */
class NoFiles extends Unreachable {}

/** Whether a throw is about the moment (a key not held, a backend out of reach) and may not come again, and not about the work it came from. */
function transient(error: unknown): boolean {
  return (
    error instanceof Locked ||
    error instanceof Unreachable ||
    error instanceof SealedStoreLocked ||
    error instanceof KeyMoved ||
    error instanceof AppSealRefused
  );
}

/** Whether an error is one that may not come again: a backend out of reach, or a key an app's Clear moved while a save went on, or an inner layer that is no longer the app's. */
function later(error: unknown): boolean {
  return error instanceof Unreachable || error instanceof KeyMoved || error instanceof AppSealRefused;
}

/** Whether a cover that could not be kept may be kept another time: a key gone, or what `later` says. */
function notNow(error: unknown): boolean {
  return error instanceof Locked || error instanceof SealedStoreLocked || later(error);
}

const encoder = new TextEncoder();

/** A new file id: `f` and 21 characters of base64url. */
export function newFileId(): string {
  return `f${drawId().slice(0, 21)}`;
}

function newBlobId(): string {
  return drawId();
}

/** The pieces a file's bytes are stored in. */
function piecesOf(bytes: Uint8Array): Uint8Array[] {
  const pieces: Uint8Array[] = [];
  for (let at = 0; at < bytes.length; at += FILE_PIECE_BYTES) {
    pieces.push(bytes.subarray(at, Math.min(at + FILE_PIECE_BYTES, bytes.length)));
  }
  return pieces;
}

function joined(pieces: readonly Uint8Array[], size: number): Uint8Array | undefined {
  const out = new Uint8Array(size);
  let at = 0;
  for (const piece of pieces) {
    if (at + piece.length > size) {
      return undefined;
    }
    out.set(piece, at);
    at += piece.length;
  }
  return at === size ? out : undefined;
}

/** Words cut to what a file keeps beside it, by code points. */
function keptWords(words: FileSave["words"]): { readonly text: string; readonly cut: boolean } | undefined {
  if (words === undefined) {
    return undefined;
  }
  const points = [...words.text.toWellFormed()];
  if (points.length === 0 || words.text.trim() === "") {
    return undefined;
  }
  return points.length > MAX_FILE_WORDS ? { text: points.slice(0, MAX_FILE_WORDS).join(""), cut: true } : { text: points.join(""), cut: words.cut };
}

/** A download's host, which a query may match instead of the page's whole address: a path or a query string of it is not what the person named. */
function hostOf(record: FileRecord): string {
  if (record.source.kind !== "download" || record.source.origin === undefined) {
    return "";
  }
  try {
    return new URL(record.source.origin).hostname;
  } catch {
    return "";
  }
}

function matches(record: FileRecord, query: string | undefined, path: string | undefined, where: string | undefined = record.path, fold = false): boolean {
  if (path !== undefined && path !== "" && !within(where, path, fold)) {
    return false;
  }
  if (query === undefined || query.trim() === "") {
    return true;
  }
  const haystack = `${record.name}\n${where ?? ""}\n${hostOf(record)}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/u)
    .filter((word) => word !== "")
    .every((word) => haystack.includes(word));
}

/**
 * Which files a list takes: none in Trash or on their way out (a list of every file asks the tree too), and with a folder named only those directly in it. `undefined`
 * when the list takes every file.
 */
function acceptIn(built: { readonly tree: FolderTree; readonly index: TrashIndex }, folder: string | undefined): (id: string) => boolean {
  const there = folder === "root" ? undefined : folder;
  return (id) => !built.index.hidden(id) && (folder === undefined || built.tree.folderOfFile(id) === there);
}

/** The folder a record names: a version 2 record's own, else the one its `path` resolves to in `tree` (none at the top or when nothing is called that). */
function folderOfRecord(tree: FolderTree, record: FileRecord): string | undefined {
  if (record.v >= 2) {
    return record.folder;
  }
  return record.path === undefined ? undefined : tree.resolve(record.path) || undefined;
}

/** The words a refused move reads as. */
function refusedMove(code: FolderCode): typeof FOLDER_FULL | typeof NOT_FOUND | typeof BAD_MOVE {
  if (code === "limit_reached") {
    return FOLDER_FULL;
  }
  return code === "not_found" ? NOT_FOUND : BAD_MOVE;
}

/** Whether a folder path is `path` or under it: compared as the tree compares names (after NFC, without case) with folders on, exactly as it always was without them. */
function within(where: string | undefined, path: string, fold: boolean): boolean {
  const have = fold ? foldName(where ?? "") : (where ?? "");
  const want = fold ? foldName(path) : path;
  return have === want || have.startsWith(`${want}/`);
}

interface Opened {
  readonly row: FileRow;
  readonly record: FileRecord;
  /** The app whose folder key the file's record, pieces, words and thumbnail are sealed under, when they are; none for a file sealed under `files` alone. */
  readonly appSealed?: string;
}

/** The first byte of a record written without the inner layer: `{`, which the inner layer's header, a map, never starts with. */
const LEGACY_OPEN = 0x7b;

/** Raised when a file's key moved while its pieces were being sealed: the save is undone, as a refusal of the moment. */
class KeyMoved extends Error {}

/** The key id a save sealed under, set by its first seal. */
interface KeyUse {
  kid?: Uint8Array;
}

function sameKid(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/**
 * The total the person reads: `backend` (the backend's own count) less `docsBackend` (what it counts of the documents' move into blobs) plus `own` (what only this object
 * holds, and the documents' whole size). Never below `own`: a count that left out more than the backend holds is cut, never shown as less than what the object holds.
 */
export function shownUsed(backend: number, docsBackend: number, own: number): number {
  return Math.max(0, backend - docsBackend) + own;
}

export class FilesDesk implements ThumbHolder {
  readonly #host: FilesDeskHost;
  readonly #log: Log;
  /** What each work has begun to save but not yet kept, counted with its kept files against its caps so saves made together can't pass them. */
  readonly #reserved = new Map<string, { count: number; bytes: number }>();
  /** The last count of the storage, when it was taken and what this desk has stored in the backend since, so a save that is well within both walls need not ask again. */
  #counted: { readonly at: number; readonly sample: StorageSample; stored: number } | undefined;
  #counting: Promise<Counted & { readonly body: BackendUsage; readonly sample: StorageSample }> | undefined;
  /** Saves over one piece run one at a time: each holds its bytes, its pieces and their sealed copies in memory together. */
  #bigSaving: Promise<unknown> = Promise.resolve();
  /** One settle of what waits at a time. */
  #settling: Promise<void> = Promise.resolve();
  /** One fetch at a time: each holds a whole file in memory, up to 10 MiB, until its parts are sent. */
  #fetching: Promise<void> = Promise.resolve();
  /** Attachments are kept in the Library one at a time (rule 1010). */
  #attaching: Promise<unknown> = Promise.resolve();
  /** The attachments named by a send that has not ended, and how many such sends there are (a send repeated while the first is going). */
  readonly #sending = new Map<string, number>();
  /** Thumbnail puts run one at a time, so two devices' pictures of one file are compared with the record and never with each other (rule 1004). */
  #thumbing: Promise<unknown> = Promise.resolve();
  /** The records opened for the tree, by file, kept while a key is held and replaced when a record is written again. */
  readonly #decoded = new Map<string, { readonly stamp: string; readonly record: FileRecord }>();
  /** The folders of the person (change `drive_folders`): the one writer of folder records and of `parent` and `folder`. */
  readonly #folders: Folders;
  readonly #uploads: UploadDesk;
  /** Locked (change `drive_locked`): the one module that writes a locked record from a plain one and holds an item key. */
  readonly #lock: LockDesk | undefined;
  /** The rewrite of v1 records to version 2, while it runs. */
  #migrating: Promise<void> | undefined;

  constructor(host: FilesDeskHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    this.#folders = new Folders({
      rows: host.rows,
      keys: host.keys,
      now: () => host.now(),
      tree: () => this.#tree(),
      index: () => this.#build().index,
      expand: (id) => {
        const sub = this.#build().index.subtree(id, true);
        return [...sub.files, ...sub.folders];
      },
      tellTrash: (ids, trashed) => this.#tellTrash(ids, trashed),
      wake: (at) => host.wakeAt?.(at),
      fileRecord: (id) => {
        const row = host.rows.get(id);
        return row === undefined ? undefined : this.#opened(row)?.record;
      },
      reviseFile: (id, record) => this.#revise(id, record),
      tellFile: (id) => this.#tellFile(id),
      tellFolder: (id) => this.#tellFolder(id),
      tellFolderGone: (id) => host.broadcastFolder?.({ type: "folder_gone", id }),
      syncOut: () => this.#syncOut(),
      deleteFile: (id) => this.#deleteAny(id),
      deleteFolderRecord: (id) => this.#deleteFolderAny(id),
      keep: (ids) => this.#keepAll(ids),
      log: (event, fields) => this.#log(event, fields),
    });
    this.#uploads = new UploadDesk({
      now: () => host.now(),
      intent: (socket) => this.#intentFor(socket),
      bigFiles: (socket) => host.speaksBigFiles?.(socket) === true,
      room: (total, name) => this.#uploadRoom(total, name),
      folderOk: (folder) => this.#folderOk(folder),
      putBlob: (intent, id, plaintext) => this.#putBlob(intent, id, plaintext),
      dropBlobs: (intent, ids) => this.#deleteBlobs(intent, ids),
      keep: (intent, done, socket) => this.#keepUpload(intent, done, socket),
      keepLocked: (intent, done, socket) => this.#keepLockedUpload(intent, done, socket),
      sendTo: (socket, frame) => host.sendTo(socket, frame),
      log: (event, fields) => this.#log(event, fields),
      failed: (error) => (transient(error) ? undefined : host.failed(error)),
      ...(host.uploadIdleMs === undefined ? {} : { idleMs: host.uploadIdleMs }),
    });
    this.#lock = host.lock === undefined || host.folders !== true ? undefined : new LockDesk(this.#lockSeams(), host.lock);
    // A release this object lost (it restarted before the step ran) is found by what is true now, as at every keys.
    this.#attachedStep(async () => {
      await this.#reconcile();
      await this.#letGo();
    }).catch((error: unknown) => this.#host.failed(error));
  }

  /** The person's Files as a work's commands reach them. A work key that is a Hub app's own is refused: only `filesForApp` makes one. */
  filesFor(work: FilesWork): Files {
    if (appWork(work.key) || work.caps !== undefined) {
      throw new Error("a work of the person's cannot be a Hub app's");
    }
    return this.#filesOf(work);
  }

  #filesOf(work: FilesWork): Files {
    return {
      // read when asked, as the desk asks it for every list: an ended turn stops being the person's
      get reachesAll() {
        return work.owners() && work.attached?.() === true;
      },
      list: (query) =>
        this.#guard(async () => {
          const visible = await this.#visible(work);
          const tree = this.#folderTree();
          const plain = visible
            .filter((it) => matches(it.record, query.query, query.path, this.#pathOf(tree, it), tree !== undefined))
            .map((it) => entry(it, this.#pathOf(tree, it)));
          // what an opening for this work released, under Locked/, after the files outside it
          const inside = this.#openedFor(work)
            .filter((it) => matches(it.record, query.query, query.path, it.path, true))
            .map((it) => entryOf(it.id, it.record, false, it.path));
          return [...plain, ...inside].slice(0, query.limit);
        }),
      info: (id) =>
        this.#guard(async () => {
          const found = await this.#one(work, id);
          if (found === undefined) {
            const inside = this.#openedFor(work).find((it) => it.id === id);
            return inside === undefined ? undefined : entryOf(inside.id, inside.record, false, inside.path);
          }
          return entry(found, this.#pathOf(this.#folderTree(), found));
        }),
      read: (id, from, max) =>
        this.#guard(async () => ((await this.#one(work, id)) === undefined ? this.#readInside(work, id, from, max) : this.#words(work, id, from, max))),
      save: (file) => this.#save(work, file),
      room: (bytes, pending) => this.#room(work, bytes, pending),
      open: (id) => this.#guard(async () => this.#open(work, id)),
      byDigest: (sha256, size) =>
        this.#guard(async () => {
          const wanted = sha256Text(sha256);
          const found = (await this.#visible(work)).find((it) => it.record.sha256 === wanted && it.record.size === size);
          return found === undefined ? undefined : entry(found);
        }),
      move: (id, change) => this.#guard(async () => this.#move(work, id, change)),
      trash: (ids) => this.#guard(async () => this.#trashFor(work, ids)),
      usage: () => this.#guard(async () => this.driveUsage()),
      ...(this.#host.folders === true ? this.#folderCommands(work) : {}),
      ...(this.#lock === undefined || this.#host.folders !== true ? {} : { locked: this.#lockedFor(work, this.#lock) }),
    };
  }

  /** The files and the folder (a path) a card to move into Locked names, each with its name; undefined when one is not there. */
  async #namedForLock(
    work: FilesWork,
    change: { readonly files: readonly string[]; readonly folder?: string },
  ): Promise<{ id: string; name: string }[] | undefined> {
    const ids = [...change.files];
    if (change.folder !== undefined) {
      const folder = this.#tree().resolve(change.folder);
      if (folder === undefined || folder === "") {
        return undefined;
      }
      ids.push(folder);
    }
    const items: { id: string; name: string }[] = [];
    for (const id of ids) {
      const name = isFolderId(id) ? this.#tree().folder(id)?.name : (await this.#one(work, id))?.record.name;
      if (name === undefined) {
        return undefined;
      }
      items.push({ id, name });
    }
    return items;
  }

  /** What an opening for `work` released, read: the work is `locked_read` as soon as it reads any of it, however the opening came (an answer after the ask timed out included). */
  #openedFor(work: FilesWork): ReturnType<LockDesk["opened"]> {
    const found = this.#lock?.opened(work.key) ?? [];
    if (found.length > 0) {
      work.lockedRead?.();
    }
    return found;
  }

  async #readInside(work: FilesWork, id: string, from: number, max: number): Promise<{ readonly text: string; readonly total: number } | undefined> {
    if (this.#openedFor(work).every((it) => it.id !== id)) {
      return undefined;
    }
    return this.#lock?.readWords(work.key, id, from, max);
  }

  /** Locked as the model's commands reach it (the lab catalogue): that it exists, whether it is open for this work, the ask to open it and the card to move into it. */
  #lockedFor(work: FilesWork, lock: LockDesk): LockedFiles {
    const may = (): void => {
      if (!work.owners() || work.mayAskLocked?.() !== true) {
        throw new CommandError({
          code: "not_allowed",
          message: "Locked opens or takes files only when the person's own words in this chat ask for it.",
          hint: "Ask them to do it themselves, or ask again in a new chat.",
        });
      }
    };
    return {
      exists: () => lock.info() !== undefined,
      isOpen: () => lock.holding() > 0 && lock.keysOf(work.key).length > 0,
      open: async () => {
        may();
        const answer = await this.askLocked(work.key, await work.said?.());
        if (answer === "opened") {
          work.lockedRead?.();
        }
        return answer;
      },
      moveIn: async (change) => {
        may();
        const items = await this.#namedForLock(work, change);
        if (items === undefined) {
          return undefined;
        }
        if (lock.info() === undefined || this.#host.askDevices === undefined) {
          return 0;
        }
        // a turn raises a few cards, not a stream of them
        const raised = this.#lockCards.get(work.key) ?? 0;
        if (raised >= LOCK_CARDS_PER_WORK) {
          throw new CommandError({
            code: "limit_reached",
            message: "Cards to move files into Locked are asked as often as they should be in one chat.",
            hint: "Tell them what is waiting.",
          });
        }
        this.#lockCards.set(work.key, raised + 1);
        this.#host.askDevices({ type: "lock_put_request", request: drawId(), items });
        return items.length;
      },
    };
  }

  /**
   * The person's Drive as a pod app with the Drive capabilities reaches it (the bundle standard, rule 12): the files the person keeps, never another app's own, and what it saves
   * is a file of the person's own Drive under a work key of the app's, counted as Drive storage. The folders the person limited the app to are the call desk's to apply, each call.
   */
  filesForDrive(record: string): Files {
    if (!record.startsWith("a-") || !isHubAppId(record.slice(2))) {
      throw new Error("a Drive's app is a pod app's record");
    }
    return this.#filesOf({ key: `${DRIVE_WORK}${record}`, owners: () => true, caps: { files: APP_FILES_MAX, bytes: APP_FILES_BYTES } });
  }

  /**
   * A Hub app's own files (the apps spec, rule 18): rows of the person's Files under the work key `app:<id>`, which is made here and nowhere else, from the id the
   * Hub apps desk loaded the sandbox for, never from anything a call says. The work is nobody's own (`owners` is false), so it sees only its rows; it keeps at most
   * `APP_FILES_MAX` files and `APP_FILES_BYTES` bytes, counted in the Drive as the app's; and it is not a task, so a task's cap does not apply. Every method answers
   * a file of any other work, a malformed id and an id nothing has the same way, after one lookup.
   */
  filesForApp(app: string): AppFilesStore {
    if (!isHubAppId(app)) {
      throw new Error("a Hub app's files are for a Hub app's id");
    }
    const work: FilesWork = { key: `${APP_WORK}${app}`, owners: () => false, app, caps: { files: APP_FILES_MAX, bytes: APP_FILES_BYTES } };
    const stored = (opened: Opened): StoredFile => ({
      id: opened.row.id,
      name: opened.record.name,
      media: opened.record.media,
      size: opened.record.size,
      at: opened.record.at,
    });
    // A key not held or a backend out of reach may be back: those are `unavailable` to the app. A fault of ours is the host's, and ends the call.
    const guarded = async <T, U>(task: () => Promise<T>, otherwise: U): Promise<T | U> => {
      try {
        return await task();
      } catch (error) {
        if (transient(error)) {
          return otherwise;
        }
        throw error;
      }
    };
    // The one lookup: the row of this id, and it is the app's or it is nothing. The id is cut where no id is longer, so the lookup is the same size whatever the app sent.
    const own = async (id: string): Promise<FileRow | undefined> => {
      await this.#ready();
      const row = this.#host.rows.get(id.length > 64 ? "" : id);
      return row === undefined || row.work !== work.key ? undefined : row;
    };
    return {
      put: async (bytes, name, media) => {
        const saved = await this.#save(work, { bytes, name, media, source: { kind: "output" } }, false);
        if (saved.ok) {
          return { ok: true, file: { id: saved.entry.id, name: saved.entry.name, media: saved.entry.media, size: saved.entry.size, at: saved.entry.at } };
        }
        // A task's cap on an app's puts is the app's own room; the rest is the Drive's or the item's.
        return { ok: false, refusal: refusalOf(saved.why === "task_cap" ? "app_room" : saved.why) };
      },
      read: (id, room) =>
        guarded<StoredRead, StoredRead>(
          async () => {
            const row = await own(id);
            const opened = row === undefined ? undefined : this.#opened(row, app);
            if (opened === undefined) {
              return { ok: false, why: "not_found" };
            }
            if (opened.record.size > room) {
              return { ok: false, why: "too_large" };
            }
            const full = await this.#open(work, opened.row.id);
            return full === undefined ? { ok: false, why: "not_found" } : { ok: true, file: stored(opened), bytes: full.bytes };
          },
          { ok: false, why: "unavailable" },
        ),
      list: (limit) =>
        guarded(
          async () => {
            await this.#ready();
            const files = this.#openedAll(this.#host.rows.ownedBy(work.key), app).slice(0, limit).map(stored);
            return { ok: true as const, files };
          },
          { ok: false as const },
        ),
      remove: (id) =>
        guarded<"removed" | "not_found" | "unavailable", "unavailable">(async () => {
          // A row that does not open is still the app's: it is deleted by its id, as a wipe does.
          const row = await own(id);
          if (row === undefined) {
            return "not_found";
          }
          return (await this.#delete(row.id, app)) ? "removed" : "not_found";
        }, "unavailable"),
      keep: () => guarded(() => this.#keepFolder(work.key, app), 0),
      wipe: async () => {
        let gone = 0;
        let left = 0;
        for (const row of this.#host.rows.ownedBy(work.key)) {
          if (await guarded(async () => this.#delete(row.id, app), false)) {
            gone += 1;
          } else {
            left += 1;
          }
        }
        return { gone, left };
      },
    };
  }

  /**
   * Hands the app's files to the person (Save its files to Drive). Where the app seal is made a file sealed under the app's folder key cannot be handed over where it is: Remove would
   * destroy the key it opens with. It is copied out sealed as the person's own, and the app's copy is deleted; the person's copy is a new file. A file that is not app-sealed (written
   * before) is handed over where it is, and needs no key. Answers how many files the person has now.
   */
  async #keepFolder(work: string, app: string): Promise<number> {
    if (this.#host.appSeal === undefined) {
      return this.#handOver(work, app);
    }
    let moved = 0;
    for (const row of this.#host.rows.ownedBy(work)) {
      const opened = this.#opened(row, app);
      if (opened === undefined) {
        // Sealed under a key that is gone, it can never be read, so there is nothing of it to hand over: it is deleted by its id, as the wipe does. One that does not open for
        // want of a key held now stays the app's, and goes with its Clear or Remove.
        if (this.#sealGone(row, app)) {
          await this.#delete(row.id, app);
        }
        continue;
      }
      if (opened.appSealed === undefined) {
        moved += this.#handOverOne(row.id, app);
      } else if ((await this.#copyOut(row.id)) === "done" && (await this.#delete(row.id))) {
        moved += 1;
      }
    }
    return moved;
  }

  /** Hands every row of the app's folder to the person where it is: no bytes are read or copied. Answers how many moved. */
  #handOver(work: string, app: string): number {
    const moved = this.#host.rows.keptFrom(work, app);
    for (const row of moved) {
      const opened = this.#opened(row);
      if (opened !== undefined) {
        this.#host.broadcast({ type: "file", file: refOf(row.id, opened.record, row.state === "waiting", row) });
      }
    }
    return moved.length;
  }

  /** Hands one row over where it is, and tells the devices; 1 for the file moved. */
  #handOverOne(id: string, app: string): number {
    this.#host.rows.markFrom(id, app);
    const row = this.#host.rows.get(id);
    const opened = row === undefined ? undefined : this.#opened(row);
    if (row !== undefined && opened !== undefined) {
      this.#host.broadcast({ type: "file", file: refOf(row.id, opened.record, row.state === "waiting", row) });
    }
    return 1;
  }

  /** What the task `runId` kept and the person still has, for its detail: none when it kept nothing (or a task past the days its line is remembered). */
  taskKept(runId: string): { readonly files: number; readonly bytes: number } | undefined {
    const kept = this.#host.rows.drive.runKept(`run:${runId}`);
    return kept.files > 0 ? kept : undefined;
  }

  /** The Hub apps that own files of their own now. */
  appsWithFiles(): string[] {
    return this.#host.rows.appOwners();
  }

  /** A file as a device holds it, with whose it is as its row says. */
  #refOf(id: string, record: FileRecord, waiting: boolean, tree?: FolderTree): FileRef {
    return refOf(
      id,
      record,
      waiting,
      this.#host.rows.get(id), // a file kept while no key is held (it waits) has no tree to be placed in: it is at the top until one comes
      this.#host.folders === true && this.#host.keys.holds("files") ? this.#placeOf(tree ?? this.#tree(), id, record) : undefined,
    );
  }

  /** Keys came or went: an opening whose end has passed, or whose `files` key is gone, is zeroed now. */
  lockSweep(): void {
    this.#lock?.sweep();
  }

  /** Sweeps Trash and asks the alarm for the next time it is due. */
  #wakeTrash(): void {
    const next = this.trashSweep();
    if (next !== undefined) {
      this.#host.wakeAt?.(next);
    }
  }

  /** The cards to move into Locked each work has raised, dropped with the work. */
  readonly #lockCards = new Map<string, number>();

  /** A work ended: its files stay, owned by no work. */
  workEnded(key: string): void {
    this.#lock?.end(key);
    this.#lockCards.delete(key);
    this.#reserved.delete(key);
    this.#host.rows.workEnded(key);
  }

  /** Keys came: what waited is sealed again and stored, records the backend didn't take are sent again, and orphaned blobs deleted. */
  keysCame(): void {
    // The notes are walked at every keys, whichever keys came: what is true of them needs no key. What waited for a key is kept now, and files whose messages
    // went meanwhile are let go; reads do not wait for either.
    this.#attachedStep(() => this.#catchUp()).catch((error: unknown) => this.#host.failed(error));
    this.#wakeTrash();
    if (!this.#host.keys.holds("files")) {
      return;
    }
    this.#lock?.resume();
    this.#settling = this.#settling.then(() => this.#settle()).catch((error: unknown) => this.#host.failed(error));
  }

  // --- The person's own folders (change `drive_folders`) ---

  /** The tree as the records stand now, or undefined with folders off. */
  #folderTree(): FolderTree | undefined {
    return this.#host.folders === true ? this.#tree() : undefined;
  }

  /** The live tree of folders and where each file sits: what is in Trash, and what is on its way out, is absent from it. Throws when no key is held. */
  #tree(): FolderTree {
    return this.#build().tree;
  }

  /**
   * The live tree (built from the opened records, the sealed ones staying sealed, and dropped with the keys) and the index of Trash over every item. A trash root and its
   * subtree are in the index and not in the tree, so every lookup the tree answers (a list, a path, a name, a save, a command) finds them absent: the one place liveness is decided.
   * The clear mark of Trash beside a row is a cache of the sealed `trashed`, written again here whenever it differs (an object rebuilt from the backend has none).
   */
  #build(): { readonly tree: FolderTree; readonly index: TrashIndex } {
    if (!this.#host.keys.holds("files")) {
      this.#decoded.clear();
      throw new Locked();
    }
    const rows = this.#host.rows;
    const gone = new Set(rows.goneItems());
    const everyFolder = this.#folders.records();
    // a version 1 record's `path` is resolved through the folder records until its record is rewritten
    const base = new FolderTree(
      everyFolder.filter((it) => !gone.has(it.id)).map((it) => ({ id: it.id, name: it.record.name, parent: it.record.parent })),
      [],
    );
    const everyFile: { readonly id: string; readonly record: FileRecord; readonly folder: string | undefined; readonly marked: number | undefined }[] = [];
    const live = new Set<string>();
    for (const head of rows.heads()) {
      if (!head.authed || appWork(head.work) || gone.has(head.id)) {
        continue;
      }
      live.add(head.id);
      const record = this.#cached(head);
      if (record === undefined) {
        continue;
      }
      everyFile.push({ id: head.id, record, folder: folderOfRecord(base, record), marked: head.trashed });
    }
    for (const id of this.#decoded.keys()) {
      if (!live.has(id)) {
        this.#decoded.delete(id);
      }
    }
    const marks = new Map(rows.folders().map((row) => [row.id, row.trashed]));
    const index = new TrashIndex(
      [
        ...everyFolder.map((it) => ({ id: it.id, kind: "folder" as const, parent: it.record.parent, trashed: it.record.trashed?.at })),
        ...everyFile.map((it) => ({ id: it.id, kind: "file" as const, parent: it.folder, trashed: it.record.trashed?.at })),
      ],
      gone,
    );
    for (const it of [
      ...everyFolder.map((each) => ({ id: each.id, marked: marks.get(each.id), record: each.record })),
      ...everyFile.map((each) => ({ id: each.id, marked: each.marked, record: each.record })),
    ]) {
      if (it.marked !== it.record.trashed?.at && !index.removed(it.id)) {
        rows.setTrashed(it.id, it.record.trashed?.at);
      }
    }
    const folders = everyFolder.filter((it) => !index.hidden(it.id)).map((it) => ({ id: it.id, name: it.record.name, parent: it.record.parent }));
    const files: TreeFile[] = everyFile.filter((it) => !index.hidden(it.id)).map((it) => ({ id: it.id, name: it.record.name, folder: it.folder }));
    const tree = new FolderTree(folders, files);
    if (tree.orphans.length > 0) {
      this.#log("tree.orphan", { count: tree.orphans.length });
    }
    return { tree, index };
  }

  #cached(head: FileHead): FileRecord | undefined {
    const held = this.#decoded.get(head.id);
    if (held?.stamp === head.stamp) {
      return held.record;
    }
    const row = this.#host.rows.get(head.id);
    const record = row === undefined ? undefined : this.#opened(row)?.record;
    if (record === undefined) {
      this.#decoded.delete(head.id);
      return undefined;
    }
    this.#decoded.set(head.id, { stamp: head.stamp, record });
    return record;
  }

  /** Where the tree puts a file, as a device is told it. */
  #placeOf(tree: FolderTree, id: string, record: FileRecord): Place {
    const folder = tree.file(id) === undefined ? folderOfRecord(tree, record) : tree.folderOfFile(id);
    const path = folder === undefined ? undefined : tree.pathOf(folder);
    return { folder, path: path === "" ? undefined : path };
  }

  /** The folder path of an opened file for commands: the tree's with folders on, the record's own else. */
  #pathOf(tree: FolderTree | undefined, opened: Opened): string | undefined {
    if (tree === undefined) {
      return undefined;
    }
    const place = this.#placeOf(tree, opened.row.id, opened.record);
    return place.folder === undefined ? "" : (place.path ?? "");
  }

  /** Writes a file's next record in place of its last: the same version again while the backend hasn't taken it, else the next. */
  #revise(id: string, record: FileRecord): void {
    const row = this.#host.rows.get(id);
    if (row === undefined) {
      throw new Error("file row gone");
    }
    const version = row.synced ? row.version + 1 : row.version;
    this.#host.rows.revised(id, version, this.#host.keys.seal(fileContext(id, version), encodeFileRecord(record)));
  }

  #tellFile(id: string): void {
    const row = this.#host.rows.get(id);
    const opened = row === undefined ? undefined : this.#opened(row);
    if (opened !== undefined && row !== undefined) {
      this.#host.broadcast({ type: "file", file: this.#refOf(id, opened.record, row.state === "waiting") });
    }
  }

  #folderFrame(tree: FolderTree, id: string, record: { readonly name: string; readonly at: number; readonly changed: number }): ServerFrame {
    const parent = tree.parentOf(id);
    return {
      type: "folder",
      id,
      name: record.name,
      ...(parent === undefined ? {} : { parent }),
      at: new Date(record.at).toISOString(),
      changed: new Date(record.changed).toISOString(),
      count: tree.count(id),
    };
  }

  #tellFolder(id: string): void {
    const found = this.#folders.records().find((it) => it.id === id);
    if (found !== undefined) {
      this.#host.broadcastFolder?.(this.#folderFrame(this.#tree(), id, found.record));
    }
  }

  /** A folder in Trash as a connection that speaks `drive_trash` is told it: the node as it stood, with when it went. */
  #trashedFolderFrame(
    index: TrashIndex,
    id: string,
    record: {
      readonly name: string;
      readonly parent?: string | undefined;
      readonly at: number;
      readonly changed: number;
      readonly trashed?: { readonly at: number } | undefined;
    },
  ): ServerFrame {
    return {
      type: "folder",
      id,
      name: record.name,
      ...(record.parent === undefined ? {} : { parent: record.parent }),
      at: new Date(record.at).toISOString(),
      changed: new Date(record.changed).toISOString(),
      count: index.countOf(id),
      ...(record.trashed === undefined ? {} : { trashed: record.trashed.at }),
    };
  }

  /**
   * Tells every connection that `ids` went to Trash or came back. A connection that said `drive_trash` gets the root as a `file` or `folder` with `trashed` (without it for a
   * restore) and finds what is under a folder hidden by ancestry; an older one is sent each file and folder under it gone, or, at a restore, each as it stands.
   */
  #tellTrash(ids: readonly string[], trashed: boolean): void {
    const { tree, index } = this.#build();
    const frameOf = (id: string, live: boolean): ServerFrame | undefined => {
      const folder = this.#folders.records().find((it) => it.id === id);
      if (folder !== undefined) {
        return live ? this.#folderFrame(tree, id, folder.record) : this.#trashedFolderFrame(index, id, folder.record);
      }
      const row = this.#host.rows.get(id);
      const opened = row === undefined ? undefined : this.#opened(row);
      return opened === undefined || row === undefined ? undefined : { type: "file", file: this.#refOf(id, opened.record, row.state === "waiting", tree) };
    };
    for (const id of ids) {
      const sub = index.subtree(id);
      for (const each of sub.files) {
        this.#host.fileGone?.(each, trashed ? "trashed" : "restored");
      }
      const everyone = [...sub.files, ...sub.folders];
      const older: ServerFrame[] = trashed
        ? everyone.map((each): ServerFrame => (each.startsWith("d") ? { type: "folder_gone", id: each } : { type: "file_gone", id: each }))
        : everyone.flatMap((each) => frameOf(each, true) ?? []);
      const capable = frameOf(id, !trashed);
      if (capable === undefined) {
        continue;
      }
      if (this.#host.broadcastTrash === undefined) {
        this.#host.broadcast(capable);
        continue;
      }
      this.#host.broadcastTrash(capable, older);
    }
  }

  /**
   * The 30 days, kept with no key, no intent and no session: each trash root past its time is journalled and gone from every list at once, and every connection told. Its
   * sealed bytes leave the backend when the drain next has keys. Answers when Trash is next due, for the alarm.
   */
  trashSweep(): number | undefined {
    if (this.#host.folders !== true) {
      return undefined;
    }
    const swept = this.#folders.sweep(this.#host.now());
    if (swept.length > 0) {
      for (const id of swept) {
        if (id.startsWith("d")) {
          this.#host.broadcastFolder?.({ type: "folder_gone", id });
        } else {
          this.#host.broadcast({ type: "file_gone", id });
          this.#host.fileGone?.(id, "deleted");
        }
      }
      this.#log("files.trash_sweep", { count: swept.length });
      this.#folders.drain().catch((error: unknown) => this.#host.failed(error));
    }
    const first = this.#host.rows.firstTrashed();
    return first === undefined ? undefined : first + TRASH_MS;
  }

  /** Sends the records the backend has not taken, folders first, when an intent is held. */
  async #syncOut(): Promise<void> {
    const intent = await this.#host.intent();
    if (intent === undefined) {
      return;
    }
    for (const row of this.#host.rows.unsyncedFolders()) {
      await this.#sync(intent, row.id);
    }
    for (const row of this.#host.rows.unsynced()) {
      await this.#sync(intent, row.id);
    }
  }

  /** Deletes a file for good: a locked one by its outer form (no key opens it here), any other as always. */
  async #deleteAny(id: string): Promise<boolean> {
    if (this.#lock?.isLocked(id) === true) {
      return (await this.#lock.remove([id])).ok;
    }
    return this.#delete(id);
  }

  async #deleteFolderAny(id: string): Promise<boolean> {
    if (this.#lock?.isLocked(id) === true) {
      return (await this.#lock.remove([id])).ok;
    }
    return this.#deleteFolderRecord(id);
  }

  async #deleteFolderRecord(id: string): Promise<boolean> {
    const row = this.#host.rows.folder(id);
    if (row === undefined) {
      return true;
    }
    const intent = await this.#host.intent();
    if (intent === undefined) {
      throw new Locked();
    }
    return this.#deleteRecord(intent, id, row, FOLDER_KIND);
  }

  /** The person keeps these files: naming or filing one made of an attachment is keeping it (rule 1010). False when one is already gone. */
  async #keepAll(ids: readonly string[]): Promise<boolean> {
    return this.#attachedStep(async () => {
      if (ids.some((id) => this.#host.rows.get(id) === undefined)) {
        return false;
      }
      for (const id of ids) {
        this.#host.rows.pin(id);
      }
      return true;
    });
  }

  /**
   * Makes a folder record for every segment of every version 1 `path`, once after the deploy and again after a record that waited for a key may have been one; then
   * starts rewriting the records to version 2 in batches. Synchronous up to the batches, so a list that follows resolves every path.
   */
  #foldPaths(): void {
    if (this.#host.folders !== true || !this.#host.keys.holds("files") || this.#host.rows.pathsFolded()) {
      return;
    }
    const v1 = this.#v1();
    this.#folders.migratePaths(v1.flatMap((it) => (it.record.path === undefined ? [] : [it.record.path])));
    this.#host.rows.setPathsFolded(true);
    if (v1.length > 0 && this.#migrating === undefined) {
      this.#migrating = this.#rewrite().finally(() => {
        this.#migrating = undefined;
      });
      this.#migrating.catch((error: unknown) => this.#host.failed(error));
    }
  }

  #v1(): { readonly id: string; readonly record: FileRecord }[] {
    const out: { id: string; record: FileRecord }[] = [];
    for (const head of this.#host.rows.heads()) {
      const record = head.authed && !appWork(head.work) ? this.#cached(head) : undefined;
      if (record !== undefined && record.v === 1) {
        out.push({ id: head.id, record });
      }
    }
    return out;
  }

  async #rewrite(): Promise<void> {
    for (;;) {
      const left = this.#v1().map((it) => it.id);
      if (left.length === 0 || !this.#host.keys.holds("files")) {
        break;
      }
      this.#folders.rewriteV1(left);
      await Promise.resolve();
    }
    const intent = await this.#host.intent();
    if (intent !== undefined) {
      await this.#syncOut();
    }
  }

  // --- A device's folder frames and uploads ---

  /** One part of a file a device adds (capability `drive_folders`). */
  async put(socket: WebSocket, frame: FilePutFrame): Promise<void> {
    if (this.#host.folders !== true) {
      this.#host.sendTo(socket, { type: "files_result", opId: frame.opId, outcome: "refused", code: "unavailable" });
      this.#log("files.upload", { outcome: "refused", code: "unavailable" });
      return;
    }
    if (frame.part === 1) {
      try {
        await this.#ready(socket);
      } catch (error) {
        const code = this.#codeOf(error);
        this.#host.sendTo(socket, { type: "files_result", opId: frame.opId, outcome: "refused", code });
        this.#log("files.upload", { outcome: "refused", code });
        return;
      }
    }
    // Locked takes a full device's upload only, and only once a lock is set up; the check of the statement is the Locked desk's, at the record.
    if (frame.locked !== undefined && (this.#lock?.info() === undefined || this.#host.deviceOf?.(socket) === undefined)) {
      this.#host.sendTo(socket, { type: "files_result", opId: frame.opId, outcome: "refused", code: "invalid" });
      this.#log("files.upload", { outcome: "refused", code: "invalid" });
      return;
    }
    await this.#uploads.put(socket, frame);
  }

  async #keepLockedUpload(
    _intent: LiveIntent,
    done: { readonly locked: LockedUpload; readonly total: number; readonly sha256: string; readonly pieces: readonly string[] },
    socket: WebSocket,
  ): Promise<{ readonly ok: true; readonly id: string } | { readonly ok: false; readonly code: "not_found" | "limit_reached" | "unavailable" }> {
    const wrap = b64(done.locked.wrap);
    const sealed = b64(done.locked.sealed);
    const statement = b64(done.locked.lockPut);
    if (this.#lock === undefined || wrap === undefined || sealed === undefined || statement === undefined) {
      return { ok: false, code: "unavailable" };
    }
    const proved = this.#host.provedOf?.(socket);
    const kept = await this.#lock.keepUpload({
      id: done.locked.id,
      wrap,
      sealed,
      statement,
      total: done.total,
      sha256: done.sha256,
      pieces: done.pieces,
      ...(done.locked.batch === undefined ? {} : { batch: done.locked.batch }),
      ...(proved === undefined ? {} : { proved }),
    });
    if (kept.ok) {
      return { ok: true, id: done.locked.id };
    }
    return { ok: false, code: kept.code === "limit_reached" || kept.code === "not_found" ? kept.code : "unavailable" };
  }

  /** Resolves once the rewrite of version 1 records to version 2 has ended (at once when none runs). */
  async migrated(): Promise<void> {
    await this.#migrating;
  }

  /** A connection closed: the uploads it had open are let go and their pieces deleted. */
  closed(socket: WebSocket): Promise<void> {
    return this.#uploads.closed(socket);
  }

  /** Called for each `file_put` before it is queued: false when the frame is dropped because the upload passed its window (capability `drive_big_files`). */
  admit(socket: WebSocket, frame: FilePutFrame): boolean {
    return this.#uploads.admit(socket, frame);
  }

  /** The most data bytes an upload had admitted and not yet stored (for the test that a device cannot pile a file up in the queue). */
  get uploadPeakAdmitted(): number {
    return this.#uploads.peakAdmitted;
  }

  /** The most bytes one read by piece held at once (for the test that a big file is never held whole). */
  fetchPeakHeld = 0;

  /** The bytes the largest upload held at once in this object (for the test that a file is never held whole). */
  get uploadPeakHeld(): number {
    return this.#uploads.peakHeld;
  }

  async #uploadRoom(total: number, name: string): Promise<"ok" | "full" | "unavailable"> {
    if (!this.#host.listed()) {
      return "unavailable";
    }
    // What a save of this file would take sealed, with room for its words: asked once, before a byte moves.
    const takes = copyBound({ main: total, words: total <= FILE_PIECE_BYTES ? Math.min(total, MAX_FILE_WORDS * 4) : 0, preview: 0, name });
    return (await this.#growthRoom(takes, takes)) === "full" ? "full" : "ok";
  }

  #folderOk(folder: string | undefined): "ok" | "not_found" | "limit_reached" {
    if (folder === undefined) {
      return this.#tree().count(undefined) >= 10_000 ? "limit_reached" : "ok";
    }
    const plan = this.#tree().planPut(folder, "x");
    if (plan.ok) {
      return "ok";
    }
    return plan.code === "limit_reached" ? "limit_reached" : "not_found";
  }

  /** Seals and stores one blob of an upload, noted as pending first (a crash before the record leaves it to be found and deleted). */
  async #putBlob(intent: LiveIntent, id: string, plaintext: Uint8Array): Promise<"ok" | "full" | "unavailable"> {
    this.#host.rows.pending([id], this.#host.now());
    const sealed = this.#host.keys.seal(fileBlobContext(id), plaintext);
    const answer = await this.#host.backend.putBlob(intent, id, sealed);
    if (!answer.ok) {
      await this.#deleteBlobs(intent, [id]);
      return answer.code === "quota_exceeded" || answer.code === "disk_full" ? "full" : "unavailable";
    }
    if (this.#counted !== undefined) {
      this.#counted.stored += sealed.length;
    }
    return "ok";
  }

  /** The record of an upload, written last, once every piece is stored and its digest held. */
  async #keepUpload(
    intent: LiveIntent,
    done: UploadDone,
    socket: WebSocket,
  ): Promise<
    { readonly ok: true; readonly id: string; readonly name: string } | { readonly ok: false; readonly code: "not_found" | "limit_reached" | "unavailable" }
  > {
    const tree = this.#tree();
    const plan = tree.planPut(done.folder, done.name);
    if (!plan.ok) {
      return { ok: false, code: plan.code === "limit_reached" ? "limit_reached" : "not_found" };
    }
    const id = newFileId();
    const at = this.#host.now();
    const device = this.#host.deviceOf?.(socket);
    const record: FileRecord = {
      v: 2,
      name: plan.name,
      media: done.media,
      size: done.size,
      sha256: done.sha256,
      ...(done.folder === undefined ? {} : { folder: done.folder }),
      changed: at,
      ...(device === undefined ? {} : { device }),
      ...done.details,
      source: { kind: "device" },
      at,
      pieces: [...done.pieces],
      ...(done.words === undefined ? {} : { words: done.words }),
    };
    const blobs = [...done.pieces, ...(done.words === undefined ? [] : [done.words.blob])];
    const sealed = this.#host.keys.seal(fileContext(id, 1), encodeFileRecord(record));
    const work = `upload:${id}`;
    this.#host.rows.putStored({ id, at, bytes: record.size, sealed, work, class: classOfMedia(record.media) }, blobs);
    this.#host.rows.workEnded(work);
    if (this.#counted !== undefined) {
      this.#counted.stored += sealed.length;
    }
    await this.#sync(intent, id);
    this.#host.broadcast({ type: "file", file: this.#refOf(id, record, false) });
    this.#log("files.save", { outcome: "stored", size: record.size, pieces: record.pieces.length });
    return { ok: true, id, name: plan.name };
  }

  async folderMake(socket: WebSocket, frame: FolderMakeFrame): Promise<void> {
    await this.#itemOp(socket, frame.opId, "files.copy", async () => this.#folders.make(frame.name, frame.parent));
  }

  async itemsMove(socket: WebSocket, frame: ItemsMoveFrame): Promise<void> {
    await this.#itemOp(socket, frame.opId, "files.move", async () => {
      this.#appItems(frame.items);
      const locked = await this.#lockedMove(frame, socket);
      if (locked !== undefined) {
        return locked;
      }
      return this.#folders.move(frame.items, frame.to);
    });
  }

  async itemRename(socket: WebSocket, frame: ItemRenameFrame): Promise<void> {
    await this.#itemOp(socket, frame.opId, "files.move", async () => {
      this.#appItems([frame.id]);
      return this.#folders.rename(frame.id, frame.name);
    });
  }

  async itemsDelete(socket: WebSocket, frame: ItemsDeleteFrame): Promise<void> {
    await this.#itemOp(socket, frame.opId, "files.delete", async () => {
      this.#appItems(frame.items);
      const verdict = this.#speaksTrash(socket) ? this.#deletable(frame.items) : "ok";
      if (verdict !== "ok") {
        return { ok: false, code: verdict };
      }
      // Locked items go by id with no key (the outer form names their blobs); the delete of the rest is the folders'.
      const inside = this.#lock === undefined ? [] : frame.items.filter((id) => this.#lock?.isLocked(id) === true);
      if (inside.length > 0) {
        // A browser holds no lock: only a full device (which proved a device id) deletes locked items.
        if (this.#host.deviceOf?.(socket) === undefined) {
          return { ok: false, code: "invalid" };
        }
        if (inside.length !== frame.items.length) {
          return { ok: false, code: "invalid" };
        }
        return this.#lock?.remove(inside) ?? { ok: false, code: "unavailable" };
      }
      return this.#folders.remove(frame.items);
    });
  }

  /** Whether a connection speaks `drive_trash`: its delete takes trash roots only, and it is told a trash as an item with `trashed`. */
  #speaksTrash(socket: WebSocket): boolean {
    return this.#host.speaksTrash?.(socket) === true;
  }

  /** The locked items among `items`: undefined when none are, and a refusal for a mix, or for a connection that is not a full device (a browser holds no lock). */
  #lockedAmong(socket: WebSocket, items: readonly string[]): readonly string[] | undefined | "invalid" {
    const inside = this.#lock === undefined ? [] : items.filter((id) => this.#lock?.isLocked(id) === true);
    if (inside.length === 0) {
      return undefined;
    }
    return this.#host.deviceOf?.(socket) === undefined || inside.length !== items.length ? "invalid" : inside;
  }

  /**
   * Moves items to Trash (capability `drive_trash`): all plain or all locked, each a live item; the server sets the time. With `docs` (capability `doc_trash`) the documents
   * named go with them, all or none: the documents are checked first and moved once the files have.
   */
  async itemsTrash(socket: WebSocket, frame: ItemsTrashFrame): Promise<void> {
    await this.#itemOp(socket, frame.opId, "files.trash", async () => {
      this.#appItems(frame.items);
      const inside = this.#lockedAmong(socket, frame.items);
      if (inside === "invalid" || (inside !== undefined && frame.docs !== undefined)) {
        return { ok: false, code: "invalid" };
      }
      if (inside !== undefined) {
        return this.#lock?.trash(inside, this.#host.now()) ?? { ok: false, code: "unavailable" };
      }
      return this.#withDocs(socket, frame.docs, true, () => this.#folders.trash(frame.items), frame.items.length === 0);
    });
  }

  /**
   * The documents of a Trash frame moved (`into` Trash or out of it) together with its files and folders: refused `invalid` from a connection that did not say `doc_trash`,
   * `no_keys` while the documents can't be read, `not_found` when any is not where it would move from. They are checked before the files move and moved after, so a refusal
   * of either leaves the other as it was, and a document keeps the time it went into Trash.
   */
  async #withDocs(
    socket: WebSocket,
    docs: readonly string[] | undefined,
    into: boolean,
    files: () => Promise<{ readonly ok: true; readonly name?: string | undefined } | { readonly ok: false; readonly code: FolderCode }>,
    docsOnly: boolean,
  ): Promise<{ readonly ok: true; readonly name?: string | undefined } | { readonly ok: false; readonly code: FolderCode }> {
    if (docs === undefined) {
      return files();
    }
    const port = this.#host.docs?.();
    if (this.#host.speaksDocTrash?.(socket) !== true || port === undefined) {
      return { ok: false, code: "invalid" };
    }
    if (!port.ready()) {
      return { ok: false, code: "no_keys" };
    }
    if ((await port.check(docs, into)) !== "ok") {
      return { ok: false, code: "not_found" };
    }
    if (!docsOnly) {
      const done = await files();
      if (!done.ok) {
        return done;
      }
    }
    // A name is told for one item put back: with documents beside it, it is more than one.
    return (await port.move(docs, into)) === "ok" ? { ok: true } : { ok: false, code: "not_found" };
  }

  /** Moves files to Trash for a desk of the object's own (Music's "Delete"), or deletes them where the Drive keeps no Trash; false when it could not be done. */
  async trashFiles(ids: readonly string[]): Promise<boolean> {
    try {
      await this.#ready();
      await this.#migrating;
      if (this.#host.folders !== true) {
        return (await Promise.all(ids.map((id) => this.#delete(id)))).every(Boolean);
      }
      return (await this.#folders.trash(ids)).ok;
    } catch (error) {
      this.#codeOf(error);
      return false;
    }
  }

  /**
   * `sylo files trash`: each file the work reaches (`#one`, the reach every command of the work has) goes to Trash through the step a device's move to Trash takes, or,
   * where the Drive keeps no Trash, is deleted as a device's delete is there. A file waiting to be stored keeps its place: its record changes only once a device gives the key.
   */
  async #trashFor(work: FilesWork, ids: readonly string[]): Promise<readonly FileTrashed[]> {
    await this.#ready();
    await this.#migrating;
    const found = await this.#trashable(work, ids);
    const going = found.filter((each) => each.outcome === "trashed").map((each) => each.id);
    if (going.length === 0) {
      return found;
    }
    if (this.#host.folders !== true) {
      for (const id of going) {
        if (!(await this.#delete(id))) {
          throw new Unreachable();
        }
      }
      this.#log("files.delete", { outcome: "done", count: going.length });
      return found.map((each) => (each.outcome === "trashed" ? { ...each, outcome: "deleted" } : each));
    }
    const done = await this.#folders.trash(going);
    if (!done.ok) {
      throw new Unreachable();
    }
    this.#log("files.trash", { outcome: "done", count: going.length });
    return found;
  }

  /** What `#trashFor` does with each id: a file the work reaches goes (`trashed`) unless it waits to be stored; a locked one, or one the work doesn't reach, is not found. */
  async #trashable(work: FilesWork, ids: readonly string[]): Promise<FileTrashed[]> {
    const tree = this.#folderTree();
    const found: FileTrashed[] = [];
    for (const id of ids) {
      const opened = this.#lock?.isLocked(id) === true ? undefined : await this.#one(work, id);
      found.push(
        opened === undefined
          ? { id, outcome: "not_found" }
          : { id, outcome: opened.row.state === "waiting" ? "waiting" : "trashed", entry: entry(opened, this.#pathOf(tree, opened)) },
      );
    }
    return found;
  }

  /** Puts trash roots back (capability `drive_trash`); a locked one goes back to its place inside Locked, which its inner record keeps. */
  async itemsRestore(socket: WebSocket, frame: ItemsRestoreFrame): Promise<void> {
    await this.#itemOp(socket, frame.opId, "files.restore", async () => {
      this.#appItems(frame.items);
      const inside = this.#lockedAmong(socket, frame.items);
      if (inside === "invalid" || (inside !== undefined && frame.docs !== undefined)) {
        return { ok: false, code: "invalid" };
      }
      if (inside !== undefined) {
        return this.#lock?.trash(inside, undefined) ?? { ok: false, code: "unavailable" };
      }
      return this.#withDocs(socket, frame.docs, false, () => this.#folders.restore(frame.items), frame.items.length === 0);
    });
  }

  /** Deletes every trash root for good: the plain ones, or with `locked` Locked's (which the main Trash never lists, counts or empties). */
  async trashEmpty(socket: WebSocket, frame: TrashEmptyFrame): Promise<void> {
    await this.#itemOp(socket, frame.opId, "files.trash_empty", async () => {
      if (frame.locked === true) {
        if (this.#host.deviceOf?.(socket) === undefined) {
          return { ok: false, code: "invalid" };
        }
        const ids = this.#lock?.trashedIds() ?? [];
        return ids.length === 0 ? { ok: true } : (this.#lock?.remove(ids) ?? { ok: false, code: "unavailable" });
      }
      const ids = this.#build()
        .index.roots()
        .map((root) => root.id);
      const emptied = ids.length === 0 ? ({ ok: true } as const) : await this.#folders.remove(ids);
      if (emptied.ok) {
        await this.#emptyDocs(socket);
      }
      return emptied;
    });
  }

  /**
   * The documents in Trash go with the files for a connection that lists them there (one that did not say `doc_trash` never saw them in Trash), by the clear mark with no key.
   * The files are gone by then, so the answer is theirs; a document that could not be deleted is told to the device again as still in Trash, never left as if it went.
   */
  async #emptyDocs(socket: WebSocket): Promise<void> {
    const port = this.#host.speaksDocTrash?.(socket) === true ? this.#host.docs?.() : undefined;
    if (port === undefined) {
      return;
    }
    const stayed = await port.empty().catch((error: unknown) => {
      this.#host.failed(error);
      return undefined;
    });
    if ((stayed === undefined || stayed.length > 0) && port.ready()) {
      const left = new Set(stayed ?? []);
      for (const artifact of await port.inTrash(MAX_ARTIFACTS)) {
        if (stayed === undefined || left.has(artifact.id)) {
          this.#host.sendTo(socket, { type: "artifact", artifact });
        }
      }
    }
  }

  /**
   * What a delete may take on a connection that said `drive_trash`: trash roots only. A live item is `invalid` and nothing is deleted (the one boundary of "a delete passes through
   * Trash"); an id nothing has is `not_found`. Locked items are checked by the outer form (a locked trash root).
   */
  #deletable(items: readonly string[]): "ok" | "invalid" | "not_found" {
    const index = this.#build().index;
    const locked = new Set(this.#lock?.trashedIds() ?? []);
    let verdict: "ok" | "invalid" | "not_found" = "ok";
    for (const id of items) {
      if (index.isRoot(id) || locked.has(id)) {
        continue;
      }
      if (index.kindOf(id) !== undefined || this.#lock?.isLocked(id) === true) {
        return "invalid";
      }
      verdict = "not_found";
    }
    return verdict;
  }

  /**
   * A move into Locked (`locked`, with the `lockPut` statement), or out of it (`opens`: the opening that releases the items' keys, whose work is the move's `opId`); undefined for
   * a move that does neither, which is the folders' own. Any item that is locked and moved with neither, or a move in and out at once, is refused.
   */
  async #lockedMove(frame: ItemsMoveFrame, socket: WebSocket): Promise<LockResult | undefined> {
    const lock = this.#lock;
    const inside = lock !== undefined && frame.items.some((id) => lock.isLocked(id));
    if (frame.locked === undefined && frame.opens === undefined && !inside) {
      return undefined;
    }
    if (
      lock === undefined ||
      (frame.locked === true) === (frame.opens !== undefined) ||
      (frame.locked === true && (frame.lockPut === undefined || frame.to !== undefined))
    ) {
      return { ok: false, code: "invalid" };
    }
    return frame.locked === true ? this.#moveIn(lock, frame, socket) : this.#moveOut(lock, frame, socket);
  }

  async #moveIn(lock: LockDesk, frame: ItemsMoveFrame, socket: WebSocket): Promise<LockResult> {
    const statement = b64(frame.lockPut ?? "");
    return statement === undefined ? { ok: false, code: "invalid" } : lock.putIn(frame.items, statement, this.#host.provedOf?.(socket));
  }

  /** The opening is for this move's own work and ends with it, whether the move is done or refused. */
  async #moveOut(lock: LockDesk, frame: ItemsMoveFrame, socket: WebSocket): Promise<LockResult> {
    const opens = frame.opens;
    const statement = opens === undefined ? undefined : b64(opens.statement);
    const releases = opens?.releases.map((release) => ({ item: release.item, sealed: b64(release.sealed) }));
    const sealed = releases?.flatMap((release) => (release.sealed === undefined ? [] : [{ item: release.item, sealed: release.sealed }]));
    if (statement === undefined || sealed === undefined || sealed.length !== releases?.length) {
      return { ok: false, code: "invalid" };
    }
    if (!lock.beginMove(frame.opId)) {
      return { ok: false, code: "invalid" };
    }
    try {
      const taken = lock.acceptMove(frame.opId, statement, sealed, this.#host.provedOf?.(socket));
      return taken.ok ? await lock.moveOut(frame.opId, frame.items, frame.to) : taken;
    } finally {
      lock.endMove(frame.opId);
    }
  }

  /** A device sets Locked up, once (its public record only). Answered by one `files_result`. */
  async lockSetup(socket: WebSocket, frame: LockSetupFrame): Promise<void> {
    await this.#itemOp(
      socket,
      frame.opId,
      "files.copy",
      async () => this.#lock?.setup({ lock: frame.lock, kid: frame.kid, lp: frame.lp }) ?? { ok: false, code: "unavailable" },
    );
  }

  /** "Delete Locked folder": every locked item and the lock. */
  async lockDelete(socket: WebSocket, frame: LockDeleteFrame): Promise<void> {
    await this.#itemOp(socket, frame.opId, "files.delete", async () => this.#lock?.destroy() ?? { ok: false, code: "unavailable" });
  }

  /** The lock's public record and a page of locked items, outer forms only, for a device that holds the lock. */
  async lockedList(socket: WebSocket, frame: LockedListFrame): Promise<void> {
    try {
      await this.#ready(socket);
      await this.#migrating;
    } catch (error) {
      this.#host.sendTo(socket, { type: "locked_page", requestId: frame.requestId, items: [], code: error instanceof Locked ? "no_keys" : "unavailable" });
      return;
    }
    if (this.#lock === undefined) {
      this.#host.sendTo(socket, { type: "locked_page", requestId: frame.requestId, items: [], code: "unavailable" });
      return;
    }
    const page = this.#lock.page(frame.after, 100);
    this.#host.sendTo(socket, {
      type: "locked_page",
      requestId: frame.requestId,
      items: page.items,
      ...(page.info === undefined ? {} : { info: page.info }),
      ...(page.next === undefined ? {} : { next: page.next }),
    });
  }

  /** A device's rewrite of a locked item's inner record (a rename, a place inside Locked), written unread. */
  async lockedUpdate(socket: WebSocket, frame: LockedUpdateFrame): Promise<void> {
    const sealed = b64(frame.sealed);
    await this.#itemOp(socket, frame.opId, "files.move", async () => {
      if (this.#lock === undefined || sealed === undefined) {
        return { ok: false, code: "invalid" };
      }
      return this.#lock.update(frame.id, sealed);
    });
  }

  /** The opening a device signed for the request `frame.request`, for the work that asked: its keys are held for that work alone. */
  async lockOpen(socket: WebSocket, frame: LockOpenFrame): Promise<void> {
    const statement = b64(frame.statement);
    const releases = frame.releases.map((release) => ({ item: release.item, sealed: b64(release.sealed) }));
    await this.#itemOp(socket, frame.request, "files.move", async () => {
      if (this.#lock === undefined || statement === undefined || releases.some((release) => release.sealed === undefined)) {
        return { ok: false, code: "invalid" };
      }
      const taken = this.#lock.acceptAsked(frame.request, statement, releases as { item: string; sealed: Uint8Array }[], this.#host.provedOf?.(socket));
      if (taken.ok) {
        this.#lock.answered(frame.request, "opened");
      }
      return taken;
    });
  }

  /** A device makes a folder inside Locked (its record sealed on the device, written unread). */
  async lockedMake(socket: WebSocket, frame: LockedMakeFrame): Promise<void> {
    await this.#itemOp(socket, frame.opId, "files.copy", async () => {
      const wrap = b64(frame.wrap);
      const sealed = b64(frame.sealed);
      const statement = b64(frame.lockPut);
      if (this.#lock === undefined || wrap === undefined || sealed === undefined || statement === undefined) {
        return { ok: false, code: "invalid" };
      }
      const proved = this.#host.provedOf?.(socket);
      const made = await this.#lock.make({ id: frame.id, wrap, sealed, statement, ...(proved === undefined ? {} : { proved }) });
      return made.ok ? { ok: true, id: frame.id } : made;
    });
  }

  /**
   * The lock's id and key id as the object's own record names them, never as a frame does, so a frame can't point the Worker at another lock; and the password's wrap in it.
   * Undefined with no lock, no keys or no password port.
   */
  #pwLock(): { readonly lock: Uint8Array; readonly kid: Uint8Array; readonly pw: LockPasswordRecord | undefined } | undefined {
    const info = this.#lock?.info();
    const lock = info === undefined ? undefined : b64(info.lock);
    const kid = info === undefined ? undefined : b64(info.kid);
    return info === undefined || lock === undefined || kid === undefined || this.#host.lockPassword === undefined ? undefined : { lock, kid, pw: info.pw };
  }

  #pwResult(socket: WebSocket, requestId: string, result: LockPwResultOutcome): void {
    this.#host.sendTo(socket, { type: "lock_pw_result", requestId, ...result });
  }

  /** A device tries a password: the request goes to the key-release Worker as it came, and the Worker's word comes back as it was said. Nothing of it is kept here. */
  async lockPwOpen(socket: WebSocket, frame: LockPwOpenFrame): Promise<void> {
    const named = this.#pwLock();
    const port = this.#host.lockPassword;
    const request = b64(frame.request);
    if (named === undefined || port === undefined || request === undefined) {
      return this.#pwResult(socket, frame.requestId, { outcome: "refused", code: port === undefined ? "unavailable" : "invalid" });
    }
    if (named.pw === undefined) {
      return this.#pwResult(socket, frame.requestId, { outcome: "not_set" });
    }
    if (named.pw.generation !== frame.generation) {
      return this.#pwResult(socket, frame.requestId, { outcome: "refused", code: "invalid" });
    }
    const tried = await port.attempt({ lock: named.lock, kid: named.kid, generation: frame.generation, request });
    if (tried.kind === "refused") {
      return this.#pwResult(socket, frame.requestId, { outcome: "refused", code: tried.code });
    }
    if (tried.kind === "off") {
      // The Worker turned the password off: the wrap is dropped from the record, and Face ID or the passcode opens Locked as before.
      await this.#lock?.setPassword(undefined);
    }
    this.#log("lock.pw", { outcome: tried.kind });
    return this.#pwResult(socket, frame.requestId, pwFrame(tried));
  }

  /** The Worker's word on the lock's password: whether it tests one, the number the next statement carries, any wait. */
  async lockPwState(socket: WebSocket, frame: LockPwStateFrame): Promise<void> {
    const named = this.#pwLock();
    const port = this.#host.lockPassword;
    if (named === undefined || port === undefined) {
      return this.#pwResult(socket, frame.requestId, { outcome: "refused", code: port === undefined ? "unavailable" : "invalid" });
    }
    const state = await port.state(named);
    if (state.kind === "refused") {
      return this.#pwResult(socket, frame.requestId, { outcome: "refused", code: state.code });
    }
    const { kind: _kind, ...rest } = state;
    return this.#pwResult(socket, frame.requestId, { outcome: "state", ...rest });
  }

  /** A device sets or changes the password: its presence-signed statement and the sealed request go to the Worker, and the Worker's answer comes back for the device to wrap the lock's secret with. */
  async lockPwSet(socket: WebSocket, frame: LockPwSetFrame): Promise<void> {
    const named = this.#pwLock();
    const port = this.#host.lockPassword;
    const statement = b64(frame.statement);
    const request = b64(frame.request);
    if (named === undefined || port === undefined || statement === undefined || request === undefined) {
      return this.#pwResult(socket, frame.requestId, { outcome: "refused", code: port === undefined ? "unavailable" : "invalid" });
    }
    const done = await port.set({ lock: named.lock, kid: named.kid, generation: frame.generation, statement, request });
    if (done.kind === "refused" || done.answer === undefined) {
      return this.#pwResult(socket, frame.requestId, { outcome: "refused", code: done.kind === "refused" ? done.code : "unavailable" });
    }
    return this.#pwResult(socket, frame.requestId, { outcome: "set", answer: done.answer });
  }

  /** A device keeps the wrap it made: written only when the Worker says it holds a password of that generation, so no wrap sits in the record for a password nobody tests. */
  async lockPwKeep(socket: WebSocket, frame: LockPwKeepFrame): Promise<void> {
    await this.#itemOp(socket, frame.opId, "files.copy", async () => {
      const named = this.#pwLock();
      const state = named === undefined ? undefined : await this.#host.lockPassword?.state(named);
      if (this.#lock === undefined || state === undefined || state.kind !== "state") {
        return { ok: false, code: "unavailable" };
      }
      if (!state.set || state.off || state.generation !== frame.generation) {
        return { ok: false, code: "invalid" };
      }
      return this.#lock.setPassword({ generation: frame.generation, salt: frame.salt, wrap: frame.wrap });
    });
  }

  /** A device removes the password: the Worker takes the signed removal, and then the wrap leaves the record. */
  async lockPwRemove(socket: WebSocket, frame: LockPwRemoveFrame): Promise<void> {
    await this.#itemOp(socket, frame.opId, "files.delete", async () => {
      const named = this.#pwLock();
      const statement = b64(frame.statement);
      if (named === undefined || this.#host.lockPassword === undefined || this.#lock === undefined || statement === undefined) {
        return { ok: false, code: "unavailable" };
      }
      const done = await this.#host.lockPassword.set({ lock: named.lock, kid: named.kid, generation: frame.generation, statement });
      if (done.kind === "refused") {
        return { ok: false, code: done.code === "unavailable" || done.code === "not_here" ? "unavailable" : "invalid" };
      }
      return this.#lock.setPassword(undefined);
    });
  }

  /** The person said not now to a request to open Locked. */
  lockDeclined(request: string): void {
    this.#lock?.answered(request, "declined");
  }

  /** Asks the person's devices to open Locked for `work` (the one request): the card, the check and the keys are theirs. */
  askLocked(work: string, said: string | undefined, waitMs = 120_000): Promise<"opened" | "declined" | "none" | "limit"> {
    return this.#lock === undefined || this.#host.askDevices === undefined
      ? Promise.resolve("none")
      : this.#lock.ask(work, said, this.#host.askDevices, waitMs);
  }

  /** Whether the file `id` is in Locked. */
  isLocked(id: string): boolean {
    return this.#lock?.isLocked(id) === true;
  }

  /** The lock, for the commands of your Sylo's side (opening and listing under one work). */
  get lock(): LockDesk | undefined {
    return this.#lock;
  }

  /** The seams `LockDesk` reads and writes through; nothing else of this desk reaches it. */
  #lockSeams(): LockSeamsOf {
    const host = this.#host;
    return {
      rows: host.rows,
      keys: host.keys,
      now: () => host.now(),
      log: (event, fields) => this.#log(event, fields),
      intent: () => host.intent(),
      plain: (id) => {
        const row = host.rows.get(id);
        if (row === undefined || row.state !== "stored" || appWork(row.work) || host.rows.goneItems().includes(id)) {
          return undefined;
        }
        const opened = this.#opened(row);
        return opened === undefined || opened.appSealed !== undefined ? undefined : opened.record;
      },
      readBlob: async (intent, blob) => {
        const answer = await host.backend.getBlob(intent, blob);
        if (!answer.ok) {
          throw new Unreachable();
        }
        return host.keys.open(fileBlobContext(blob), answer.body);
      },
      putBlob: (intent, blob, plaintext) => this.#putBlob(intent, blob, plaintext),
      sync: (intent, id) => this.#sync(intent, id),
      deleteBlobs: (intent, blobs) => this.#deleteBlobs(intent, blobs),
      deleteRecord: (intent, id, row, kind) => this.#deleteRecord(intent, id, row, kind),
      place: (folder, name) => {
        const plan = this.#tree().planPut(folder, name);
        return plan.ok ? plan : { ok: false, code: plan.code === "limit_reached" ? "limit_reached" : "not_found" };
      },
      gone: (id) => host.rows.goneItems().includes(id),
      // Called in the same step as the swap of the records, so what others hold of a file goes with its move into Locked; or as a locked item is deleted, when its row is gone.
      tellGone: (id) => {
        if (isFolderId(id)) {
          host.broadcastFolder?.({ type: "folder_gone", id });
          return;
        }
        host.fileGone?.(id, host.rows.get(id) === undefined ? "deleted" : "locked");
        host.broadcast({ type: "file_gone", id });
      },
      tellFile: (id, record, beside) => {
        host.broadcast({ type: "file", file: this.#refOf(id, record, false) });
        host.fileGone?.(id, "unlocked", beside);
      },
      beside: (id) => host.besideFile?.(id),
      tellFolder: (id) => this.#tellFolder(id),
      plainFolder: (id) => this.#folders.records().find((each) => each.id === id)?.record,
      folderOf: (id) => this.#tree().folderOfFile(id),
      subtree: (id) => {
        const tree = this.#tree();
        return tree.folder(id) === undefined ? undefined : tree.subtree(id);
      },
      opening: () => host.rows.takeOpening(Math.floor(host.now() / 86_400_000), OPENINGS_PER_DAY),
      room: async (bytes) => ((await this.#growthRoom(bytes, bytes)) === "full" ? "full" : "ok"),
    };
  }

  /** An app's own file can't be moved, renamed or deleted from the person's side: it is refused before anything changes. */
  #appItems(items: readonly string[]): void {
    if (items.some((id) => appWork(this.#host.rows.get(id)?.work))) {
      throw new FolderRefused();
    }
  }

  async #itemOp(
    socket: WebSocket,
    opId: string,
    event: LogEvent,
    task: () => Promise<{ readonly ok: true; readonly id?: string; readonly name?: string | undefined } | { readonly ok: false; readonly code: FolderCode }>,
  ): Promise<void> {
    const answer = await this.#itemAnswer(socket, opId, task);
    this.#host.sendTo(socket, answer);
    this.#log(
      event,
      answer.type === "files_result" && answer.outcome === "done"
        ? { outcome: "done" }
        : { outcome: "refused", code: answer.type === "files_result" ? (answer.code ?? "") : "" },
    );
  }

  /** The one answer to a folder frame: the gate, the key, the task and its refusal. */
  async #itemAnswer(
    socket: WebSocket,
    opId: string,
    task: () => Promise<{ readonly ok: true; readonly id?: string; readonly name?: string | undefined } | { readonly ok: false; readonly code: FolderCode }>,
  ): Promise<ServerFrame> {
    if (this.#host.folders !== true) {
      return { type: "files_result", opId, outcome: "refused", code: "unavailable" };
    }
    if (!this.#host.ops.take(this.#host.now())) {
      return { type: "files_result", opId, outcome: "refused", code: "busy" };
    }
    try {
      await this.#ready(socket);
      await this.#migrating;
      const result = await task();
      return result.ok
        ? {
            type: "files_result",
            opId,
            outcome: "done",
            ...(result.id === undefined ? {} : { id: result.id }),
            ...(result.name === undefined ? {} : { name: result.name }),
          }
        : { type: "files_result", opId, outcome: "refused", code: result.code };
    } catch (error) {
      return { type: "files_result", opId, outcome: "refused", code: error instanceof FolderRefused ? error.code : this.#codeOf(error) };
    }
  }

  /** `sylo files folders`, `folder --make` and the folder moves, for the person's own turn (the lab catalogue). */
  #folderCommands(work: FilesWork): Pick<Files, "folders" | "makeFolder" | "moveItems"> {
    return {
      folders: (query) =>
        this.#guard(async () => {
          await this.#ready();
          const tree = this.#tree();
          const start = query.path === undefined || query.path === "" ? "" : tree.resolve(query.path);
          if (start === undefined) {
            return undefined;
          }
          const root = start === "" ? undefined : start;
          const lines: { path: string; items: number }[] = [];
          let more = 0;
          const walk = (parent: string | undefined, depth: number): void => {
            for (const id of tree.foldersIn(parent).sort((a, b) => foldName(tree.folder(a)?.name ?? "").localeCompare(foldName(tree.folder(b)?.name ?? "")))) {
              if (lines.length >= query.limit) {
                more += 1 + tree.subtree(id).folders.length - 1;
                continue;
              }
              lines.push({ path: tree.pathOf(id), items: tree.count(id) });
              if (depth < query.depth) {
                walk(id, depth + 1);
              }
            }
          };
          walk(root, 1);
          return { lines, more };
        }),
      makeFolder: (path) =>
        this.#guard(async () => {
          await this.#ready();
          if (!isDeepPath(path)) {
            throw new CommandError(BAD_NAME);
          }
          const made = await this.#folders.ensurePath(path);
          if (!made.ok) {
            throw new CommandError(made.code === "limit_reached" ? FOLDER_FULL : BAD_NAME);
          }
          return { path: made.id === undefined ? "" : this.#tree().pathOf(made.id), made: made.made };
        }),
      moveItems: (change) =>
        this.#guard(async () => {
          await this.#ready();
          await this.#migrating;
          return this.#moveItems(work, change);
        }),
    };
  }

  async #moveItems(
    work: FilesWork,
    change: { readonly files: readonly string[]; readonly folder?: string; readonly path?: string; readonly name?: string },
  ): Promise<{ readonly files: readonly FileEntry[]; readonly folder?: string } | undefined> {
    for (const id of change.files) {
      if ((await this.#one(work, id)) === undefined) {
        return undefined;
      }
    }
    const folder = change.folder === undefined ? undefined : this.#tree().resolve(change.folder);
    if (change.folder !== undefined && (folder === undefined || folder === "")) {
      return undefined;
    }
    const items = [...change.files, ...(folder === undefined || folder === "" ? [] : [folder])];
    await this.#applyMove(items, change.path, change.name);
    const after = this.#tree();
    const files: FileEntry[] = [];
    for (const id of change.files) {
      const found = await this.#one(work, id);
      if (found !== undefined) {
        files.push(entry(found, this.#pathOf(after, found)));
      }
    }
    return { files, ...(folder === undefined || folder === "" ? {} : { folder: after.pathOf(folder) }) };
  }

  /** The move to a path and the rename of a single item, each refused as a command error. */
  async #applyMove(items: readonly string[], path: string | undefined, name: string | undefined): Promise<void> {
    if (path !== undefined) {
      await this.#moveTo(items, path);
    }
    if (name !== undefined && items.length === 1) {
      const renamed = await this.#folders.rename(items[0] as string, name);
      if (!renamed.ok) {
        throw new CommandError(renamed.code === "not_found" ? NOT_FOUND : BAD_NAME);
      }
    }
  }

  async #moveTo(items: readonly string[], path: string): Promise<void> {
    if (path !== "" && !isDeepPath(path)) {
      throw new CommandError(BAD_NAME);
    }
    const moved = await this.#folders.moveIntoPath(items, path);
    if (!moved.ok) {
      throw new CommandError(refusedMove(moved.code));
    }
  }

  // --- Wire (rules 775 to 780) ---

  async list(socket: WebSocket, frame: FilesListFrame): Promise<void> {
    let answer: ServerFrame;
    let code: Code | undefined;
    let moreDocs: readonly ArtifactRef[] = [];
    try {
      await this.#ready(socket);
      this.#wakeTrash();
      const page = frame.folder === "trash" ? this.#trashPage(frame.cursor) : this.#page(frame.cursor, frame.folder);
      // a file past 10 MiB is not listed to a connection that did not say `drive_big_files`: its schema would refuse the whole page
      const big = this.#host.speaksBigFiles?.(socket) === true;
      answer = {
        type: "files_page",
        requestId: frame.requestId,
        files: big ? page.files : page.files.filter((file) => file.size <= MAX_FILE_BYTES),
        ...(page.folders === undefined ? {} : { folders: page.folders }),
        ...(page.next === undefined ? {} : { next: page.next }),
      };
      if (frame.folder === "trash" && frame.cursor === undefined) {
        const docs = await this.#trashDocs(socket, encoder.encode(JSON.stringify(answer)).length);
        answer = docs.page.length === 0 ? answer : { ...answer, docs: [...docs.page] };
        moreDocs = docs.rest;
      }
      for (const rest of page.moreFolders) {
        this.#host.sendFolderTo?.(socket, rest);
      }
    } catch (error) {
      code = this.#codeOf(error);
      answer = { type: "files_page", requestId: frame.requestId, files: [], code };
    }
    this.#host.sendTo(socket, answer);
    for (const artifact of moreDocs) {
      this.#host.sendTo(socket, { type: "artifact", artifact });
    }
    this.#log("files.list", code === undefined ? { outcome: "done" } : { code });
  }

  /**
   * The documents and pictures in Trash for the first page of a list of Trash (capability `doc_trash`), newest trashed first, as many as fit beside what the page holds; the rest
   * follow as `artifact` frames carrying `trashed`. None for a connection that did not say it, or while they can't be read: the list of files is not held for them.
   */
  async #trashDocs(socket: WebSocket, used: number): Promise<{ readonly page: readonly ArtifactRef[]; readonly rest: readonly ArtifactRef[] }> {
    const port = this.#host.speaksDocTrash?.(socket) === true ? this.#host.docs?.() : undefined;
    if (port === undefined || !port.ready()) {
      return { page: [], rest: [] };
    }
    const all = await port.inTrash(MAX_ARTIFACTS);
    const page: ArtifactRef[] = [];
    let bytes = used;
    for (const ref of all) {
      const size = encoder.encode(JSON.stringify(ref)).length + 1;
      if (page.length >= MAX_FILES_PAGE_FOLDERS || bytes + size > MAX_FILES_PAGE_BYTES) {
        break;
      }
      page.push(ref);
      bytes += size;
    }
    return { page, rest: all.slice(page.length) };
  }

  /** One page from the cursor on: at most `MAX_FILES_PAGE` files and `MAX_FILES_PAGE_BYTES` of them, opening only the rows it reads. */
  #page(
    cursor: string | undefined,
    folder?: string,
  ): { readonly files: FileRef[]; readonly next: string | undefined; readonly folders: FolderNode[] | undefined; readonly moreFolders: ServerFrame[] } {
    if (!this.#host.keys.holds("files")) {
      throw new Locked();
    }
    const from = cursor === undefined ? undefined : this.#host.rows.get(cursor);
    if (cursor !== undefined && from === undefined) {
      throw new CommandError(NOT_FOUND);
    }
    const built = this.#host.folders === true ? this.#build() : undefined;
    const tree = built?.tree;
    if (folder !== undefined && (tree === undefined || (folder !== "root" && tree.folder(folder) === undefined))) {
      throw new CommandError(NOT_FOUND);
    }
    const { files, bytes, next } = this.#fill(this.#refsAfter(from, tree, built === undefined ? undefined : acceptIn(built, folder)));
    // The first page of a list carries the tree's folders, as many as fit a frame; the rest follow as `folder` frames (only to a connection that speaks them).
    const nodes = cursor === undefined && tree !== undefined ? this.#foldersOf(tree, bytes) : undefined;
    return { files, next, folders: nodes?.page, moreFolders: nodes?.rest ?? [] };
  }

  /**
   * One page of Trash from the cursor on: the trash roots that are not locked (the plain index never holds a locked item), newest trashed first, each carrying `trashed`; the first
   * page's `folders` holds the trashed folders as nodes with `trashed` and the count they hold. A trashed folder lists nothing inside it: it is restored to be opened.
   */
  #trashPage(cursor: string | undefined): {
    readonly files: FileRef[];
    readonly next: string | undefined;
    readonly folders: FolderNode[] | undefined;
    readonly moreFolders: ServerFrame[];
  } {
    if (!this.#host.keys.holds("files")) {
      throw new Locked();
    }
    const { tree, index } = this.#build();
    const roots = index.roots();
    const fileRoots = roots.filter((root) => root.kind === "file");
    const from = cursor === undefined ? 0 : fileRoots.findIndex((root) => root.id === cursor) + 1;
    if (cursor !== undefined && from === 0) {
      throw new CommandError(NOT_FOUND);
    }
    const refs = function* (desk: FilesDesk): Generator<{ readonly ref: FileRef; readonly size: number }> {
      for (const root of fileRoots.slice(from)) {
        const row = desk.#host.rows.get(root.id);
        const ref = row === undefined ? undefined : desk.#refOfRow(row, tree);
        if (ref !== undefined) {
          yield { ref, size: encoder.encode(JSON.stringify(ref)).length + 1 };
        }
      }
    };
    const { files, bytes, next } = this.#fill(refs(this));
    const nodes = cursor === undefined ? this.#trashFolderNodes(roots, index, bytes) : undefined;
    return { files, next, folders: nodes?.page, moreFolders: nodes?.rest ?? [] };
  }

  /**
   * The trashed folders of a first page of Trash, as nodes with when they went and what they hold, as many as fit a frame; the rest follow as `folder` frames carrying `trashed`, as
   * the folders of an ordinary list do, so none is unlistable.
   */
  #trashFolderNodes(roots: ReturnType<TrashIndex["roots"]>, index: TrashIndex, used: number): { readonly page: FolderNode[]; readonly rest: ServerFrame[] } {
    const records = new Map(this.#folders.records().map((it) => [it.id, it.record]));
    const page: FolderNode[] = [];
    const rest: ServerFrame[] = [];
    let bytes = used;
    for (const root of roots) {
      const record = root.kind === "folder" ? records.get(root.id) : undefined;
      if (record === undefined) {
        continue;
      }
      const node: FolderNode = { id: root.id, name: record.name, trashed: root.trashed, count: index.countOf(root.id) };
      const size = encoder.encode(JSON.stringify(node)).length + 1;
      if (page.length < MAX_FILES_PAGE_FOLDERS && bytes + size <= MAX_FILES_PAGE_BYTES) {
        page.push(node);
        bytes += size;
      } else {
        rest.push(this.#trashedFolderFrame(index, root.id, record));
      }
    }
    return { page, rest };
  }

  /** Takes files up to a page: `MAX_FILES_PAGE` of them and `MAX_FILES_PAGE_BYTES`, ending before the file that would push past a frame (one always fits). */
  #fill(refs: Iterable<{ readonly ref: FileRef; readonly size: number }>): {
    readonly files: FileRef[];
    readonly bytes: number;
    readonly next: string | undefined;
  } {
    const files: FileRef[] = [];
    let bytes = 0;
    for (const { ref, size } of refs) {
      if (files.length >= MAX_FILES_PAGE || (files.length > 0 && bytes + size > MAX_FILES_PAGE_BYTES)) {
        return { files, bytes, next: files.at(-1)?.id };
      }
      files.push(ref);
      bytes += size;
    }
    return { files, bytes, next: undefined };
  }

  /** The folders of the tree split into those a first page holds and those that follow as frames. */
  #foldersOf(tree: FolderTree, used: number): { readonly page: FolderNode[]; readonly rest: ServerFrame[] } {
    const page: FolderNode[] = [];
    const rest: ServerFrame[] = [];
    const records = new Map(this.#folders.records().map((it) => [it.id, it.record]));
    let bytes = used;
    for (const folder of tree.folders) {
      const node: FolderNode = {
        id: folder.id,
        name: folder.name,
        ...(tree.parentOf(folder.id) === undefined ? {} : { parent: tree.parentOf(folder.id) as string }),
      };
      const size = encoder.encode(JSON.stringify(node)).length + 1;
      if (page.length < MAX_FILES_PAGE_FOLDERS && bytes + size <= MAX_FILES_PAGE_BYTES) {
        page.push(node);
        bytes += size;
      } else {
        const record = records.get(folder.id);
        if (record !== undefined) {
          rest.push(this.#folderFrame(tree, folder.id, record));
        }
      }
    }
    return { page, rest };
  }

  /** The files after `from`, newest first, each opened and measured as the frame carries it; a chunk of rows is read at a time, and no more than asked for. */
  *#refsAfter(from: FileRow | undefined, tree?: FolderTree, accept?: (id: string) => boolean): Generator<{ readonly ref: FileRef; readonly size: number }> {
    let after = from;
    const gone = new Set(this.#host.rows.goneItems());
    for (;;) {
      const chunk = this.#host.rows.page(after, PAGE_CHUNK);
      for (const row of chunk) {
        const ref = gone.has(row.id) || (accept !== undefined && !accept(row.id)) ? undefined : this.#refOfRow(row, tree);
        if (ref !== undefined) {
          yield { ref, size: encoder.encode(JSON.stringify(ref)).length + 1 };
        }
      }
      after = chunk.at(-1);
      if (chunk.length < PAGE_CHUNK || after === undefined) {
        return;
      }
    }
  }

  /** A row as the list frame carries it, or nothing when its record cannot be read. */
  #refOfRow(row: FileRow, tree: FolderTree | undefined): FileRef | undefined {
    const opened = this.#opened(row);
    return opened === undefined
      ? undefined
      : refOf(row.id, opened.record, row.state === "waiting", row, tree === undefined ? undefined : this.#placeOf(tree, row.id, opened.record));
  }

  async get(socket: WebSocket, frame: FileGetFrame): Promise<void> {
    const turn = this.#fetching.then(() => this.#fetch(socket, frame));
    this.#fetching = turn.catch(() => undefined);
    await turn;
  }

  async #fetch(socket: WebSocket, frame: FileGetFrame): Promise<void> {
    try {
      await this.#ready(socket);
      if (frame.pieces !== undefined) {
        return await this.#fetchPieces(socket, frame, frame.pieces);
      }
      const bytes = await this.#fetchBytes(socket, frame.id);
      const parts = Math.max(1, Math.ceil(bytes.length / FILE_PART_BYTES));
      for (let part = 1; part <= parts; part++) {
        const data = encodeBase64url(bytes.subarray((part - 1) * FILE_PART_BYTES, part * FILE_PART_BYTES));
        this.#host.sendTo(socket, { type: "file_body", requestId: frame.requestId, id: frame.id, part, parts, data });
      }
      this.#log("files.get", { outcome: "done", size: bytes.length });
    } catch (error) {
      const code = this.#codeOf(error);
      this.#host.sendTo(socket, { type: "file_body", requestId: frame.requestId, id: frame.id, code });
      this.#log("files.get", { code });
    }
  }

  /**
   * `count` pieces of a file from piece `from` (capability `drive_big_files`), each opened under its own blob id and sent as its parts as it comes, so no more than one piece
   * is held. The parts are numbered from 1 over the pieces asked for. A piece's length is checked against the record; the whole file's SHA-256 is the device's to check.
   */
  async #fetchPieces(socket: WebSocket, frame: FileGetFrame, range: { readonly from: number; readonly count: number }): Promise<void> {
    if (this.#host.speaksBigFiles?.(socket) !== true || this.#lock?.isLocked(frame.id) === true) {
      throw new Unreachable();
    }
    const opened = await this.#one(undefined, frame.id, socket);
    if (opened === undefined) {
      throw new CommandError(NOT_FOUND);
    }
    const { pieces, size } = opened.record;
    if (range.from >= pieces.length) {
      throw new Unreachable();
    }
    const last = Math.min(pieces.length, range.from + Math.min(range.count, MAX_GET_PIECES));
    const lengthOf = (index: number): number => (index === pieces.length - 1 ? size - FILE_PIECE_BYTES * (pieces.length - 1) : FILE_PIECE_BYTES);
    let parts = 0;
    for (let index = range.from; index < last; index++) {
      parts += Math.max(1, Math.ceil(lengthOf(index) / FILE_PART_BYTES));
    }
    const intent = await this.#readIntent(opened, socket);
    let part = 0;
    for (let index = range.from; index < last; index++) {
      const bytes = await this.#blob(opened, pieces[index] as string, index, intent);
      if (bytes.length !== lengthOf(index)) {
        throw new Unreachable();
      }
      this.fetchPeakHeld = Math.max(this.fetchPeakHeld, bytes.length);
      for (let at = 0; at < bytes.length || at === 0; at += FILE_PART_BYTES) {
        part += 1;
        this.#host.sendTo(socket, {
          type: "file_body",
          requestId: frame.requestId,
          id: frame.id,
          part,
          parts,
          data: encodeBase64url(bytes.subarray(at, at + FILE_PART_BYTES)),
        });
      }
    }
    this.#log("files.get", { outcome: "done", from: range.from, pieces: last - range.from });
  }

  /** A file's bytes; for a locked item, its pieces still inner-sealed (spec 2.3.3 step 3), which only a device holding the lock can open. */
  async #fetchBytes(socket: WebSocket, id: string): Promise<Uint8Array> {
    const lock = this.#lock;
    if (lock?.isLocked(id) === true) {
      const intent = await this.#intentFor(socket);
      const sealed = intent === undefined ? undefined : await lock.sealedBytes(intent, id);
      if (sealed === undefined) {
        throw new Locked();
      }
      return sealed;
    }
    const opened = await this.#open(undefined, id, socket);
    if (opened === undefined) {
      throw new CommandError(NOT_FOUND);
    }
    return opened.bytes;
  }

  /** The person deletes a file for good (rule 778), once a device's Undo passed. */
  async remove(socket: WebSocket, frame: FileDeleteFrame): Promise<void> {
    let code: Code | "invalid" | undefined;
    if (!this.#host.ops.take(this.#host.now())) {
      code = "busy";
    } else {
      try {
        await this.#ready();
        // An app's own folder is deleted only by Clear and Remove (the apps spec, rule 18): the person's delete finds nothing there, as for an id nothing has.
        const row = this.#host.rows.get(frame.id);
        code = await this.#removeOne(socket, frame.id, !appWork(row?.work));
      } catch (error) {
        code = this.#codeOf(error);
      }
    }
    this.#answered(socket, frame.opId, "files.delete", code);
  }

  /** One `file_delete`: a connection that said `drive_trash` takes trash roots only; the answer's code, or none when it is gone. */
  async #removeOne(socket: WebSocket, id: string, plain: boolean): Promise<Code | "invalid" | undefined> {
    const capable = this.#speaksTrash(socket);
    const verdict = capable && plain ? this.#deletable([id]) : "ok";
    if (verdict !== "ok") {
      return verdict;
    }
    if (!plain) {
      return "not_found";
    }
    return (await (capable ? this.#deleteAny(id) : this.#delete(id))) ? undefined : "not_found";
  }

  /** The person hands an app's files to their Drive (Save its files to Drive): the rows change owner where they are, and no bytes move. */
  async keepApp(socket: WebSocket, frame: AppFilesKeepFrame): Promise<void> {
    await this.#folderOp(socket, frame.opId, "files.app_keep", async () => (await this.#host.apps?.keep(frame.app)) ?? "unavailable");
  }

  /** The person clears an app's data: its saved items and its folder, the one wipe. */
  async clearApp(socket: WebSocket, frame: AppClearFrame): Promise<void> {
    await this.#folderOp(socket, frame.opId, "files.app_clear", async () => {
      const code = (await this.#host.apps?.clear(frame.app)) ?? "unavailable";
      // Its saved items and files are gone: the room they held may let the parked changes through.
      if (code === "done") {
        this.#host.freed?.(true);
      }
      return code;
    });
  }

  /** The person saves a copy of one file of an app's folder to their Drive: a new file of theirs, marked as from the app; the app's own stays. */
  async copy(socket: WebSocket, frame: FileCopyFrame): Promise<void> {
    await this.#folderOp(socket, frame.opId, "files.copy", () => this.#copyOut(frame.id));
  }

  async #folderOp(socket: WebSocket, opId: string, event: LogEvent, task: () => Promise<Code | "done">): Promise<void> {
    let code: Code | "done";
    if (!this.#host.ops.take(this.#host.now())) {
      code = "busy";
    } else {
      try {
        await this.#ready();
        code = await task();
      } catch (error) {
        code = this.#codeOf(error);
      }
    }
    this.#answered(socket, opId, event, code === "done" ? undefined : code);
  }

  #answered(socket: WebSocket, opId: string, event: LogEvent, code: Code | "invalid" | undefined): void {
    this.#host.sendTo(socket, code === undefined ? { type: "files_result", opId, outcome: "done" } : { type: "files_result", opId, outcome: "refused", code });
    this.#log(event, code === undefined ? { outcome: "done" } : { outcome: "refused", code });
  }

  async #copyOut(id: string): Promise<Code | "done"> {
    const row = this.#host.rows.get(id);
    if (row?.work === undefined || !appWork(row.work)) {
      return "not_found";
    }
    const app = row.work.slice(APP_WORK.length);
    const opened = await this.#open(undefined, id);
    if (opened === undefined) {
      return "not_found";
    }
    // The copy is saved as a person's own file under a work key of its own, so no task's or app's caps count it, then given no work at all.
    const work: FilesWork = { key: `copy:${newFileId()}`, owners: () => false };
    const bytes = opened.bytes;
    const room = await this.#room(work, bytes.length, 0);
    if (room !== "ok") {
      return room === "full" ? "full" : "unavailable";
    }
    const saved = await this.#save(work, { bytes, name: opened.entry.name, media: opened.entry.media, source: opened.entry.source }, false);
    this.workEnded(work.key);
    if (!saved.ok) {
      return saved.why === "full" ? "full" : "unavailable";
    }
    this.#host.rows.markFrom(saved.entry.id, app);
    const found = this.#host.rows.get(saved.entry.id);
    const record = found === undefined ? undefined : this.#opened(found)?.record;
    if (record !== undefined) {
      this.#host.broadcast({ type: "file", file: this.#refOf(saved.entry.id, record, false) });
    }
    return "done";
  }

  /** The person's storage (rule 780): what the backend counts, and what only this object holds, against the plan's limit, split five ways with a line for each app. */
  async usage(socket: WebSocket, frame: UsageGetFrame): Promise<void> {
    let answer: ServerFrame;
    try {
      if (!this.#host.mayRead(socket)) {
        throw new Locked();
      }
      const counted = await this.#breakdown(socket);
      const places = (await this.#host.places?.()) ?? [];
      answer = {
        type: "usage",
        requestId: frame.requestId,
        used: counted.used,
        limit: counted.limit,
        parts: counted.parts,
        apps: counted.apps,
        ...(counted.overage === undefined || counted.overage.bytes < 1 ? {} : { overage: counted.overage }),
        ...(this.#host.folders === true ? { trash: Math.min(this.#trashBytes() + (await this.#docTrashBytes(socket)), counted.used) } : {}),
        ...(this.#host.docsInDrive?.() === true ? { docsInDrive: true as const } : {}),
        ...(places.length === 0 ? {} : { places: [...places] }),
      };
    } catch (error) {
      answer = { type: "usage", requestId: frame.requestId, code: this.#codeOf(error) };
    }
    this.#host.sendTo(socket, answer);
  }

  /**
   * The bytes in Trash, plain and locked, subtrees included: every file in Trash by ancestry or by itself when the keys are held, else the trash roots the clear marks name (a
   * folder's children are not known without them). Part of what the Drive counts, so the person sees what emptying frees.
   */
  #trashBytes(): number {
    const rows = this.#host.rows;
    try {
      const plain = this.#host.keys.holds("files")
        ? this.#build()
            .index.allInTrash()
            .filter((id) => !id.startsWith("d"))
        : rows
            .trashRoots()
            .map((root) => root.id)
            .filter((id) => !id.startsWith("d"));
      const locked = this.#host.keys.holds("files") ? (this.#lock?.trashedIds() ?? []).filter((id) => !id.startsWith("d")) : [];
      return rows.bytesOf([...new Set([...plain, ...locked])]);
    } catch {
      return 0;
    }
  }

  /** The bytes of the documents in Trash, for a connection that lists them there (capability `doc_trash`); read by the clear mark, with no key. */
  async #docTrashBytes(socket: WebSocket): Promise<number> {
    const port = this.#host.speaksDocTrash?.(socket) === true ? this.#host.docs?.() : undefined;
    return port === undefined ? 0 : port.held().catch(() => 0);
  }

  /** What `sylo files usage` tells (commands spec, rule 235): the same split, and what the tasks and chats of the last days kept, one line for each day. */
  async driveUsage(): Promise<DriveUsageNow> {
    const counted = await this.#breakdown();
    const tasks = this.#host.rows.drive.taskLines(this.#host.now());
    return { ...counted, tasks };
  }

  /**
   * What the person's storage counts now: the backend's own, and what only this object holds. It is all a save needs to know, so it is all a save asks; the split
   * and its reading of old rows are asked for by `#breakdown`, which only a look at the storage makes.
   */
  async #count(socket?: WebSocket): Promise<Counted & { readonly body: BackendUsage; readonly sample: StorageSample }> {
    const intent = await this.#host.anyIntent(socket);
    if (socket !== undefined && !this.#host.mayRead(socket)) {
      throw new Locked();
    }
    if (intent === undefined || this.#host.backend.usage === undefined) {
      throw intent === undefined ? new Locked() : new Unreachable();
    }
    const answer = await this.#host.backend.usage(intent);
    if (!answer.ok) {
      throw new Unreachable();
    }
    const limit = answer.body.limit > 0 ? answer.body.limit : FREE_LIMIT;
    // The total the person reads, and the edge's own refusal (`#room`) tests, is what the overage is taken from: the bytes past the plan, their booked cost and `held` all
    // agree with the bar. The backend's `used` alone would leave out what only this object holds (chat attachments, documents, thumbnails).
    const reserve = answer.body.reserve ?? 0;
    // What the person reads is the backend's count less what it counts of the move of the documents into blobs (padding, tombstones, catalog records), plus what only this
    // object holds at its own size: a document's, picture's and thumbnail's whole size, wherever it is held, so the move changes nothing the person sees. Both are read now, as
    // the answer is taken, so a blob put between the ask and the answer is in the backend's count and in the one taken out of it.
    const used = shownUsed(answer.body.used, this.#host.rows.docsBackend(), this.#host.localBytes() + this.#host.rows.waiting().bytes);
    // `used` is the person's total, which the overage is taken from; `backend` is the backend's own count, which its wall tests. They differ by the padding and the catalog.
    // `told` is what the backend itself holds as `storage_extra` now: its wall, and the edge's, are taken from it alone.
    const sample: StorageSample = { used, backend: answer.body.used, limit, reserve, told: answer.body.extra ?? 0 };
    this.#counted = { at: this.#host.now(), sample, stored: 0 };
    // A count that shows room (a delete, a balance that carries more, the daily look) offers the changes parked for want of it again.
    if (!refusesGrowth(sample, 1, 1)) {
      this.#host.freed?.(false);
    }
    const overage =
      this.#host.overage === undefined || this.#host.quota === false ? undefined : await this.#host.overage.observe(sample).catch(() => undefined);
    return {
      used,
      limit,
      // The bytes past the plan the balance carries on this wall: what the backend was told less the reserve that comes with it (`pastOf`), never the raw `storage_extra`.
      extra: pastOf(answer.body.extra ?? 0, reserve),
      ...(overage === undefined ? {} : { overage }),
      body: answer.body,
      sample,
    };
  }

  /**
   * Whether the storage has room for a save that grows it by `total` bytes, `backend` of them in the backend's own count: the question every Drive write asks, answered by
   * the same `refusesGrowth` as `held`. A refusal always comes from a count taken now; an "ok" may come from the last count when it is under ten seconds old, with what this
   * desk has stored since and what only this object holds read live, since the backend asks for no more than it must.
   *
   * A count that cannot be taken answers "unreachable", never "ok": what fills the Drive is refused while nothing says how full it is, so a backend outage cannot let a flipped
   * account (no 600 and 256 MiB caps) grow without bound. It is not "full": the Drive is not known to be, and the words say so. Three states keep their answer: a Pod's disk
   * (`quota === false`, no backend count exists), an object with no usage method (a plaintext dev object and the tests, where nothing could be counted), and no key held at all, which the
   * write's own key check refuses as `no_keys` (keys held with no usable intent is an outage, unreachable). Chats, memory and the journal never ask this at all (D5 2.1): they are kept and backed up whatever the count says.
   */
  async #growthRoom(total: number, backend: number): Promise<Room> {
    if (this.#host.quota === false) {
      return this.#diskRoom();
    }
    if (this.#host.backend.usage === undefined) {
      return "ok";
    }
    try {
      const last = this.#counted;
      if (last !== undefined && this.#host.now() - last.at < COUNT_FRESH_MS) {
        const kept = last.sample.backend + last.stored;
        const shown = shownUsed(kept, this.#host.rows.docsBackend(), this.#host.localBytes() + this.#host.rows.waiting().bytes);
        if (!refusesGrowth({ ...last.sample, used: shown, backend: kept }, total, backend)) {
          return "ok";
        }
      }
      return refusesGrowth((await this.#countOnce()).sample, total, backend) ? "full" : "ok";
    } catch (error) {
      return this.#noKey(error) ? "ok" : "unreachable";
    }
  }

  /** The count the room question takes: writes asking together share the one in flight, as each would take the same count and the backend is asked once. */
  #countOnce(): Promise<Counted & { readonly body: BackendUsage; readonly sample: StorageSample }> {
    this.#counting ??= this.#count().finally(() => {
      this.#counting = undefined;
    });
    return this.#counting;
  }

  /**
   * Whether a count that failed failed for want of a key, which the write's own key check refuses as `no_keys`. `SealedStoreLocked` is read the same way as `Locked`: it names a missing key, and a held one answers unreachable. No intent with a key held (a cold object whose registration
   * did not get through while the backend is out) is no such case: it is a count that cannot be taken, and so unreachable.
   */
  #noKey(error: unknown): boolean {
    if (!(error instanceof Locked) && !(error instanceof SealedStoreLocked)) {
      return false;
    }
    // The documents, thumbnails, saved items and attachment copies are gated by `core` (the conversation's session) and the files by `files`: a key of either held is an outage.
    const held = this.#host.sessionHeld?.() ?? (this.#host.keys.holds("files") || this.#host.keys.holds("core"));
    return !held;
  }

  /** Where the place's own disk is the limit (`quota === false`) the room is the disk's: full while the agent says the drive is under the home spec's rule 36 line. */
  #diskRoom(): "ok" | "full" {
    return this.#host.diskLow?.() === true ? "full" : "ok";
  }

  /** `growthRoom` for the chat's attachments, which are kept twice: in the chat and in the Drive. */
  growthRoom(total: number, backend: number): Promise<Room> {
    return this.#growthRoom(total, backend);
  }

  /**
   * A look at the storage that a person did not ask for (the alarm's, and a staging account's `/dev/storage`): the count and, with it, what the storage kept past the plan
   * books from the balance. Answers what was seen, or undefined where the keys are not held or the backend cannot be reached.
   */
  async look(): Promise<StorageOverageNow | undefined> {
    try {
      return (await this.#count()).overage;
    } catch {
      return undefined;
    }
  }

  /** The five parts and the apps' lines, for a look at the storage. */
  async #breakdown(socket?: WebSocket): Promise<Broken> {
    const drive = this.#host.rows.drive;
    const counted = await this.#count(socket);
    this.#classify();
    drive.forgetOldTasks(this.#host.now());
    const files = drive.fileBytes();
    const documents = drive.documentBytes();
    const appRows = withAppData(drive.appRows(), this.#host.appData?.() ?? []);
    const parts = driveParts(counted.used, {
      files: files.files + documents.files,
      photos: files.photos + documents.photos,
      apps: appsTotal(appRows),
      memory: counted.body.memory ?? 0,
    });
    return {
      used: counted.used,
      limit: counted.limit,
      extra: counted.extra,
      parts,
      apps: appLines(appRows),
      ...(counted.overage === undefined ? {} : { overage: counted.overage }),
    };
  }

  /**
   * Reads the sealed records of the files and documents kept before the Drive's bar, once each and a hundred at a time, and writes what class they are in
   * beside their rows; until then they count as Files. Needs the keys, so it waits for a session that holds them.
   */
  #classify(): void {
    const drive = this.#host.rows.drive;
    try {
      if (this.#host.keys.holds("files")) {
        for (const id of drive.unclassifiedFiles(CLASSIFY_BATCH)) {
          const row = this.#host.rows.get(id);
          const opened = row === undefined ? undefined : this.#opened(row);
          drive.classified(id, opened === undefined ? "files" : classOfMedia(opened.record.media));
        }
      }
      this.#host.settlePictures?.(CLASSIFY_BATCH);
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        throw error;
      }
    }
  }

  // --- Thumbnails (rules 1002 to 1009) ---

  /** Stores a file's thumbnail beside its record, sealed under `files`, or says why not (rule 1004); the file's reference then goes to every connection. */
  async putThumb(socket: WebSocket, put: ThumbPut): Promise<"done" | ThumbPutRefusal> {
    const turn = this.#thumbing.then(() => this.#putThumb(socket, put));
    this.#thumbing = turn.catch(() => undefined);
    return turn;
  }

  async #putThumb(socket: WebSocket, put: ThumbPut): Promise<"done" | ThumbPutRefusal> {
    if (!isFileId(put.id)) {
      return "not_found";
    }
    try {
      const opened = await this.#one(undefined, put.id, socket);
      if (opened === undefined) {
        return "not_found";
      }
      // A file that waits for a key has no blobs at the backend to put one beside.
      if (opened.row.state === "waiting") {
        return "no_keys";
      }
      const verdict = thumbVerdict(opened.record, put);
      if (verdict !== undefined) {
        return verdict;
      }
      const intent = await this.#intentFor(socket);
      if (intent === undefined) {
        return "no_keys";
      }
      return await this.#keepThumb(intent, put);
    } catch (error) {
      if (error instanceof Locked || error instanceof SealedStoreLocked) {
        return "no_keys";
      }
      if (later(error)) {
        return "busy";
      }
      throw error;
    }
  }

  /** The Drive's one room question for what the picture adds over the one it replaces: a full Drive keeps no new thumbnail (`busy`, the client's word for "not now"). */
  async #thumbRoom(id: string, bytes: number): Promise<Room> {
    const heldOpened = this.#openedNow(id);
    const before = heldOpened?.record.thumb;
    const inner = heldOpened?.appSealed !== undefined;
    const added = sealedBound(bytes, inner) - (before === undefined ? 0 : sealedBound(before.bytes, inner));
    return added > 0 ? this.#growthRoom(added, added) : "ok";
  }

  /** Uploads the picture, then names it in the record in one step that reads the record afresh, then sends the record and deletes the blob it replaced. */
  async #keepThumb(intent: LiveIntent, put: ThumbPut): Promise<"done" | ThumbPutRefusal> {
    const keys = this.#host.keys;
    // Not now, whether the Drive is full or cannot be counted: a thumbnail is never kept on a guess.
    if ((await this.#thumbRoom(put.id, put.bytes.length)) !== "ok") {
      return "busy";
    }
    const blob = newBlobId();
    // A thumbnail of an app's own file is sealed under the app's folder key too, as the file's pieces are.
    const app = this.#sealedFor(put.id);
    const used: KeyUse = {};
    // Noted before the upload, so a crash before the record names the blob leaves it to be found and deleted.
    this.#host.rows.pending([blob], this.#host.now());
    const thumbCtx = fileBlobContext(blob);
    const sealedThumb = keys.seal(thumbCtx, this.#wrap(app, thumbCtx, put.bytes, used));
    const uploaded = await this.#host.backend.putBlob(intent, blob, sealedThumb);
    if (!uploaded.ok) {
      // A refused blob may have landed with its answer lost: it is deleted, and a failed delete is retried later.
      await this.#deleteBlobs(intent, [blob]);
      return "busy";
    }
    const row = this.#host.rows.get(put.id);
    const fresh = row === undefined ? undefined : this.#opened(row);
    // The file may have gone, changed or been given a newer picture while this one was uploaded.
    if (fresh === undefined) {
      await this.#deleteBlobs(intent, [blob]);
      return "not_found";
    }
    const verdict = fresh.row.state === "waiting" ? "no_keys" : thumbVerdict(fresh.record, put);
    if (verdict !== undefined) {
      await this.#deleteBlobs(intent, [blob]);
      return verdict;
    }
    // The file was written again while the picture went up, so that it is no longer sealed for the app it was: a picture sealed under another key is not named. (A folder cleared meanwhile
    // is refused by `#wrap` when the record is sealed again, under the key the picture was not sealed under.)
    if (fresh.appSealed !== app) {
      await this.#deleteBlobs(intent, [blob]);
      return "not_found";
    }
    const { thumb: replaced, ...rest } = fresh.record;
    const record: FileRecord = { ...rest, thumb: thumbMember(blob, put) };
    // A version the backend hasn't taken is written again in place, so the record never runs ahead of what the backend can follow.
    const version = fresh.row.synced ? fresh.row.version + 1 : fresh.row.version;
    const recordCtx = fileContext(put.id, version);
    this.#host.rows.revised(put.id, version, keys.seal(recordCtx, this.#wrap(app, recordCtx, encodeFileRecord(record), used)));
    this.#host.rows.adopted(blob);
    const synced = await this.#sync(intent, put.id);
    // A delete that ran while the record was sent has taken the file, and the blob this put added with it: nothing is told, and what it replaced goes too.
    if (this.#host.rows.get(put.id) === undefined) {
      await this.#deleteBlobs(intent, [blob, ...(replaced === undefined ? [] : [replaced.blob])]);
      return "not_found";
    }
    if (replaced !== undefined) {
      if (synced) {
        await this.#deleteBlobs(intent, [replaced.blob]);
      } else {
        // The record the backend holds still names the old picture. The old blob is noted to be deleted, and the next settle's sweep deletes it before it
        // sends the new record, so for a moment the backend's record may name a blob that is gone: a read of it answers `none` (readThumb).
        this.#host.rows.orphaned([replaced.blob], this.#host.now());
      }
    }
    this.#host.broadcast({ type: "file", file: this.#refOf(put.id, record, false) });
    this.#log("files.thumb", { bytes: put.bytes.length, replaced: replaced !== undefined });
    return "done";
  }

  /**
   * Whether a song's cover could be kept now, asked before one is paid for: `ok`, the reference its file already carries, `waiting` for a file that waits for a key itself,
   * `later` when no cover can be (no key, no room for the largest one, the backend out of reach), or `gone`.
   */
  async coverRoom(id: string): Promise<ThumbRef | "ok" | "waiting" | "later" | "gone"> {
    try {
      const intent = await this.#host.intent();
      if (intent === undefined || !this.#host.keys.holds("files")) {
        return "later";
      }
      const opened = this.#openedNow(id);
      if (opened === undefined) {
        return "gone";
      }
      if (opened.row.state === "waiting") {
        return "waiting";
      }
      const { record } = opened;
      if (record.thumb?.of === record.sha256) {
        return this.#refOf(id, record, false).thumb ?? "gone";
      }
      return (await this.#thumbRoom(id, THUMB_MAX_BYTES)) === "ok" ? "ok" : "later";
    } catch (error) {
      if (notNow(error)) {
        return "later";
      }
      throw error;
    }
  }

  /**
   * A song's own cover as its file's thumbnail, made here of the bytes `digest` names (no device draws one of an audio file): the reference the file then carries, `later`
   * while it cannot be kept (no key, a full Drive, the backend out of reach), `changed` when the file holds other bytes now, or `gone`.
   */
  async keepCover(
    id: string,
    digest: Uint8Array,
    cover: { readonly bytes: Uint8Array; readonly w: number; readonly h: number },
  ): Promise<ThumbRef | "later" | "changed" | "gone"> {
    const put: ThumbPut = { id, of: sha256Text(digest), r: ATTACH_PREVIEW_RENDERER, mime: "image/webp", ...cover };
    if (thumbBytesProblem(put) !== undefined) {
      return "gone";
    }
    const turn = this.#thumbing.then(() => this.#keepCover(put));
    this.#thumbing = turn.catch(() => undefined);
    return turn;
  }

  async #keepCover(put: ThumbPut): Promise<ThumbRef | "later" | "changed" | "gone"> {
    try {
      const intent = await this.#host.intent();
      const opened = this.#openedNow(put.id);
      if (intent === undefined || opened?.row.state === "waiting") {
        return "later";
      }
      const kept = opened === undefined ? "not_found" : (thumbVerdict(opened.record, put) ?? (await this.#keepThumb(intent, put)));
      if (kept === "no_keys" || kept === "busy") {
        return "later";
      }
      if (kept === "stale") {
        return "changed";
      }
      const record = kept === "done" ? this.#openedNow(put.id)?.record : undefined;
      return (record === undefined ? undefined : this.#refOf(put.id, record, false).thumb) ?? "gone";
    } catch (error) {
      if (notNow(error)) {
        return "later";
      }
      throw error;
    }
  }

  /** Whether the person's Drive holds a file of exactly these contents under `id` now: false for one gone, moved into Locked or written again. */
  holdsNow(id: string, digest: Uint8Array): boolean {
    return this.#openedNow(id)?.record.sha256 === sha256Text(digest);
  }

  #openedNow(id: string): Opened | undefined {
    const row = this.#host.rows.get(id);
    return row === undefined ? undefined : this.#opened(row);
  }

  /** A file's thumbnail as stored, read from the backend under the intent like any blob (rule 1005); a stale one too. */
  async readThumb(socket: WebSocket, id: string): Promise<ThumbRead> {
    if (!isFileId(id)) {
      return { code: "none" };
    }
    try {
      const opened = await this.#one(undefined, id, socket);
      const thumb = opened?.record.thumb;
      if (opened === undefined || thumb === undefined || opened.row.state === "waiting") {
        return { code: "none" };
      }
      const intent = await this.#intentFor(socket);
      if (intent === undefined) {
        return { code: "no_keys" };
      }
      const answer = await this.#host.backend.getBlob(intent, thumb.blob);
      if (!answer.ok) {
        return { code: answer.code === "blob_not_found" ? "none" : "busy" };
      }
      const sealed = this.#host.keys.open(fileBlobContext(thumb.blob), answer.body);
      return { of: thumb.of, r: thumb.r, mime: thumb.mime, bytes: this.#unwrapped(opened.appSealed, thumb.blob, sealed) };
    } catch (error) {
      if (error instanceof Locked || error instanceof SealedStoreLocked) {
        return { code: "no_keys" };
      }
      if (error instanceof AppSealRefused) {
        return { code: "none" };
      }
      if (error instanceof Unreachable) {
        return { code: "busy" };
      }
      throw error;
    }
  }

  // --- Keeping what a message attached (rule 1010) ---

  // The ledger of what a message attached has one order and one owner. Every change to it (a send naming an attachment, a message ending, the person naming
  // or filing a file, a keeping, a catch-up at keys) runs one after another on `#attaching`, so none sees another half done. Who may end a note is decided
  // from what is true when it runs: a send in flight (`#sending`) is the only one to say whether its message was stored, and the object's own record of the
  // attachment (it goes with its message) says whether any other message is gone. An event that arrives late or twice therefore cannot undo a later fact.

  /**
   * A send of the message `message` names `atts`, sent in `thread` (`""` for the main chat): they are noted for that message, and a note an earlier try of the
   * same message released is taken back; one another message made before is not, it is retired and let go on its own. Until `settleAttached` they are the
   * send's own: no message ending elsewhere can release them. Called as the send starts; resolves once it is noted.
   */
  beginAttached(atts: readonly string[], thread: string, message?: string): Promise<void> {
    return this.#attachedStep(async () => {
      this.#host.rows.attachedNote(atts, thread, message);
      for (const att of atts) {
        this.#sending.set(att, (this.#sending.get(att) ?? 0) + 1);
      }
    });
  }

  /**
   * The send that began `atts` ended. `stored` says whether its message is stored now, asked in this step so a message a repeat stored meanwhile is seen: a
   * message not stored leaves no Library file, unless another send of it is still going, which will say so itself. A question that cannot be answered leaves
   * the notes as they are.
   */
  settleAttached(atts: readonly string[], stored: () => Promise<boolean>): Promise<void> {
    return this.#attachedStep(async () => {
      for (const att of atts) {
        const left = (this.#sending.get(att) ?? 1) - 1;
        if (left > 0) {
          this.#sending.set(att, left);
        } else {
          this.#sending.delete(att);
        }
      }
      const live = await stored().then(
        (found) => found,
        () => undefined,
      );
      if (live === false) {
        this.#host.rows.attachedRelease(atts.filter((att) => !this.#sending.has(att)));
        await this.#letGo();
      }
    });
  }

  /** Notes that `atts`, sent in `thread` (`""` for the main chat), are to be kept in the Library, so the end of their message ends what is kept of them. */
  noteAttached(atts: readonly string[], thread: string, message?: string): void {
    this.#host.rows.attachedNote(atts, thread, message);
  }

  /**
   * The messages of `match` are gone (a thread erased, or a message deleted): the Library files kept only from their attachments go too, and one that another
   * attachment, a task or the person also keeps stays (rule 1010). An attachment still held, or one a send in flight names, is not gone whatever the event says:
   * a message sent into the thread since keeps its file. A file that cannot be deleted now (no key, no device) is deleted at the next keys. Resolves once that
   * has been tried.
   */
  releaseAttached(match: { readonly atts: readonly string[] } | { readonly thread: string }): Promise<void> {
    return this.#attachedStep(async () => {
      const gone: string[] = [];
      for (const att of this.#host.rows.attachedNoted(match)) {
        if (!this.#sending.has(att) && !(await this.#held(att))) {
          gone.push(att);
        }
      }
      this.#host.rows.attachedRelease(gone);
      await this.#letGo();
    });
  }

  /**
   * Whether the object still holds the attachment: a lookup of its row, which needs no key and reads no record. Only a storage that cannot be read at all leaves
   * the question unanswered, and then it counts as held, so a file is never lost to it; the next keys ask again.
   */
  async #held(att: string): Promise<boolean> {
    const present = this.#host.present;
    if (present === undefined) {
      return false;
    }
    return present(att).then(
      (found) => found,
      () => true,
    );
  }

  /**
   * Whether the message of a note that no send is making is not stored: its send ended without it, and could not be told so then (the question failed), or
   * the object restarted. An attachment a message did not claim in the end is never pruned, so it is held for good; this is what lets its file go. A question
   * that cannot be answered counts as stored, so a file is never lost to it.
   */
  async #neverStored(message: string): Promise<boolean> {
    const stored = this.#host.messageStored;
    if (stored === undefined) {
      return false;
    }
    return stored(message).then(
      (found) => !found,
      () => false,
    );
  }

  /**
   * Keeps one attachment of a sent message in the person's Files, once: the file whose bytes have the same SHA-256 and size is the one it is kept as, whatever
   * kept it, so the same picture or file sent twice (or already kept by a task) is one item. It is saved as its own work, so no cap of a turn or a task
   * counts it and a message is never refused for it, and the work ends at once: the file belongs to the person (rule 555). A picture's small preview, when it
   * has one the Library can draw (rule 1002), is stored as the file's thumbnail at the oldest renderer. `from` is the attachment's id as `noteAttached` noted
   * it, which ties the file to its message: one whose message is gone is not kept. It is never put in the staging area, where it would match nothing and fill what
   * a task's save needs (rule 773): with no key it waits, noted, until keys come. Nothing here throws: a file that could not be kept for good (the file is too
   * big) is none, and the message goes on without a Library file; one that could not be kept now (the storage is full, the backend out of reach, no key) is tried
   * again at the next keys.
   */
  async keepAttached(item: AttachedFile, from?: string): Promise<{ readonly id: string; readonly kept: boolean } | undefined> {
    return this.#attachedStep(() => this.#keepAttached(item, from));
  }

  /** One at a time, so two sends of the same bytes at once find each other's file and keep one, and no file is let go while another is matched to it. */
  #attachedStep<T>(step: () => Promise<T>): Promise<T> {
    const turn = this.#attaching.then(step);
    this.#attaching = turn.then(
      () => undefined,
      () => undefined,
    );
    return turn;
  }

  async #keepAttached(item: AttachedFile, from: string | undefined): Promise<{ readonly id: string; readonly kept: boolean } | undefined> {
    const note = from === undefined ? undefined : this.#host.rows.attachedOf(from);
    if (from !== undefined && (note === undefined || note.released)) {
      return undefined;
    }
    if (note?.file !== undefined) {
      if (this.#host.rows.get(note.file) !== undefined) {
        return { id: note.file, kept: false };
      }
      // The file the note names is gone (deleted after an earlier try of this message was let go): the note names none, and the file is made again.
      this.#host.rows.attachedUnfiled(note.att);
    }
    const made = await this.#fileAttached(item);
    if (made === "pending") {
      return undefined;
    }
    return made === undefined ? this.#attachedGivenUp(from) : this.#attachedAs(from, made.id, made.kept);
  }

  /** The Library file for an attachment: the one already holding its bytes, else a new one. Pending when no device has signed for the Library yet, none when it could not be kept. */
  async #fileAttached(item: AttachedFile): Promise<{ readonly id: string; readonly kept: boolean } | "pending" | undefined> {
    const key = `attachment:${newFileId()}`;
    try {
      return await this.#fileAttachedUnder(item, { key, owners: () => true, attached: () => true });
    } catch (error) {
      return this.#attachedFailed(error, item);
    } finally {
      this.workEnded(key);
    }
  }

  async #fileAttachedUnder(item: AttachedFile, work: FilesWork): Promise<{ readonly id: string; readonly kept: boolean } | "pending" | undefined> {
    if ((await this.#intentNow()) === undefined) {
      this.#log("files.attached", { outcome: "pending", size: item.bytes.length });
      return "pending";
    }
    const digest = await sha256Of(item.bytes);
    // A question that fails is not an answer of none: saving then could keep the same bytes twice. It is asked again at the next keys.
    const same = await this.filesFor(work)
      .byDigest(digest, item.bytes.length)
      .then(
        (found) => ({ found }),
        () => undefined,
      );
    if (same === undefined) {
      this.#log("files.attached", { outcome: "pending", size: item.bytes.length });
      return "pending";
    }
    if (same.found !== undefined) {
      this.#log("files.attached", { outcome: "same", size: item.bytes.length });
      return { id: same.found.id, kept: false };
    }
    const saved = await this.#attempt(
      work,
      {
        bytes: item.bytes,
        name: item.name,
        media: item.media,
        source: { kind: "attachment" },
        ...(item.words === undefined ? {} : { words: { text: item.words, cut: item.cut === true } }),
      },
      false,
    );
    if (!saved.ok) {
      this.#log("files.attached", { outcome: "refused", why: saved.why, size: item.bytes.length });
      // Only what is about the moment is tried again at the next keys (a full storage, a backend out of reach, a key gone): it holds for every attachment alike.
      // What is about the file (too big, or our own work threw on it) is final, so the oldest such file can never hold up the ones behind it.
      return saved.why === "too_big" || saved.why === "failed" ? undefined : "pending";
    }
    // The picture is the file's thumbnail, not the file: a preview that fails leaves the file kept without one.
    await this.#keepAttachedPreview(saved.entry.id, digest, item.preview).catch((error: unknown) => this.#host.failed(error));
    return { id: saved.entry.id, kept: true };
  }

  /** A keeping that threw: a name the Library refuses is refused again, and so is whatever else threw from our own work; a lock or a backend out of reach may not be next time. */
  #attachedFailed(error: unknown, item: AttachedFile): "pending" | undefined {
    this.#log("files.attached", { outcome: "failed", size: item.bytes.length });
    if (error instanceof CommandError) {
      return undefined;
    }
    if (transient(error)) {
      return "pending";
    }
    this.#host.failed(error);
    return undefined;
  }

  /** The intent the Library saves under now; a host that cannot answer is a backend out of reach for the moment, not a fault of the file being kept. */
  async #intentNow(): Promise<LiveIntent | undefined> {
    try {
      return await this.#host.intent();
    } catch (error) {
      this.#host.failed(error);
      throw new Unreachable(undefined, { cause: error });
    }
  }

  /** A picture's own preview as the file's thumbnail, when it passes the checks of rule 1004. */
  async #keepAttachedPreview(id: string, digest: Uint8Array, thumb: AttachedFile["preview"]): Promise<void> {
    if (thumb === undefined) {
      return;
    }
    const put: ThumbPut = { id, of: sha256Text(digest), r: ATTACH_PREVIEW_RENDERER, mime: "image/webp", w: thumb.w, h: thumb.h, bytes: thumb.bytes };
    if (thumbBytesProblem({ mime: put.mime, bytes: put.bytes, w: put.w, h: put.h }) === undefined) {
      await this.#keepAttachedThumb(put);
    }
  }

  /** The attachment is kept as `file`. A release is a step of the same chain, so none came in between: a message that goes later finds the file named. */
  #attachedAs(from: string | undefined, file: string, kept: boolean): { readonly id: string; readonly kept: boolean } {
    if (from !== undefined) {
      // A file kept before notes were made, that no note names, has messages this one cannot see: it is never let go with this one.
      if (!kept && !this.#host.rows.attachedNames(file)) {
        this.#host.rows.pin(file);
      }
      this.#host.rows.attachedFiled(from, file);
    }
    return { id: file, kept };
  }

  /** An attachment that can never be kept is not tried again; a still pending one (no key, no room, no reach) is. */
  #attachedGivenUp(from: string | undefined): undefined {
    if (from !== undefined) {
      this.#host.rows.attachedRelease([from]);
    }
    return undefined;
  }

  /** The files kept only from messages that are gone, deleted; the rest of their notes dropped. Stops at the first it cannot reach, for the next keys. */
  async #letGo(): Promise<void> {
    const rows = this.#host.rows;
    rows.attachedSweep();
    for (const file of rows.attachedReleasedFiles()) {
      if ((await this.#letGoOf(file)) === "later") {
        return;
      }
    }
  }

  async #letGoOf(file: string): Promise<"done" | "later"> {
    const rows = this.#host.rows;
    const row = rows.get(file);
    if (rows.attachedKept(file) || row === undefined) {
      rows.attachedForget(file);
      return "done";
    }
    if (!this.#host.keys.holds("files")) {
      return "later";
    }
    const opened = this.#opened(row);
    if (opened === undefined) {
      return "done";
    }
    // Only what an attachment made is its message's to end: a task's file the same bytes were matched to stays.
    if (opened.record.source.kind !== "attachment") {
      rows.attachedForget(file);
      return "done";
    }
    try {
      await this.#delete(file);
      this.#log("files.attached", { outcome: "let_go" });
      return "done";
    } catch (error) {
      if (!(error instanceof Locked || error instanceof Unreachable)) {
        this.#host.failed(error);
      }
      return "later";
    }
  }

  /** The attachments that waited for a key, kept now; the ones whose message went while they waited are dropped. */
  async #catchUp(): Promise<void> {
    const load = this.#host.attached;
    await this.#reconcile();
    await this.#letGo();
    await this.#sweepLegacy();
    if (load === undefined) {
      return;
    }
    for (const note of this.#host.rows.attachedPending()) {
      // An attachment that cannot be read now (its store is locked) is not one that is gone: it waits for the next keys.
      const item = await load(note.att).then(
        (found) => ({ found }),
        () => undefined,
      );
      if (item === undefined) {
        return;
      }
      if (item.found === undefined) {
        this.#host.rows.attachedRelease([note.att]);
        continue;
      }
      await this.#keepAttached(item.found, note.att);
      const after = this.#host.rows.attachedOf(note.att);
      // Still waiting after the try: no key to keep it under, and the ones behind it have none either.
      if (after !== undefined && after.file === undefined && !after.released) {
        return;
      }
    }
  }

  /**
   * The notes of messages that are gone are released, whatever event said so or did not: a note not released, not named by a send in flight, whose attachment
   * the object no longer holds, belongs to a message that is gone (an attachment goes in the same step as its message, rule 555). It is the same question a
   * release asks, asked of every note, so a release that never ran (the object restarted first, the send's end could not be asked) is found at the next keys or
   * start. It reads no record and needs no key; the files of what it released are let go by the caller, when a key allows.
   */
  async #reconcile(): Promise<void> {
    if (this.#host.present === undefined) {
      return;
    }
    const gone: string[] = [];
    for (const note of this.#host.rows.attachedLive()) {
      if (this.#sending.has(note.att)) {
        continue;
      }
      if (!(await this.#held(note.att)) || (note.message !== undefined && (await this.#neverStored(note.message)))) {
        gone.push(note.att);
      }
    }
    if (gone.length > 0) {
      this.#host.rows.attachedRelease(gone);
    }
  }

  /**
   * Once for a person: the files #1775 kept from attachments before notes were made have no note, so no message ending lets them go, and those whose messages
   * are gone stay for good. An attachment lives exactly as long as its message, so a file of that kind whose bytes no attachment held now has is one whose
   * message is gone: it is released. A file the person named or filed is theirs and stays: a picture whose name no longer ends in `.webp`, a record revised
   * since it was made and its preview put (the one revision a rename or filing adds, or more) or one with a folder. So does one a task or a device made, and one
   * some attachment held now has the bytes of. The files that could be released are found first, from the Library's own rows; an account with none writes the
   * sweep down without reading an attachment, and otherwise only the attachments that could hold such bytes are read (a file's size is in its reference; a
   * picture's is not, so pictures are read when a picture is a candidate, and only then). Written down with its releases in one step, so it does not run again; not run, to be
   * tried at the next keys, while a file waits for a key or for its backend, or while an attachment that could hold the bytes cannot be read. That is tried
   * `LEGACY_SWEEP_TRIES` times: after that it is written down with no releases, which leaves a file where it deleted one it could not be sure of.
   */
  async #sweepLegacy(): Promise<void> {
    const { rows, attached, heldIds, present, shapeOf } = this.#host;
    if (
      rows.legacySwept() ||
      attached === undefined ||
      heldIds === undefined ||
      present === undefined ||
      shapeOf === undefined ||
      !this.#host.keys.holds("files")
    ) {
      return;
    }
    if (rows.waiting().count > 0 || rows.unsynced().length > 0) {
      return;
    }
    const candidates = rows.all().flatMap((row) => {
      const record = this.#legacyCandidate(row);
      return record === undefined ? [] : [{ id: row.id, record }];
    });
    if (candidates.length === 0) {
      rows.sweptLegacy([]);
      this.#log("files.attached", { outcome: "swept", count: 0 });
      return;
    }
    const held = await this.#heldDigests(candidates, { heldIds, attached, present, shapeOf });
    if (held === undefined) {
      if (rows.legacyBlocked() >= LEGACY_SWEEP_TRIES) {
        rows.sweptLegacy([]);
        this.#log("files.attached", { outcome: "swept_blocked", count: 0 });
      }
      return;
    }
    const orphans = candidates.filter((each) => !held.has(`${each.record.sha256}:${each.record.size}`)).map((each) => each.id);
    rows.sweptLegacy(orphans);
    this.#log("files.attached", { outcome: "swept", count: orphans.length });
    await this.#letGo();
  }

  /**
   * The SHA-256 and size of the attachments that could hold the bytes of a candidate, one at a time; none when one that could is there and cannot be read now.
   * An attachment the reference rules out (a file of a size no candidate has) is not read, whatever the rest of it holds.
   */
  async #heldDigests(
    candidates: readonly { readonly record: FileRecord }[],
    host: Required<Pick<FilesDeskHost, "heldIds" | "attached" | "present" | "shapeOf">>,
  ): Promise<Set<string> | undefined> {
    const sizes = new Set(candidates.map((each) => each.record.size));
    const pictures = candidates.some((each) => each.record.media === "image/webp");
    const held = new Set<string>();
    for (const att of await host.heldIds()) {
      const shape = await host.shapeOf(att).catch(() => undefined);
      if (shape !== undefined && (shape.kind === "file" ? !sizes.has(shape.size) : !pictures)) {
        continue;
      }
      const item = await host.attached(att).catch(() => undefined);
      if (item !== undefined) {
        held.add(`${sha256Text(await sha256Of(item.bytes))}:${item.bytes.length}`);
      } else if (await host.present(att).catch(() => true)) {
        return undefined;
      }
    }
    return held;
  }

  /**
   * The record of a file that is one an attachment made before notes, that no one has made theirs: the bytes still to be compared with what the attachments
   * hold. None for any other.
   */
  #legacyCandidate(row: FileRow): FileRecord | undefined {
    const opened = this.#opened(row);
    if (opened === undefined || opened.record.source.kind !== "attachment" || opened.record.path !== undefined) {
      return undefined;
    }
    const { record } = opened;
    // A picture is kept as `<name>.webp` (`libraryNameOf`): a name that no longer says so was given by the person, whatever its version says.
    if (record.media === "image/webp" && !record.name.endsWith(".webp")) {
      return undefined;
    }
    // Its preview is the one revision a file kept from an attachment has without the person's hand; a name or a folder given since is another.
    if (row.version > (record.thumb === undefined ? 1 : 2)) {
      return undefined;
    }
    return this.#host.rows.attachedNames(row.id) || this.#host.rows.pinned(row.id) ? undefined : record;
  }

  /** The preview as the file's thumbnail, under whatever intent is held: a file that waits for a key has none to put it beside, and keeps no thumbnail yet. */
  async #keepAttachedThumb(put: ThumbPut): Promise<void> {
    const turn = this.#thumbing.then(async () => {
      const intent = await this.#host.intent();
      const row = this.#host.rows.get(put.id);
      const opened = row === undefined ? undefined : this.#opened(row);
      if (intent === undefined || opened === undefined || opened.row.state === "waiting" || thumbVerdict(opened.record, put) !== undefined) {
        return;
      }
      await this.#keepThumb(intent, put);
    });
    this.#thumbing = turn.catch(() => undefined);
    await turn.catch((error: unknown) => {
      if (!(error instanceof Locked || error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
    });
  }

  // --- Saving (rules 769, 772 to 774) ---

  async #save(work: FilesWork, file: FileSave, stage = true): Promise<FileSaved> {
    const saved = await this.#attempt(work, file, stage);
    return !saved.ok && saved.why === "failed" ? { ok: false, why: "unavailable" } : saved;
  }

  /** A save, with why it failed told to the Library's own keeping: a refusal that may not come again is not one that will come every time. */
  async #attempt(work: FilesWork, file: FileSave, stage: boolean): Promise<FileSaved | { readonly ok: false; readonly why: "failed" }> {
    const refused = this.#refusedSave(work, file);
    if (refused !== undefined) {
      this.#log("files.save", { outcome: "refused", why: refused, size: file.bytes.length });
      return { ok: false, why: refused };
    }
    if (!this.#host.listed()) {
      this.#log("files.save", { outcome: "refused", why: "no_files", size: file.bytes.length });
      return { ok: false, why: "no_files" };
    }
    // The work's count and bytes are taken now, with the check and before anything is awaited, so saves made together can't pass the caps.
    this.#reserve(work, file.bytes.length);
    if (file.bytes.length <= FILE_PIECE_BYTES) {
      return this.#keep(work, file, stage);
    }
    const turn = this.#bigSaving.then(() => this.#keep(work, file, stage));
    this.#bigSaving = turn.catch(() => undefined);
    return turn;
  }

  /**
   * Whether a save of up to `bytes` would be kept, read without changing anything, for work that is paid for before it saves: the work's caps (counting `pending`
   * more files on their way), a key, the person's storage and the staging area. A question that cannot be answered counts as `unavailable`.
   */
  async #room(work: FilesWork, bytes: number, pending: number): Promise<"ok" | "task_cap" | "full" | "waiting_full" | "unavailable"> {
    const more = Math.max(0, Math.trunc(pending)) + 1;
    const kept = this.#host.rows.keptBy(work.key);
    const reserved = this.#reserved.get(work.key);
    const caps = work.caps ?? { files: MAX_WORK_FILES, bytes: MAX_WORK_FILE_BYTES };
    if (bytes > MAX_FILE_BYTES) {
      return "unavailable";
    }
    if (kept.count + (reserved?.count ?? 0) + more > caps.files || kept.bytes + (reserved?.bytes ?? 0) + bytes * more > caps.bytes) {
      return "task_cap";
    }
    if (!this.#host.listed()) {
      return "unavailable";
    }
    try {
      if ((await this.#host.intent()) === undefined) {
        const held = this.#host.rows.waiting();
        return held.count + more > MAX_WAITING_FILES || held.bytes + bytes * more > MAX_WAITING_BYTES ? "waiting_full" : "ok";
      }
      if (this.#host.quota === false) {
        return this.#diskRoom();
      }
      const { sample } = await this.#count();
      return refusesGrowth(sample, bytes * more, bytes * more) ? "full" : "ok";
    } catch {
      return "unavailable";
    }
  }

  /** Seals and stores a save that passed the checks and holds its place under the work's caps. */
  async #keep(work: FilesWork, file: FileSave, stage: boolean): Promise<FileSaved | { readonly ok: false; readonly why: "failed" }> {
    const id = newFileId();
    let saved: FileSaved | { readonly ok: false; readonly why: "failed" };
    let record: FileRecord | undefined;
    try {
      const words = keptWords(file.words);
      const pieces = piecesOf(file.bytes);
      record = await this.#recordOf(file, pieces, words);
      const intent = await this.#intentNow();
      if (intent === undefined) {
        saved = stage ? this.#wait(work, id, record, pieces, words) : { ok: false, why: "unavailable" };
      } else {
        saved = await this.#store(work, intent, id, record, pieces, words);
      }
    } catch (error) {
      saved = this.#keepFailed(error);
    }
    // The file is kept (or not) by now: what was reserved for it is given back, as a kept file counts from its row.
    this.#release(work, file.bytes.length);
    if (saved.ok && record !== undefined) {
      this.#host.broadcast({ type: "file", file: this.#refOf(id, record, saved.entry.waiting) });
      this.#log("files.save", { outcome: saved.entry.waiting ? "waiting" : "stored", size: record.size, pieces: record.pieces.length });
      // A key is held but no intent was: what waits is sealed again at once, so it opens and survives this object's storage being the only copy.
      if (saved.entry.waiting && this.#host.keys.holds("files")) {
        this.keysCame();
      }
    } else {
      this.#log("files.save", { outcome: "refused", why: saved.ok ? "unavailable" : saved.why, size: file.bytes.length });
    }
    return saved;
  }

  /** A key that is gone or a backend out of reach may be back; anything else threw from our own work and will throw the same way again, so it is told apart. */
  #keepFailed(error: unknown): { readonly ok: false; readonly why: "unavailable" | "failed" } {
    if (transient(error)) {
      return { ok: false, why: "unavailable" };
    }
    this.#host.failed(error);
    return { ok: false, why: "failed" };
  }

  /** Why a save is refused before anything is sealed: past the per-file cap or the work's (rule 774). A bad name or folder throws. */
  #refusedSave(work: FilesWork, file: FileSave): "too_big" | "task_cap" | undefined {
    if (file.bytes.length > MAX_FILE_BYTES) {
      return "too_big";
    }
    if (fileNameOf(file.name) === undefined || (file.path !== undefined && file.path !== "" && !isFilePath(file.path))) {
      throw new CommandError(BAD_NAME);
    }
    const kept = this.#host.rows.keptBy(work.key);
    const reserved = this.#reserved.get(work.key);
    const count = kept.count + (reserved?.count ?? 0) + 1;
    const bytes = kept.bytes + (reserved?.bytes ?? 0) + file.bytes.length;
    const caps = work.caps ?? { files: MAX_WORK_FILES, bytes: MAX_WORK_FILE_BYTES };
    return count > caps.files || bytes > caps.bytes ? "task_cap" : undefined;
  }

  async #recordOf(file: FileSave, pieces: readonly Uint8Array[], words: { readonly text: string; readonly cut: boolean } | undefined): Promise<FileRecord> {
    const at = this.#host.now();
    const place = await this.#placeToSave(file.path);
    return {
      v: this.#host.folders === true ? 2 : 1,
      name: fileNameOf(file.name) as string,
      media: file.media,
      size: file.bytes.length,
      sha256: sha256Text(await sha256Of(file.bytes)),
      ...place,
      ...(this.#host.folders === true ? { changed: at } : {}),
      source: file.source,
      at,
      pieces: pieces.map(() => newBlobId()),
      ...(words === undefined ? {} : { words: { blob: newBlobId(), chars: [...words.text].length, cut: words.cut } }),
    };
  }

  /** Where a saved file sits: with folders on, a path is made folder records and the file names the last (version 2); a save never keeps a path string then. */
  async #placeToSave(path: string | undefined): Promise<Pick<FileRecord, "path" | "folder">> {
    if (path === undefined || path === "") {
      return {};
    }
    if (this.#host.folders !== true) {
      return { path };
    }
    const made = await this.#folders.ensurePath(path);
    if (!made.ok) {
      throw new CommandError(made.code === "limit_reached" ? FOLDER_FULL : BAD_NAME);
    }
    return made.id === undefined ? {} : { folder: made.id };
  }

  #reserve(work: FilesWork, bytes: number): void {
    const counted = this.#reserved.get(work.key) ?? { count: 0, bytes: 0 };
    counted.count += 1;
    counted.bytes += bytes;
    this.#reserved.set(work.key, counted);
  }

  /** A save that is over gives back the count and bytes it reserved. */
  #release(work: FilesWork, bytes: number): void {
    const counted = this.#reserved.get(work.key);
    if (counted !== undefined) {
      counted.count -= 1;
      counted.bytes -= bytes;
    }
  }

  /** Why the Drive has no room for a save of `takes` bytes, or nothing with room: full, or `unavailable` where no count can be taken (not a full Drive). */
  async #roomRefusal(takes: number): Promise<{ readonly ok: false; readonly why: "full" | "unavailable" } | undefined> {
    const room = await this.#growthRoom(takes, takes);
    return room === "ok" ? undefined : { ok: false, why: room === "full" ? "full" : "unavailable" };
  }

  /** Stores a file under a held key: its blobs, then its record, which the working copy keeps until the backend takes it. */
  async #store(
    work: FilesWork,
    intent: LiveIntent,
    id: string,
    record: FileRecord,
    pieces: readonly Uint8Array[],
    words: { readonly text: string } | undefined,
  ): Promise<FileSaved | { readonly ok: false; readonly why: "full" | "unavailable" }> {
    const keys = this.#host.keys;
    // An app's own file is sealed under the app's folder key inside the envelope, every piece, the words and the record under one key id.
    const app = work.app !== undefined && this.#host.appSeal !== undefined ? work.app : undefined;
    const used: KeyUse = {};
    const blobs: { readonly id: string; readonly plaintext: Uint8Array }[] = record.pieces.map((blob, index) => ({
      id: blob,
      plaintext: pieces[index] as Uint8Array,
    }));
    if (record.words !== undefined && words !== undefined) {
      blobs.push({ id: record.words.blob, plaintext: encoder.encode(words.text) });
    }
    // Asked of every Drive save before anything is noted or sent, so the Drive is never grown past what the plan and the balance carry; the backend's quota stays behind it.
    // It asks for what the save will take there (each blob and the record, sealed), not the file's own bytes.
    const takes = blobs.reduce(
      (sum, blob) => sum + sealedBound(blob.plaintext.length, app !== undefined),
      sealedBound(encodeFileRecord(record).length, app !== undefined),
    );
    const refused = await this.#roomRefusal(takes);
    if (refused !== undefined) {
      return refused;
    }
    // Noted before the first upload, so a crash before the record names the blobs leaves them to be found and deleted.
    this.#host.rows.pending(
      blobs.map((blob) => blob.id),
      this.#host.now(),
    );
    const put: string[] = [];
    let sealedBytes = 0;
    try {
      for (const blob of blobs) {
        const blobCtx = fileBlobContext(blob.id);
        const sealed = keys.seal(blobCtx, this.#wrap(app, blobCtx, blob.plaintext, used));
        const answer = await this.#host.backend.putBlob(intent, blob.id, sealed);
        if (!answer.ok) {
          // The refused blob may have landed with its answer lost: it is deleted with the rest.
          await this.#undo(intent, [...put, blob.id], blobs);
          // A Pod out of disk refuses with `disk_full`: that is full, as a quota is, and not a backend out of reach.
          return { ok: false, why: refusalOf(answer.code).code === "drive_full" ? "full" : "unavailable" };
        }
        put.push(blob.id);
        sealedBytes += sealed.length;
      }
      const recordCtx = fileContext(id, 1);
      const sealedRecord = keys.seal(recordCtx, this.#wrap(app, recordCtx, encodeFileRecord(record), used));
      sealedBytes += sealedRecord.length;
      // Every piece, the words and the record were sealed under one key (`#wrap`), and the row is kept in this same step: a folder cleared while the pieces were going refused above.
      this.#host.rows.putStored(
        {
          id,
          at: record.at,
          bytes: record.size,
          sealed: sealedRecord,
          work: work.key,
          class: classOfMedia(record.media),
          ...(work.app === undefined ? {} : { app: work.app }),
        },
        blobs.map((blob) => blob.id),
      );
      // What the last count has not seen: the next save's room counts it.
      if (this.#counted !== undefined) {
        this.#counted.stored += sealedBytes;
      }
    } catch (error) {
      // What was stored before a seal failed goes again, so nothing the person can't see counts toward their storage.
      await this.#undo(intent, put, blobs);
      throw error;
    }
    await this.#sync(intent, id);
    return { ok: true, entry: entryOf(id, record, false) };
  }

  /** `plaintext` sealed inside `app`'s folder key for an envelope under `ctx`, when `app` is set and the app seal is made; else as it is. Every call of one save must find the same key. */
  #wrap(app: string | undefined, ctx: RecordContext | BlobContext, plaintext: Uint8Array, used: KeyUse): Uint8Array {
    const seal = this.#host.appSeal;
    if (app === undefined || seal === undefined) {
      return plaintext;
    }
    const made = seal.seal(app, ctx, plaintext);
    if (used.kid !== undefined && !sameKid(used.kid, made.kid)) {
      throw new KeyMoved();
    }
    used.kid = made.kid;
    return made.sealed;
  }

  /** The app whose folder key a file's record is sealed under, when it is. */
  #sealedFor(id: string): string | undefined {
    const row = this.#host.rows.get(id);
    return row === undefined ? undefined : this.#opened(row)?.appSealed;
  }

  /** A save that ended before its record was kept: the blobs it may have stored are deleted, and none of its blobs stays pending. */
  async #undo(intent: LiveIntent, stored: readonly string[], blobs: readonly { readonly id: string }[]): Promise<void> {
    for (const blob of blobs.filter((it) => !stored.includes(it.id))) {
      this.#host.rows.adopted(blob.id);
    }
    await this.#deleteBlobs(intent, stored);
  }

  /** Keeps a file to wait for a key: everything sealed to the scope's public key alone, never sent (backend API spec, rule 34). */
  #wait(work: FilesWork, id: string, record: FileRecord, pieces: readonly Uint8Array[], words: { readonly text: string } | undefined): FileSaved {
    const held = this.#host.rows.waiting();
    if (held.count + 1 > MAX_WAITING_FILES || held.bytes + record.size > MAX_WAITING_BYTES) {
      return { ok: false, why: "waiting_full" };
    }
    const keys = this.#host.keys;
    const blobs = record.pieces.map((blob, index) => ({ idx: index, blob, sealed: keys.sealToWait(fileBlobContext(blob), pieces[index] as Uint8Array) }));
    if (record.words !== undefined && words !== undefined) {
      blobs.push({ idx: WORDS_INDEX, blob: record.words.blob, sealed: keys.sealToWait(fileBlobContext(record.words.blob), encoder.encode(words.text)) });
    }
    this.#host.rows.putWaiting(
      {
        id,
        at: record.at,
        bytes: record.size,
        sealed: keys.sealToWait(fileContext(id, 1), encodeFileRecord(record)),
        work: work.key,
        class: classOfMedia(record.media),
        ...(work.app === undefined ? {} : { app: work.app }),
      },
      blobs,
    );
    return { ok: true, entry: entryOf(id, record, true) };
  }

  /**
   * Sends a stored file's newest record; false when the backend didn't take it, which a later settle sends again. The changeset's id comes from
   * the record, its version and its bytes, so a retry after a lost answer is the same changeset and is answered as the first was (backend API
   * spec, rule 39).
   */
  async #sync(intent: LiveIntent, id: string): Promise<boolean> {
    const folder = isFolderId(id);
    const row = folder ? this.#host.rows.folder(id) : this.#host.rows.get(id);
    if (row === undefined || row.synced) {
      return true;
    }
    const kind = folder ? FOLDER_KIND : fileKindOf(id);
    const change = { op: "put", scope: "files", kind, id, version: row.version, envelope: encodeBase64url(row.sealed) };
    const answer = await this.#host.backend.changeset(
      intent,
      await this.#changeset(["put", id, String(row.version), encodeBase64url(await sha256Of(row.sealed))], change),
    );
    // The backend already holds this version: an earlier try landed and its answer was lost.
    if (answer.ok || (answer.code === "version_conflict" && answer.conflicts?.[0]?.version === row.version)) {
      if (folder) {
        this.#host.rows.folderSynced(id, row.version);
      } else {
        this.#host.rows.synced(id, row.version);
      }
      return true;
    }
    this.#log("files.sync", { code: answer.code });
    return false;
  }

  /** A changeset of one change, its id the first 16 bytes of the SHA-256 of `key`. */
  async #changeset(key: readonly string[], change: object): Promise<Uint8Array> {
    const digest = await sha256Of(encoder.encode(key.join("\n")));
    return encoder.encode(JSON.stringify({ id: encodeBase64url(digest.subarray(0, 16)), changes: [change] }));
  }

  /** What waited, sealed again and stored; orphans deleted; records sent again. Stops at the first refusal, to go on at the next keys. */
  async #settle(): Promise<void> {
    const rows = this.#host.rows;
    const waiting = rows.all().filter((row) => row.state === "waiting");
    if (!this.#resealAll(waiting)) {
      return;
    }
    if (
      waiting.length === 0 &&
      rows.unsynced().length === 0 &&
      rows.unsyncedFolders().length === 0 &&
      rows.goneItems().length === 0 &&
      rows.orphans(this.#host.now()).length === 0
    ) {
      return;
    }
    const intent = await this.#host.intent();
    if (intent === undefined) {
      return;
    }
    // First, so a record the backend keeps refusing doesn't leave blobs counting toward the person's storage.
    await this.#deleteBlobs(intent, rows.orphans(this.#host.now()));
    for (const row of waiting) {
      if (!(await this.#storeWaiting(intent, row))) {
        return;
      }
    }
    for (const row of rows.unsyncedFolders()) {
      if (!(await this.#sync(intent, row.id))) {
        return;
      }
    }
    for (const row of rows.unsynced()) {
      if (!(await this.#sync(intent, row.id))) {
        return;
      }
    }
    await this.#folders.drain();
  }

  /** Seals what waits again under the key, in this object's storage first, so it opens here even while the backend is out of reach. */
  #resealAll(waiting: readonly FileRow[]): boolean {
    const rows = this.#host.rows;
    const keys = this.#host.keys;
    for (const row of waiting.filter((it) => !it.authed)) {
      const sealed = keys.sealWaiting(fileContext(row.id, row.version), row.sealed);
      const blobs = rows
        .waitingBlobs(row.id)
        .filter((it) => !it.authed)
        .map((blob) => ({ idx: blob.idx, again: keys.sealWaiting(fileBlobContext(blob.blob), blob.sealed) }));
      const failed = [sealed, ...blobs.map((blob) => blob.again)].find((it) => !it.ok);
      if (failed !== undefined || !sealed.ok) {
        this.#log("files.reseal", { code: failed !== undefined && !failed.ok ? failed.code : "refused" });
        return false;
      }
      // a record that waited for a key may be a version 1 one: its path gets a folder record at the next read
      rows.setPathsFolded(false);
      rows.resealed(
        row.id,
        sealed.envelope,
        blobs.flatMap((blob) => (blob.again.ok ? [{ idx: blob.idx, sealed: blob.again.envelope }] : [])),
      );
    }
    return true;
  }

  /** Stores a file that waited: its blobs, then its record. False when the backend refused, to go on at the next keys. */
  async #storeWaiting(intent: LiveIntent, row: FileRow): Promise<boolean> {
    const rows = this.#host.rows;
    const held = rows.waitingBlobs(row.id);
    rows.pending(
      held.map((blob) => blob.blob),
      this.#host.now(),
    );
    for (const blob of held) {
      const answer = await this.#host.backend.putBlob(intent, blob.blob, blob.sealed);
      if (!answer.ok) {
        this.#log("files.settle", { code: answer.code });
        return false;
      }
    }
    rows.stored(row.id);
    if (!(await this.#sync(intent, row.id))) {
      return false;
    }
    const stored = rows.get(row.id);
    const opened = stored === undefined ? undefined : this.#opened(stored);
    if (opened !== undefined) {
      this.#host.broadcast({ type: "file", file: this.#refOf(row.id, opened.record, false) });
    }
    return true;
  }

  // --- Reading ---

  async #ready(socket?: WebSocket): Promise<void> {
    if (!this.#host.listed()) {
      throw new NoFiles();
    }
    if (socket !== undefined && !this.#host.mayRead(socket)) {
      throw new Locked();
    }
    if (!this.#host.keys.holds("files") && (await this.#host.intent(socket)) === undefined) {
      throw new Locked();
    }
    await this.#settling;
    this.#foldPaths();
    // A grant can end while a settle runs: a browser's read is checked again before it opens anything.
    if (socket !== undefined && !this.#host.mayRead(socket)) {
      throw new Locked();
    }
  }

  /**
   * The file a row holds, its record opened. `loaded` is the app an app-bound call was loaded for: the inner layer is then opened as that app's, never as the app the row names, so a row of
   * another app, handed to this call by any slip of a lookup, is refused (`wrong_app`) and answered as nothing. The person's own path names none and reads the row's work as before.
   */
  #opened(row: FileRow, loaded?: string): Opened | undefined {
    if (!row.authed) {
      return undefined;
    }
    try {
      const ctx = fileContext(row.id, row.version);
      const outer = this.#host.keys.open(ctx, row.sealed);
      // An app's own file written under the app seal opens only for that app, under its current key (a cleared folder's old copies do not).
      const app = this.#host.appSeal === undefined || outer[0] === LEGACY_OPEN ? undefined : (loaded ?? this.#appOf(row));
      const record = decodeFileRecord(app === undefined || this.#host.appSeal === undefined ? outer : this.#host.appSeal.open(app, ctx, outer));
      return record === undefined ? undefined : { row, record, ...(app === undefined ? {} : { appSealed: app }) };
    } catch (error) {
      // A record that doesn't open is left out like one that doesn't read (rule 768), not allowed to fail every list.
      this.#log("files.unreadable", { code: error instanceof AppSealRefused ? error.code : "open_failed" });
      return undefined;
    }
  }

  /** The files among `rows` the key opens, in their order. One still sealed to wait is left out until a key seals it again. */
  #openedAll(rows: readonly FileRow[], loaded?: string): Opened[] {
    if (!this.#host.keys.holds("files")) {
      throw new Locked();
    }
    const out: Opened[] = [];
    const gone = new Set(this.#host.rows.goneItems());
    // a trashed file, and one under a trashed folder, is not in the Drive for your Sylo or anything that reads it as a task does
    const hidden = this.#host.folders === true ? this.#build().index : undefined;
    for (const row of rows) {
      if (gone.has(row.id) || hidden?.hidden(row.id) === true) {
        continue;
      }
      const opened = this.#opened(row, loaded);
      if (opened !== undefined) {
        out.push(opened);
      }
    }
    return out;
  }

  /** The files a work may see: all of them for the person's own, else only the rows it kept, so the others are never opened. */
  async #visible(work: FilesWork): Promise<Opened[]> {
    await this.#ready();
    // The person's own work sees what the person keeps, never an app's own files: those are the app's, and reach another app only through the Drive.
    const rows = work.owners() ? this.#host.rows.all().filter((row) => !appWork(row.work)) : this.#host.rows.ownedBy(work.key);
    return this.#openedAll(rows).filter((it) => reaches(work, it.record));
  }

  /**
   * Whether a read of `id` finds it absent for being in Trash (or on its way out). A full device's own read (a socket that proved a device) may read what is in Trash, which its
   * preview opens; your Sylo, a task and a thread's file reference (no such socket) never do.
   */
  #unseen(id: string, socket: WebSocket | undefined): boolean {
    if (this.#host.folders !== true) {
      return false;
    }
    const index = this.#build().index;
    return socket !== undefined && this.#host.deviceOf?.(socket) !== undefined ? index.removed(id) : index.hidden(id);
  }

  async #one(work: FilesWork | undefined, id: string, socket?: WebSocket): Promise<Opened | undefined> {
    if (!isFileId(id)) {
      return undefined;
    }
    await this.#ready(socket);
    const row = this.#host.rows.get(id);
    if (row !== undefined && (this.#host.rows.goneItems().includes(id) || this.#unseen(id, socket))) {
      return undefined;
    }
    if (row === undefined || (work !== undefined && !work.owners() && row.work !== work.key) || (work?.owners() === true && appWork(row.work))) {
      return undefined;
    }
    const opened = this.#opened(row, work?.app);
    return opened !== undefined && work !== undefined && !reaches(work, opened.record) ? undefined : opened;
  }

  /** The intent a file's blobs are read under, asked once for a whole operation: none for a file that waits, whose blobs are here. */
  async #readIntent(opened: Opened, socket?: WebSocket): Promise<LiveIntent | undefined> {
    if (opened.row.state === "waiting") {
      return undefined;
    }
    const intent = await this.#intentFor(socket);
    if (intent === undefined) {
      throw new Locked();
    }
    return intent;
  }

  /**
   * The intent a connection's read runs under, asked for when the read runs, after any wait behind other reads: a browser's own grant, and only while that
   * grant is live and names `files` (a grant that ended while the read waited is `no_keys`), else a device's.
   */
  async #intentFor(socket?: WebSocket): Promise<LiveIntent | undefined> {
    if (socket !== undefined && !this.#host.mayRead(socket)) {
      throw new Locked();
    }
    const intent = await this.#host.intent(socket);
    if (socket !== undefined && !this.#host.mayRead(socket)) {
      throw new Locked();
    }
    return intent;
  }

  /** A blob of a file: from the staging area while it waits, else from the backend under the intent, which logs the read. */
  async #blob(opened: Opened, blob: string, idx: number, intent: LiveIntent | undefined): Promise<Uint8Array> {
    const keys = this.#host.keys;
    if (intent === undefined) {
      const kept = this.#host.rows.waitingBlobs(opened.row.id).find((it) => it.idx === idx && it.blob === blob);
      if (kept === undefined || !kept.authed) {
        throw new Locked();
      }
      return this.#unwrapped(opened.appSealed, blob, keys.open(fileBlobContext(blob), kept.sealed));
    }
    const answer = await this.#host.backend.getBlob(intent, blob);
    if (!answer.ok) {
      throw new Unreachable();
    }
    return this.#unwrapped(opened.appSealed, blob, keys.open(fileBlobContext(blob), answer.body));
  }

  /** The app a row is the folder of, from the work key only this desk makes; none for the person's own files. */
  #appOf(row: FileRow): string | undefined {
    return appWork(row.work) ? row.work?.slice(APP_WORK.length) : undefined;
  }

  /** A blob's bytes with the app's inner layer taken off, for a file whose record carried it; a file sealed under `files` alone is as it opened. */
  #unwrapped(app: string | undefined, blob: string, opened: Uint8Array): Uint8Array {
    return app === undefined || this.#host.appSeal === undefined ? opened : this.#host.appSeal.open(app, fileBlobContext(blob), opened);
  }

  async #open(work: FilesWork | undefined, id: string, socket?: WebSocket): Promise<{ readonly entry: FileEntry; readonly bytes: Uint8Array } | undefined> {
    const opened = await this.#one(work, id, socket);
    if (opened === undefined) {
      return undefined;
    }
    // the one place a whole read is bounded: a big file is never fetched together, whoever asks (a command, an app, a copy or a whole `file_get`)
    if (opened.record.size > MAX_FILE_BYTES) {
      throw new TooBigToRead();
    }
    const intent = opened.record.pieces.length === 0 ? undefined : await this.#readIntent(opened, socket);
    const pieces: Uint8Array[] = [];
    for (const [index, blob] of opened.record.pieces.entries()) {
      pieces.push(await this.#blob(opened, blob, index, intent));
    }
    const bytes = joined(pieces, opened.record.size);
    // The record names the bytes by their digest: what doesn't match it is never handed on.
    if (bytes === undefined || sha256Text(await sha256Of(bytes)) !== opened.record.sha256) {
      throw new Unreachable();
    }
    this.#log("files.open", { size: bytes.length, pieces: pieces.length });
    return { entry: entry(opened), bytes };
  }

  async #words(work: FilesWork, id: string, from: number, max: number): Promise<{ readonly text: string; readonly total: number } | undefined> {
    const opened = await this.#one(work, id);
    if (opened?.record.words === undefined) {
      return undefined;
    }
    const text = new TextDecoder().decode(await this.#blob(opened, opened.record.words.blob, WORDS_INDEX, await this.#readIntent(opened)));
    const points = [...text];
    return { text: points.slice(Math.max(0, from), Math.max(0, from) + Math.max(0, max)).join(""), total: points.length };
  }

  // --- Changing ---

  async #move(work: FilesWork, id: string, change: { readonly name?: string; readonly path?: string }): Promise<FileEntry | undefined> {
    const found = await this.#one(work, id);
    if (found === undefined) {
      return undefined;
    }
    if (found.row.state === "waiting") {
      throw new CommandError(LOCKED);
    }
    const named = change.name === undefined ? undefined : fileNameOf(change.name);
    const on = this.#host.folders === true;
    if (
      (change.name !== undefined && named === undefined) ||
      (change.path !== undefined && change.path !== "" && !(on ? isDeepPath(change.path) : isFilePath(change.path)))
    ) {
      throw new CommandError(BAD_NAME);
    }
    // Naming or filing a picture or a file is the person keeping it: the end of the message it was sent in leaves it (rule 1010). It is a step of the
    // Library's chain, so a letting go under way ends before it and this finds the file gone, or it begins after and finds the file kept.
    const opened = found.record.source.kind === "attachment" ? await this.#kept(work, id) : found;
    if (opened === undefined) {
      return undefined;
    }
    return on ? this.#moveFiled(opened, named, change.path) : this.#moveFlat(opened, named, change.path);
  }

  /** `#move` without folders: the name and the path string of the record, rewritten in place. */
  async #moveFlat(opened: Opened, named: string | undefined, changed: string | undefined): Promise<FileEntry> {
    const id = opened.row.id;
    const name = named ?? opened.record.name;
    const { path: _path, ...rest } = opened.record;
    const path = changed === undefined ? opened.record.path : changed;
    const record: FileRecord = { ...rest, name, ...(path === undefined || path === "" ? {} : { path }) };
    // A version the backend hasn't taken is written again in place, so the record never runs ahead of what the backend can follow.
    const version = opened.row.synced ? opened.row.version + 1 : opened.row.version;
    const recordCtx = fileContext(id, version);
    this.#host.rows.revised(id, version, this.#host.keys.seal(recordCtx, this.#wrap(opened.appSealed, recordCtx, encodeFileRecord(record), {})));
    const intent = await this.#host.intent();
    if (intent !== undefined) {
      await this.#sync(intent, id);
    }
    this.#host.broadcast({ type: "file", file: this.#refOf(id, record, false) });
    this.#log("files.move", { version });
    return entryOf(id, record, false);
  }

  /** `#move` with folders on: the folder named by `path` (made when missing), the name made unique there, one record rewritten. */
  async #moveFiled(opened: Opened, named: string | undefined, path: string | undefined): Promise<FileEntry | undefined> {
    const id = opened.row.id;
    await this.#migrating;
    if (path !== undefined) {
      if (path !== "" && !isDeepPath(path)) {
        throw new CommandError(BAD_NAME);
      }
      const moved = await this.#folders.moveIntoPath([id], path);
      if (!moved.ok) {
        throw new CommandError(moved.code === "limit_reached" ? FOLDER_FULL : BAD_MOVE);
      }
    }
    if (named !== undefined) {
      const renamed = await this.#folders.rename(id, named);
      if (!renamed.ok) {
        throw new CommandError(BAD_NAME);
      }
    }
    const row = this.#host.rows.get(id);
    const now = row === undefined ? undefined : this.#opened(row);
    return now === undefined ? undefined : entry(now, this.#pathOf(this.#tree(), now));
  }

  /** The person keeps the attachment's file, and it is read again as it stands (it may have changed while this waited its turn); none when it was let go before. */
  async #kept(work: FilesWork, id: string): Promise<Opened | undefined> {
    const pinned = await this.#attachedStep(async () => {
      if (this.#host.rows.get(id) === undefined) {
        return false;
      }
      this.#host.rows.pin(id);
      return true;
    });
    return pinned ? this.#one(work, id) : undefined;
  }

  /**
   * Whether `row`, a row of `app`'s own folder, can never be opened again: its outer layer opens under the person's keys, and the app's folder key is not the one its inner layer was
   * sealed under (a Clear or a Remove destroyed that key, and a copy of the row came back). Any other reason a row does not open (no key held now, an inner layer that is corrupt, a key
   * record that cannot be read) is not this, and the row is left for a later pass. A row of any other work, and the person's own, is never this.
   */
  #sealGone(row: FileRow, app: string): boolean {
    if (!row.authed || this.#host.appSeal === undefined || row.work !== `${APP_WORK}${app}`) {
      return false;
    }
    try {
      const ctx = fileContext(row.id, row.version);
      const outer = this.#host.keys.open(ctx, row.sealed);
      if (outer[0] === LEGACY_OPEN) {
        return false;
      }
      this.#host.appSeal.open(app, ctx, outer);
      return false;
    } catch (error) {
      return error instanceof AppSealRefused && error.code === "app_unknown_key";
    }
  }

  /**
   * Deletes a file: its record first, so no device lists it again, then its blobs, which a later settle retries when they fail. `app` names the Hub app whose folder the caller deals with
   * (its wipe, its own removal, Save its files to Drive), never anything a call says: only then is a row of that app's folder whose key is gone (`#sealGone`) deleted without being opened,
   * by its id. Its record names its blobs inside the layer that cannot be opened, so only its record is deleted at the backend, and the row here goes.
   */
  async #delete(id: string, app?: string): Promise<boolean> {
    if (!isFileId(id)) {
      return false;
    }
    const row = this.#host.rows.get(id);
    if (row === undefined) {
      return false;
    }
    if (row.state === "waiting") {
      // Blobs a settle uploaded before it stopped are the backend's to lose: they are noted to be deleted with the file.
      const blobs = this.#host.rows.waitingBlobs(id).map((blob) => blob.blob);
      this.#host.rows.remove(id);
      this.#host.rows.orphaned(blobs, this.#host.now());
      this.#host.broadcast({ type: "file_gone", id });
      this.#host.fileGone?.(id, "deleted");
      this.#host.freed?.(true);
      return true;
    }
    const opened = this.#opened(row);
    const intent = await this.#host.intent();
    if (intent === undefined || (opened === undefined && (app === undefined || !this.#sealGone(row, app)))) {
      throw new Locked();
    }
    if (!(await this.#deleteRecord(intent, id, row))) {
      throw new Unreachable();
    }
    if (opened === undefined) {
      this.#host.rows.remove(id);
      this.#host.broadcast({ type: "file_gone", id });
      this.#host.fileGone?.(id, "deleted");
      this.#host.freed?.(true);
      return true;
    }
    // A thumbnail put while the record was deleted names a blob the record read above doesn't: the record as it stands now is read again, so that blob goes too.
    const current = this.#opened(this.#host.rows.get(id) ?? row)?.record ?? opened.record;
    this.#host.rows.remove(id);
    this.#host.broadcast({ type: "file_gone", id });
    this.#host.fileGone?.(id, "deleted");
    const thumbs = new Set([opened.record.thumb?.blob, current.thumb?.blob]);
    const blobs = [
      ...opened.record.pieces,
      ...(opened.record.words === undefined ? [] : [opened.record.words.blob]),
      ...[...thumbs].filter((blob) => blob !== undefined),
    ];
    await this.#deleteBlobs(intent, blobs);
    this.#host.freed?.(true);
    return true;
  }

  /**
   * Deletes the record at the version after the backend's: this row's, or the one before while the backend hasn't taken it. A conflict gives the
   * backend's newest version: none means the record was never written; otherwise the delete is made again after it, and one that conflicts again
   * means the newest is a deletion already (backend API spec, rules 38 and 40). True when the record is gone there.
   */
  async #deleteRecord(intent: LiveIntent, id: string, row: Pick<FileRow, "synced" | "version">, kind: string = FILE_KIND): Promise<boolean> {
    let version = (row.synced ? row.version : row.version - 1) + 1;
    for (const again of [true, false]) {
      const change = { op: "delete", scope: "files", kind, id, version };
      const answer = await this.#host.backend.changeset(intent, await this.#changeset(["delete", id, String(version)], change));
      if (answer.ok) {
        return true;
      }
      const newest = answer.code === "version_conflict" ? answer.conflicts?.[0]?.version : undefined;
      if (newest === undefined) {
        return false;
      }
      if (newest === 0 || !again) {
        return true;
      }
      version = newest + 1;
    }
    return true;
  }

  /**
   * Deletes blobs, at most `BLOB_DELETE_BATCH` in one event so a 5,120-piece file never spends one event's subrequests: the rest are noted as orphans and the alarm continues
   * (`sweepBlobs`). Answers how many the backend took.
   */
  async #deleteBlobs(intent: LiveIntent, all: readonly string[]): Promise<void> {
    await this.#deleteBatch(intent, all);
  }

  async #deleteBatch(intent: LiveIntent, all: readonly string[]): Promise<number> {
    const blobs = all.slice(0, BLOB_DELETE_BATCH);
    if (all.length > blobs.length) {
      this.#host.rows.orphaned(all.slice(BLOB_DELETE_BATCH), this.#host.now());
      this.#host.wakeAt?.(this.#host.now() + BLOB_SWEEP_MS);
    }
    const left: string[] = [];
    for (const blob of blobs) {
      const answer = await this.#host.backend.deleteBlob(intent, blob, encodeBase64url(crypto.getRandomValues(new Uint8Array(16))));
      if (answer.ok) {
        this.#host.rows.adopted(blob);
      } else {
        left.push(blob);
      }
    }
    if (left.length > 0) {
      this.#host.rows.orphaned(left, this.#host.now());
      this.#log("files.orphaned", { blobs: left.length });
    }
    return blobs.length - left.length;
  }

  /** The alarm's step: the next batch of orphaned blobs is deleted, and the alarm asked again while it is making progress. Needs the `files` key; without it the next keys settle them. */
  async sweepBlobs(): Promise<void> {
    if (this.#host.folders !== true || !this.#host.keys.holds("files")) {
      return;
    }
    const orphans = this.#host.rows.orphans(this.#host.now(), "files", BLOB_DELETE_BATCH);
    const intent = orphans.length === 0 ? undefined : await this.#host.intent();
    if (intent === undefined) {
      return;
    }
    const taken = await this.#deleteBatch(intent, orphans);
    if (taken > 0 && this.#host.rows.orphans(this.#host.now(), "files", 1).length > 0) {
      this.#host.wakeAt?.(this.#host.now() + BLOB_SWEEP_MS);
    }
    this.#host.freed?.(true);
  }

  // --- Plumbing ---

  #codeOf(error: unknown): Code {
    if (error instanceof Locked) {
      return "no_keys";
    }
    if (error instanceof CommandError && error.error.code === "not_found") {
      return "not_found";
    }
    if (!(error instanceof Unreachable) && !(error instanceof TooBigToRead)) {
      this.#host.failed(error);
    }
    return "unavailable";
  }

  /** Commands read what failed in words: no key, the backend out of reach. */
  async #guard<T>(task: () => Promise<T>): Promise<T> {
    try {
      return await task();
    } catch (error) {
      if (error instanceof Locked) {
        throw new CommandError(LOCKED, { cause: error });
      }
      if (error instanceof NoFiles) {
        throw new CommandError(NO_FILES_YET, { cause: error });
      }
      if (error instanceof Unreachable) {
        throw new CommandError(UNREACHABLE, { cause: error });
      }
      if (error instanceof TooBigToRead) {
        throw new CommandError(TOO_BIG_TO_READ, { cause: error });
      }
      throw error;
    }
  }
}

/** Whether a work reaches a file it can otherwise see: what the person sent in a message is read by their own turn alone (rule 1010). */
function reaches(work: FilesWork, record: FileRecord): boolean {
  return record.source.kind !== "attachment" || work.attached?.() === true;
}

/** The record's `thumb` member for a put: its blob, what it was made of, its picture's facts and, for a video, its length (capability `drive_media`). */
function thumbMember(blob: string, put: ThumbPut): NonNullable<FileRecord["thumb"]> {
  return { blob, of: put.of, r: put.r, mime: put.mime, w: put.w, h: put.h, bytes: put.bytes.length, ...(put.ms === undefined ? {} : { ms: put.ms }) };
}

/**
 * Whether a thumbnail made of `put.of` at renderer `put.r` should not be kept against this record (rule 1004): `stale` when the file's contents are not
 * what it was made of, `done` when the one held is of the same contents and no older, else undefined.
 */
function thumbVerdict(record: FileRecord, put: ThumbPut): "stale" | "done" | undefined {
  if (record.sha256 !== put.of) {
    return "stale";
  }
  return record.thumb !== undefined && record.thumb.of === put.of && put.r <= record.thumb.r ? "done" : undefined;
}

function entry(opened: Opened, path?: string): FileEntry {
  return entryOf(opened.row.id, opened.record, opened.row.state === "waiting", path);
}
