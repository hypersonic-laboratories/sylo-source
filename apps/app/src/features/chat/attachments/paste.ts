/**
 * Pictures and files that reach the composer by the clipboard or a drag, on the web: what a paste or a drop carries is read here, in plain
 * functions that know nothing of the page, and `listenForFiles` hangs them on one element. What they find goes to staging as the "+" would have
 * given it (./pick.ts, ./take.ts), so a pasted picture is a chip like any other: a thumbnail, an x, a tap to open it, and the same way into the bubble.
 *
 * A paste with no file in it is left alone: the browser puts its text in the field as it always did.
 */

import { t } from "@lingui/core/macro";
import { kindOfType, NOTHING, type PickResult } from "./pick-types";
import type { Picked } from "./staging";

/** The part of a DataTransfer this reads: what a clipboard event and a drop both hand over. */
export type Carried = {
  readonly files?: ArrayLike<File> | null;
  readonly items?: ArrayLike<{ readonly kind: string; getAsFile(): File | null }> | null;
  readonly types?: ArrayLike<string> | null;
  getData?(type: string): string;
};

/** A picture's extension from its type: "image/jpeg" is ".jpg", the rest are the type's own word. */
const extensionOf = (type: string): string => {
  const kind = /^image\/([a-z0-9]+)/i.exec(type)?.[1]?.toLowerCase();
  return kind === "jpeg" ? "jpg" : (kind ?? "png");
};

/** Everything chosen, pasted or dropped is handed on: staging keeps what fits and counts the rest, so the person is told what was left out. */
export function fromFiles(files: readonly File[]): PickResult {
  const result: Picked[] = files.map((file) => {
    const kind = kindOfType(file.type, file.name);
    return { name: file.name, mime: file.type, size: file.size, kind, source: file, ...(kind === "image" ? { preview: URL.createObjectURL(file) } : {}) };
  });
  return result.length === 0 ? NOTHING : { picked: result };
}

/** The files a clipboard or a drag carries. Browsers list a file in `files`, in `items`, or both: `files` is read first, so none is counted twice. */
export function filesIn(data: Carried | null | undefined): File[] {
  if (!data) return [];
  const listed = Array.from(data.files ?? []);
  if (listed.length > 0) return listed;
  const found: File[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file) found.push(file);
  }
  return found;
}

/**
 * The files a paste means to attach. Cells copied from a spreadsheet arrive as a table of text and a picture of it: the words win there, as
 * they do in every chat app, so the table lands in the field and not as a screenshot.
 */
export function pastedFiles(data: Carried | null | undefined): File[] {
  const files = filesIn(data);
  if (files.length === 0 || !data?.getData) return files;
  const table = /<(table|tr|td)[\s>]/i.test(data.getData("text/html") || "");
  return table && (data.getData("text/plain") || "").trim() !== "" ? [] : files;
}

/** A picture off the clipboard has the name "image.png" or none at all. Those are named for what they are, numbered when there are several. */
export function namePasted(files: readonly File[]): File[] {
  const bare = (file: File) => file.type.startsWith("image/") && /^(image|blob|)(\.[a-z0-9]+)?$/i.test(file.name);
  const count = files.filter(bare).length;
  let n = 0;
  return files.map((file) => {
    if (!bare(file)) return file;
    n += 1;
    return new File([file], `${count > 1 ? t`Pasted image ${n}` : t`Pasted image`}.${extensionOf(file.type)}`, {
      type: file.type,
      lastModified: file.lastModified,
    });
  });
}

/** Whether a drag in progress carries files (a drag of text or a link is not for the composer). */
export function dragCarriesFiles(data: Carried | null | undefined): boolean {
  return Array.from(data?.types ?? []).includes("Files");
}

type ClipEvent = Event & { clipboardData?: Carried | null };
type DragEvent_ = Event & { dataTransfer?: Carried | null };

/**
 * Takes what is pasted on, or dropped on, `target`. Returns the way to stop. `take` says which it listens for: the composer's column takes pastes
 * (a paste in its field bubbles up to it), the chat page takes drops (a drop anywhere on it is the composer's, not the browser's: left alone the
 * browser would open the dropped file in place of the page). Only an event that carries files is claimed; every other paste and drag goes on as
 * the browser has it.
 */
export function listenForFiles(target: EventTarget, onFiles: (files: File[], event: Event) => void, take: "paste" | "drop" | "both" = "both"): () => void {
  const onPaste = (event: Event) => {
    const files = pastedFiles((event as ClipEvent).clipboardData);
    if (files.length === 0) return;
    event.preventDefault();
    onFiles(namePasted(files), event);
  };
  const onDragOver = (event: Event) => {
    if (!dragCarriesFiles((event as DragEvent_).dataTransfer)) return;
    // a page refuses a drop unless the drag over it is cancelled
    event.preventDefault();
  };
  const onDrop = (event: Event) => {
    const files = filesIn((event as DragEvent_).dataTransfer);
    if (files.length === 0) return;
    event.preventDefault();
    onFiles(files, event);
  };
  const pastes = take !== "drop";
  const drops = take !== "paste";
  if (pastes) target.addEventListener("paste", onPaste);
  if (drops) {
    target.addEventListener("dragover", onDragOver);
    target.addEventListener("drop", onDrop);
  }
  return () => {
    if (pastes) target.removeEventListener("paste", onPaste);
    if (drops) {
      target.removeEventListener("dragover", onDragOver);
      target.removeEventListener("drop", onDrop);
    }
  };
}
