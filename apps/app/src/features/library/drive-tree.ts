/**
 * The person's own folders as the app holds them: a flat list of nodes (`files_page.folders`, `folder` frames) read as a tree, any depth. Pure: the screens and the
 * Move picker ask it where they are, what is in a folder and where a move may go; the server decides again (no cycle, unique names, 64 levels).
 *
 *   const tree = buildTree(folders);
 *   tree.kids(null)          // the folders at the top, by name
 *   tree.path(id)            // the folders from the top down to `id`, `id` last
 *   itemsIn(items, id)       // what is directly in a folder (`null`: at the top)
 *   deepCount(tree, items, id)   // { folders, files } under a folder, all levels
 *   canMoveInto(tree, ids, to)   // false when a folder would go into itself or under itself
 */
import type { LibraryItem } from "./types";

export type DriveFolder = { id: string; name: string; parent?: string; at?: number; changed?: number };

/** A folder's id starts with `d`, a file's with `f` (client protocol: `folderId`, `fileId`). */
export const isFolderId = (id: string): boolean => /^d[A-Za-z0-9_-]{21}$/.test(id);

/** The deepest nest the server allows. */
export const MAX_DEPTH = 64;

const byName = (a: DriveFolder, b: DriveFolder) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) || (a.id < b.id ? -1 : 1);

export type DriveTree = {
  readonly folders: readonly DriveFolder[];
  node: (id: string | null | undefined) => DriveFolder | undefined;
  /** The folders directly in `parent` (`null`: at the top), by name. A node whose parent is not known is shown at the top, so it is never lost. */
  kids: (parent: string | null) => DriveFolder[];
  /** From the top down to `id`, `id` last; empty at the top. */
  path: (id: string | null | undefined) => DriveFolder[];
  /** Whether `id` is `ancestor` or is under it. */
  inside: (id: string | null | undefined, ancestor: string) => boolean;
  /** Every folder under `id`, all levels. */
  below: (id: string) => string[];
};

export function buildTree(folders: readonly DriveFolder[]): DriveTree {
  const byId = new Map(folders.map((f) => [f.id, f]));
  // a parent that is not held (a folder not heard of yet) puts its children at the top
  const parentOf = (f: DriveFolder): string | null => (f.parent !== undefined && byId.has(f.parent) ? f.parent : null);
  const children = new Map<string | null, DriveFolder[]>();
  for (const f of folders) {
    const key = parentOf(f);
    const list = children.get(key);
    if (list) list.push(f);
    else children.set(key, [f]);
  }
  for (const list of children.values()) list.sort(byName);
  const node = (id: string | null | undefined) => (id == null ? undefined : byId.get(id));
  const path = (id: string | null | undefined): DriveFolder[] => {
    const out: DriveFolder[] = [];
    // the guard stops a loop a corrupt list could hold
    for (let n = node(id); n && out.length <= MAX_DEPTH + 1; n = node(parentOf(n))) out.unshift(n);
    return out;
  };
  return {
    folders,
    node,
    kids: (parent) => children.get(parent) ?? [],
    path,
    inside: (id, ancestor) => path(id).some((f) => f.id === ancestor),
    below: (id) => {
      const out: string[] = [];
      const walk = (p: string) => {
        for (const k of children.get(p) ?? []) {
          out.push(k.id);
          walk(k.id);
        }
      };
      walk(id);
      return out;
    },
  };
}

/** The folder an item is directly in; `null` at the top (a document your Sylo wrote, a sample, and a file at the top). */
export const folderOfItem = (item: LibraryItem): string | null => item.inFolder ?? null;

/** What is directly in a folder (`null`: at the top). */
export const itemsIn = (items: readonly LibraryItem[], folder: string | null): LibraryItem[] => items.filter((i) => folderOfItem(i) === folder);

/** The folders and files under a folder, all levels. */
export function deepCount(tree: DriveTree, items: readonly LibraryItem[], id: string): { folders: number; files: number; bytes: number } {
  const ids = new Set([id, ...tree.below(id)]);
  let files = 0;
  let bytes = 0;
  for (const i of items) {
    const f = folderOfItem(i);
    if (f !== null && ids.has(f)) {
      files += 1;
      if (i.kind !== "link") bytes += i.file.bytes;
    }
  }
  return { folders: ids.size - 1, files, bytes };
}

/** Whether the things named (file and folder ids) may go into `to` (`null`: the top): no folder into itself or under itself. */
export function canMoveInto(tree: DriveTree, ids: readonly string[], to: string | null): boolean {
  if (to === null) return true;
  return !ids.some((id) => tree.inside(to, id));
}

/** Where the Move picker starts and where "Move here" is pointless: every named thing is already directly in `to`. */
export function alreadyIn(tree: DriveTree, items: readonly LibraryItem[], ids: readonly string[], to: string | null): boolean {
  const where = (id: string): string | null =>
    tree.node(id) ? (tree.node(id)?.parent ?? null) : folderOfItem(items.find((i) => i.id === id) ?? ({} as LibraryItem));
  return ids.length > 0 && ids.every((id) => where(id) === to);
}

const key = (name: string): string => name.normalize("NFC").toLowerCase();

/**
 * `name` made unique among `taken` as the server does: a clash (after NFC and case folding) gets " (2)", " (3)" and so on, before a file's extension and at the end of a
 * folder's name. The server decides again; this is for the sample build and for naming an item before it is sent.
 */
export function uniqueName(name: string, taken: Iterable<string>, kind: "file" | "folder" = "file"): string {
  const held = new Set([...taken].map(key));
  if (!held.has(key(name))) return name;
  const dot = kind === "file" ? name.lastIndexOf(".") : -1;
  // a leading dot is a hidden file's name, not an extension
  const at = dot > 0 ? dot : name.length;
  for (let n = 2; ; n += 1) {
    const next = `${name.slice(0, at)} (${n})${name.slice(at)}`;
    if (!held.has(key(next))) return next;
  }
}

/** How many levels deep a folder is (a folder at the top is 1; the top itself 0). */
export const depthOf = (tree: DriveTree, id: string | null): number => tree.path(id).length;
