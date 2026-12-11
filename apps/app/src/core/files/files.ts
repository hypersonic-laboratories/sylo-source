// Asking your Sylo for the person's Files from a chat store (client protocol rules 767 to 780): the list a page at a time, a file's bytes, the storage in
// use and a delete. Each ask goes out with its own id and waits for the event that names it, on the store's `onFiles`; one that finds no connection that
// takes Files, or gets no answer in time, comes back as "unavailable", so a screen says it could not and offers to try again.
//
//   const list = await fileLibrary(chat);       // files_list, following `next`; undefined when it could not be read. One read is shared by whoever asks while it runs
//   const body = await fileBytes(chat, id, { expect, signal });  // two at a time; checked against the size and SHA-256 the list gave, and let go when `signal` aborts
//   const usage = await fileUsage(chat);        // usage_get: { used, limit, local? } in bytes
//   const body = await fileBytes(chat, id);     // file_get: all the bytes, or why not
//   const done = await fileDelete(chat, id);    // file_delete: final, so call it after the Undo window
//
//   const tree = await fileTree(chat);          // the same read, with the folders as nodes (capability `drive_folders`)
//   const made = await folderMake(chat, "Taxes", parent);   // also itemsMove, itemRename, itemsDelete: { ok: true, id?, name? } or { ok: false, code }
//   const sent = await fileUpload(chat, picked, { folder, onProgress, signal });   // file_put in parts of 64 KiB (capability `drive_folders`); up to 5 GiB, paced by acks (`drive_big_files`)
//   const done = await fileStream(chat, ref, sink, { signal, onProgress });          // a big file read four pieces at a time into `sink`, its size and SHA-256 checked before it is handed on
//
// A file kept or deleted comes by itself as `file` and `file_gone` on `onFiles`, a folder as `folder` and `folder_gone`; this module only asks.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import {
  FILE_PART_BYTES,
  FILE_PIECE_BYTES,
  type FileRef,
  type FolderNode,
  MAX_DRIVE_FILE_BYTES,
  MAX_FILE_BYTES,
  MAX_GET_PIECES,
  UPLOAD_CREDIT_BYTES,
} from "@sylo/protocol/client/files";
import type { ChatStore, FilesEvent } from "../chat/store.ts";
import { untilOpen } from "../chat/until-open.ts";
import { PagingRefused, readPages } from "../paging.ts";
import { newId } from "../platform/random.ts";
import { Sha256, sha256 as sha256Bytes } from "../platform/sha256.ts";
import { type DriveUsage, withBreakdown } from "./drive-usage.ts";

/** What asking for a file's bytes comes to. `mismatch`: the bytes are not the size and hash the list gave, so they are not shown. */
export type BytesAnswer = { kind: "bytes"; bytes: Uint8Array } | { kind: "refused"; code: "not_found" | "no_keys" | "busy" | "unavailable" | "mismatch" };

/** What a fetched file must be: the size and SHA-256 (base64url) the list gave. */
export type Expected = { size: number; sha256?: string };

/** How long a list, a usage or a delete waits, and a body (up to 100 MiB in 64 KiB parts over a slow connection). */
const ASK_MS = 30_000;
const BODY_MS = 300_000;
/** Fetches open at once (the session holds the parts of each until its last comes). Reads are not paced: a `busy` answer is the caller's to show, and nothing waits a minute for it. */
const MAX_FETCHES = 6;
const REFUSALS = ["not_found", "no_keys", "busy", "unavailable"] as const;
const refusalOf = (code: string | undefined): Extract<BytesAnswer, { kind: "refused" }>["code"] => REFUSALS.find((known) => known === code) ?? "unavailable";

/** What one connection has been asked of, shared by every screen that reads its Files: the read in flight and the fetches open. */
type Pace = {
  listing: Promise<FileTree | undefined> | undefined;
  fetching: number;
  queue: (() => void)[];
};
/** The person's Files and, where the connection speaks `drive_folders`, their folders. */
export type FileTree = { files: FileRef[]; folders: FolderNode[] };

const paces = new WeakMap<ChatStore, Pace>();
const paceOf = (chat: ChatStore): Pace => {
  let pace = paces.get(chat);
  if (pace === undefined) {
    pace = { listing: undefined, fetching: 0, queue: [] };
    paces.set(chat, pace);
  }
  return pace;
};

/**
 * Sends one ask and waits for the event `pick` takes as its answer, or undefined when none comes in time or `signal` aborts (the chat is then told to let go of it).
 * The listener is in place before the ask goes, so an answer that comes at once is never missed.
 */
function ask<T>(
  chat: ChatStore,
  send: (id: string) => void,
  pick: (event: FilesEvent, id: string) => T | undefined,
  { waitMs = ASK_MS, signal }: { waitMs?: number; signal?: AbortSignal } = {},
): Promise<T | undefined> {
  const id = newId();
  return new Promise((resolve) => {
    let off = (): void => undefined;
    const giveUp = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", giveUp);
      off();
      chat.abandonFiles(id);
      resolve(undefined);
    };
    const timer = setTimeout(giveUp, waitMs);
    off = chat.onFiles((event) => {
      const found = pick(event, id);
      if (found !== undefined) {
        clearTimeout(timer);
        signal?.removeEventListener("abort", giveUp);
        off();
        resolve(found);
      }
    });
    if (signal?.aborted) {
      giveUp();
      return;
    }
    signal?.addEventListener("abort", giveUp);
    send(id);
  });
}

type Page = { files: readonly FileRef[]; folders?: readonly FolderNode[]; next?: string } | { busy: true } | null;
type Change<T> = { at: number; item: T | null };

/** One page of the list after `cursor`, or undefined when it could not be had (a refusal, silence); a `busy` also starts the backoff. */
async function askPage(
  chat: ChatStore,
  cursor: string | undefined,
): Promise<{ files: readonly FileRef[]; folders?: readonly FolderNode[]; next?: string } | undefined> {
  const answer = await ask<Page>(
    chat,
    (requestId) => chat.listFiles(requestId, cursor),
    (event, requestId) => {
      if (event.kind !== "files_page" || event.requestId !== requestId) {
        return undefined;
      }
      if (event.outcome === "answered") {
        return {
          files: event.files ?? [],
          ...(event.folders === undefined ? {} : { folders: event.folders }),
          ...(event.next === undefined ? {} : { next: event.next }),
        };
      }
      return event.code === "busy" ? { busy: true } : null;
    },
  );
  if (answer && "busy" in answer) {
    return undefined;
  }
  return answer ?? undefined;
}

/** Lays what was heard while the pages came over what they found, but only where it is newer than the page that told of the item. */
function layer<T>(all: Map<string, { at: number; item: T }>, changes: ReadonlyMap<string, Change<T>>): void {
  for (const [id, change] of changes) {
    const read = all.get(id);
    if (read !== undefined && read.at > change.at) {
      continue;
    }
    if (change.item === null) {
      all.delete(id);
    } else {
      all.set(id, { at: change.at, item: change.item });
    }
  }
}

/**
 * Calls `listener` when the request for the `files` sub-intent closes, a yes or a no (rule 104): a read refused `no_keys` before it can go again at once,
 * and need not wait for its next try. Returns the stop.
 */
export function onFilesKeysAnswered(chat: Pick<ChatStore, "onAccounts">, listener: () => void): () => void {
  return chat.onAccounts((event) => {
    if (event.kind === "intent_request" && event.request.scope === "files" && event.request.state === "closed") {
      listener();
    }
  });
}

/**
 * The person's Files, newest first, following `next` (rule 775). Undefined when they could not be read (no connection that takes them, a refusal, silence).
 * Whoever asks while a read runs shares it, so the Library and a card's notes never double the traffic.
 */
export async function fileLibrary(chat: ChatStore): Promise<FileRef[] | undefined> {
  return (await fileTree(chat))?.files;
}

/** The same read with the folders beside the files: the first page's `folders` and the `folder` frames heard while it ran (none from a Sylo without `drive_folders`). */
export function fileTree(chat: ChatStore): Promise<FileTree | undefined> {
  if (!chat.takesFiles) {
    return Promise.resolve(undefined);
  }
  const pace = paceOf(chat);
  pace.listing ??= readList(chat).finally(() => {
    pace.listing = undefined;
  });
  return pace.listing;
}

async function readList(chat: ChatStore): Promise<FileTree | undefined> {
  // one count for the pages and the news, so which came later is known
  let clock = 0;
  const changes = new Map<string, Change<FileRef>>();
  const folderChanges = new Map<string, Change<FolderNode>>();
  const stop = chat.onFiles((event) => {
    clock += 1;
    if (event.kind === "file") {
      changes.set(event.file.id, { at: clock, item: event.file });
    } else if (event.kind === "file_gone") {
      changes.set(event.id, { at: clock, item: null });
    } else if (event.kind === "folder") {
      const { id, name, parent } = event.folder;
      folderChanges.set(id, { at: clock, item: { id, name, ...(parent === undefined ? {} : { parent }) } });
    } else if (event.kind === "folder_gone") {
      folderChanges.set(event.id, { at: clock, item: null });
    }
  });
  try {
    // a page that could not be had ends the read: the list is then unread, never a part of it
    const unread = new Error("a page of the list could not be read");
    const nodes: { at: number; item: FolderNode }[] = [];
    let read: { at: number; item: FileRef }[];
    try {
      read = await readPages<{ at: number; item: FileRef }, string>(
        async (cursor) => {
          const answer = await askPage(chat, cursor);
          if (answer === undefined) {
            throw unread;
          }
          clock += 1;
          const at = clock;
          for (const node of answer.folders ?? []) {
            nodes.push({ at, item: node });
          }
          return { items: answer.files.map((item) => ({ at, item })), ...(answer.next === undefined ? {} : { next: answer.next }) };
        },
        // the server's cursor is opaque (rule 775): it only has to be one not asked before
        { order: "opaque" },
      );
    } catch (error) {
      if (error === unread || error instanceof PagingRefused) {
        return undefined;
      }
      throw error;
    }
    const all = new Map(read.map((each) => [each.item.id, each]));
    layer(all, changes);
    const folders = new Map(nodes.map((each) => [each.item.id, each]));
    layer(folders, folderChanges);
    return { files: [...all.values()].map((each) => each.item), folders: [...folders.values()].map((each) => each.item) };
  } finally {
    stop();
  }
}

/** The storage in use and the plan's limit, in bytes (rule 780), or undefined when it could not be read. */
export async function fileUsage(chat: ChatStore): Promise<DriveUsage | undefined> {
  if (!chat.takesFiles) {
    return undefined;
  }
  const answer = await ask<DriveUsage | { busy: true } | null>(
    chat,
    (requestId) => chat.askUsage(requestId),
    (event, requestId) => {
      if (event.kind !== "usage" || event.requestId !== requestId) {
        return undefined;
      }
      if (event.outcome === "answered" && event.used !== undefined && event.limit !== undefined) {
        // what lives on the person's computer is shown beside the bar, never against the limit (client protocol, rule 956)
        // the five parts and the apps come with it from a Sylo that sends them (none does yet: see ./drive-usage.ts), made to add up to `used`; one that does not sends the two numbers
        return withBreakdown(
          {
            used: event.used,
            limit: event.limit,
            ...(event.local === undefined ? {} : { local: event.local }),
            ...(event.trash === undefined ? {} : { trash: event.trash }),
          },
          event,
        );
      }
      return event.code === "busy" ? { busy: true } : null;
    },
  );
  if (answer && "busy" in answer) {
    return undefined;
  }
  return answer ?? undefined;
}

/** Web Crypto's digest where the platform has it (a browser, Node), else undefined: Hermes has none. */
function webDigest(): { digest: (algorithm: string, data: BufferSource) => Promise<ArrayBuffer> } | undefined {
  const web: unknown = Reflect.get(globalThis, "crypto");
  const subtle: unknown = typeof web === "object" && web !== null ? Reflect.get(web, "subtle") : undefined;
  return typeof subtle === "object" && subtle !== null && "digest" in subtle && typeof subtle.digest === "function"
    ? (subtle as { digest: (algorithm: string, data: BufferSource) => Promise<ArrayBuffer> })
    : undefined;
}

/** Whether `bytes` are the file the list described: its size, and its SHA-256 when the list gave one. */
export async function matches(bytes: Uint8Array, expect: Expected): Promise<boolean> {
  if (bytes.length !== expect.size) {
    return false;
  }
  if (expect.sha256 === undefined) {
    return true;
  }
  const subtle = webDigest();
  // a platform without Web Crypto (Hermes) works the digest out itself
  const digest = subtle ? new Uint8Array(await subtle.digest("SHA-256", bytes as BufferSource)) : sha256Bytes(bytes);
  return encodeBase64url(digest) === expect.sha256;
}

/** Waits for one of the places to fetch in (rule 777: each holds its parts until the last comes), or gives up with `signal`. Returns whether it has one. */
function takeFetch(pace: Pace, signal: AbortSignal | undefined): Promise<boolean> {
  if (pace.fetching < MAX_FETCHES) {
    pace.fetching += 1;
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const turn = (): void => {
      signal?.removeEventListener("abort", leave);
      pace.fetching += 1;
      resolve(true);
    };
    const leave = (): void => {
      signal?.removeEventListener("abort", leave);
      pace.queue = pace.queue.filter((each) => each !== turn);
      resolve(false);
    };
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    signal?.addEventListener("abort", leave);
    pace.queue.push(turn);
  });
}

const freeFetch = (pace: Pace): void => {
  pace.fetching -= 1;
  pace.queue.shift()?.();
};

/**
 * One file's bytes, whole (rule 777). At most six are asked for at a time; the rest wait their turn. With `expect` the bytes must be the size and hash
 * the list gave, else `mismatch`. `signal` aborting gives the ask up at once: what came of it is let go.
 */
export async function fileBytes(chat: ChatStore, id: string, { expect, signal }: { expect?: Expected; signal?: AbortSignal } = {}): Promise<BytesAnswer> {
  // a file past what your Sylo opens whole comes by piece, together here: the caller bounded what it is willing to hold (the viewer's 64 MiB)
  if (expect !== undefined && expect.size > MAX_FILE_BYTES) {
    return bytesByPiece(chat, id, expect, signal);
  }
  const pace = paceOf(chat);
  if (!(await untilOpen(chat, () => chat.takesFiles, undefined, signal))) {
    return { kind: "refused", code: "unavailable" };
  }
  if (!(await takeFetch(pace, signal))) {
    return { kind: "refused", code: "unavailable" };
  }
  let answer: BytesAnswer | undefined;
  try {
    answer = await ask<BytesAnswer>(
      chat,
      (requestId) => chat.readFile(requestId, id),
      (event, requestId) => {
        if (event.kind !== "file_body" || event.requestId !== requestId) {
          return undefined;
        }
        if (event.outcome === "answered" && event.bytes !== undefined) {
          return { kind: "bytes", bytes: event.bytes };
        }
        return { kind: "refused", code: event.outcome === "refused" ? refusalOf(event.code) : "unavailable" };
      },
      { waitMs: BODY_MS, ...(signal === undefined ? {} : { signal }) },
    );
  } finally {
    freeFetch(pace);
  }
  if (answer?.kind === "bytes" && expect !== undefined && !(await matches(answer.bytes, expect))) {
    return { kind: "refused", code: "mismatch" };
  }
  return answer ?? { kind: "refused", code: "unavailable" };
}

async function bytesByPiece(chat: ChatStore, id: string, expect: Expected, signal: AbortSignal | undefined): Promise<BytesAnswer> {
  // a big file is never handed on unchecked: without the list's SHA-256 it is not read
  if (expect.sha256 === undefined) {
    return { kind: "refused", code: "mismatch" };
  }
  const chunks: Uint8Array[] = [];
  const ref = { id, size: expect.size, sha256: expect.sha256 };
  const done = await fileStream(chat, ref, { write: (bytes) => void chunks.push(bytes) }, signal === undefined ? {} : { signal });
  if (done.kind !== "done") {
    return done;
  }
  const whole = new Uint8Array(expect.size);
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.length;
  }
  return { kind: "bytes", bytes: whole };
}

/**
 * Deletes a file for good (rule 778): "done" once it is gone (one your Sylo no longer has counts), "failed" for a refusal, a connection that is gone or
 * silence, so the caller puts the file back.
 */
export async function fileDelete(chat: ChatStore, id: string): Promise<"done" | "failed"> {
  if (!(await untilOpen(chat, () => chat.takesFiles))) {
    return "failed";
  }
  const done = await ask<boolean>(
    chat,
    (opId) => chat.deleteFile(opId, id),
    (event, opId) => {
      if (event.kind !== "files_result" || event.opId !== opId) {
        return undefined;
      }
      return event.outcome === "done" || event.code === "not_found";
    },
  );
  return done === true ? "done" : "failed";
}

/** How an app-folder ask came out: "done", "full" (a copy found the Drive without room), "unsupported" (this Sylo does not do it) or "failed" (a refusal, a connection that is gone, silence). */
export type FolderAnswer = "done" | "full" | "unsupported" | "failed";

/** One ask that changes an app's folder (change `app_folders`): sent once the connection takes Files, answered by the `files_result` that names it. */
async function folderAsk(chat: ChatStore, send: (opId: string) => void): Promise<FolderAnswer> {
  if (!(await untilOpen(chat, () => chat.takesFiles))) {
    return "failed";
  }
  if (!chat.takesAppFolders) {
    return "unsupported";
  }
  const answer = await ask<FolderAnswer>(chat, send, (event, opId) => {
    if (event.kind !== "files_result" || event.opId !== opId) {
      return undefined;
    }
    if (event.outcome === "done") {
      return "done";
    }
    if (event.outcome === "unsupported") {
      return "unsupported";
    }
    return event.code === "full" ? "full" : "failed";
  });
  return answer ?? "failed";
}

/** Moves an app's files into the person's Files (`app_files_keep`), marked as from that app. Done before the app is removed, so a refusal removes nothing. */
export const appFilesKeep = (chat: ChatStore, app: string): Promise<FolderAnswer> => folderAsk(chat, (opId) => chat.keepAppFiles(opId, app));

/** Deletes an app's files and saved items and leaves it installed (`app_clear`). */
export const appClear = (chat: ChatStore, app: string): Promise<FolderAnswer> => folderAsk(chat, (opId) => chat.clearAppData(opId, app));

/** Saves a copy of one file of an app's folder as the person's own (`file_copy`). */
export const fileCopy = (chat: ChatStore, id: string): Promise<FolderAnswer> => folderAsk(chat, (opId) => chat.copyFile(opId, id));

/** Why an ask about the Drive's folders or an upload did not come to pass. `too_large`: over the 10 MiB a file may be, found before anything is sent. */
export type DriveCode =
  | "invalid"
  | "limit_reached"
  | "full"
  | "busy"
  | "no_keys"
  | "unavailable"
  | "unsupported"
  | "device_required"
  | "not_found"
  | "too_large";
export type DriveAnswer = { ok: true; id?: string; name?: string; sha256?: string } | { ok: false; code: DriveCode };

const DRIVE_CODES: readonly DriveCode[] = ["invalid", "limit_reached", "full", "busy", "no_keys", "device_required", "not_found"];

/** One ask of the folder or upload frames: sent once the connection takes `takes`, answered by the `files_result` that names it. */
async function driveAsk(
  chat: ChatStore,
  takes: () => boolean,
  send: (opId: string) => void,
  options: { waitMs?: number; signal?: AbortSignal } = {},
): Promise<DriveAnswer> {
  if (!(await untilOpen(chat, () => chat.takesFiles, undefined, options.signal))) {
    return { ok: false, code: "unavailable" };
  }
  if (!takes()) {
    return { ok: false, code: "unsupported" };
  }
  const answer = await ask<DriveAnswer>(
    chat,
    send,
    (event, opId) => {
      if (event.kind !== "files_result" || event.opId !== opId) {
        return undefined;
      }
      if (event.outcome === "done") {
        return { ok: true, ...(event.id === undefined ? {} : { id: event.id }), ...(event.name === undefined ? {} : { name: event.name }) };
      }
      if (event.outcome === "unsupported") {
        return { ok: false, code: "unsupported" };
      }
      return { ok: false, code: DRIVE_CODES.find((known) => known === event.code) ?? "unavailable" };
    },
    options,
  );
  return answer ?? { ok: false, code: "unavailable" };
}

const takesFolders = (chat: ChatStore) => (): boolean => chat.takesDriveFolders;

/** Makes a folder in `parent` (the top when `null`); done with its `id` and the `name` it got (a clash gets " (2)"). */
export const folderMake = (chat: ChatStore, name: string, parent: string | null): Promise<DriveAnswer> =>
  driveAsk(chat, takesFolders(chat), (opId) => chat.makeFolder(opId, name, parent ?? undefined));

/** Moves files and folders into a folder (the top when `to` is `null`), all or nothing. */
export const itemsMove = (chat: ChatStore, ids: readonly string[], to: string | null): Promise<DriveAnswer> =>
  driveAsk(chat, takesFolders(chat), (opId) => chat.moveItems(opId, ids, to ?? undefined));

/** Renames a file or a folder; done with the `name` used. */
export const itemRename = (chat: ChatStore, id: string, name: string): Promise<DriveAnswer> =>
  driveAsk(chat, takesFolders(chat), (opId) => chat.renameItem(opId, id, name));

/** Deletes files and folders for good, a folder with all under it: call it after the Undo window. A full device's alone. */
export const itemsDelete = (chat: ChatStore, ids: readonly string[]): Promise<DriveAnswer> =>
  driveAsk(chat, takesFolders(chat), (opId) => chat.deleteItems(opId, ids));

/** Moves files and folders to Trash (capability `drive_trash`), and the documents `docs` (capability `doc_trash`), all or nothing. A full device's alone. */
export const itemsTrash = (chat: ChatStore, ids: readonly string[], docs: readonly string[] = []): Promise<DriveAnswer> =>
  driveAsk(
    chat,
    () => chat.takesDriveTrash && (docs.length === 0 || chat.takesDocTrash),
    (opId) => chat.trashItems(opId, ids, docs),
  );

/** Puts trash roots and the documents `docs` back where they were; done with the `name` used when it is one item (a clash gets " (2)"). */
export const itemsRestore = (chat: ChatStore, ids: readonly string[], docs: readonly string[] = []): Promise<DriveAnswer> =>
  driveAsk(
    chat,
    () => chat.takesDriveTrash && (docs.length === 0 || chat.takesDocTrash),
    (opId) => chat.restoreItems(opId, ids, docs),
  );

/** Deletes every item in Trash for good (Locked's Trash with `locked`). */
export const trashEmpty = (chat: ChatStore, locked?: true): Promise<DriveAnswer> =>
  driveAsk(
    chat,
    () => chat.takesDriveTrash,
    (opId) => chat.emptyTrash(opId, locked),
  );

/**
 * A trash root as the Trash view holds it: a file with its record, a folder with its name and how many items it holds, or a document or picture your Sylo made (capability
 * `doc_trash`); `trashed` is when it went (ms). Documents past the first page come as `artifact` events carrying `trashed`.
 */
export type TrashRoots = {
  files: readonly FileRef[];
  folders: readonly { id: string; name: string; count: number; trashed: number }[];
  docs: readonly ArtifactRef[];
};

/** One answered page of the Trash: its files, the trashed folders (with how many items each holds and when it went) and the cursor; a busy or refused page is told apart. */
function trashPageOf(
  event: FilesEvent,
  requestId: string,
): { files: readonly FileRef[]; folders: TrashRoots["folders"]; docs: readonly ArtifactRef[]; next?: string } | { busy: true } | null | undefined {
  if (event.kind !== "files_page" || event.requestId !== requestId) {
    return undefined;
  }
  if (event.outcome !== "answered") {
    return event.code === "busy" ? { busy: true } : null;
  }
  const roots = (event.folders ?? []).flatMap((node) =>
    node.trashed === undefined ? [] : [{ id: node.id, name: node.name, count: node.count ?? 0, trashed: node.trashed }],
  );
  return { files: event.files ?? [], folders: roots, docs: event.docs ?? [], ...(event.next === undefined ? {} : { next: event.next }) };
}

/** The Trash list, newest trashed first, following `next`; undefined when it could not be read (no connection that takes Trash, a refusal, silence). */
export async function trashList(chat: ChatStore): Promise<TrashRoots | undefined> {
  if (!chat.takesFiles || !chat.takesDriveTrash) {
    return undefined;
  }
  type TrashPage = { files: readonly FileRef[]; folders: TrashRoots["folders"]; docs: readonly ArtifactRef[]; next?: string };
  const folders: TrashRoots["folders"][number][] = [];
  const docs: ArtifactRef[] = [];
  try {
    const files = await readPages<FileRef, string>(
      async (cursor) => {
        const answer = await ask<TrashPage | { busy: true } | null>(
          chat,
          (requestId) => chat.listFiles(requestId, cursor, "trash"),
          (event, requestId) => trashPageOf(event, requestId),
        );
        if (!answer || "busy" in answer) {
          throw new Error("a page of the Trash could not be read");
        }
        folders.push(...answer.folders);
        docs.push(...answer.docs);
        return { items: [...answer.files], ...(answer.next === undefined ? {} : { next: answer.next }) };
      },
      { order: "opaque" },
    );
    return { files, folders, docs };
  } catch {
    return undefined;
  }
}

/** What a picker hands over: the bytes are read when the upload's turn comes. */
export type UploadFile = {
  name: string;
  size: number;
  read: () => Promise<Uint8Array>;
  /** The bytes from `from` to `to`, read without the rest: what lets a file past 10 MiB go (capability `drive_big_files`); without it the file is read whole and at most 10 MiB. */
  slice?: (from: number, to: number) => Promise<Uint8Array>;
  kind?: "photo" | "file";
  w?: number;
  h?: number;
  taken?: number;
  pages?: number;
};

/** A file's SHA-256 (base64url), by the platform's digest where it has one. */
async function digestOf(bytes: Uint8Array): Promise<string> {
  const subtle = webDigest();
  return encodeBase64url(subtle ? new Uint8Array(await subtle.digest("SHA-256", bytes as BufferSource)) : sha256Bytes(bytes));
}

/** What part 1 says of the file beside its data: its size, name, folder and what the device read of it (the SHA-256 is the caller's). */
function firstPartOf(file: UploadFile, folder: string | null, total: number) {
  return {
    total,
    name: file.name,
    ...(folder === null ? {} : { folder }),
    ...(file.kind === undefined ? {} : { kind: file.kind }),
    ...(file.w === undefined ? {} : { w: file.w }),
    ...(file.h === undefined ? {} : { h: file.h }),
    ...(file.taken === undefined ? {} : { taken: file.taken }),
    ...(file.pages === undefined ? {} : { pages: file.pages }),
  };
}

/**
 * Adds a file to the Drive (`file_put`): its bytes in parts of 64 KiB, in order, part 1 carrying the whole's size, SHA-256, name, folder and what the device
 * read of it; the one `files_result` says it is kept (with its `id` and the `name` used) or why not. `onProgress` is told the bytes sent after each part.
 * A file over 10 MiB is refused `too_large` before anything goes.
 */
export async function fileUpload(
  chat: ChatStore,
  file: UploadFile,
  { folder, onProgress, signal }: { folder: string | null; onProgress?: (sent: number, total: number) => void; signal?: AbortSignal },
): Promise<DriveAnswer> {
  if (file.size > MAX_DRIVE_FILE_BYTES) {
    return { ok: false, code: "too_large" };
  }
  if (!(await untilOpen(chat, () => chat.takesFiles, undefined, signal))) {
    return { ok: false, code: "unavailable" };
  }
  if (!chat.takesDriveUpload || (folder !== null && !chat.takesDriveFolders)) {
    return { ok: false, code: "unsupported" };
  }
  if (chat.takesBigFiles && file.slice !== undefined) {
    return streamUpload(chat, file, file.slice, { folder, ...(onProgress === undefined ? {} : { onProgress }), ...(signal === undefined ? {} : { signal }) });
  }
  if (file.size > MAX_FILE_BYTES) {
    return { ok: false, code: "too_large" };
  }
  const bytes = await file.read();
  if (signal?.aborted) {
    return { ok: false, code: "unavailable" };
  }
  if (bytes.length > MAX_FILE_BYTES) {
    return { ok: false, code: "too_large" };
  }
  const sha256 = await digestOf(bytes);
  const parts = Math.max(1, Math.ceil(bytes.length / FILE_PART_BYTES));
  const first = { ...firstPartOf(file, folder, bytes.length), sha256 };
  const send = (opId: string): void => {
    for (let part = 1; part <= parts; part += 1) {
      const end = Math.min(bytes.length, part * FILE_PART_BYTES);
      chat.putFile(opId, part, parts, encodeBase64url(bytes.subarray((part - 1) * FILE_PART_BYTES, end)), part === 1 ? first : undefined);
      onProgress?.(end, bytes.length);
    }
  };
  const answer = await driveAsk(chat, () => chat.takesDriveUpload, send, { waitMs: BODY_MS, ...(signal === undefined ? {} : { signal }) });
  // the SHA-256 it was kept under: a thumbnail made of these bytes names it
  return keptUnder(answer, sha256);
}

const keptUnder = (answer: DriveAnswer, sha256: string): DriveAnswer => (answer.ok ? { ...answer, sha256 } : answer);

/** How long an upload waits for the credit to send on before it gives up: your Sylo lets go of one that is quiet for two minutes. */
const CREDIT_IDLE_MS = 90_000;
/** How long a streamed upload may take in all: five hours, a 5 GiB file at about 300 KiB/s. */
const STREAM_MS = 18_000_000;
/** How long one read of pieces waits for its answer. */
const PIECES_MS = 60_000;

/**
 * A file past 10 MiB, or any when the connection speaks `drive_big_files`: read a piece at a time with `slice`, hashed as it goes (the SHA-256 on the last part, so the file is read
 * once), and sent under the credit your Sylo gives: never more than `UPLOAD_CREDIT_BYTES` beyond the bytes it has told `file_put_ack` it stored. Progress is what is stored.
 */
async function streamUpload(
  chat: ChatStore,
  file: UploadFile,
  slice: NonNullable<UploadFile["slice"]>,
  { folder, onProgress, signal }: { folder: string | null; onProgress?: (stored: number, total: number) => void; signal?: AbortSignal },
): Promise<DriveAnswer> {
  const total = file.size;
  const parts = Math.max(1, Math.ceil(total / FILE_PART_BYTES));
  const stop = new AbortController();
  const onAbort = (): void => stop.abort();
  if (signal?.aborted) {
    return { ok: false, code: "unavailable" };
  }
  signal?.addEventListener("abort", onAbort);
  try {
    let kept: string | undefined;
    const answer = await driveAsk(
      chat,
      () => chat.takesDriveUpload,
      (opId) => {
        pump(chat, file, slice, { opId, folder, total, parts, stop: stop.signal, ...(onProgress === undefined ? {} : { onProgress }) }).then(
          (digest) => {
            kept = digest;
          },
          () => stop.abort(),
        );
      },
      { waitMs: STREAM_MS, signal: stop.signal },
    );
    // the SHA-256 it was kept under (the pump's, over the bytes it sent): a thumbnail made of these bytes names it
    return kept === undefined ? answer : keptUnder(answer, kept);
  } finally {
    signal?.removeEventListener("abort", onAbort);
    // an answer, a refusal or a give-up each ends the pump at its next part
    stop.abort();
  }
}

/** The credit an upload sends under: what has been sent, what your Sylo has said it stored, and a wait for room that an ack wakes and silence or a stop ends. */
class Credit {
  sent = 0;
  stored = 0;
  #wake: (() => void) | undefined;
  readonly #stop: AbortSignal;

  constructor(stop: AbortSignal) {
    this.#stop = stop;
  }

  told(stored: number): void {
    this.stored = Math.max(this.stored, stored);
    this.#wake?.();
  }

  async room(need: number): Promise<void> {
    while (this.sent - this.stored + need > UPLOAD_CREDIT_BYTES) {
      await new Promise<void>((resolve, reject) => {
        const gone = (): void => {
          clearTimeout(timer);
          reject(new Error("stopped"));
        };
        const timer = setTimeout(gone, CREDIT_IDLE_MS);
        this.#wake = () => {
          clearTimeout(timer);
          this.#stop.removeEventListener("abort", gone);
          resolve();
        };
        this.#stop.addEventListener("abort", gone, { once: true });
      });
    }
  }
}

/** The file in parts of 64 KiB, read a piece at a time with `slice` (one empty part for an empty file). */
async function* partsOf(slice: NonNullable<UploadFile["slice"]>, total: number): AsyncGenerator<Uint8Array> {
  let at = 0;
  do {
    const end = Math.min(total, at + FILE_PIECE_BYTES);
    const chunk = await slice(at, end);
    if (chunk.length !== end - at) {
      throw new Error("the file changed while it was read");
    }
    for (let from = 0; from < chunk.length || (total === 0 && from === 0); from += FILE_PART_BYTES) {
      yield chunk.subarray(from, from + FILE_PART_BYTES);
    }
    at = end;
  } while (at < total);
}

async function pump(
  chat: ChatStore,
  file: UploadFile,
  slice: NonNullable<UploadFile["slice"]>,
  run: { opId: string; folder: string | null; total: number; parts: number; stop: AbortSignal; onProgress?: (stored: number, total: number) => void },
): Promise<string | undefined> {
  const { opId, folder, total, parts, stop } = run;
  const hash = new Sha256();
  const credit = new Credit(stop);
  const off = chat.onFiles((event) => {
    if (event.kind === "file_put_ack" && event.opId === opId) {
      credit.told(event.stored);
      run.onProgress?.(credit.stored, total);
    }
  });
  const first = firstPartOf(file, folder, total);
  try {
    let part = 0;
    let digest: string | undefined;
    for await (const bytes of partsOf(slice, total)) {
      part += 1;
      await credit.room(bytes.length);
      if (stop.aborted) {
        return undefined;
      }
      hash.update(bytes);
      const data = encodeBase64url(bytes);
      // one part carries it all (the SHA-256 with it); else part 1 goes without it and the last part carries it, so the file is read once
      const last = part === parts ? { sha256: encodeBase64url(hash.digest()) } : undefined;
      digest = last?.sha256;
      if (parts === 1) {
        chat.putFile(opId, 1, 1, data, { ...first, ...last });
      } else {
        chat.putFile(opId, part, parts, data, part === 1 ? first : undefined, last);
      }
      credit.sent += bytes.length;
    }
    return digest;
  } finally {
    off();
  }
}

/** Where a big file's pieces go as they are read and checked: a list of `Blob`s on the web, a cache file on a phone. */
export type FileSink = { write: (bytes: Uint8Array) => void | Promise<void> };

/** What `fileStream` comes to: `done` only once the size and SHA-256 matched, else why not (`mismatch` when the bytes are not the file the list described). */
export type StreamAnswer = { kind: "done" } | Extract<BytesAnswer, { kind: "refused" }>;

/**
 * A file's bytes by piece (`file_get` with `pieces`, capability `drive_big_files`), four at a time, each handed to `sink` once read and hashed; the whole's size and
 * SHA-256 are checked at the end, and a file that does not match is `mismatch`, so the caller never hands it to a viewer, a save or a share.
 */
export async function fileStream(
  chat: ChatStore,
  ref: { id: string; size: number; sha256: string },
  sink: FileSink,
  { signal, onProgress }: { signal?: AbortSignal; onProgress?: (read: number, total: number) => void } = {},
): Promise<StreamAnswer> {
  const pace = paceOf(chat);
  if (!(await untilOpen(chat, () => chat.takesFiles, undefined, signal))) {
    return { kind: "refused", code: "unavailable" };
  }
  if (!chat.takesBigFiles) {
    return { kind: "refused", code: "unavailable" };
  }
  if (!(await takeFetch(pace, signal))) {
    return { kind: "refused", code: "unavailable" };
  }
  try {
    const hash = new Sha256();
    const pieces = Math.max(1, Math.ceil(ref.size / FILE_PIECE_BYTES));
    let read = 0;
    for (let from = 0; from < pieces; from += MAX_GET_PIECES) {
      const count = Math.min(MAX_GET_PIECES, pieces - from);
      const answer = await ask<BytesAnswer>(
        chat,
        (requestId) => chat.readFile(requestId, ref.id, { from, count }),
        (event, requestId) => {
          if (event.kind !== "file_body" || event.requestId !== requestId) {
            return undefined;
          }
          if (event.outcome === "answered" && event.bytes !== undefined) {
            return { kind: "bytes", bytes: event.bytes };
          }
          return { kind: "refused", code: event.outcome === "refused" ? refusalOf(event.code) : "unavailable" };
        },
        { waitMs: PIECES_MS, ...(signal === undefined ? {} : { signal }) },
      );
      if (answer?.kind !== "bytes") {
        return answer ?? { kind: "refused", code: "unavailable" };
      }
      read += answer.bytes.length;
      if (read > ref.size) {
        return { kind: "refused", code: "mismatch" };
      }
      hash.update(answer.bytes);
      await sink.write(answer.bytes);
      onProgress?.(read, ref.size);
    }
    if (read !== ref.size || encodeBase64url(hash.digest()) !== ref.sha256) {
      return { kind: "refused", code: "mismatch" };
    }
    return { kind: "done" };
  } finally {
    freeFetch(pace);
  }
}

/** A big file as one `Blob`, which the browser spills to its own store as it grows: the web's and the desktop's Save. Only once the size and SHA-256 matched. */
export async function fileBlob(
  chat: ChatStore,
  ref: { id: string; size: number; sha256: string },
  options: { signal?: AbortSignal; onProgress?: (read: number, total: number) => void } = {},
): Promise<{ kind: "blob"; blob: Blob } | Extract<BytesAnswer, { kind: "refused" }>> {
  const parts: BlobPart[] = [];
  const done = await fileStream(chat, ref, { write: (bytes) => void parts.push(bytes as BlobPart) }, options);
  return done.kind === "done" ? { kind: "blob", blob: new Blob(parts) } : done;
}
