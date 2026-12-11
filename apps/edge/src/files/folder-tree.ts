// The person's Drive tree (client protocol, change `drive_folders`): the folders and where each file sits, held in this object's memory only while it holds `files`,
// built from the opened records and never stored. This module is the one place that decides what a folder or a file may be called, where it may go and how much a folder
// may hold; it writes nothing: it answers a plan, and the desk writes the records.
//
// The rules are the spec's: no cycle, a name unique in its folder (compared after NFC and case folding, so a path names one thing), depth at most 64 folders, at most
// 10,000 items directly in one folder.
import { MAX_FILE_NAME, MAX_FOLDER_DEPTH, MAX_FOLDER_ITEMS } from "@sylo/protocol/client/files";

export interface TreeFolder {
  readonly id: string;
  readonly name: string;
  readonly parent?: string | undefined;
}

export interface TreeFile {
  readonly id: string;
  readonly name: string;
  /** The folder it is in; none at the top. */
  readonly folder?: string | undefined;
}

/** Why a plan is refused: `invalid` is a cycle or an item that cannot move, `limit_reached` a depth or a count, `not_found` an item or a target nothing has. */
export type TreeRefusal = "invalid" | "limit_reached" | "not_found";

export type MovePlan =
  | { readonly ok: true; readonly moves: readonly { readonly id: string; readonly name: string; readonly renamed: boolean }[] }
  | { readonly ok: false; readonly code: TreeRefusal };

/** A name compared as the Mac and iCloud Drive compare it: after NFC, without case. */
export function foldName(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

function suffixed(name: string, n: number, file: boolean): string {
  const dot = file ? name.lastIndexOf(".") : -1;
  const ext = dot > 0 ? name.slice(dot) : "";
  const base = dot > 0 ? name.slice(0, dot) : name;
  const tail = ` (${n})${ext}`;
  const room = Math.max(1, MAX_FILE_NAME - [...tail].length);
  return `${[...base].slice(0, room).join("").trimEnd()}${tail}`;
}

/**
 * The one name no folder of the person's may have at the top (as `foldName` folds it): Locked's own, so a path `Locked/...` is never ambiguous between the folder your Sylo may
 * ask to put files into and a folder the person made. A folder made, renamed or moved there under that name gets " (2)", as a clash does.
 */
export const RESERVED_FOLDER = "locked";

export class FolderTree {
  readonly #folders = new Map<string, TreeFolder>();
  readonly #files = new Map<string, TreeFile>();
  /** Children by parent (`""` for the top): the ids of the folders and files directly in it. */
  readonly #children = new Map<string, Set<string>>();
  /** Folders whose parent is not a folder of the tree: they are shown at the top. */
  readonly orphans: string[] = [];

  constructor(folders: readonly TreeFolder[], files: readonly TreeFile[]) {
    for (const folder of folders) {
      this.#folders.set(folder.id, folder);
    }
    for (const folder of folders) {
      const parent = this.parentOf(folder.id);
      if (folder.parent !== undefined && parent === undefined) {
        this.orphans.push(folder.id);
      }
      this.#add(parent, folder.id);
    }
    for (const file of files) {
      const folder = file.folder !== undefined && this.#folders.has(file.folder) ? file.folder : undefined;
      this.#files.set(file.id, file);
      this.#add(folder, file.id);
    }
  }

  #add(parent: string | undefined, id: string): void {
    const key = parent ?? "";
    const set = this.#children.get(key) ?? new Set<string>();
    set.add(id);
    this.#children.set(key, set);
  }

  folder(id: string): TreeFolder | undefined {
    return this.#folders.get(id);
  }

  file(id: string): TreeFile | undefined {
    return this.#files.get(id);
  }

  kindOf(id: string): "folder" | "file" | undefined {
    if (this.#folders.has(id)) {
      return "folder";
    }
    return this.#files.has(id) ? "file" : undefined;
  }

  get folders(): readonly TreeFolder[] {
    return [...this.#folders.values()];
  }

  /** The folder a folder is in, or undefined at the top (and for a folder whose parent is gone). */
  parentOf(id: string): string | undefined {
    const parent = this.#folders.get(id)?.parent;
    return parent !== undefined && this.#folders.has(parent) ? parent : undefined;
  }

  /** The folder a file is in, or undefined at the top. */
  folderOfFile(id: string): string | undefined {
    const folder = this.#files.get(id)?.folder;
    return folder !== undefined && this.#folders.has(folder) ? folder : undefined;
  }

  /** How many folders deep `id` is: a folder at the top is 1, the top itself (`undefined`) 0. A cycle in the data counts as the most. */
  depth(id: string | undefined): number {
    let depth = 0;
    let at = id;
    while (at !== undefined) {
      depth += 1;
      if (depth > MAX_FOLDER_DEPTH + 1) {
        return depth;
      }
      at = this.parentOf(at);
    }
    return depth;
  }

  /** How many levels of folders `id` holds, itself counted: a folder with no folder in it is 1. */
  height(id: string): number {
    let most = 0;
    for (const child of this.#children.get(id) ?? []) {
      if (this.#folders.has(child)) {
        most = Math.max(most, this.height(child));
      }
    }
    return most + 1;
  }

  /** The path of a folder, such as `Taxes/2025`; `""` for the top. */
  pathOf(id: string | undefined): string {
    const names: string[] = [];
    let at = id;
    for (let hops = 0; at !== undefined && hops <= MAX_FOLDER_DEPTH + 1; hops++) {
      const folder = this.#folders.get(at);
      if (folder === undefined) {
        break;
      }
      names.unshift(folder.name);
      at = this.parentOf(at);
    }
    return names.join("/");
  }

  /** The folder a path names, comparing names as `foldName` does; `""` for the top, `undefined` for a path no folder has. */
  resolve(path: string): string | "" | undefined {
    let at: string | undefined;
    for (const part of path.split("/").filter((each) => each !== "")) {
      const found = this.childFolder(at, part);
      if (found === undefined) {
        return undefined;
      }
      at = found.id;
    }
    return at ?? "";
  }

  /** The folder named `name` directly in `parent`, compared as `foldName` does. */
  childFolder(parent: string | undefined, name: string): TreeFolder | undefined {
    const wanted = foldName(name);
    for (const child of this.#children.get(parent ?? "") ?? []) {
      const folder = this.#folders.get(child);
      if (folder !== undefined && foldName(folder.name) === wanted) {
        return folder;
      }
    }
    return undefined;
  }

  /** The ids of the files directly in `parent`. */
  filesIn(parent: string | undefined): string[] {
    return [...(this.#children.get(parent ?? "") ?? [])].filter((id) => this.#files.has(id));
  }

  /** The ids of the folders directly in `parent`. */
  foldersIn(parent: string | undefined): string[] {
    return [...(this.#children.get(parent ?? "") ?? [])].filter((id) => this.#folders.has(id));
  }

  /** How many items (files and folders) sit directly in `parent`. */
  count(parent: string | undefined): number {
    return this.#children.get(parent ?? "")?.size ?? 0;
  }

  /** Whether `id` is `ancestor` or sits under it. */
  isWithin(id: string | undefined, ancestor: string): boolean {
    let at = id;
    for (let hops = 0; at !== undefined && hops <= MAX_FOLDER_DEPTH + 64; hops++) {
      if (at === ancestor) {
        return true;
      }
      at = this.parentOf(at);
    }
    return false;
  }

  /** A folder's whole subtree, bottom up: the files in it at every depth, then each folder after everything under it. */
  subtree(id: string): { readonly files: string[]; readonly folders: string[] } {
    const files: string[] = [];
    const folders: string[] = [];
    const walk = (at: string): void => {
      for (const child of this.#children.get(at) ?? []) {
        if (this.#folders.has(child)) {
          walk(child);
        } else {
          files.push(child);
        }
      }
      folders.push(at);
    };
    walk(id);
    return { files, folders };
  }

  #taken(parent: string | undefined, except: ReadonlySet<string>): Set<string> {
    const names = new Set<string>();
    for (const child of this.#children.get(parent ?? "") ?? []) {
      if (except.has(child)) {
        continue;
      }
      const name = this.#folders.get(child)?.name ?? this.#files.get(child)?.name;
      if (name !== undefined) {
        names.add(foldName(name));
      }
    }
    return names;
  }

  /** `name`, or `name (2)`, `name (3)`... before the extension of a file, the first that no other item directly in `parent` has. `except` are items that leave or are renamed. */
  uniqueName(parent: string | undefined, name: string, file: boolean, except: ReadonlySet<string> = new Set()): string {
    const taken = this.#taken(parent, except);
    if (!file && parent === undefined) {
      taken.add(RESERVED_FOLDER);
    }
    return freeName(taken, name, file);
  }

  /** The plan for making a folder `name` in `parent`: refused, or the name to use. A folder already called that is none to make (`existing`). */
  planMake(
    parent: string | undefined,
    name: string,
  ): { readonly ok: true; readonly name: string; readonly existing?: string } | { readonly ok: false; readonly code: TreeRefusal } {
    if (parent !== undefined && !this.#folders.has(parent)) {
      return { ok: false, code: "not_found" };
    }
    const existing = this.childFolder(parent, name);
    if (existing !== undefined) {
      return { ok: true, name: existing.name, existing: existing.id };
    }
    if (this.depth(parent) + 1 > MAX_FOLDER_DEPTH || this.count(parent) + 1 > MAX_FOLDER_ITEMS) {
      return { ok: false, code: "limit_reached" };
    }
    return { ok: true, name: this.uniqueName(parent, name, false) };
  }

  /** The plan for a file going into `parent`: refused when the folder is full, else the name to use. */
  planPut(parent: string | undefined, name: string): { readonly ok: true; readonly name: string } | { readonly ok: false; readonly code: TreeRefusal } {
    if (parent !== undefined && !this.#folders.has(parent)) {
      return { ok: false, code: "not_found" };
    }
    if (this.count(parent) + 1 > MAX_FOLDER_ITEMS) {
      return { ok: false, code: "limit_reached" };
    }
    return { ok: true, name: this.uniqueName(parent, name, true) };
  }

  /** The plan for renaming one item to `name`: the name to use (the same when nothing else has it). */
  planRename(id: string, name: string): { readonly ok: true; readonly name: string } | { readonly ok: false; readonly code: TreeRefusal } {
    const kind = this.kindOf(id);
    if (kind === undefined) {
      return { ok: false, code: "not_found" };
    }
    const parent = kind === "folder" ? this.parentOf(id) : this.folderOfFile(id);
    return { ok: true, name: this.uniqueName(parent, name, kind === "file", new Set([id])) };
  }

  /**
   * The plan for restoring trash roots (they are not in this tree, which is the live one): each goes to the folder it was in when that folder is live here, else to the top, under
   * a name no live item of the place has (" (2)", " (3)" as a move does). `places` gives each item's own name, its kind and the folder it was in.
   */
  planRestore(places: readonly { readonly id: string; readonly name: string; readonly file: boolean; readonly was: string | undefined }[]): {
    readonly moves: readonly { readonly id: string; readonly name: string; readonly to: string | undefined }[];
  } {
    const taken = new Map<string, Set<string>>();
    const moves = places.map((place) => {
      const to = place.was !== undefined && this.#folders.has(place.was) ? place.was : undefined;
      const key = to ?? "";
      const names = taken.get(key) ?? this.#taken(to, new Set());
      taken.set(key, names);
      const reserved = to === undefined && !place.file ? new Set([...names, RESERVED_FOLDER]) : names;
      const name = freeName(reserved, place.name, place.file);
      names.add(foldName(name));
      return { id: place.id, name, to };
    });
    return { moves };
  }

  /**
   * The plan for moving `items` into `to` (the top without it), all or nothing: every item must exist, a folder may not go into itself or anything under it, the
   * depth and the count of the target must hold afterwards, and a name another item of the target already has gets " (2)". An item already in the target stays.
   */
  planMove(items: readonly string[], to: string | undefined): MovePlan {
    if (to !== undefined && !this.#folders.has(to)) {
      return { ok: false, code: "not_found" };
    }
    if (items.some((id) => this.kindOf(id) === undefined)) {
      return { ok: false, code: "not_found" };
    }
    for (const id of items) {
      if (this.#folders.has(id) && this.isWithin(to, id)) {
        return { ok: false, code: "invalid" };
      }
    }
    const moving = items.filter((id) => (this.#folders.has(id) ? this.parentOf(id) : this.folderOfFile(id)) !== to);
    for (const id of moving) {
      if (this.#folders.has(id) && this.depth(to) + this.height(id) > MAX_FOLDER_DEPTH) {
        return { ok: false, code: "limit_reached" };
      }
    }
    if (this.count(to) + moving.length > MAX_FOLDER_ITEMS) {
      return { ok: false, code: "limit_reached" };
    }
    const taken = this.#taken(to, new Set());
    const moves = moving.map((id) => {
      const current = this.#folders.get(id)?.name ?? (this.#files.get(id)?.name as string);
      const name = freeName(to === undefined && this.#folders.has(id) ? new Set([...taken, RESERVED_FOLDER]) : taken, current, this.#files.has(id));
      taken.add(foldName(name));
      return { id, name, renamed: name !== current };
    });
    return { ok: true, moves };
  }
}

function freeName(taken: ReadonlySet<string>, name: string, file: boolean): string {
  if (!taken.has(foldName(name))) {
    return name;
  }
  for (let n = 2; ; n++) {
    const candidate = suffixed(name, n, file);
    if (!taken.has(foldName(candidate))) {
      return candidate;
    }
  }
}

/** An item as Trash sees it: its id, the folder it is in (a folder's `parent`, a file's `folder`) and the time it was moved to Trash when it is a trash root. */
export interface TrashItem {
  readonly id: string;
  readonly kind: "file" | "folder";
  readonly parent?: string | undefined;
  readonly trashed?: number | undefined;
}

/**
 * What is in Trash (change `drive_trash`) and what is not shown, over every item the records name, trashed or not. A trash root is an item that carries `trashed`; what is under a
 * trashed folder is in Trash by ancestry. The live tree is built from `live` alone, so a trash root and its subtree are absent to every lookup of it; only Trash's own list, a restore
 * and a delete read this.
 */
export class TrashIndex {
  readonly #items = new Map<string, TrashItem>();
  readonly #children = new Map<string, string[]>();
  readonly #gone: ReadonlySet<string>;

  /** `gone` are the journal's items (a folder in it takes its subtree with it, whether or not the subtree is journalled yet). */
  constructor(items: readonly TrashItem[], gone: ReadonlySet<string> = new Set()) {
    this.#gone = gone;
    for (const item of items) {
      this.#items.set(item.id, item);
    }
    for (const item of items) {
      const parent = item.parent !== undefined && this.#items.get(item.parent)?.kind === "folder" ? item.parent : "";
      this.#children.set(parent, [...(this.#children.get(parent) ?? []), item.id]);
    }
  }

  /** Whether `id` or a folder above it is in the journal: removed for good, or on its way. */
  removed(id: string): boolean {
    let at: string | undefined = id;
    for (let hops = 0; at !== undefined && hops <= MAX_FOLDER_DEPTH + 64; hops++) {
      if (this.#gone.has(at)) {
        return true;
      }
      const parent: string | undefined = this.#items.get(at)?.parent;
      at = parent !== undefined && this.#items.has(parent) ? parent : undefined;
    }
    return false;
  }

  /** Whether `id` is in Trash: a trash root or under one (and not already removed). */
  inTrash(id: string): boolean {
    if (this.removed(id)) {
      return false;
    }
    let at: string | undefined = id;
    for (let hops = 0; at !== undefined && hops <= MAX_FOLDER_DEPTH + 64; hops++) {
      const item = this.#items.get(at);
      if (item?.trashed !== undefined) {
        return true;
      }
      at = item?.parent !== undefined && this.#items.has(item.parent) ? item.parent : undefined;
    }
    return false;
  }

  /** Whether `id` is absent from the live tree: in Trash, or removed. */
  hidden(id: string): boolean {
    return this.removed(id) || this.inTrash(id);
  }

  /** Whether `id` is a trash root (and not removed). */
  isRoot(id: string): boolean {
    return this.#items.get(id)?.trashed !== undefined && !this.removed(id);
  }

  /** The trash roots, newest trashed first. */
  roots(): { readonly id: string; readonly kind: "file" | "folder"; readonly trashed: number }[] {
    const out: { id: string; kind: "file" | "folder"; trashed: number }[] = [];
    for (const item of this.#items.values()) {
      if (item.trashed !== undefined && !this.removed(item.id)) {
        out.push({ id: item.id, kind: item.kind, trashed: item.trashed });
      }
    }
    return out.sort((a, b) => b.trashed - a.trashed || (a.id < b.id ? -1 : 1));
  }

  kindOf(id: string): "file" | "folder" | undefined {
    return this.#items.get(id)?.kind;
  }

  /** How many items sit directly in the folder `id`: the ones in Trash of their own are not its (restoring the folder leaves them there), as the Drive counts. */
  countOf(id: string): number {
    return (this.#children.get(id) ?? []).filter((child) => this.#items.get(child)?.trashed === undefined).length;
  }

  /**
   * `id`'s whole subtree over every item, trashed or not, bottom up: the files at every depth, then each folder after all under it (itself last). With `own`, an item below `id`
   * that is a trash root of its own (it was trashed before, and has its own 30 days) is left out with all under it: deleting a folder for good takes what was in Trash with it by
   * ancestry only.
   */
  subtree(id: string, own = false): { readonly files: string[]; readonly folders: string[] } {
    const files: string[] = [];
    const folders: string[] = [];
    const walk = (at: string): void => {
      for (const child of this.#children.get(at) ?? []) {
        if (own && this.#items.get(child)?.trashed !== undefined) {
          continue;
        }
        if (this.#items.get(child)?.kind === "folder") {
          walk(child);
        } else {
          files.push(child);
        }
      }
      folders.push(at);
    };
    if (this.#items.get(id)?.kind === "folder") {
      walk(id);
    } else if (this.#items.has(id)) {
      files.push(id);
    }
    return { files, folders };
  }

  /** The folder `id` was in, when that folder is a known item. */
  parentOf(id: string): string | undefined {
    const parent = this.#items.get(id)?.parent;
    return parent !== undefined && this.#items.has(parent) ? parent : undefined;
  }

  /** The ids in Trash by ancestry or by themselves, every depth. */
  allInTrash(): string[] {
    return [...this.#items.keys()].filter((id) => this.inTrash(id));
  }
}
