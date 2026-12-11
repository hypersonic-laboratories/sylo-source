/**
 * Trash, as the Drive's screens say it: how long each item has left ("Deleted in 12 days"), what a Move to Trash says, and the Trash screen's empty state.
 * Pure; ./TrashScreen.tsx draws them and ./library-store.ts keeps the list.
 *
 *   daysLeft(trashedAt, now)      // whole days before it is deleted for good, 0 on the last day
 *   leavesWords(trashedAt, now)   // "Deleted in 12 days" · "Deleted today" on the last day
 *   trashedLine(names)            // "“Montreal receipts” moved to Trash" · "3 items moved to Trash"
 *   deleteKind(ids, isDocument, docTrash) // "trash" · "forever" (documents your Sylo wrote, where they have no Trash) · "both"
 *   deleteAct(kind)               // the delete's label and glyph: "Move to Trash" · "Delete forever" · "Delete"
 *   moreHint(kind)                // the "More actions" hint over one item: "Open, move, rename, details, Delete forever" for a document
 *   deleteHint(kind, count, name) // what a screen reader hears it does: "Moves “Notes” to Trash (Delete key)" · "Deletes “Notes” forever (Delete key)"
 */

import { plural, t } from "@lingui/core/macro";
import { TRASH_DAYS } from "@sylo/protocol/client/files";
import type { TrashFolder } from "./library-store";
import type { LibraryItem } from "./types";

const DAY_MS = 86_400_000;

/** Whole days left before an item trashed at `trashedAt` (ms) is deleted for good; 1 on the last day, never below 1 until it is due (a freshly trashed item has the full 30). */
export function daysLeft(trashedAt: number, now: number): number {
  const left = trashedAt + TRASH_DAYS * DAY_MS - now;
  return Math.max(0, Math.ceil(left / DAY_MS));
}

/** "Deleted in 30 days" when it has just been trashed, counting down; "Deleted today" on the last day. */
export function leavesWords(trashedAt: number, now: number): string {
  const days = daysLeft(trashedAt, now);
  if (days <= 1) return t`Deleted today`;
  return t`Deleted in ${days} days`;
}

/** What the Undo toast says after a Move to Trash: one item by its name, several by their number. */
export function trashedLine(names: readonly string[]): string {
  if (names.length === 1) {
    const name = names[0];
    return t`“${name}” moved to Trash`;
  }
  const count = names.length;
  return plural(count, { one: "# item moved to Trash", other: "# items moved to Trash" });
}

/** What a delete of `ids` does: every one goes to Trash, every one is a document your Sylo wrote and goes for good (where documents have no Trash), or both. */
export type DeleteKind = "trash" | "forever" | "both";

/** The kind of delete, by the same test the delete itself goes by (`useDriveActions().remove`), so what the button says is what it does. */
export function deleteKind(ids: readonly string[], isDocument: (id: string) => boolean, docTrash = false): DeleteKind {
  // with `doc_trash` a document goes to Trash like a file, so every delete is a Move to Trash
  if (docTrash) return "trash";
  const documents = ids.filter(isDocument).length;
  if (documents === 0) return "trash";
  return documents === ids.length ? "forever" : "both";
}

/** The delete's words and glyph: a mix reads "Delete", as its files go to Trash and the sheet that follows asks before the documents go for good. */
export function deleteAct(kind: DeleteKind): { label: string; ios: string; web: string } {
  if (kind === "forever") return { label: t`Delete forever`, ios: "trash", web: "delete_forever" };
  if (kind === "both") return { label: t`Delete`, ios: "trash", web: "delete" };
  return { label: t`Move to Trash`, ios: "trash", web: "delete" };
}

/** What the wide web's delete button tells a screen reader it does, for one item by its name or several by their number. */
export function deleteHint(kind: DeleteKind, count: number, firstTitle: string): string {
  if (kind === "both") return t`Files go to Trash; documents are deleted forever (Delete key)`;
  if (kind === "forever") return count === 1 ? t`Deletes ${firstTitle} forever (Delete key)` : t`Deletes ${count} documents forever (Delete key)`;
  return count === 1 ? t`Moves ${firstTitle} to Trash (Delete key)` : t`Moves ${count} items to Trash (Delete key)`;
}

/** What the wide web's "More actions" button over one item tells a screen reader its menu holds, its delete named as `deleteAct` names it. */
export function moreHint(kind: DeleteKind): string {
  return kind === "forever" ? t`Open, move, rename, details, Delete forever` : t`Open, move, rename, details, Move to Trash`;
}

/** The Trash screen's empty state: the title and the line under it. */
export function emptyTrashWords() {
  const days = TRASH_DAYS;
  return { title: t`Nothing in Trash`, line: t`Items in Trash are deleted for good after ${days} days.` };
}

export type Root = { kind: "file"; id: string; trashed: number; item: LibraryItem } | { kind: "folder"; id: string; trashed: number; folder: TrashFolder };

/** The roots of the Trash in the order they were trashed, newest first. */
export function rootsOf(files: readonly LibraryItem[], folders: readonly TrashFolder[]): Root[] {
  const roots: Root[] = [
    ...files.map((item): Root => ({ kind: "file", id: item.id, trashed: item.trashedAt ?? 0, item })),
    ...folders.map((folder): Root => ({ kind: "folder", id: folder.id, trashed: folder.trashed, folder })),
  ];
  return roots.sort((a, b) => b.trashed - a.trashed);
}

/** What the Trash screen shows before it has a list: bones while the first read is on its way, an error once it got no answer, else the list (or its empty state). */
export function trashPhase(trash: { read: boolean; failed: boolean }): "loading" | "failed" | "ready" {
  if (trash.read) return "ready";
  return trash.failed ? "failed" : "loading";
}

/** The Trash screen's words when the first read got no answer. */
export function trashFailedWords() {
  return { title: t`Trash didn’t load`, line: t`Check your connection, then try again.`, retry: t`Try again` };
}

/** What a long press on a Trash row picks: the row joins the selection (never leaves it), so Select opens with the pressed row picked, not empty. */
export const pickedByLongPress = (selected: readonly string[], id: string): readonly string[] => (selected.includes(id) ? selected : [...selected, id]);
