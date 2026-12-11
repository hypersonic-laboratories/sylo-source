/** What a bubble draws of a message's attachments, and how the picture viewer moves: plain functions, so the screens only draw. */

import { plural, t } from "@lingui/core/macro";
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { kindName, kindWord, sizeWords } from "./limits";

/** The widest a message's pictures draw, and the tallest a single one does. */
export const PICTURES_W = 240;
export const SINGLE_MAX_H = 300;
/** The width of a gallery's grid (what a SendUserFile call handed over): three square tiles to a row, larger than the tiles of a bubble. */
export const GALLERY_W = 336;
export const TILE_GAP = 4;
/** The longest a single picture's tile is for its width, either way: a long screenshot or a panorama is cropped to this, never a sliver. */
export const SINGLE_MAX_RATIO = 4;

export type Split = { pictures: AttachmentRef[]; files: AttachmentRef[] };

/** The pictures and the files of a message, each in the order they were sent. */
export function splitRefs(refs: readonly AttachmentRef[]): Split {
  return { pictures: refs.filter((ref) => ref.kind === "image"), files: refs.filter((ref) => ref.kind !== "image") };
}

/** A coding session's bubble draws its pictures as thumbnails: one fits a box this size (whole, never cropped), several are squares this wide. */
export const THUMB_BOX = 144;
export const THUMB_SQUARE = 84;

/** A thumbnail's size for a picture of this shape: whole, its long side at most {@link THUMB_BOX}. */
export function thumbSize(w: number, h: number): { width: number; height: number } {
  const ratio = Math.min(SINGLE_MAX_RATIO, Math.max(1 / SINGLE_MAX_RATIO, h / w));
  return ratio > 1 ? { width: Math.round(THUMB_BOX / ratio), height: THUMB_BOX } : { width: THUMB_BOX, height: Math.round(THUMB_BOX * ratio) };
}

export type PictureTile = { ref: AttachmentRef; width: number; height: number };

/**
 * How a message's pictures lie: one keeps its shape up to 240 wide (no longer than four times its width either way, the rest cropped); two
 * or four make two columns, three, five and six three; each tile is square. `threeUp` (a gallery) makes every group of two or more three to a row, at {@link GALLERY_W}.
 */
export function pictureLayout(pictures: readonly AttachmentRef[], threeUp = false, thumbs = false): { columns: number; tiles: PictureTile[] } {
  if (thumbs) {
    if (pictures.length === 1) {
      const [ref] = pictures;
      if (ref === undefined) return { columns: 1, tiles: [] };
      // a picture whose shape is not known yet (just sent from here) is held in a 4:3 box and drawn whole in it
      const known = ref.w !== undefined && ref.h !== undefined && ref.w > 0 && ref.h > 0;
      const shape = known ? (ref.h ?? 1) / (ref.w ?? 1) : 0.75;
      const ratio = Math.min(SINGLE_MAX_RATIO, Math.max(1 / SINGLE_MAX_RATIO, shape));
      return { columns: 1, tiles: [{ ref, ...thumbSize(1, ratio) }] };
    }
    return { columns: Math.min(3, pictures.length), tiles: pictures.map((ref) => ({ ref, width: THUMB_SQUARE, height: THUMB_SQUARE })) };
  }
  if (pictures.length === 1) {
    const [ref] = pictures;
    if (ref === undefined) return { columns: 1, tiles: [] };
    const shape = ref.w !== undefined && ref.h !== undefined && ref.w > 0 && ref.h > 0 ? ref.h / ref.w : 0.75;
    const ratio = Math.min(SINGLE_MAX_RATIO, Math.max(1 / SINGLE_MAX_RATIO, shape));
    let width = Math.min(PICTURES_W, ref.w ?? PICTURES_W);
    let height = width * ratio;
    if (height > SINGLE_MAX_H) {
      height = SINGLE_MAX_H;
      width = height / ratio;
    }
    return { columns: 1, tiles: [{ ref, width: Math.round(width), height: Math.round(height) }] };
  }
  // a gallery is three to a row whatever their number; a message's own pictures make two columns of two or four
  const columns = !threeUp && (pictures.length === 2 || pictures.length === 4) ? 2 : 3;
  const side = Math.floor(((threeUp ? GALLERY_W : PICTURES_W) - TILE_GAP * (columns - 1)) / columns);
  return { columns, tiles: pictures.map((ref) => ({ ref, width: side, height: side })) };
}

export type FileCard = { name: string; word: string; detail: string };

/** A file's card: its name, and "PDF · 3.4 MB" (with its pages when it has them). */
export function fileCard(ref: AttachmentRef): FileCard {
  const word = kindName(kindWord(ref.name, ref.mime));
  const size = sizeWords(ref.size);
  if (ref.pages === undefined) return { name: ref.name, word, detail: t`${word} · ${size}` };
  const detail = plural(ref.pages, { one: `${word} · ${size} · # page`, other: `${word} · ${size} · # pages` });
  return { name: ref.name, word, detail };
}

/** What a screen reader says of one attachment. */
export function attachmentLabel(ref: AttachmentRef): string {
  const { name } = ref;
  if (ref.kind === "image") return t`Photo, ${name}`;
  const word = fileCard(ref).word;
  const size = sizeWords(ref.size);
  return t`${word}, ${name}, ${size}`;
}

/** The line a tile or card shows when the attachment can't be drawn, by how your Sylo answered. */
export function missingWords(status: "gone" | "unavailable" | "failed", words?: string): string {
  return status === "gone" ? t`No longer available` : status === "unavailable" ? (words ?? t`No preview`) : t`Couldn’t load`;
}

/** What a tile or the viewer says of a picture that did not load, where a tap asks for it again. */
export const retryWords = () => t`Couldn’t load. Tap to try again`;

/** The words a file's reader shows when there is nothing to read. */
export function noTextWords(status: "gone" | "unavailable" | "failed"): string {
  return status === "gone" ? t`No longer available` : status === "failed" ? t`Couldn’t open it` : t`No text to show`;
}

/** Which picture the viewer opens on, and how many there are. */
export function startIndex(pictures: readonly { id: string }[], id: string): number {
  return Math.max(
    0,
    pictures.findIndex((each) => each.id === id),
  );
}

/** The picture after a step left or right, held at the ends. */
export function stepIndex(index: number, count: number, step: -1 | 1): number {
  return Math.min(Math.max(0, count - 1), Math.max(0, index + step));
}

/** The page a horizontal scroll offset has settled on. */
export function pageAt(offset: number, width: number, count: number): number {
  return width <= 0 ? 0 : Math.min(Math.max(0, count - 1), Math.max(0, Math.round(offset / width)));
}

/** Whether a downward drag of `dy` points, at `velocity` points per second, closes the viewer. A worklet: the drag handler calls it on the UI thread. */
export function dragCloses(dy: number, velocity: number): boolean {
  "worklet";
  return dy > 120 || (dy > 40 && velocity > 900);
}

/** Where a picture of `size` lies in a viewer's frame once it is fitted whole (`contain`) between the chrome above and below it. */
export function fitted(
  size: { width: number; height: number },
  frame: { top: number; bottom: number; width: number; height: number },
): { x: number; y: number; width: number; height: number } {
  const room = { width: frame.width, height: Math.max(0, frame.height - frame.top - frame.bottom) };
  if (size.width <= 0 || size.height <= 0) return { x: 0, y: frame.top, ...room };
  const scale = Math.min(room.width / size.width, room.height / size.height);
  const width = size.width * scale;
  const height = size.height * scale;
  return { x: (room.width - width) / 2, y: frame.top + (room.height - height) / 2, width, height };
}

/** The pictures the viewer holds ready around the one on screen: its own full view, and its neighbours' once it has settled. */
export function nearby(index: number, count: number): number[] {
  return [index, index + 1, index - 1].filter((at) => at >= 0 && at < count);
}
