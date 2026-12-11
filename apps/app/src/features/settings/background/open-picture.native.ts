/**
 * A chosen picture opened for design/backdrop/import.ts, on a phone: the phone's own image tools make the tidy copy (expo-image-manipulator, which
 * reads every kind of picture the phone does, turns it upright and writes a plain JPEG with none of the camera's hidden details), and Skia reads
 * pixels from that copy and softens it. The web takes ./open-picture.ts.
 *
 *   const opened = await openPicture({ source: uri, width, height }, "#000000");   // null: it could not be read as a picture
 *
 * The files made here are the picture in the clear, in the app's cache folder: they stay only until ./keep.ts has sealed them and let them go, and
 * the folder is swept as the app opens (`sweepPictures`).
 */
import { AlphaType, ColorType, FilterMode, ImageFormat, MipmapMode, type SkImage, Skia, TileMode } from "@shopify/react-native-skia";
import { Directory, File, Paths } from "expo-file-system";
import { manipulateAsync, SaveFormat } from "expo-image-manipulator";
import { Image } from "react-native";

import { base64Of, pictureType } from "@/design/backdrop/base64";
import type { Size } from "@/design/backdrop/fit";
import type { Opened } from "@/design/backdrop/import";

const QUALITY = 0.9;
/** The softened copy is enlarged when it is shown, which would enlarge a JPEG's blocks with it: it is written nearly whole. */
const SOFT_QUALITY = 97;
const FOLDER = "backgrounds";

let made = 0;
/** A new file in the backgrounds folder: a name of its own, so a picture view never shows an older picture kept under the same address. */
function newFile(kind: "jpg" | "png" = "jpg"): File {
  const folder = new Directory(Paths.cache, FOLDER);
  if (!folder.exists) folder.create({ intermediates: true, idempotent: true });
  made += 1;
  return new File(folder, `bg-${Date.now().toString(36)}-${made}.${kind}`);
}

/** What a chooser hands over: a file in a browser, an address on a phone (with the size the phone said it has, where it said). */
export type PictureSource = { source: unknown; width?: number; height?: number };

/** `_matte`: the web's (a phone's own tools flatten a picture's clear parts as they write the JPEG). */
export async function openPicture(picked: PictureSource, _matte: string): Promise<Opened | null> {
  if (typeof picked.source !== "string") return null;
  const uri = picked.source;
  let { width, height } = picked;
  try {
    if (width === undefined || height === undefined || !(width > 0) || !(height > 0)) {
      // a picture of unknown size: its header is read (opening it whole to learn that took seconds for a 12 megapixel photo)
      ({ width, height } = await Image.getSize(uri));
    }
  } catch {
    return null;
  }
  const whole = { width, height };
  // the kept picture, decoded once: every copy's pixels are drawn from it
  let kept: SkImage | null = null;
  const tools = toolsOver(() => {
    if (kept === null) throw new Error("not kept yet");
    return kept;
  });
  return {
    ...whole,
    ...tools,
    async keep(size: Size) {
      // the longer side is asked for and the other follows the picture's own shape, whichever way up the phone said it was
      const longer = Math.max(size.width, size.height);
      const out = await manipulateAsync(uri, [{ resize: whole.width >= whole.height ? { width: longer } : { height: longer } }], {
        format: SaveFormat.JPEG,
        compress: QUALITY,
      });
      // Its bytes are read from the file the phone's tools wrote, and written to ours here: moving that file and reading it at its new place was
      // not safe. On an iPhone Skia fetching the moved file's address came back with nothing; on Android reading the moved file was refused as
      // not there (ENOENT) about one time in three, though it was there a moment later.
      const written = new File(out.uri);
      const file = newFile();
      let bytes: Uint8Array;
      try {
        bytes = await bytesOf(written);
        file.create();
        file.write(bytes);
      } catch (e) {
        // ours, part-written: the picture in the clear, so it goes now
        forgetPicture(file.uri);
        throw e;
      } finally {
        // the phone's tools' own copy is the whole picture in the clear, in a folder nothing of ours sweeps: it goes whether or not ours was written
        try {
          written.delete();
        } catch {
          // the system empties the cache folder itself
        }
      }
      kept = Skia.Image.MakeImageFromEncoded(Skia.Data.fromBytes(bytes));
      if (kept === null) {
        forgetPicture(file.uri);
        throw new Error("not a picture");
      }
      // the decoded size is the truth: the phone's own figures are not always the upright ones
      return { uri: file.uri, width: kept.width(), height: kept.height() };
    },
    close() {
      kept = null;
    },
  };
}

/** A file's bytes, asked for again a moment later where the phone says the file is not there yet (it was only just written). */
async function bytesOf(file: File): Promise<Uint8Array> {
  for (let tries = 0; ; tries++) {
    try {
      return await file.bytes();
    } catch (e) {
      if (tries >= 3) throw e;
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
  }
}

/** A decoded picture drawn at `size` on a surface of its own, through `paint` where one is given (a softening). */
function drawnAt(image: SkImage, size: Size, sigma = 0) {
  const surface = Skia.Surface.Make(size.width, size.height);
  if (!surface) throw new Error("no surface");
  const from = Skia.XYWHRect(0, 0, image.width(), image.height());
  const to = Skia.XYWHRect(0, 0, size.width, size.height);
  if (sigma > 0) {
    const paint = Skia.Paint();
    // the picture's own edge carried outwards, so the softening brings nothing dark in from outside it
    paint.setImageFilter(Skia.ImageFilter.MakeBlur(sigma, sigma, TileMode.Clamp, null));
    surface.getCanvas().drawImageRectOptions(image, from, to, FilterMode.Linear, MipmapMode.Linear, paint);
  } else {
    surface.getCanvas().drawImageRectOptions(image, from, to, FilterMode.Linear, MipmapMode.Linear);
  }
  surface.flush();
  return surface.makeImageSnapshot();
}

function pixelsOf(snapshot: SkImage, size: Size) {
  const data = snapshot.readPixels(0, 0, { ...size, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Unpremul });
  if (!(data instanceof Uint8Array)) throw new Error("no pixels");
  return { ...size, data };
}

/** What reads and writes copies of a decoded picture: its pixels at a size, softened or not, and pixels back as a file. */
function toolsOver(decoded: () => SkImage): Pick<Opened, "pixels" | "soft" | "softPixels" | "encode"> {
  return {
    async pixels(size: Size) {
      return pixelsOf(drawnAt(decoded(), size), size);
    },
    async soft(size: Size, sigma: number) {
      const file = newFile();
      file.create();
      file.write(drawnAt(decoded(), size, sigma).encodeToBytes(ImageFormat.JPEG, SOFT_QUALITY));
      return file.uri;
    },
    async softPixels(size: Size, sigma: number) {
      return pixelsOf(drawnAt(decoded(), size, sigma), size);
    },
    async encode(px, exact = false) {
      const bytes = px.data instanceof Uint8Array ? px.data : new Uint8Array(px.data);
      const image = Skia.Image.MakeImage(
        { width: px.width, height: px.height, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Opaque },
        Skia.Data.fromBytes(bytes),
        px.width * 4,
      );
      if (image === null) throw new Error("no picture");
      const file = newFile(exact ? "png" : "jpg");
      file.create();
      // `exact`: every pixel as it is, for a dithered copy, whose dots a JPEG would smear
      file.write(exact ? image.encodeToBytes(ImageFormat.PNG, 100) : image.encodeToBytes(ImageFormat.JPEG, SOFT_QUALITY));
      return file.uri;
    },
  };
}

/**
 * A kept picture's bytes opened again, for the editor: decoded in memory (a kept picture is never written to the disk in the clear), with the same
 * tools as a chosen one's. `keep` is not for it: it is kept already. Null when the bytes are not a picture.
 */
export function openKept(bytes: Uint8Array, _matte: string): Promise<Opened | null> {
  let image: SkImage | null = null;
  try {
    image = Skia.Image.MakeImageFromEncoded(Skia.Data.fromBytes(bytes));
  } catch {
    image = null;
  }
  if (image === null) return Promise.resolve(null);
  const size = { width: image.width(), height: image.height() };
  const tools = toolsOver(() => {
    if (image === null) throw new Error("closed");
    return image;
  });
  return Promise.resolve({
    ...size,
    ...tools,
    keep: () => Promise.reject(new Error("kept already")),
    close() {
      image = null;
    },
  });
}

/** Lets a picture's file go: one of ours in the cache folder is deleted, anything else is left alone. */
export function forgetPicture(uri: string | null | undefined): void {
  if (typeof uri !== "string" || !uri.includes(`/${FOLDER}/bg-`)) return;
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // the system clears the cache folder itself
  }
}

/**
 * Deletes the copy of a chosen photo that the phone's picker left in the app's cache (expo-image-picker hands over a copy there, the whole photo as
 * it was taken, with where and when). Chat leaves its attachments' copies to the system, which empties the cache in its own time; a background is
 * a picture this app promises to keep only sealed, so its copy goes as soon as the background is made of it. Only a file inside the app's own cache
 * is ever touched: an address anywhere else (the person's library) is left alone.
 */
export function forgetPicked(source: unknown): void {
  if (typeof source !== "string") return;
  try {
    const ours = source.startsWith(Paths.cache.uri) || /\/(cache|Caches)\/ImagePicker\//.test(source);
    if (!ours) return;
    const file = new File(source);
    if (file.exists) file.delete();
  } catch {
    // the system empties the cache folder itself
  }
}

/** A picture file's bytes. */
export async function readPicture(uri: string): Promise<Uint8Array> {
  return bytesOf(new File(uri));
}

/** A kept picture's bytes as an address the app can draw from: a data address, so the opened picture is in memory and never in a file. */
export function showPicture(bytes: Uint8Array): string {
  return `data:${pictureType(bytes)};base64,${base64Of(bytes)}`;
}

/**
 * Clears the folder a picture is made in (`newFile`): its files are the picture in the clear, and stay only until it is sealed and kept. A run
 * that was cut short, or that kept nothing, would otherwise leave them. Called once, as the app opens.
 */
export function sweepPictures(): void {
  try {
    const folder = new Directory(Paths.cache, FOLDER);
    if (folder.exists) folder.delete();
  } catch {
    // the system empties the cache folder itself
  }
}
