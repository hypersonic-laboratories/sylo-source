/**
 * What a computer takes as a new background (./AddBackgroundSheet.tsx): the rules the sheet states and keeps, in one place so the words and the
 * checks never disagree. Pure, and tested (./add-rules.test.ts).
 *
 * - One picture: the first picture among what was dropped or pasted (a drop of three files, or a picture with a text file, is not refused).
 * - Up to `MOST_BYTES`. A browser decodes the whole file before anything else can be done with it, and a very large one can take the tab's memory
 *   down: it is refused before it is read. (The pixels have their own limit, design/backdrop/import.ts `MOST_PIXELS`.)
 * - Sharpest from `SHARP` up: the size a picture is kept at (`STORED_LONG` on its long side), on a wide window. Smaller works; it is enlarged.
 */
import { STORED_LONG } from "@/design/backdrop/import";
import { kindOfType } from "@/features/chat/attachments/pick-types";

/** The largest file taken: 50 MB. */
export const MOST_BYTES = 50 * 1024 * 1024;
/** What a wide window shows sharpest: the size a picture is kept at, landscape. */
export const SHARP = { width: STORED_LONG, height: 1600 } as const;

export type AddProblem = "not-picture" | "too-large";

/** A file as a drop, a paste or a chooser hands it over: only what these rules read. */
export type Offered = { readonly name: string; readonly type: string; readonly size: number };

/** The picture to use among `files`, or why there is none. Nothing at all (an empty drop): null. */
export function pictureIn<F extends Offered>(files: readonly F[]): { file: F } | { why: AddProblem } | null {
  if (files.length === 0) return null;
  // (an iPhone's HEIC counts, whatever type the system gave it: Windows often gives none, and the picture's own message says why it can't open)
  const picture = files.find((f) => kindOfType(f.type, f.name) === "image" || isHeic(f.name, f.type));
  if (picture === undefined) return { why: "not-picture" };
  return picture.size > MOST_BYTES ? { why: "too-large" } : { file: picture };
}

/**
 * A HEIC (or HEIF) picture: what an iPhone takes and AirDrops. Safari and the Mac app open it; Chrome, Edge, Firefox and the Windows and Linux apps
 * can't, so a picture of this kind that could not be opened says why (./choose.ts), never only that it could not be.
 */
export function isHeic(name: string | undefined, mime: string | undefined): boolean {
  return /\.(heic|heif)$/i.test(name ?? "") || /^image\/hei[cf]/i.test(mime ?? "");
}
