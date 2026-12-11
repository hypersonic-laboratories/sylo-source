// The person's own folders (client protocol, change `drive_folders`): making, moving, renaming and deleting folders and the files in them, and the one-time move of
// the files' `path` strings into folder records. `folder-tree.ts` decides what is allowed; this module writes the records it allows.
//
// A move or a rename is one record rewritten (a folder's children point at its id, so they move with it untouched). A delete marks the whole subtree gone in one
// transaction (`folder_ops`), so every list leaves it out at once, and removes each item bottom up in batches that a restart resumes. The records of a move are
// sealed and written in one transaction, so a crash leaves all of it or none.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { FileRecord } from "@sylo/protocol/client/files";
import { fileNameOf, isDeepPath, MAX_FILE_PATH, TRASH_DAYS } from "@sylo/protocol/client/files";
import type { FileRows } from "./file-rows.ts";
import type { FileKeys } from "./files-desk.ts";
import { decodeFolderRecord, encodeFolderRecord, type FolderRecord, folderContext, newFolderId } from "./folder-record.ts";
import type { FolderTree, TrashIndex, TreeRefusal } from "./folder-tree.ts";

/** How many items one batch of a folder delete removes before it lets other work in. */
export const DELETE_BATCH = 25;
/** How many v1 records one batch of the migration rewrites. */
export const MIGRATE_BATCH = 100;

/** How long an item stays in Trash, in ms. */
export const TRASH_MS = TRASH_DAYS * 86_400_000;

export type FolderCode = TreeRefusal | "no_keys" | "unavailable" | "busy" | "full";

export interface FolderHost {
  readonly rows: FileRows;
  readonly keys: FileKeys;
  now(): number;
  /** The tree as the records stand now; throws when no `files` key is held. */
  tree(): FolderTree;
  /** Every item the records name, trashed or not, with what is in Trash; throws when no `files` key is held. */
  index(): TrashIndex;
  /** A person's file's opened record; none for a file that does not open. */
  fileRecord(id: string): FileRecord | undefined;
  /** Writes a file's next record in place of its last (sealed, in the working copy); the desk tells the devices. */
  reviseFile(id: string, record: FileRecord): void;
  /** Tells every connection of a file or folder as it stands now. */
  tellFile(id: string): void;
  tellFolder(id: string): void;
  tellFolderGone(id: string): void;
  /** Sends the records the backend has not taken, when an intent is held. */
  syncOut(): Promise<void>;
  /** Deletes a file for good (its record, then its blobs); throws when no intent is held. */
  deleteFile(id: string): Promise<boolean>;
  /** A trash root's subtree as the drain removes it, bottom up (files, then folders, the root last); throws when no `files` key is held. */
  expand(id: string): readonly string[];
  /** Deletes a folder's record at the backend. True when it is gone there. */
  deleteFolderRecord(id: string): Promise<boolean>;
  /** The person keeps these attachment-born files (naming or filing one is keeping it, rule 1010); false when one is already gone. */
  keep(ids: readonly string[]): Promise<boolean>;
  /** Tells every connection that these items were moved to Trash (`trashed`) or restored: the object's own words for it, which the desk turns into frames by what each connection speaks. */
  tellTrash(ids: readonly string[], trashed: boolean): void;
  /** Asks the object's alarm to look at Trash at `at` (ms). */
  wake(at: number): void;
  log(
    event: "folders.make" | "folders.move" | "folders.rename" | "folders.delete" | "folders.migrate",
    fields: Record<string, string | number | boolean>,
  ): void;
}

export type FolderResult<T = object> = ({ readonly ok: true } & T) | { readonly ok: false; readonly code: FolderCode };

export class Folders {
  readonly #host: FolderHost;
  /** The folder records opened, by id, with the tail of the sealed bytes they were opened from. */
  readonly #opened = new Map<string, { readonly stamp: string; readonly record: FolderRecord }>();
  /** A delete drains one at a time. */
  #draining: Promise<void> = Promise.resolve();

  constructor(host: FolderHost) {
    this.#host = host;
  }

  /** The folder records the working copy holds, opened; one already opened at the same sealed bytes is not opened again. */
  records(): { readonly id: string; readonly record: FolderRecord }[] {
    const out: { id: string; record: FolderRecord }[] = [];
    const seen = new Set<string>();
    for (const row of this.#host.rows.folders()) {
      seen.add(row.id);
      const stamp = `${row.version}:${encodeBase64url(row.sealed.subarray(-16))}`;
      const held = this.#opened.get(row.id);
      if (held?.stamp === stamp) {
        out.push({ id: row.id, record: held.record });
        continue;
      }
      try {
        const record = decodeFolderRecord(this.#host.keys.open(folderContext(row.id, row.version), row.sealed));
        if (record !== undefined) {
          this.#opened.set(row.id, { stamp, record });
          out.push({ id: row.id, record });
        }
      } catch {
        // a record that doesn't open is left out like a file's, not allowed to fail every list
      }
    }
    for (const id of this.#opened.keys()) {
      if (!seen.has(id)) {
        this.#opened.delete(id);
      }
    }
    return out;
  }

  #writeFolder(id: string, record: FolderRecord): void {
    const rows = this.#host.rows;
    const row = rows.folder(id);
    if (row === undefined) {
      rows.putFolder(id, record.at, this.#host.keys.seal(folderContext(id, 1), encodeFolderRecord(record)));
      return;
    }
    // a version the backend hasn't taken is written again in place, so the record never runs ahead of what the backend can follow
    const version = row.synced ? row.version + 1 : row.version;
    rows.reviseFolder(id, version, this.#host.keys.seal(folderContext(id, version), encodeFolderRecord(record)));
  }

  /** Makes a folder `name` in `parent`, or answers the one of that name already there. */
  async make(name: string, parent: string | undefined): Promise<FolderResult<{ readonly id: string; readonly name: string }>> {
    const cleaned = fileNameOf(name);
    if (cleaned === undefined) {
      return { ok: false, code: "invalid" };
    }
    const made = this.#make(this.#host.tree(), cleaned, parent);
    if (!made.ok) {
      return made;
    }
    if (made.fresh) {
      this.#host.tellFolder(made.id);
      this.#host.log("folders.make", { count: 1 });
      await this.#host.syncOut();
    }
    return { ok: true, id: made.id, name: made.name };
  }

  #make(tree: FolderTree, name: string, parent: string | undefined): FolderResult<{ readonly id: string; readonly name: string; readonly fresh: boolean }> {
    const plan = tree.planMake(parent, name);
    if (!plan.ok) {
      return plan;
    }
    if (plan.existing !== undefined) {
      return { ok: true, id: plan.existing, name: plan.name, fresh: false };
    }
    const id = newFolderId();
    const now = this.#host.now();
    this.#writeFolder(id, { v: 1, name: plan.name, ...(parent === undefined ? {} : { parent }), at: now, changed: now });
    return { ok: true, id, name: plan.name, fresh: true };
  }

  /** Makes every missing level of `path`; answers the folder it names (undefined for the top) and how many levels were new. */
  async ensurePath(path: string): Promise<FolderResult<{ readonly id: string | undefined; readonly made: number }>> {
    const held = await this.#ensureHeld(path, false);
    return held.ok ? { ok: true, id: held.id, made: held.made } : held;
  }

  /** Moves into `path`, made when missing, as one plan: a refused move leaves none of the folders it would have made. */
  async moveIntoPath(items: readonly string[], path: string): Promise<FolderResult<{ readonly name: string | undefined }>> {
    const held = await this.#ensureHeld(path, true);
    if (!held.ok) {
      return held;
    }
    const moved = await this.move(items, held.id);
    if (!moved.ok) {
      for (const id of held.fresh) {
        this.#host.rows.removeFolder(id);
      }
      return moved;
    }
    for (const id of held.fresh) {
      this.#host.tellFolder(id);
    }
    if (held.made > 0) {
      this.#host.log("folders.make", { count: held.made });
    }
    return moved;
  }

  /** `ensurePath`; with `hold` the folders it made are neither told nor synced and are answered, for the caller to keep or remove. */
  async #ensureHeld(
    path: string,
    hold: boolean,
  ): Promise<FolderResult<{ readonly id: string | undefined; readonly made: number; readonly fresh: readonly string[] }>> {
    if (path === "") {
      return { ok: true, id: undefined, made: 0, fresh: [] };
    }
    if (!isDeepPath(path)) {
      return { ok: false, code: "invalid" };
    }
    let at: string | undefined;
    let made = 0;
    const fresh: string[] = [];
    // one transaction, so a path that runs into a limit half way makes nothing
    const result = this.#host.rows.atomic((): FolderResult<{ readonly id: string | undefined }> => {
      let tree = this.#host.tree();
      for (const part of path.split("/")) {
        const step = this.#make(tree, part, at);
        if (!step.ok) {
          return step;
        }
        if (step.fresh) {
          made += 1;
          fresh.push(step.id);
          tree = this.#host.tree();
        }
        at = step.id;
      }
      return { ok: true, id: at };
    });
    if (!result.ok) {
      // the transaction rolled back only if it threw; the folders it wrote are removed here so a refused path leaves nothing
      for (const id of fresh) {
        this.#host.rows.removeFolder(id);
      }
      return result;
    }
    if (hold) {
      return { ok: true, id: at, made, fresh };
    }
    for (const id of fresh) {
      this.#host.tellFolder(id);
    }
    if (made > 0) {
      this.#host.log("folders.make", { count: made });
      await this.#host.syncOut();
    }
    return { ok: true, id: at, made, fresh };
  }

  /** Moves files and folders into `to` (the top without it), all or nothing. Answers the name used when one item moved. */
  async move(items: readonly string[], to: string | undefined): Promise<FolderResult<{ readonly name: string | undefined }>> {
    const attached = items.filter((id) => this.#host.fileRecord(id)?.source.kind === "attachment");
    // the plan is checked before an attachment is pinned, so a refused move keeps nothing
    const first = this.#host.tree().planMove(items, to);
    if (!first.ok) {
      return first;
    }
    if (attached.length > 0 && !(await this.#host.keep(attached))) {
      return { ok: false, code: "not_found" };
    }
    const tree = this.#host.tree();
    const plan = attached.length > 0 ? tree.planMove(items, to) : first;
    if (!plan.ok) {
      return plan;
    }
    const now = this.#host.now();
    this.#host.rows.atomic(() => {
      for (const move of plan.moves) {
        this.#rewrite(tree, move.id, { name: move.name, parent: to, now });
      }
    });
    for (const move of plan.moves) {
      this.#tell(move.id);
    }
    this.#host.log("folders.move", { count: plan.moves.length });
    await this.#host.syncOut();
    return { ok: true, name: items.length === 1 ? plan.moves[0]?.name : undefined };
  }

  /** Renames a file or a folder; answers the name used. */
  async rename(id: string, name: string): Promise<FolderResult<{ readonly name: string }>> {
    const cleaned = fileNameOf(name);
    if (cleaned === undefined) {
      return { ok: false, code: "invalid" };
    }
    if (this.#host.fileRecord(id)?.source.kind === "attachment" && !(await this.#host.keep([id]))) {
      return { ok: false, code: "not_found" };
    }
    const tree = this.#host.tree();
    const plan = tree.planRename(id, cleaned);
    if (!plan.ok) {
      return plan;
    }
    const current = tree.folder(id)?.name ?? tree.file(id)?.name;
    if (current !== plan.name) {
      const parent = tree.kindOf(id) === "folder" ? tree.parentOf(id) : tree.folderOfFile(id);
      this.#host.rows.atomic(() => this.#rewrite(tree, id, { name: plan.name, parent, now: this.#host.now() }));
      this.#tell(id);
      this.#host.log("folders.rename", { count: 1 });
      await this.#host.syncOut();
    }
    return { ok: true, name: plan.name };
  }

  // Writes one item's next record with a new name and parent: the only write of `folder` and `parent`.
  #rewrite(tree: FolderTree, id: string, change: { readonly name: string; readonly parent: string | undefined; readonly now: number }): void {
    const folder = tree.folder(id);
    if (folder !== undefined) {
      const row = this.#host.rows.folder(id);
      const record = row === undefined ? undefined : decodeFolderRecord(this.#host.keys.open(folderContext(id, row.version), row.sealed));
      if (record === undefined) {
        throw new Error("folder record unreadable");
      }
      const { parent: _parent, ...rest } = record;
      this.#writeFolder(id, { ...rest, name: change.name, ...(change.parent === undefined ? {} : { parent: change.parent }), changed: change.now });
      return;
    }
    const record = this.#host.fileRecord(id);
    if (record === undefined) {
      throw new Error("file record unreadable");
    }
    const { path: _path, folder: _folder, ...rest } = record;
    this.#host.reviseFile(id, { ...rest, v: 2, name: change.name, ...(change.parent === undefined ? {} : { folder: change.parent }), changed: change.now });
  }

  /** Writes a folder's record trashed (`at`) or live again (undefined), with the name and parent it is to have. */
  #writeTrashState(id: string, record: FolderRecord, at: number | undefined): void {
    const { trashed: _trashed, ...rest } = record;
    this.#writeFolder(id, at === undefined ? { ...rest, v: 1 } : { ...rest, v: 2, trashed: { at } });
    this.#host.rows.setTrashed(id, at);
  }

  #folderRecord(id: string): FolderRecord | undefined {
    const row = this.#host.rows.folder(id);
    return row === undefined ? undefined : decodeFolderRecord(this.#host.keys.open(folderContext(id, row.version), row.sealed));
  }

  /**
   * Moves live files and folders to Trash, all or nothing: each root's record is rewritten in place (a file's at version 3, a folder's at 2) and its clear mark set; what is under a
   * folder is in Trash by ancestry and written to nothing. An item already in Trash, under a trashed folder or not there is `not_found`.
   */
  async trash(items: readonly string[]): Promise<FolderResult<{ readonly count: number }>> {
    const tree = this.#host.tree();
    if (items.some((id) => tree.kindOf(id) === undefined)) {
      return { ok: false, code: "not_found" };
    }
    const at = this.#host.now();
    this.#host.rows.atomic(() => {
      for (const id of items) {
        this.#trashOne(tree, id, at);
      }
    });
    this.#host.tellTrash(items, true);
    this.#host.wake(at + TRASH_MS);
    await this.#host.syncOut();
    return { ok: true, count: items.length };
  }

  #trashOne(tree: FolderTree, id: string, at: number): void {
    if (tree.kindOf(id) === "folder") {
      const folder = this.#folderRecord(id);
      if (folder === undefined) {
        throw new Error("folder record unreadable");
      }
      this.#writeTrashState(id, folder, at);
      return;
    }
    const record = this.#host.fileRecord(id);
    if (record === undefined) {
      throw new Error("file record unreadable");
    }
    // a version 1 record's `path` is its folder, resolved through the tree, as a rewrite does
    const { path: _path, folder: _folder, trashed: _trashed, ...rest } = record;
    const place = tree.folderOfFile(id);
    this.#host.reviseFile(id, { ...rest, v: 3, ...(place === undefined ? {} : { folder: place }), changed: record.changed ?? record.at, trashed: { at } });
    this.#host.rows.setTrashed(id, at);
  }

  /**
   * Puts trash roots back: each to the folder it was in when that folder is live, else to the top, under a name no live item there has. Answers the name used when one item.
   * An item that is not a trash root is `not_found`.
   */
  async restore(items: readonly string[]): Promise<FolderResult<{ readonly name: string | undefined }>> {
    const index = this.#host.index();
    if (items.some((id) => !index.isRoot(id))) {
      return { ok: false, code: "not_found" };
    }
    const places = items.map((id) => {
      const file = index.kindOf(id) === "file";
      const record = file ? this.#host.fileRecord(id) : this.#folderRecord(id);
      if (record === undefined) {
        throw new Error("record unreadable");
      }
      return { id, name: record.name, file, was: index.parentOf(id) };
    });
    const plan = this.#host.tree().planRestore(places);
    const now = this.#host.now();
    this.#host.rows.atomic(() => {
      for (const move of plan.moves) {
        this.#restoreOne(move, now);
      }
    });
    this.#host.tellTrash(items, false);
    await this.#host.syncOut();
    return { ok: true, name: items.length === 1 ? plan.moves[0]?.name : undefined };
  }

  #restoreOne(move: { readonly id: string; readonly name: string; readonly to: string | undefined }, now: number): void {
    const folder = this.#folderRecord(move.id);
    if (folder !== undefined) {
      const { parent: _parent, ...rest } = folder;
      this.#writeTrashState(move.id, { ...rest, name: move.name, ...(move.to === undefined ? {} : { parent: move.to }), changed: now }, undefined);
      return;
    }
    const record = this.#host.fileRecord(move.id);
    if (record === undefined) {
      throw new Error("file record unreadable");
    }
    const { path: _path, folder: _at, trashed: _trashed, ...rest } = record;
    this.#host.reviseFile(move.id, { ...rest, v: 2, name: move.name, ...(move.to === undefined ? {} : { folder: move.to }), changed: now });
    this.#host.rows.setTrashed(move.id, undefined);
  }

  /**
   * The 30 days, with no key: every trash root past its time (read from the clear marks) is journalled for removal, its mark cleared, and answered so the desk tells every
   * connection it is gone. A folder is journalled unexpanded; the drain reads its subtree at the next keys. Answers the ids swept.
   */
  sweep(now: number): string[] {
    const due = this.#host.rows.trashRoots().filter((root) => root.trashed + TRASH_MS <= now);
    if (due.length === 0) {
      return [];
    }
    const ids = due.map((root) => root.id);
    this.#host.rows.atomic(() => {
      this.#host.rows.markGoneRoots(ids);
      for (const id of ids) {
        this.#host.rows.setTrashed(id, undefined);
      }
    });
    return ids;
  }

  #tell(id: string): void {
    if (this.#host.rows.folder(id) !== undefined) {
      this.#host.tellFolder(id);
    } else {
      this.#host.tellFile(id);
    }
  }

  /**
   * Deletes files and folders for good, a folder with everything under it (live ones, or trash roots: the index reads both). The whole subtree is marked gone in one transaction
   * (so every list leaves it out at once) and removed bottom up in batches; a restart resumes from the journal. Answers how many files and folders went and their count.
   */
  async remove(items: readonly string[]): Promise<FolderResult<{ readonly files: number; readonly folders: number }>> {
    const index = this.#host.index();
    if (items.some((id) => index.kindOf(id) === undefined)) {
      return { ok: false, code: "not_found" };
    }
    const order: string[] = [];
    let files = 0;
    let folders = 0;
    for (const id of items) {
      if (index.kindOf(id) === "folder") {
        const sub = index.subtree(id, index.isRoot(id));
        order.push(...sub.files, ...sub.folders);
        files += sub.files.length;
        folders += sub.folders.length;
      } else {
        order.push(id);
        files += 1;
      }
    }
    this.#host.rows.markGone([...new Set(order)]);
    this.#host.log("folders.delete", { files, folders });
    await this.drain();
    return { ok: true, files, folders };
  }

  /** Removes what the journal still holds, in batches. Items stay in it when no intent is held or the backend does not answer, for the next keys. */
  drain(): Promise<void> {
    const turn = this.#draining.then(() => this.#drain());
    this.#draining = turn.catch(() => undefined);
    return turn;
  }

  async #drain(): Promise<void> {
    for (;;) {
      const batch = this.#host.rows.goneRows().slice(0, DELETE_BATCH);
      if (batch.length === 0) {
        return;
      }
      for (const { item, expand } of batch) {
        const step = await this.#drainOne(item, expand);
        if (step === "stop") {
          return;
        }
        if (step === "expanded") {
          break;
        }
        this.#host.rows.goneDone(item);
      }
    }
  }

  /** One journal item: removed, expanded into its subtree (a folder the sweep journalled with no key, read now), or the drain stops (no key or no intent now, or the backend does not answer). */
  async #drainOne(item: string, expand: boolean): Promise<"gone" | "expanded" | "stop"> {
    try {
      if (expand) {
        this.#expandRoot(item);
        return "expanded";
      }
      const gone = item.startsWith("d") ? await this.#removeFolder(item) : await this.#removeFile(item);
      return gone ? "gone" : "stop";
    } catch {
      return "stop";
    }
  }

  #expandRoot(item: string): void {
    const order = this.#host.expand(item);
    this.#host.rows.expandGone(item, order.length === 0 ? [item] : order);
  }

  async #removeFile(id: string): Promise<boolean> {
    if (this.#host.rows.get(id) === undefined) {
      return true;
    }
    return this.#host.deleteFile(id);
  }

  async #removeFolder(id: string): Promise<boolean> {
    if (this.#host.rows.folder(id) === undefined) {
      return true;
    }
    if (!(await this.#host.deleteFolderRecord(id))) {
      return false;
    }
    this.#host.rows.removeFolder(id);
    this.#host.tellFolderGone(id);
    return true;
  }

  // --- The one-time move of `path` strings into folder records ---

  /**
   * Makes a folder record for every segment of every v1 file's `path` that has none, parents first, in one transaction; answers how many were made. A file's path is
   * resolved through these nodes until its record is rewritten, so a list never misses one.
   */
  migratePaths(paths: readonly string[]): number {
    let made = 0;
    this.#host.rows.atomic(() => {
      const wanted = [...new Set(paths)].filter((path) => path !== "" && [...path].length <= MAX_FILE_PATH).sort();
      for (const path of wanted) {
        let at: string | undefined;
        for (const part of path.split("/")) {
          const tree = this.#host.tree();
          const found = tree.childFolder(at, part);
          if (found !== undefined) {
            at = found.id;
            continue;
          }
          const step = this.#make(tree, part, at);
          if (!step.ok) {
            // a path past the depth limit stays a path: the file is shown at the top and nothing is lost
            break;
          }
          made += 1;
          at = step.id;
        }
      }
    });
    if (made > 0) {
      this.#host.log("folders.migrate", { folders: made });
    }
    return made;
  }

  /** Rewrites up to `MIGRATE_BATCH` of `ids` (v1 files) to version 2 with the folder their path names; answers how many were left. */
  rewriteV1(ids: readonly string[]): number {
    const batch = ids.slice(0, MIGRATE_BATCH);
    const tree = this.#host.tree();
    this.#host.rows.atomic(() => {
      for (const id of batch) {
        const record = this.#host.fileRecord(id);
        if (record === undefined || record.v !== 1) {
          continue;
        }
        const folder = record.path === undefined ? undefined : tree.resolve(record.path);
        const { path: _path, ...rest } = record;
        this.#host.reviseFile(id, { ...rest, v: 2, ...(folder === undefined || folder === "" ? {} : { folder }), changed: record.at });
      }
    });
    return ids.length - batch.length;
  }
}
