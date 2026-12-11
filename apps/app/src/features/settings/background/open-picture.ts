/**
 * A chosen picture opened for design/backdrop/import.ts, on the web (and the Mac, Windows and Linux apps): the browser's own decoder and a canvas.
 * A phone takes ./open-picture.native.ts.
 *
 *   const opened = await openPicture({ source: file }, "#000000");   // null: the browser could not read it as a picture
 *
 * - Upright: the browser turns it by its own orientation as it is decoded.
 * - Tidy: what is kept is drawn on a canvas and written out again as a JPEG, so nothing the camera hid in the file (where, when, which phone) comes
 *   along.
 * - Clear parts are flattened onto `matte`, the page's colour: a JPEG has none.
 * - An animated picture gives its first frame.
 *
 * The files are the browser's own blob addresses, held in memory until `forgetPicture` lets them go.
 */

import { pictureType } from "@/design/backdrop/base64";
import type { Size } from "@/design/backdrop/fit";
import type { Opened } from "@/design/backdrop/import";

const QUALITY = 0.9;
/**
 * The softened copy's: it is enlarged when it is shown, which enlarges a JPEG's blocks with it, so it is written with next to nothing taken away (a phone
 * writes its own at 97 too). Whole, as a PNG, it came to four times the kept picture itself, and four backgrounds would not fit what the device keeps.
 */
const SOFT_QUALITY = 0.97;

function canvasOf(size: Size): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no canvas");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  return { canvas, context };
}

/**
 * `source` drawn at `size` on `matte`. Made smaller by halves: a canvas asked to shrink a picture many times in one step skips most of its pixels,
 * which leaves a shimmer in fine detail.
 */
function drawn(source: CanvasImageSource, from: Size, size: Size, matte: string): HTMLCanvasElement {
  let current: CanvasImageSource = source;
  let at = from;
  while (at.width > size.width * 2 && at.height > size.height * 2) {
    const half = { width: Math.ceil(at.width / 2), height: Math.ceil(at.height / 2) };
    const step = canvasOf(half);
    step.context.fillStyle = matte;
    step.context.fillRect(0, 0, half.width, half.height);
    step.context.drawImage(current, 0, 0, half.width, half.height);
    current = step.canvas;
    at = half;
  }
  const last = canvasOf(size);
  last.context.fillStyle = matte;
  last.context.fillRect(0, 0, size.width, size.height);
  last.context.drawImage(current, 0, 0, size.width, size.height);
  return last.canvas;
}

/** `quality`: a JPEG's; null: every pixel as it is (a PNG), for a dithered copy, whose dots a JPEG would smear. */
function address(canvas: HTMLCanvasElement, quality: number | null): Promise<string> {
  return new Promise((resolve, reject) => {
    const done = (blob: Blob | null) => (blob ? resolve(URL.createObjectURL(blob)) : reject(new Error("no picture")));
    if (quality === null) canvas.toBlob(done, "image/png");
    else canvas.toBlob(done, "image/jpeg", quality);
  });
}

/** What a chooser hands over: a file in a browser, an address on a phone (with the size the phone said it has, where it said). */
export type PictureSource = { source: unknown; width?: number; height?: number };

export async function openPicture(picked: PictureSource, matte: string): Promise<Opened | null> {
  const file = picked.source;
  if (!(file instanceof Blob)) return null;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return null;
  }
  const whole = { width: bitmap.width, height: bitmap.height };
  // the kept picture, once it is made: every smaller copy is drawn from it, not from the far larger original
  let base: { canvas: HTMLCanvasElement; size: Size } | null = null;
  return {
    ...whole,
    async keep(size) {
      base = { canvas: drawn(bitmap, whole, size, matte), size };
      return { uri: await address(base.canvas, QUALITY), ...size };
    },
    async pixels(size) {
      const canvas = base ? drawn(base.canvas, base.size, size, matte) : drawn(bitmap, whole, size, matte);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no canvas");
      return { ...size, data: context.getImageData(0, 0, size.width, size.height).data };
    },
    async encode(px, exact = false) {
      const { canvas, context } = canvasOf(px);
      const data = new Uint8ClampedArray(px.width * px.height * 4);
      data.set(px.data);
      context.putImageData(new ImageData(data, px.width, px.height), 0, 0);
      return address(canvas, exact ? null : SOFT_QUALITY);
    },
    close() {
      bitmap.close();
      base = null;
    },
  };
}

/**
 * A kept picture's bytes opened again, for the editor: the same tools as a chosen one's. Null when the browser cannot read them as a picture.
 */
export function openKept(bytes: Uint8Array, matte: string): Promise<Opened | null> {
  return openPicture({ source: new Blob([bytes as BlobPart], { type: pictureType(bytes) }) }, matte);
}

/**
 * How long a let-go picture's address still answers: the backdrop draws the picture before a new one until the new one is decoded
 * (ui/decoded-photo.web.ts), and a fade mounted in that moment still asks for it.
 */
const LET_GO_MS = 4000;

/** Lets a picture's file go: a blob address holds its bytes in memory until it is told to (a moment later: `LET_GO_MS`). */
export function forgetPicture(uri: string | null | undefined): void {
  if (typeof uri !== "string" || !uri.startsWith("blob:")) return;
  setTimeout(() => URL.revokeObjectURL(uri), LET_GO_MS);
}

/** A browser hands over the file itself, not a copy on a disk: nothing to delete (a phone takes ./open-picture.native.ts). */
export function forgetPicked(_source: unknown): void {}

/** A picture file's bytes. */
export async function readPicture(uri: string): Promise<Uint8Array> {
  return new Uint8Array(await (await fetch(uri)).arrayBuffer());
}

/** A kept picture's bytes as an address the app can draw from: a blob address, held in memory until `forgetPicture`. */
export function showPicture(bytes: Uint8Array): string {
  return URL.createObjectURL(new Blob([bytes as BlobPart], { type: pictureType(bytes) }));
}

/** Nothing of a picture is ever written to a disk here: there is nothing an earlier run could have left. */
export function sweepPictures(): void {}
