/**
 * The facts the Details sheet and pane list for a file or a folder: only what is known (a picture's pixels and date taken, a PDF's pages, the device an
 * upload came from), never a placeholder. Pure; the views draw the rows, and a `where` row opens that folder.
 */

import { t } from "@lingui/core/macro";
import { deepOf, filesWord, foldersWord, pathWords } from "./drive-nav";
import { type DriveFolder, type DriveTree, folderOfItem } from "./drive-tree";
import type { LibraryItem } from "./types";
import { added, kindWord, size, sizeOf } from "./words";

export type DetailRow = {
  label: string;
  value: string;
  /** A row that takes the person somewhere: the folder it names (`null`: the Drive's top). */
  goes?: { folder: string | null };
};

const NB = " ";

/** Where an item came from, in one line; an upload names the device when it can, else "another device". */
export function fromLine(item: LibraryItem, deviceName?: (id: string) => string | undefined): string {
  const src = item.source;
  if (item.kind !== "link" && item.file.device !== undefined && src.kind === "stored") {
    const name = deviceName?.(item.file.device);
    return name ? t`Uploaded from ${name}` : t`Uploaded from another device`;
  }
  if (src.kind === "errand") {
    const errand = src.errand;
    return t`Your Sylo, for “${errand}”`;
  }
  if (src.kind === "chat") {
    const quote = src.quote.length > 38 ? `${src.quote.slice(0, 38)}…` : src.quote;
    return t`Chat: “${quote}”`;
  }
  return src.line;
}

export function detailRows(item: LibraryItem, tree: DriveTree, now: number, deviceName?: (id: string) => string | undefined): DetailRow[] {
  const folder = folderOfItem(item);
  const file = item.kind === "link" ? undefined : item.file;
  const rows: DetailRow[] = [{ label: t`Kind`, value: kindWord(item) }];
  if (item.kind === "link") rows.push({ label: t`Address`, value: item.link.url });
  if (file) rows.push({ label: t`Size`, value: sizeOf(file.bytes) });
  const px = file?.px ?? (item.kind === "photo" ? { w: item.photo.width, h: item.photo.height } : undefined);
  if (px) rows.push({ label: t`Dimensions`, value: `${px.w}${NB}×${NB}${px.h}` });
  const pages = file?.pages ?? (item.kind === "document" && item.document.format === "PDF" && item.document.pages > 0 ? item.document.pages : undefined);
  if (pages !== undefined) rows.push({ label: t`Pages`, value: String(pages) });
  rows.push({ label: t`Where`, value: pathWords(tree, folder), goes: { folder } });
  rows.push({ label: t`Added`, value: added(item.addedAt, now) });
  if (file?.changed !== undefined) rows.push({ label: t`Changed`, value: added(file.changed, now) });
  if (file?.taken !== undefined) rows.push({ label: t`Date taken`, value: added(file.taken, now) });
  rows.push({ label: t({ message: "From", context: "where a file came from" }), value: fromLine(item, deviceName) });
  if (file?.waiting) rows.push({ label: t`Status`, value: t`Waiting to be stored` });
  return rows;
}

/** A folder's facts: what it holds (all levels), where it is, when it was made and last changed. */
export function folderRows(folder: DriveFolder, tree: DriveTree, items: readonly LibraryItem[], now: number): DetailRow[] {
  const inside = deepOf(tree, items, [folder.id]);
  const holds = [inside.folders > 0 ? foldersWord(inside.folders) : "", inside.files > 0 ? filesWord(inside.files) : ""].filter(Boolean).join(", ");
  const rows: DetailRow[] = [{ label: t`Kind`, value: t`Folder` }];
  rows.push({ label: t`Holds`, value: holds ? (inside.files > 0 ? `${holds} (${size(inside.bytes)})` : holds) : t`Nothing yet` });
  rows.push({ label: t`Where`, value: pathWords(tree, folder.parent ?? null), goes: { folder: folder.parent ?? null } });
  if (folder.at !== undefined) rows.push({ label: t`Added`, value: added(folder.at, now) });
  if (folder.changed !== undefined) rows.push({ label: t`Changed`, value: added(folder.changed, now) });
  return rows;
}
