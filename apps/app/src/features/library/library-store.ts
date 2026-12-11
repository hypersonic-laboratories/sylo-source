/**
 * The Library on this phone: the items and what the person does with them. The samples (the sample-data build) or what your Sylo keeps (Files, and the
 * documents it wrote), with the honest things the app can do with them. Not persisted: a relaunch reads them again.
 *
 *   store.getState().remove(['f…'])    // moved to Trash at once (items_trash), with an Undo in the Toast that restores them
 *   store.getState().undo()            // restores what the last move took, back where it was
 *   store.getState().dismissUndo()     // the Toast closed: nothing is sent, the items are in Trash
 *   store.getState().restore(['f…'])   // from Trash, back to where they were
 *   store.getState().deleteForever(ids) // from Trash, for good: the one delete there is (the screen holds first)
 *   store.getState().emptyTrash()      // every item in Trash, for good (the screen holds first)
 *   store.getState().removeDocuments(ids) // where documents have no Trash (no `doc_trash`): gone for good, sent at once (the screen holds first)
 *   store.getState().reset()           // the session ended: nothing of this person stays
 *   store.getState().refresh()         // reads Files and documents
 *   store.getState().apply(event)      // a file or a document kept or changed (`file`, `document`), or gone (`file_gone`, `document_gone`), from any device
 *
 * A delete is a Move to Trash, sent at once: the server keeps the item 30 days and every device sees the same state, so a missed Undo loses nothing. A move
 * it refuses puts the items back with a short note. The store takes its parts (`LibraryDeps`) so a test can drive it with a source of its own; ./store.ts is the app's.
 */

import { t } from "@lingui/core/macro";
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import type { FileRef, FolderNode, FolderRef } from "@sylo/protocol/client/files";
import { createStore } from "zustand/vanilla";

import type { TrashRoots } from "@/core/files/files";

import { buildTree, type DriveFolder } from "./drive-tree";
import type { LibraryDevSet } from "./mock";
import { documentItemId, fileItemId, itemFromFile, itemFromRef } from "./stored";
import { trashedLine } from "./trash";
import type { LibraryItem } from "./types";

/** What the pass over the documents comes to first: a page, the whole list (or nothing, `refs` undefined) with the token of its overlay, or a pass already on its way. */
type FirstDocuments = { kind: "page" } | { kind: "whole"; refs: readonly ArtifactRef[] | undefined; token: number } | { kind: "running" };

export type LibraryUndo = {
  id: number;
  removed: { item: LibraryItem; index: number }[];
  message: string;
  /** A folder move: every folder hidden (the named ones and all under them) and the folders named, which are what is sent. */
  folders?: { folder: DriveFolder; index: number }[];
  roots?: string[];
  /** In a mixed delete, the ids of the files that were deleted on their own (the rest of `removed` went with a folder). */
  loose?: string[];
};

/** A folder in Trash: its name, what it holds and when it was trashed (ms). */
export type TrashFolder = { id: string; name: string; count: number; trashed: number };

export type TrashState = {
  /** The files in Trash as items, each with `trashedAt`. */
  files: readonly LibraryItem[];
  folders: readonly TrashFolder[];
  /** The first read answered. */
  read: boolean;
  /** The last read got no answer (your Sylo is away or the edge did not reply) and no read has answered yet: the screen says so and offers another try. */
  failed: boolean;
};

/** What the Library hears from your Sylo outside its own asks: a file or a document kept or changed, and one gone. */
export type LibraryEvent =
  | { kind: "file"; file: FileRef }
  | { kind: "file_gone"; id: string }
  | { kind: "folder"; folder: FolderRef }
  | { kind: "folder_gone"; id: string }
  | { kind: "document"; artifact: ArtifactRef }
  | { kind: "document_gone"; id: string };

/** What a read of the documents hands over while it is on its way (client protocol rule 438: the pages come one at a time, and a long Library takes a while). */
export type DocumentPages = {
  /** One page of references, as it arrives, in the order your Sylo sends them. */
  onPage: (refs: readonly ArtifactRef[]) => void;
  /** True when nothing wants the rest any more (the session ended): the read stops. */
  stop: () => boolean;
};

/** Where the Library reads and deletes what your Sylo keeps (./source.ts picks the sample's or the live one). */
export type LibrarySourceApi = {
  /** The stored files, or undefined when they cannot be read now. */
  files: () => Promise<readonly FileRef[] | undefined>;
  /** The files and the folders in one read (capability `drive_folders`), or undefined when they cannot be read now. Used in place of `files` when present. */
  tree?: () => Promise<{ files: readonly FileRef[]; folders: readonly FolderNode[] } | undefined>;
  /** Deletes files and folders for good in one ask, a folder with all under it. */
  removeItems?: (ids: readonly string[]) => Promise<"done" | "failed">;
  /**
   * The documents your Sylo wrote: the whole list once its last page has come, or undefined when they cannot be read now or the read stopped before the end.
   * With `pages` each page is handed over as it arrives, so the pages that came before a stop are not lost; a source that reads at once ignores it.
   */
  documents: (pages?: DocumentPages) => Promise<readonly ArtifactRef[] | undefined>;
  removeFile: (id: string) => Promise<"done" | "failed">;
  /** Moves files and folders to Trash (capability `drive_trash`), and the documents `docs` (capability `doc_trash`), all or nothing. Absent where this Sylo has no Trash. */
  trashItems?: (ids: readonly string[], docs?: readonly string[]) => Promise<"done" | "failed">;
  /** Puts trash roots and the documents `docs` back where they were. */
  restoreItems?: (ids: readonly string[], docs?: readonly string[]) => Promise<"done" | "failed">;
  /** Whether documents and pictures go to Trash on this connection (capability `doc_trash`); absent or false: a delete of one is for good. */
  docTrash?: () => boolean;
  /** Deletes every trash root for good (Locked's with `locked`). */
  emptyTrash?: (locked?: true) => Promise<"done" | "failed">;
  /** What is in Trash, newest trashed first; undefined when it cannot be read now. */
  trash?: () => Promise<TrashRoots | undefined>;
  removeDocument: (id: string) => Promise<"done" | "failed">;
};

export type LibraryDeps = {
  initial: readonly LibraryItem[];
  /** The folders held at the start (the samples'). */
  initialFolders?: readonly DriveFolder[];
  /** The dev sets' folders (`?state=empty` has none). */
  folders?: (set: LibraryDevSet) => DriveFolder[];
  /** The first read is still to come: the screen shows its bones. */
  loading: boolean;
  /** The sample-data build: what is held is the samples, and a read leaves it. */
  samples: boolean;
  source: LibrarySourceApi;
  /** The dev sets (`?state=empty`). */
  build: (set: LibraryDevSet, now: number) => LibraryItem[];
  now: () => number;
  /** An item is gone for good (deleted here, or on another device): whatever is kept of its contents goes too. */
  gone?: (itemId: string) => void;
};

export type LibraryState = {
  items: LibraryItem[];
  /** The person's own folders, flat: ./drive-tree.ts reads them as a tree. */
  folders: readonly DriveFolder[];
  /** The list's first read is still on its way (your Sylo answers when it answers): the screen shows its bones, never an empty Library. */
  loading: boolean;
  /**
   * The items are what your Sylo's last read found, not the samples, the list kept from the last launch or the few that arrived before a read: only
   * such a list is kept for the next launch (./cached.ts), and only while it is false may a kept one be restored over the items.
   */
  live: boolean;
  /**
   * The documents are read a page at a time, and the list holds the pages that have come: "loading" while the rest is on its way, "stopped" when the read ended
   * before the last page (a refusal, the connection going), null when the last read reached the end or none is outstanding. Items are added and updated from
   * each page, and only a read that reaches the end may take away an item it did not see.
   */
  documentsMore: "loading" | "stopped" | null;
  /** Reads in a row that found nothing to read (the connection not open, the Files key not yet handed over): from three, the screen says it is slow. */
  misses: number;
  /** The last Move to Trash the Toast offers to take back. */
  undoable: LibraryUndo | null;
  /** What is in Trash: its roots as read, newest trashed first. `read` is false until the first read answers. */
  trash: TrashState;
  /** Something the person should be told that has no Undo: a move your Sylo refused. */
  notice: string | null;
  load: (set: LibraryDevSet, now?: number) => void;
  remove: (ids: readonly string[]) => void;
  /** Moves folders to Trash: each, everything under it and its files go at once with an Undo. */
  removeFolders: (ids: readonly string[]) => void;
  /** Files and folders in one Move to Trash: all hidden at once, one Undo brings them all back. */
  removeMixed: (fileIds: readonly string[], folderIds: readonly string[]) => void;
  undo: () => void;
  /** The Toast closed: the items stay in Trash, nothing is sent. */
  dismissUndo: () => void;
  /** Reads what is in Trash (once, or again after a change). */
  loadTrash: () => Promise<void>;
  /** Puts trash roots back where they were; a refusal leaves them in Trash with a note. */
  restore: (ids: readonly string[]) => void;
  /** Deletes trash roots for good. */
  deleteForever: (ids: readonly string[]) => void;
  /** Deletes everything in Trash for good. */
  emptyTrash: () => void;
  /** Deletes documents your Sylo wrote for good, at once, where they have no Trash (no `doc_trash`). */
  removeDocuments: (ids: readonly string[]) => void;
  /** Whether a delete of a document is a Move to Trash here (capability `doc_trash`). */
  docTrash: () => boolean;
  /** The session ended: the Undo, the pending moves and every item go, and the store is as it was at the start. */
  reset: () => void;
  clearNotice: () => void;
  /** Save to Drive: an item you kept from Chat goes in at the top (once). */
  keep: (item: LibraryItem) => void;
  /** Reads Files and documents. False when neither could be read. */
  refresh: () => Promise<boolean>;
  apply: (event: LibraryEvent) => void;
};

const trashedItem = (ref: FileRef): LibraryItem => ({ ...itemFromFile(ref), trashedAt: ref.trashed });
const trashedDocument = (ref: ArtifactRef): LibraryItem => ({ ...itemFromRef(ref), trashedAt: ref.trashed });
const byTrashed = (a: LibraryItem, b: LibraryItem) => (b.trashedAt ?? 0) - (a.trashedAt ?? 0);
/** The wire ids among `items`: the files' and folders' as they are, and the documents' apart (an id of theirs can't be told from a file's). */
const wireIds = (items: readonly LibraryItem[]): { files: string[]; docs: string[] } => ({
  files: items.flatMap((i) => (i.remote?.kind === "document" ? [] : [i.remote?.id ?? i.id])),
  docs: items.flatMap((i) => (i.remote?.kind === "document" ? [i.remote.id] : [])),
});

const newestTrashed = (a: { trashed: number }, b: { trashed: number }) => b.trashed - a.trashed;

const folderOfRef = (ref: FolderRef): DriveFolder => ({
  id: ref.id,
  name: ref.name,
  ...(ref.parent === undefined ? {} : { parent: ref.parent }),
  at: Date.parse(ref.at),
  changed: Date.parse(ref.changed),
});

const newestFirst = (a: LibraryItem, b: LibraryItem) => b.addedAt - a.addedAt;

/** Reads in a row that found nothing to read before the Library says it is slow (the first is at once, so about the first four seconds go unsaid). */
export const SLOW_AFTER = 3;

export function createLibraryStore(deps: LibraryDeps) {
  let seq = 1;
  /** Ids the person moved to Trash or deleted that the answer has not come for: a read does not bring them back. */
  const pending = new Set<string>();
  /** Ids that left for good (deleted here and answered, or gone on another device): a list kept from an earlier launch must not bring them back. */
  const departed = new Set<string>();
  /** The folders the person moved to Trash that the answer has not come for: a read or a `folder` heard does not bring them back. */
  const pendingFolders = new Set<string>();
  /** Trash roots deleted for good and not yet answered: a Trash read that began before the delete (the screen reads on coming forward) must not bring them back. */
  const forgetting = new Set<string>();
  const depart = (id: string) => {
    departed.delete(id);
    departed.add(id);
    // a launch sees a handful; the cap only keeps a very long session small
    if (departed.size > 500) departed.delete(departed.values().next().value as string);
  };
  /** The reads begun, and the last one whose answer was taken: an answer of an older read than that is stale (a newer one already came, or the session ended). */
  let begun = 0;
  let taken = 0;
  /** For each read on its way, the files kept (their record) and gone (null) since it began: the read cannot tell of them, so they are laid over its answer. */
  const news = new Map<number, Map<string, FileRef | null>>();
  /** The same for folders: the folder made or changed since (the record) and null for one gone. */
  const newFolders = new Map<number, Map<string, DriveFolder | null>>();
  /** The same for documents: the reference written or changed since (the newer version of a document wins over the read's), and null for one gone. */
  const newDocs = new Map<number, Map<string, ArtifactRef | null>>();
  /** The latest version of each document held, so an event that repeats what a read brought, or comes late, changes nothing. */
  const versions = new Map<string, number>();
  /** The pass over the documents now on its way (a long Library is read a page at a time, on after the read that began it answers), and the count of those begun. */
  let passToken: number | undefined;
  let passSeq = 0;

  const store = createStore<LibraryState>()((set, get) => {
    /** The items a Move to Trash took, back at their old places, lowest first so each index means what it meant before. */
    const putBackAll = (u: LibraryUndo) => {
      const have = new Set(get().folders.map((f) => f.id));
      const folders = [...get().folders];
      for (const r of [...(u.folders ?? [])].sort((a, b) => a.index - b.index)) {
        if (!have.has(r.folder.id)) folders.splice(Math.min(r.index, folders.length), 0, r.folder);
      }
      const items = [...get().items];
      for (const r of [...u.removed].sort((a, b) => a.index - b.index)) {
        if (!items.some((i) => i.id === r.item.id)) items.splice(Math.min(r.index, items.length), 0, r.item);
      }
      return { folders, items };
    };

    /** The roots a move sent: the folders named, and the files that went on their own (all of them when no folder went). */
    const sentIds = (u: LibraryUndo): string[] => {
      const loose = u.loose ? new Set(u.loose) : undefined;
      const files = u.removed.flatMap((r) => (r.item.remote?.kind === "file" && (!u.roots || loose?.has(r.item.id)) ? [r.item.remote.id] : []));
      return [...(u.roots ?? []), ...files];
    };
    /** The documents a move sent (capability `doc_trash`): never under a folder, each on its own. */
    const sentDocs = (u: LibraryUndo): string[] => u.removed.flatMap((r) => (r.item.remote?.kind === "document" ? [r.item.remote.id] : []));

    const release = (u: LibraryUndo) => {
      for (const { item } of u.removed) pending.delete(item.id);
      for (const { folder } of u.folders ?? []) pendingFolders.delete(folder.id);
    };

    /** Sends the Move to Trash at once; a refusal puts what it took back with a note. */
    const sendTrash = (u: LibraryUndo) => {
      const ids = sentIds(u);
      const docs = sentDocs(u);
      if (ids.length === 0 && docs.length === 0) return release(u);
      const run = deps.source.trashItems ? deps.source.trashItems(ids, docs) : Promise.resolve("failed" as const);
      void run.then((outcome) => {
        release(u);
        if (outcome === "done") return;
        const names = u.removed.length
          ? [
              ...(u.folders ?? []).filter((f) => u.roots?.includes(f.folder.id)).map((f) => f.folder.name),
              ...u.removed.filter((r) => !u.roots || u.loose?.includes(r.item.id)).map((r) => r.item.title),
            ]
          : [];
        const only = names[0];
        const notice =
          names.length === 1 ? t`Couldn’t move ${only} to Trash. It’s back in your Drive.` : t`Couldn’t move those to Trash. They’re back in your Drive.`;
        set((s) => ({ ...putBackAll(u), undoable: s.undoable?.id === u.id ? null : s.undoable, notice }));
      });
    };

    /** Takes back what a Move to Trash took: restored at the server, shown at once; a refusal hides it again with a note. */
    const sendRestore = (u: LibraryUndo) => {
      const ids = sentIds(u);
      const docs = sentDocs(u);
      if (ids.length === 0 && docs.length === 0) return;
      const run = deps.source.restoreItems ? deps.source.restoreItems(ids, docs) : Promise.resolve("failed" as const);
      void run.then((outcome) => {
        if (outcome === "done") return;
        const hide = new Set(u.removed.map((r) => r.item.id));
        const gone = new Set((u.folders ?? []).map((f) => f.folder.id));
        set((s) => ({
          items: s.items.filter((i) => !hide.has(i.id)),
          folders: s.folders.filter((f) => !gone.has(f.id)),
          notice: t`Couldn’t take that back. It’s in Trash.`,
        }));
      });
    };

    /** The documents written, changed or gone since a read began laid over its answer: one gone comes out, one written or changed goes in (or replaces the read's, when it is the newer). */
    const overlayDocuments = (items: LibraryItem[], since: ReadonlyMap<string, ArtifactRef | null>) => {
      for (const [id, written] of since) {
        const at = items.findIndex((i) => i.id === documentItemId(id));
        if (written === null) {
          if (at >= 0) items.splice(at, 1);
          versions.delete(id);
        } else if (!pending.has(documentItemId(id)) && (versions.get(id) ?? 0) <= written.version) {
          if (at >= 0) items.splice(at, 1, itemFromRef(written));
          else items.push(itemFromRef(written));
          versions.set(id, written.version);
        }
      }
    };

    /** A page of the pass `token` came: its documents are added to the list, or replace those held of them, and nothing is taken away (the rest is still on its way). */
    const addPage = (token: number, refs: readonly ArtifactRef[]) => {
      const since = newDocs.get(token);
      set((s) => {
        const items = [...s.items];
        const at = new Map<string, number>();
        items.forEach((item, index) => {
          if (item.remote?.kind === "document") at.set(item.id, index);
        });
        for (const ref of refs) {
          const id = documentItemId(ref.id);
          // one the person deleted, one gone since the pass began, and one held at a newer version than the page has: not brought back or put back
          if (pending.has(id) || since?.get(ref.id) === null || (versions.get(ref.id) ?? 0) > ref.version) continue;
          versions.set(ref.id, ref.version);
          const item = itemFromRef(ref);
          const held = at.get(id);
          if (held === undefined) {
            at.set(id, items.length);
            items.push(item);
          } else items[held] = item;
        }
        return { items: items.sort(newestFirst), loading: items.length > 0 ? false : s.loading, documentsMore: "loading" };
      });
    };

    /**
     * The pass `token` ended after handing over pages. Its whole list (the last page came) is the library now, so what it did not see goes, and what was
     * written or gone since it began is laid over it; a stop before the end keeps every page that came and says the rest is not here.
     */
    const endPass = (token: number, whole: readonly ArtifactRef[] | undefined) => {
      const since = newDocs.get(token);
      newDocs.delete(token);
      if (whole === undefined) {
        set({ documentsMore: "stopped" });
        return;
      }
      set((s) => {
        const own = s.items.filter((i) => i.remote?.kind !== "document");
        const written = whole.filter((ref) => !pending.has(documentItemId(ref.id)));
        for (const ref of written) versions.set(ref.id, Math.max(versions.get(ref.id) ?? 0, ref.version));
        const items = [...own, ...written.map(itemFromRef)];
        if (since) overlayDocuments(items, since);
        return { items: items.sort(newestFirst), loading: false, documentsMore: null };
      });
    };

    /**
     * Starts the pass over the documents, unless one is already on its way (a pull or a reconnect while a long Library is being read does not begin it again), and
     * resolves with the first thing it comes to: a page (the rest goes on in the background), the whole list (a source that reads at once, or a short Library
     * that ended before its pages were handed over; the overlay `since` is then the caller's to lay over it and to let go of), or nothing.
     */
    const startPass = (): Promise<FirstDocuments> => {
      if (passToken !== undefined) return Promise.resolve({ kind: "running" });
      const token = ++passSeq;
      passToken = token;
      newDocs.set(token, new Map());
      let paged = false;
      return new Promise((resolve) => {
        const read = deps.source.documents({
          onPage: (refs) => {
            // an empty page says nothing yet: a Drive with no documents is the empty whole, and its read is as unknown as that one while the files are
            if (passToken !== token || (refs.length === 0 && !paged)) return;
            paged = true;
            addPage(token, refs);
            resolve({ kind: "page" });
          },
          stop: () => passToken !== token,
        });
        void read
          .catch(() => undefined)
          .then((whole) => {
            const mine = passToken === token;
            if (mine) passToken = undefined;
            // not the session's pass any more: nothing of it is kept; one that handed over pages ends them; one that handed over none is for the read that began it
            if (!mine) newDocs.delete(token);
            else if (paged) endPass(token, whole);
            resolve({ kind: "whole", refs: mine ? whole : undefined, token });
          });
      });
    };

    return {
      items: [...deps.initial],
      folders: [...(deps.initialFolders ?? [])],
      loading: deps.loading,
      live: false,
      documentsMore: null,
      misses: 0,
      undoable: null,
      trash: { files: [], folders: [], read: false, failed: false },
      notice: null,

      load: (which, now = deps.now()) => {
        pending.clear();
        pendingFolders.clear();
        departed.clear();
        passToken = undefined;
        set({
          items: deps.build(which, now),
          folders: deps.folders?.(which) ?? [],
          live: false,
          loading: false,
          documentsMore: null,
          undoable: null,
          notice: null,
        });
      },

      reset: () => {
        pending.clear();
        pendingFolders.clear();
        departed.clear();
        news.clear();
        newFolders.clear();
        newDocs.clear();
        versions.clear();
        // a read begun before this is the last person's: its answer is dropped, and its pass over the documents stops at the next page
        begun += 1;
        taken = begun;
        passToken = undefined;
        set({
          items: [...deps.initial],
          folders: [...(deps.initialFolders ?? [])],
          loading: deps.loading,
          live: false,
          documentsMore: null,
          misses: 0,
          undoable: null,
          trash: { files: [], folders: [], read: false, failed: false },
          notice: null,
        });
      },

      removeFolders: (ids) => get().removeMixed([], ids),

      removeMixed: (fileIds, ids) => {
        const tree = buildTree(get().folders);
        const roots = ids.filter((id, at) => tree.node(id) !== undefined && ids.indexOf(id) === at);
        // files with no folder among them are a plain Move to Trash
        if (!roots.length) return fileIds.length ? get().remove(fileIds) : undefined;
        const hide = new Set(roots.flatMap((id) => [id, ...tree.below(id)]));
        const folders = get().folders.flatMap((folder, index) => (hide.has(folder.id) ? [{ folder, index }] : []));
        const own = new Set(fileIds);
        const inside = (item: LibraryItem) => item.inFolder !== undefined && hide.has(item.inFolder);
        const removed = get().items.flatMap((item, index) => (inside(item) || own.has(item.id) ? [{ item, index }] : []));
        const loose = removed.filter((r) => !inside(r.item)).map((r) => r.item.id);
        for (const id of hide) pendingFolders.add(id);
        for (const { item } of removed) pending.add(item.id);
        const names = [...roots.map((id) => tree.node(id)?.name ?? ""), ...removed.filter((r) => loose.includes(r.item.id)).map((r) => r.item.title)];
        const message = trashedLine(names);
        const undoable = { id: seq++, removed, folders, roots, message, ...(loose.length ? { loose } : {}) };
        set((s) => ({
          items: s.items.filter((i) => !inside(i) && !own.has(i.id)),
          folders: s.folders.filter((f) => !hide.has(f.id)),
          undoable,
          notice: null,
        }));
        sendTrash(undoable);
      },

      remove: (ids) => {
        // documents go to Trash with the files where the connection said `doc_trash`; elsewhere they have none and go through `removeDocuments`, never here
        const all = get().items;
        const docs = get().docTrash();
        const removed = all.flatMap((item, index) => (ids.includes(item.id) && (docs || item.remote?.kind !== "document") ? [{ item, index }] : []));
        if (!removed.length) return;
        for (const { item } of removed) pending.add(item.id);
        const undoable = { id: seq++, removed, message: trashedLine(removed.map((r) => r.item.title)) };
        set({ items: all.filter((i) => !removed.some((r) => r.item.id === i.id)), undoable, notice: null });
        sendTrash(undoable);
      },

      removeDocuments: (ids) => {
        const all = get().items;
        const removed = all.flatMap((item, index) => (ids.includes(item.id) && item.remote?.kind === "document" ? [{ item, index }] : []));
        if (!removed.length) return;
        for (const { item } of removed) pending.add(item.id);
        set({ items: all.filter((i) => !removed.some((r) => r.item.id === i.id)), notice: null });
        for (const { item, index } of removed) {
          const remote = item.remote;
          const run = remote ? deps.source.removeDocument(remote.id) : Promise.resolve("done" as const);
          void run.then((outcome) => {
            pending.delete(item.id);
            if (outcome === "done") {
              depart(item.id);
              deps.gone?.(item.id);
              return;
            }
            const title = item.title;
            if (!get().items.some((i) => i.id === item.id)) {
              const items = [...get().items];
              items.splice(Math.min(index, items.length), 0, item);
              set({ items, notice: t`Couldn’t delete ${title}. It’s back in your Drive.` });
            }
          });
        }
      },

      undo: () => {
        const u = get().undoable;
        if (!u) return;
        // back at their old places at once; the restore follows on the same order as the move
        set({ ...putBackAll(u), undoable: null });
        for (const { item } of u.removed) pending.delete(item.id);
        for (const { folder } of u.folders ?? []) pendingFolders.delete(folder.id);
        sendRestore(u);
      },

      dismissUndo: () => set({ undoable: null }),

      docTrash: () => deps.source.docTrash?.() === true,

      loadTrash: async () => {
        if (get().trash.failed) set((s) => ({ trash: { ...s.trash, failed: false } }));
        const read = deps.source.trash ? await deps.source.trash().catch(() => undefined) : { files: [], folders: [], docs: [] };
        if (!read) {
          if (!get().trash.read) set((s) => ({ trash: { ...s.trash, failed: true } }));
          return;
        }
        const left = (id: string) => forgetting.has(id) || departed.has(id);
        set({
          trash: {
            files: [
              ...read.files.filter((f) => !left(fileItemId(f.id))).map(trashedItem),
              ...read.docs.filter((d) => d.trashed !== undefined && !left(documentItemId(d.id))).map(trashedDocument),
            ].sort(byTrashed),
            folders: read.folders.filter((f) => !left(f.id)).sort(newestTrashed),
            read: true,
            failed: false,
          },
        });
      },

      restore: (ids) => {
        const out = new Set(ids);
        const docs = wireIds(get().trash.files.filter((i) => out.has(i.id) && i.remote?.kind === "document")).docs;
        const others = ids.filter((id) => !get().trash.files.some((i) => i.id === id && i.remote?.kind === "document"));
        set((s) => ({ trash: { ...s.trash, files: s.trash.files.filter((i) => !out.has(i.id)), folders: s.trash.folders.filter((f) => !out.has(f.id)) } }));
        const run = deps.source.restoreItems ? deps.source.restoreItems(others, docs) : Promise.resolve("failed" as const);
        void run.then((outcome) => {
          if (outcome === "done") return void get().refresh();
          set({ notice: t`Couldn’t restore that. It’s still in Trash.` });
          void get().loadTrash();
        });
      },

      deleteForever: (ids) => {
        const out = new Set(ids);
        for (const id of ids) forgetting.add(id);
        // a document in Trash goes for good by its own delete (rule 439), the files and folders in one ask
        const docs = wireIds(get().trash.files.filter((i) => out.has(i.id) && i.remote?.kind === "document")).docs;
        const others = ids.filter((id) => !get().trash.files.some((i) => i.id === id && i.remote?.kind === "document"));
        set((s) => ({ trash: { ...s.trash, files: s.trash.files.filter((i) => !out.has(i.id)), folders: s.trash.folders.filter((f) => !out.has(f.id)) } }));
        // each part answers for itself: what went is gone, and only what stayed is said to be still in Trash
        const files =
          others.length === 0
            ? Promise.resolve("done" as const)
            : deps.source.removeItems
              ? deps.source.removeItems(others)
              : Promise.resolve("failed" as const);
        const parts: { ids: readonly string[]; run: Promise<"done" | "failed"> }[] = [
          { ids: others, run: files },
          ...docs.map((id) => ({ ids: [documentItemId(id)], run: deps.source.removeDocument(id) })),
        ];
        void Promise.all(parts.map((part) => part.run.catch(() => "failed" as const))).then((outcomes) => {
          for (const id of ids) forgetting.delete(id);
          const stayed: string[] = [];
          parts.forEach((part, at) => {
            for (const id of part.ids) {
              if (outcomes[at] === "done") {
                depart(id);
                deps.gone?.(id);
              } else stayed.push(id);
            }
          });
          if (stayed.length === 0) return;
          const count = stayed.length;
          set({ notice: count === ids.length ? t`Couldn’t delete that. It’s still in Trash.` : t`Couldn’t delete ${count} of those. They’re still in Trash.` });
          void get().loadTrash();
        });
      },

      emptyTrash: () => {
        const was = get().trash;
        const all = [...was.files.map((i) => i.id), ...was.folders.map((f) => f.id)];
        for (const id of all) forgetting.add(id);
        set({ trash: { files: [], folders: [], read: true, failed: false } });
        const run = deps.source.emptyTrash ? deps.source.emptyTrash() : Promise.resolve("failed" as const);
        void run.then((outcome) => {
          for (const id of all) forgetting.delete(id);
          if (outcome === "done") {
            // a document your Sylo could not delete is told again as still in Trash, and is back in the list by now: it did not go
            const back = new Set(get().trash.files.map((i) => i.id));
            for (const id of was.folders.map((f) => f.id)) depart(id);
            for (const item of was.files) {
              if (back.has(item.id)) continue;
              depart(item.id);
              deps.gone?.(item.id);
            }
            return;
          }
          set({ notice: t`Couldn’t empty Trash. Everything is still there.` });
          void get().loadTrash();
        });
      },

      clearNotice: () => set({ notice: null }),

      keep: (item) => {
        if (get().items.some((i) => i.id === item.id)) return;
        set((s) => ({ items: [item, ...s.items] }));
      },

      refresh: async () => {
        if (deps.samples) {
          set({ loading: false });
          return true;
        }
        const mine = ++begun;
        const since = new Map<string, FileRef | null>();
        news.set(mine, since);
        const sinceFolders = new Map<string, DriveFolder | null>();
        newFolders.set(mine, sinceFolders);
        let files: readonly FileRef[] | undefined;
        let nodes: readonly FolderNode[] | undefined;
        let first: FirstDocuments;
        try {
          const read = async () => {
            if (deps.source.tree) return deps.source.tree();
            const listed = await deps.source.files();
            return listed === undefined ? undefined : { files: listed, folders: undefined };
          };
          const [tree, started] = await Promise.all([read(), startPass()]);
          files = tree?.files;
          nodes = tree?.folders;
          first = started;
        } finally {
          news.delete(mine);
          newFolders.delete(mine);
        }
        // the documents that came as a whole (a short Library, or a source that reads at once) are laid over by what changed while it was read; pages that came
        // are already in the list, and a pass on its way goes on
        const documents = first.kind === "whole" ? first.refs : undefined;
        const sinceDocs = first.kind === "whole" ? newDocs.get(first.token) : undefined;
        if (first.kind === "whole") newDocs.delete(first.token);
        // a newer read already answered, or the session ended since this one began: what it found is not the Library now
        if (mine < taken) return files !== undefined;
        if (files === undefined && first.kind === "whole" && !documents?.length) {
          // the files could not be read (the connection is not open, the Files key is not in yet, no answer) and no document came: the list is still
          // unknown, so a screen without one keeps its bones and never says "Nothing here yet" about a Library nobody has looked in. Documents that
          // answered empty say nothing of the files.
          set((s) => ({ misses: s.misses + 1 }));
          return false;
        }
        // the files unread but documents here: show those, and go on asking for the files
        const partial = files === undefined;
        taken = mine;
        set((s) => {
          const held = (kind: "file" | "document") => s.items.filter((i) => i.remote?.kind === kind);
          const fresh = (items: LibraryItem[]) => items.filter((i) => !pending.has(i.id));
          // a kind that could not be read keeps what was held of it
          const stored = files === undefined ? held("file") : fresh(files.map(itemFromFile));
          // a kind that could not be read, or whose pages are still coming (and are in the list), keeps what was held of it
          const written = documents === undefined ? held("document") : fresh(documents.map(itemFromRef));
          for (const ref of documents ?? []) versions.set(ref.id, Math.max(versions.get(ref.id) ?? 0, ref.version));
          const own = s.items.filter((i) => !i.remote);
          const items = [...own, ...stored, ...written];
          // a file gone since the read began comes out, a file kept since goes in: the read could not tell of either
          for (const [id, kept] of since) {
            if (kept === null) {
              for (let at = items.length - 1; at >= 0; at -= 1) {
                if (items[at].remote?.kind === "file" && items[at].remote?.id === id) items.splice(at, 1);
              }
            } else if (!pending.has(fileItemId(id)) && !items.some((i) => i.id === fileItemId(id))) {
              items.push(itemFromFile(kept));
            }
          }
          // the same for a document
          if (sinceDocs) overlayDocuments(items, sinceDocs);
          // the folders are the read's, with what was heard since laid over them; a read that gave none leaves the folders held
          let folders = s.folders;
          if (nodes !== undefined) {
            const held = new Map(s.folders.map((f) => [f.id, f]));
            const all = new Map<string, DriveFolder>();
            for (const { id, name, parent } of nodes) {
              if (!pendingFolders.has(id)) all.set(id, { ...held.get(id), id, name, ...(parent === undefined ? {} : { parent }) });
            }
            const below = buildTree([...all.values()]);
            const vanished = new Set<string>();
            for (const [id, heard] of sinceFolders) {
              if (heard === null) {
                // a folder gone takes what is under it, which the read still lists
                for (const gone of [id, ...below.below(id)]) {
                  all.delete(gone);
                  vanished.add(gone);
                }
              } else if (!pendingFolders.has(id)) all.set(id, heard);
            }
            folders = [...all.values()];
            for (let at = items.length - 1; at >= 0; at -= 1) {
              const inside = items[at].inFolder;
              if (inside !== undefined && vanished.has(inside)) items.splice(at, 1);
            }
          }
          return {
            items: items.sort(newestFirst),
            folders,
            loading: false,
            live: !partial,
            misses: partial ? s.misses + 1 : 0,
            documentsMore: documents === undefined ? s.documentsMore : null,
          };
        });
        return !partial;
      },

      apply: (event) => {
        if (event.kind === "file" && event.file.trashed !== undefined) {
          // moved to Trash on a device (this one included): out of the Drive, into Trash, and a read still on its way is told it is gone
          const id = fileItemId(event.file.id);
          pending.delete(id);
          for (const since of news.values()) since.set(event.file.id, null);
          set((s) => ({
            items: s.items.filter((i) => i.id !== id),
            trash: s.trash.read
              ? {
                  ...s.trash,
                  files: [trashedItem(event.file), ...s.trash.files.filter((i) => i.id !== id)].sort((a, b) => (b.trashedAt ?? 0) - (a.trashedAt ?? 0)),
                }
              : s.trash,
          }));
          return;
        }
        if (event.kind === "file") {
          const item = itemFromFile(event.file);
          if (get().trash.files.some((i) => i.id === item.id)) set((s) => ({ trash: { ...s.trash, files: s.trash.files.filter((i) => i.id !== item.id) } }));
          if (pending.has(item.id)) return;
          departed.delete(item.id);
          for (const since of news.values()) since.set(event.file.id, event.file);
          set((s) => ({ items: [item, ...s.items.filter((i) => i.id !== item.id)].sort(newestFirst) }));
          return;
        }
        if (event.kind === "folder" && event.folder.trashed !== undefined) {
          // a folder in Trash is gone from the Drive with all under it, and is a root of the Trash
          const { id, name, count, trashed } = event.folder;
          // the Undo for this very move stays: the server's echo of it is not a folder gone for good
          const undoable = get().undoable;
          get().apply({ kind: "folder_gone", id });
          set((s) => ({
            undoable,
            trash: s.trash.read
              ? { ...s.trash, folders: [{ id, name, count, trashed }, ...s.trash.folders.filter((f) => f.id !== id)].sort(newestTrashed) }
              : s.trash,
          }));
          return;
        }
        if (event.kind === "folder") {
          const folder = folderOfRef(event.folder);
          if (get().trash.folders.some((f) => f.id === folder.id)) {
            // restored from Trash: what was under it comes back with it, which only a read tells
            set((s) => ({ trash: { ...s.trash, folders: s.trash.folders.filter((f) => f.id !== folder.id) } }));
            void get().refresh();
          }
          if (pendingFolders.has(folder.id)) return;
          for (const since of newFolders.values()) since.set(folder.id, folder);
          set((s) => ({ folders: [...s.folders.filter((f) => f.id !== folder.id), folder] }));
          return;
        }
        if (event.kind === "folder_gone") {
          const id = event.id;
          pendingFolders.delete(id);
          for (const since of newFolders.values()) since.set(id, null);
          set((s) => {
            // a folder that is gone takes everything under it
            const hide = new Set([id, ...buildTree(s.folders).below(id)]);
            const u = s.undoable;
            const removed = u ? u.removed.filter((r) => !(r.item.inFolder !== undefined && hide.has(r.item.inFolder))) : [];
            const hidden = u?.folders?.filter((f) => !hide.has(f.folder.id)) ?? [];
            const undoable = u && (removed.length || hidden.length) ? { ...u, removed, ...(u.folders ? { folders: hidden } : {}) } : null;
            return {
              folders: s.folders.filter((f) => !hide.has(f.id)),
              items: s.items.filter((i) => i.inFolder === undefined || !hide.has(i.inFolder)),
              undoable: u ? undoable : s.undoable,
            };
          });
          return;
        }
        if (event.kind === "document" && event.artifact.trashed !== undefined) {
          // moved to Trash on a device (this one included): out of the Library, into Trash; a read still on its way is told it is gone from the list
          const ref = event.artifact;
          const id = documentItemId(ref.id);
          pending.delete(id);
          for (const since of newDocs.values()) since.set(ref.id, null);
          set((s) => ({
            items: s.items.filter((i) => i.id !== id),
            trash: s.trash.read ? { ...s.trash, files: [trashedDocument(ref), ...s.trash.files.filter((i) => i.id !== id)].sort(byTrashed) } : s.trash,
          }));
          return;
        }
        if (event.kind === "document") {
          const ref = event.artifact;
          const item = itemFromRef(ref);
          // put back from Trash: it leaves the Trash list, and its version is the one it went in with
          if (get().trash.files.some((i) => i.id === item.id)) {
            set((s) => ({ trash: { ...s.trash, files: s.trash.files.filter((i) => i.id !== item.id) } }));
            versions.delete(ref.id);
          }
          if (pending.has(item.id)) return;
          // a repeat of what is held (a reconnect says the latest again), or an older version arriving late: nothing changes
          if ((versions.get(ref.id) ?? 0) >= ref.version && get().items.some((i) => i.id === item.id)) return;
          departed.delete(item.id);
          versions.set(ref.id, Math.max(versions.get(ref.id) ?? 0, ref.version));
          for (const since of newDocs.values()) since.set(ref.id, ref);
          set((s) => ({ items: [item, ...s.items.filter((i) => i.id !== item.id)].sort(newestFirst) }));
          return;
        }
        const document = event.kind === "document_gone";
        const id = event.id;
        const itemId = document ? documentItemId(id) : fileItemId(id);
        pending.delete(itemId);
        depart(itemId);
        deps.gone?.(itemId);
        if (document) {
          versions.delete(id);
          for (const since of newDocs.values()) since.set(id, null);
        } else for (const since of news.values()) since.set(id, null);
        set((s) => {
          const u = s.undoable;
          const removed = u ? u.removed.filter((r) => r.item.id !== itemId) : [];
          // the last item in the Undo window went on another device: there is nothing left to take back
          const undoable = u && removed.length ? { ...u, removed } : null;
          // gone for good from Trash too (its 30 days, or emptied on another device)
          return {
            items: s.items.filter((i) => i.id !== itemId),
            undoable: u ? undoable : s.undoable,
            trash: s.trash.files.some((i) => i.id === itemId) ? { ...s.trash, files: s.trash.files.filter((i) => i.id !== itemId) } : s.trash,
          };
        });
      },
    };
  });
  /** Whether an item left for good (or is being deleted): the list kept from the last launch asks, so it never brings back what went while the cache was opening. */
  const isGone = (id: string) => pending.has(id) || departed.has(id);
  return Object.assign(store, { isGone });
}
