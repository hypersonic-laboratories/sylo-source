/**
 * What the full-screen preview needs beyond the item: the files beside it in its folder (to swipe between, "3 of 12 in Receipts"), the overall words of an upload
 * and the facts the Details sheet lists. Pure; ./FilePreview.tsx draws them.
 */

import { t } from "@lingui/core/macro";
import { type DetailRow, detailRows } from "./details";
import { type DriveTree, folderOfItem, itemsIn } from "./drive-tree";
import type { LibraryItem } from "./types";

export type Siblings = {
  /** 1-based place among the files of its folder. */
  at: number;
  count: number;
  prev?: string;
  next?: string;
  folder: string | null;
};

/** The item's place among the items of its own folder, in the Drive's order (what the grid shows). */
export function siblings(items: readonly LibraryItem[], item: LibraryItem): Siblings {
  const folder = folderOfItem(item);
  const here = itemsIn(items, folder).filter((i) => i.remote?.app === item.remote?.app);
  const index = here.findIndex((i) => i.id === item.id);
  if (index < 0) return { at: 1, count: 1, folder };
  return { at: index + 1, count: here.length, prev: here[index - 1]?.id, next: here[index + 1]?.id, folder };
}

/** "3 of 12 in Receipts" (the top level is "in Drive"). */
export function placeWords(s: Siblings, tree: DriveTree): string {
  const name = tree.node(s.folder)?.name ?? t`Drive`;
  const { at, count } = s;
  return t`${at} of ${count} in ${name}`;
}

/** The facts the Details sheet and panel list: the Drive's, then who can open it (nobody else, a file in the Drive is sealed to the person and their Sylo). */
export function previewRows(item: LibraryItem, tree: DriveTree, now: number, deviceName?: (id: string) => string | undefined): DetailRow[] {
  return [...detailRows(item, tree, now, deviceName), { label: t`Who has access`, value: t`Only you, and your Sylo` }];
}

/** Which way a finished horizontal drag steps (a swipe left shows the next file); a short or mostly vertical drag, or any drag while a picture is zoomed in, steps nowhere. */
export function swipeStep(dx: number, dy: number, vx = 0, zoomed = false): -1 | 0 | 1 {
  // a finger on a zoomed picture moves the picture
  if (zoomed) return 0;
  if (Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
  const far = Math.abs(dx) > 60 || Math.abs(vx) > 600;
  if (!far) return 0;
  return dx < 0 ? 1 : -1;
}

/** The top bar's tools, the title and the page dots hide after a tap on the stage; Close never does, and everything shows while a sheet or the Details panel is open. */
export function chromeParts(hiddenByTap: boolean, sheetOpen: boolean): { close: boolean; rest: boolean } {
  return { close: true, rest: sheetOpen || !hiddenByTap };
}

/** A picture or a video is shown on the dark stage itself; only paper kinds (PDF, words, a letter, a link, a mail) sit on a card. The one place the choice is made. */
export function frameOf(item: LibraryItem): "stage" | "card" {
  if (item.kind === "photo") return "stage";
  if (item.kind === "document" && /^(image|video)\//.test(item.file.mime)) return "stage";
  return "card";
}

/** A video's own touches (play, its controls, the seek bar) belong to the player: the stage's tap and swipe wait for its native gesture to fail. */
export function stageGestures(frame: "stage" | "card", mime: string): { yieldToPlayer: boolean } {
  return { yieldToPlayer: frame === "stage" && /^video\//.test(mime) };
}

export type MoreAction = "details" | "music" | "trash" | "restore" | "forever";

/**
 * What the preview's More menu holds: Details, then what the file can be done to. A file in the Drive moves to Trash (a plain tap, it can be undone); one in Trash
 * is restored or deleted for good (that one holds). Where the session can't write (a browser's companion) only Details. What an app keeps has no Trash, so only Details; what
 * your Sylo wrote moves to Trash where the connection said `doc_trash`, and has only Details elsewhere.
 */
export function moreActions(item: Pick<LibraryItem, "trashedAt" | "remote">, writable = true, music = false, docTrash = false): readonly MoreAction[] {
  if (!writable) return ["details"];
  if (item.trashedAt !== undefined) return ["details", "restore", "forever"];
  // a document your Sylo wrote goes to Trash like a file where the connection said `doc_trash`
  if (item.remote?.kind === "document") return docTrash ? ["details", "trash"] : ["details"];
  if (item.remote?.kind !== "file" || item.remote.app !== undefined) return ["details"];
  return music ? ["details", "music", "trash"] : ["details", "trash"];
}

/** Whether a file can join Music from the preview: an audio file of the person's own Drive, not in Trash. */
export function isSong(item: LibraryItem): boolean {
  return (
    item.kind !== "link" && item.trashedAt === undefined && item.remote?.kind === "file" && item.remote.app === undefined && item.file.mime.startsWith("audio/")
  );
}

/** The most of an audio file a preview holds whole (a blob on the web, a base64 address on a phone), as a video's. */
export const AUDIO_PREVIEW_MAX_BYTES = 12_000_000;

/** Whether a stored file is drawn with the chat's own audio player: any `audio/*` file within what is held whole, at reading size (the folded pane draws no player). */
export function drawsAudio(mime: string, bytes: number, compact: boolean): boolean {
  return /^audio\//.test(mime) && bytes <= AUDIO_PREVIEW_MAX_BYTES && !compact;
}
