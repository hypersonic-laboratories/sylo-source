/**
 * The web's makers (see ./media-shared.ts): a picture the browser decodes, and one frame and the length of a video, drawn on a canvas. No file is written; a blob is
 * read in memory and let go. A PDF is not rasterised on the web (no decoder is shipped), so it keeps its designed face.
 */
import { fitJpeg, frameAt, lengthMs, type MediaKind, type MediaMade, type MediaSource } from "./media-shared";

const blobOf = (source: MediaSource, mime: string): Blob | undefined =>
  "blob" in source ? source.blob : "bytes" in source ? new Blob([source.bytes as BlobPart], { type: mime }) : undefined;

async function jpegOf(draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void, width: number, height: number, side: number, quality: number) {
  const scale = Math.min(1, side / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (ctx === null) return undefined;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  draw(ctx, w, h);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
  return blob === null ? undefined : { bytes: new Uint8Array(await blob.arrayBuffer()), w, h };
}

async function fromImage(blob: Blob): Promise<MediaMade | undefined> {
  if (typeof createImageBitmap !== "function") return undefined;
  const bitmap = await createImageBitmap(blob);
  try {
    return await fitJpeg((side, quality) => jpegOf((ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h), bitmap.width, bitmap.height, side, quality));
  } finally {
    bitmap.close();
  }
}

function until(target: EventTarget, done: string, fail: string, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const end = (ok: boolean) => {
      clearTimeout(timer);
      target.removeEventListener(done, yes);
      target.removeEventListener(fail, no);
      resolve(ok);
    };
    const yes = () => end(true);
    const no = () => end(false);
    const timer = setTimeout(no, ms);
    target.addEventListener(done, yes, { once: true });
    target.addEventListener(fail, no, { once: true });
  });
}

async function fromVideo(blob: Blob): Promise<MediaMade | undefined> {
  const url = URL.createObjectURL(blob);
  const video = document.createElement("video");
  try {
    video.muted = true;
    video.preload = "auto";
    video.playsInline = true;
    video.src = url;
    if (!(await until(video, "loadedmetadata", "error", 10_000))) return undefined;
    const ms = lengthMs(video.duration);
    video.currentTime = frameAt(Number.isFinite(video.duration) ? video.duration : 0);
    if (!(await until(video, "seeked", "error", 10_000)) || video.videoWidth < 1 || video.videoHeight < 1) return undefined;
    const made = await fitJpeg((side, quality) => jpegOf((ctx, w, h) => ctx.drawImage(video, 0, 0, w, h), video.videoWidth, video.videoHeight, side, quality));
    return made === undefined ? undefined : { ...made, ...(ms === undefined ? {} : { ms }) };
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

/** Whether this platform can make thumbnails of this kind of file. */
export const canMake = (kind: MediaKind): boolean => kind !== "pdf" && typeof document !== "undefined";

/** One JPEG (and a video's length) from a file, or undefined when it can not be decoded here. Never throws. */
export async function makeMedia(kind: MediaKind, source: MediaSource, mime: string): Promise<MediaMade | undefined> {
  const blob = blobOf(source, mime);
  if (blob === undefined || !canMake(kind)) return undefined;
  try {
    return kind === "image" ? await fromImage(blob) : await fromVideo(blob);
  } catch {
    return undefined;
  }
}
