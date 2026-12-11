/**
 * The phone's makers (see ./media-shared.ts), from a file already in the app's cache (a picker's copy): a picture or a video's frame through the platform's decoder
 * (`expo-image-manipulator`, `expo-video`), HEIC included, and on Android a PDF's first page through the phone's own renderer (modules/sylo-files). The platform saves each JPEG it
 * draws to the cache folder (`saveAsync` always does), so `drawn` reads the base64 and deletes that file at once, on every path; the only other file is the PDF
 * renderer's page, which it empties when the document is closed. The bytes are handed back, never a path.
 * A file given as bytes (read from the Drive) is not decoded here: a decoder on a phone wants a path, and a path would be a plaintext copy.
 */
import { requireOptionalNativeModule } from "expo";

import { discardCopy } from "../discard-copy";
import { fitJpeg, frameAt, lengthMs, MEDIA_SIDE, type MediaKind, type MediaMade, type MediaSource } from "./media-shared";

const fromBase64 = (data: string): Uint8Array => {
  const raw = atob(data);
  const out = new Uint8Array(raw.length);
  for (let at = 0; at < raw.length; at += 1) out[at] = raw.charCodeAt(at);
  return out;
};

type Manipulator = typeof import("expo-image-manipulator");
type ImageSource = Parameters<Manipulator["ImageManipulator"]["manipulate"]>[0];

const manipulator = (): Manipulator | undefined => {
  if (!requireOptionalNativeModule("ExpoImageManipulator")) return undefined;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require("expo-image-manipulator") as Manipulator;
};

/** Deletes the file `saveAsync` wrote: it always writes the JPEG to the cache folder, whatever `base64` says. */
function removeSaved(uri: string): void {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { File } = require("expo-file-system") as typeof import("expo-file-system");
  discardCopy(new File(uri));
}

/** Draws `source` at most `side` on its longer side, as a JPEG at `quality`; the file the platform saves is deleted as soon as its base64 is read, whatever happens. */
export async function drawn(lib: Manipulator, source: ImageSource, side: number, quality: number, remove: (uri: string) => void = removeSaved) {
  const whole = await lib.ImageManipulator.manipulate(source).renderAsync();
  const resized = lib.ImageManipulator.manipulate(whole).resize(
    whole.width >= whole.height ? { width: Math.min(side, whole.width) } : { height: Math.min(side, whole.height) },
  );
  const out = await (await resized.renderAsync()).saveAsync({ format: lib.SaveFormat.JPEG, compress: quality, base64: true });
  try {
    return out.base64 === undefined ? undefined : { bytes: fromBase64(out.base64), w: out.width, h: out.height };
  } finally {
    remove(out.uri);
  }
}

async function fromImage(lib: Manipulator, uri: string): Promise<MediaMade | undefined> {
  return fitJpeg((side, quality) => drawn(lib, uri, side, quality));
}

async function fromVideo(lib: Manipulator, uri: string): Promise<MediaMade | undefined> {
  const video = requireOptionalNativeModule("ExpoVideo") ? (require("expo-video") as typeof import("expo-video")) : undefined; // eslint-disable-line @typescript-eslint/no-require-imports
  if (video === undefined) return undefined;
  const player = video.createVideoPlayer({ uri });
  try {
    const ready = await new Promise<boolean>((resolve) => {
      if (player.status === "readyToPlay") return resolve(true);
      const timer = setTimeout(() => done(false), 10_000);
      const sub = player.addListener("statusChange", ({ status }) => {
        if (status === "readyToPlay") done(true);
        else if (status === "error") done(false);
      });
      const done = (ok: boolean) => {
        clearTimeout(timer);
        sub.remove();
        resolve(ok);
      };
    });
    if (!ready) return undefined;
    const seconds = player.duration;
    const [frame] = await player.generateThumbnailsAsync([frameAt(seconds)], { maxWidth: MEDIA_SIDE * 2 });
    if (frame === undefined) return undefined;
    const made = await fitJpeg((side, quality) => drawn(lib, frame, side, quality));
    const ms = lengthMs(seconds);
    return made === undefined ? undefined : { ...made, ...(ms === undefined ? {} : { ms }) };
  } finally {
    player.release();
  }
}

async function fromPdf(lib: Manipulator, uri: string): Promise<MediaMade | undefined> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { SyloFiles } = require("../../../../modules/sylo-files") as typeof import("../../../../modules/sylo-files");
  if (!SyloFiles) return undefined;
  const doc = await SyloFiles.open(decodeURI(uri));
  try {
    const page = await SyloFiles.renderPage(doc.handle, 0, 600);
    return await fitJpeg((side, quality) => drawn(lib, page, side, quality));
  } finally {
    SyloFiles.close(doc.handle);
  }
}

/** Whether this platform can make thumbnails of this kind of file. */
export const canMake = (kind: MediaKind): boolean => manipulator() !== undefined && (kind !== "video" || !!requireOptionalNativeModule("ExpoVideo"));

/** One JPEG (and a video's length) from a file in the cache, or undefined when it can not be decoded here. Never throws. */
export async function makeMedia(kind: MediaKind, source: MediaSource, _mime: string): Promise<MediaMade | undefined> {
  const lib = manipulator();
  if (lib === undefined || !("uri" in source)) return undefined;
  try {
    return kind === "image" ? await fromImage(lib, source.uri) : kind === "video" ? await fromVideo(lib, source.uri) : await fromPdf(lib, source.uri);
  } catch {
    return undefined;
  }
}
