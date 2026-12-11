/**
 * Where the person is in their Drive and what a move or a delete does to it: pure, so the phone, the wide web and their tests ask the same questions.
 *
 *   listing(tree, items, cwd, filter, query)   // the folders and files to draw: this folder's own, or a flat result while a filter or search is on
 *   crumbs(tree, cwd) · backLabel(tree, cwd)   // "Drive › Trips › Montreal 2026" · "Trips" (the folder above, as Files names it)
 *   pickerRows(...) · moveHere(...)            // the Move picker: where it starts, what it lists and whether "Move here" is pointless
 *   deleteAsk(tree, items, ids)                // what a delete of folders says before it goes (files go at once, with an Undo)
 */

import { plural, t } from "@lingui/core/macro";
import type { KeyElement } from "@/ui/keyOwner";
import { alreadyIn, canMoveInto, type DriveFolder, type DriveTree, deepCount, folderOfItem, itemsIn } from "./drive-tree";
import type { LibraryFilter, LibraryItem } from "./types";
import { size, visible } from "./words";

/** A filter other than All, or any words typed, turns the folder view into one flat list across every folder. */
export const flatMode = (filter: LibraryFilter, query: string): boolean => filter !== "all" || query.trim() !== "";

export type Listing = { folders: DriveFolder[]; items: LibraryItem[]; flat: boolean };

export function listing(tree: DriveTree, items: readonly LibraryItem[], cwd: string | null, filter: LibraryFilter, query: string): Listing {
  if (flatMode(filter, query)) return { folders: [], items: visible(items, filter, query), flat: true };
  return { folders: tree.kids(cwd), items: itemsIn(items, cwd), flat: false };
}

/** The folder above `cwd`, `null` for the top. */
export const parentOf = (tree: DriveTree, cwd: string | null): string | null => tree.node(cwd)?.parent ?? null;

/** What the back button says: the folder above, "Drive" at the top level (Files names where back goes). */
export const backLabel = (tree: DriveTree, cwd: string | null): string => tree.node(parentOf(tree, cwd))?.name ?? t`Drive`;

/** The path under the title, each step something to tap: the Drive, then each folder down to `cwd`. */
export function crumbs(tree: DriveTree, cwd: string | null): { id: string | null; label: string }[] {
  return [{ id: null, label: t`Drive` }, ...tree.path(cwd).map((f) => ({ id: f.id, label: f.name }))];
}

export type Crumb = { id: string | null; label: string };
export type FitCrumbs = { head: Crumb[]; hidden: Crumb[]; tail: Crumb[] };

/** About how wide a crumb draws (headline text, its padding and the chevron before it): enough to decide what to fold, not to lay out. */
export const crumbWidth = (label: string, first: boolean): number => Math.min(label.length, 24) * 9.5 + 16 + (first ? 0 : 21);

/**
 * The crumbs that fit in `width`, as Finder and Drive do it: the Drive and the folder you are in always show; when space is short the middle levels
 * fold into one "…" (`hidden`), the nearest folders above the current one kept longest.
 */
export function fitCrumbs(steps: readonly Crumb[], width: number): FitCrumbs {
  const [first, ...rest] = steps;
  if (rest.length === 0) return { head: [first], hidden: [], tail: [] };
  const last = rest[rest.length - 1];
  const dots = 40;
  let tail: Crumb[] = [last];
  const used = () => crumbWidth(first.label, true) + tail.reduce((n, c) => n + crumbWidth(c.label, false), 0);
  const middle = rest.slice(0, -1);
  if (used() + middle.reduce((n, c) => n + crumbWidth(c.label, false), 0) <= width) return { head: [first], hidden: [], tail: [...middle, last] };
  for (let i = middle.length - 1; i >= 0; i--) {
    if (used() + dots + crumbWidth(middle[i].label, false) > width) break;
    tail = [middle[i], ...tail];
  }
  return { head: [first], hidden: middle.slice(0, middle.length - (tail.length - 1)), tail };
}

/** A path as one line ("Drive › Trips › Montreal 2026"), for a screen reader and the details. */
export const pathWords = (tree: DriveTree, cwd: string | null): string =>
  crumbs(tree, cwd)
    .map((c) => c.label)
    .join(" › ");

/** Where a stored file lives, in the words the details use: "Drive › Trips › Montreal", never the raw path. */
export const whereWords = (tree: DriveTree, item: LibraryItem): string => pathWords(tree, folderOfItem(item));

export type StepPlan = { how: "pop"; count: number } | { how: "push" } | { how: "replace" };

/**
 * How a move from folder `from` to `to` goes through the screen stack, where `stack` is each Drive screen's folder, top of the stack last (the one
 * showing is `from`). Going down is a push, so the system Back (the web's history, the iOS edge swipe, Android's Back) steps up one folder; going up to a
 * folder that is already below is a pop; one that is not (a deep link into a folder) replaces the screen, so Back does not walk down again.
 */
export function stepPlan(tree: DriveTree, stack: readonly (string | null)[], from: string | null, to: string | null): StepPlan {
  const at = stack.lastIndexOf(to);
  if (at >= 0 && at < stack.length - 1) return { how: "pop", count: stack.length - 1 - at };
  const above = to === null || tree.inside(from ?? "", to);
  return { how: above && to !== from ? "replace" : "push" };
}

/** The sheets over the Drive: what to add (upload, photo, folder), details of one thing, move some, name a new folder, rename one, ask before deleting folders. */
export type DriveSheet =
  | { kind: "details"; id: string }
  | { kind: "move"; ids: readonly string[] }
  | { kind: "add" }
  | { kind: "new" }
  | { kind: "rename"; id: string }
  | { kind: "forever"; ids: readonly string[] };

/** The route's params this state reads (the Library's own are in ./screen.ts). */
export type DriveParams = { folder?: string; select?: string; selecting?: string; sheet?: string };

/** Dev only: `?sheet=` opens a sheet on the first thing in `?select=` (or, for a new folder, none). */
export function devSheet(params: DriveParams): DriveSheet | null {
  const ids = idsOf(params.select);
  switch (params.sheet) {
    case "add":
      return { kind: "add" };
    case "new":
      return { kind: "new" };
    case "move":
      return ids.length ? { kind: "move", ids } : null;
    case "details":
      return ids.length ? { kind: "details", id: ids[0] } : null;
    case "rename":
      return ids.length ? { kind: "rename", id: ids[0] } : null;
    default:
      return null;
  }
}

/** The things named, with `id` added or taken away. */
export const toggled = (ids: readonly string[], id: string): string[] => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);

/** `?select=a,b` as ids. */
export const idsOf = (param: string | undefined): string[] => (param ? param.split(",").filter(Boolean) : []);

export const itemsWord = (n: number) => plural(n, { one: "# item", other: "# items" });
export const foldersWord = (n: number) => plural(n, { one: "# folder", other: "# folders" });
export const filesWord = (n: number) => plural(n, { one: "# file", other: "# files" });

/** A folder's line: "2 folders, 6 items", "3 items", "Empty". What is directly in it. */
export function folderWords(tree: DriveTree, items: readonly LibraryItem[], id: string): string {
  const kids = tree.kids(id).length;
  const files = itemsIn(items, id).length;
  if (kids === 0 && files === 0) return t`Empty`;
  return [kids > 0 ? foldersWord(kids) : "", files > 0 ? itemsWord(files) : ""].filter(Boolean).join(", ");
}

/** What a folder's face draws: the newest four things anywhere inside it (a folder of folders shows what is below). */
export function faceItems(tree: DriveTree, items: readonly LibraryItem[], id: string, n = 4): LibraryItem[] {
  const ids = new Set([id, ...tree.below(id)]);
  return items
    .filter((i) => {
      const f = folderOfItem(i);
      return f !== null && ids.has(f);
    })
    .sort((a, b) => b.addedAt - a.addedAt)
    .slice(0, n);
}

// ───────────────────────────────────────────────────────────────────────────── the Move picker

/** The picker opens on the folder the things are in now, every time (Finder's and Drive's Move): "Move here" then names the folder it shows. */
export const pickerStart = (tree: DriveTree, from: string | null): string | null => (tree.node(from) ? from : null);

/** A tap on a folder of the picker goes into it, a leaf too, so the folder shown is always the one "Move here" moves into; a folder that cannot take the things is not entered. */
export const pickerOpens = (row: PickerRow): boolean => !row.blocked;

export type PickerRow = {
  folder: DriveFolder;
  /** Where the things are now. */
  here: boolean;
  /** A folder that is one of the things, or is under one: it cannot take them. */
  blocked: boolean;
  /** Folders inside it, so a tap goes in. */
  deeper: boolean;
  files: number;
  /** What is directly in it, as the Drive's own row says it: "1 folder, 1 item", "Empty". */
  words: string;
};

export function pickerRows(tree: DriveTree, items: readonly LibraryItem[], ids: readonly string[], at: string | null, from: string | null): PickerRow[] {
  return tree.kids(at).map((folder) => ({
    folder,
    here: folder.id === from,
    blocked: !canMoveInto(tree, ids, folder.id),
    deeper: tree.kids(folder.id).length > 0,
    files: deepCount(tree, items, folder.id).files,
    words: folderWords(tree, items, folder.id),
  }));
}

/** The picker's main button for the folder it is showing: its words, and whether it does anything. */
export function moveHere(tree: DriveTree, items: readonly LibraryItem[], ids: readonly string[], at: string | null): { label: string; ok: boolean } {
  if (!canMoveInto(tree, ids, at)) return { label: t`Can’t move here`, ok: false };
  if (alreadyIn(tree, items, ids, at)) return { label: t`Already here`, ok: false };
  return { label: t`Move here`, ok: true };
}

/** Where a set of things sits now: the one folder they are all in, else `null` (the top) — the picker's "where it is now". */
export function whereNow(tree: DriveTree, items: readonly LibraryItem[], ids: readonly string[]): string | null {
  const where = (id: string): string | null => (tree.node(id) ? parentOf(tree, id) : folderOfItem(items.find((i) => i.id === id) ?? ({} as LibraryItem)));
  const first = ids.length ? where(ids[0]) : null;
  return ids.every((id) => where(id) === first) ? first : null;
}

// ───────────────────────────────────────────────────────────────────────────── delete

export type DeleteAsk = { title: string; body: string; confirm: string };

/** Everything a delete of these folders takes: the folders and files under them, all levels, each counted once. */
export function deepOf(tree: DriveTree, items: readonly LibraryItem[], ids: readonly string[]): { folders: number; files: number; bytes: number } {
  const gone = new Set<string>();
  for (const id of ids) if (tree.node(id)) for (const f of [id, ...tree.below(id)]) gone.add(f);
  let files = 0;
  let bytes = 0;
  for (const i of items) {
    const f = folderOfItem(i);
    if ((f !== null && gone.has(f)) || ids.includes(i.id)) {
      files += 1;
      if (i.kind !== "link") bytes += i.file.bytes;
    }
  }
  const named = ids.filter((id) => tree.node(id)).length;
  return { folders: gone.size - named, files, bytes };
}

/** What to ask before deleting these: nothing for files alone (they go with an Undo), the counts for a folder. */
export function deleteAsk(tree: DriveTree, items: readonly LibraryItem[], ids: readonly string[]): DeleteAsk | null {
  const folders = ids.filter((id) => tree.node(id));
  if (folders.length === 0) return null;
  const inside = deepOf(tree, items, ids);
  const nf = foldersWord(inside.folders);
  const nfi = filesWord(inside.files);
  const what = inside.folders > 0 && inside.files > 0 ? t`${nf} and ${nfi}` : inside.folders > 0 ? nf : inside.files > 0 ? nfi : "";
  const weight = inside.files > 0 ? ` (${size(inside.bytes)})` : "";
  const had = `${what}${weight}`;
  const solo = ids.length === 1 ? tree.node(ids[0])?.name : undefined;
  if (solo !== undefined) {
    return { title: t`Delete ${solo}?`, body: what ? t`It has ${had}. You can undo this for a few seconds.` : t`It’s empty.`, confirm: t`Delete` };
  }
  return {
    title: plural(ids.length, { one: "Delete # item?", other: "Delete # items?" }),
    body: what ? t`Folders go with what is in them: ${had}. You can undo this for a few seconds.` : t`The folders are empty.`,
    confirm: t`Delete`,
  };
}

/** What can be moved or renamed: a file your Sylo keeps for the person (the sample build lets every sample be). A document your Sylo wrote and a link cannot. */
export const movable = (item: LibraryItem, sample: boolean): boolean => sample || item.remote?.kind === "file";

/**
 * The arrow keys in the grid, where the folders and the files are two bands of `cols` columns (the folders first): the index `dir` rows away from `at` in the
 * list of folders then files (`folders` of `total`), keeping the column; down from the last row of folders lands on the first row of files, and up the other way.
 */
export function gridStep(folders: number, total: number, cols: number, at: number, dir: -1 | 1): number {
  const inFolders = at < folders;
  const start = inFolders ? 0 : folders;
  const len = inFolders ? folders : total - folders;
  const pos = at - start;
  const col = pos % cols;
  const to = pos + dir * cols;
  if (to >= 0 && to < len) return start + to;
  if (dir > 0) {
    // a short last row: down goes to its last one
    if (pos < Math.floor((len - 1) / cols) * cols) return start + len - 1;
    return inFolders && total > folders ? folders + Math.min(col, total - folders - 1) : at;
  }
  if (!inFolders && folders > 0) {
    const last = folders - 1;
    return Math.min(Math.floor(last / cols) * cols + col, last);
  }
  return at;
}

/** "lib-<id>": the tile's DOM id (keyboard focus, drag out). */
export const domId = (id: string) => `lib-${id}`;
/** A tile of the grid: the controls whose Enter, Space and arrows the grid's own key handler takes (every other control inside the Library keeps its keys). */
export const isTile = (control: KeyElement): boolean => control.id?.startsWith("lib-") === true;
