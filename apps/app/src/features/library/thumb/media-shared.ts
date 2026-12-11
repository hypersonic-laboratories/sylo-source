/**
 * What a device makes of a picture, a video or a PDF it holds, for the thumbnail your Sylo keeps (client protocol, rules 1002 to 1009, and `drive_media`):
 * one small JPEG (longest side 384 pt at most, at most 49,152 bytes) and, for a video, its length. The platform files (./media.ts, ./media.web.ts) decode;
 * this one decides what is worth decoding and keeps the result inside the limits. Nothing here touches a file.
 */
import { THUMB_MAX_BYTES } from "@sylo/protocol/client/library-thumbs";

import type { Thumb } from "./stored-thumbs";

/** The longest side of a thumbnail made here, in pixels. */
export const MEDIA_SIDE = 384;

/** A video's length as a thumbnail carries it: a whole number of milliseconds from 1 to a day. */
export const MEDIA_MAX_MS = 86_400_000;

export type MediaKind = "image" | "video" | "pdf";

/** What a decoder may be handed, by the type the file says (a name only when the type is a guess): a picture of any raster type (HEIC included), a video, a PDF. */
export function mediaKind(mime: string, name: string): MediaKind | undefined {
  const type = mime.split(";")[0]?.trim().toLowerCase() ?? "";
  if (type === "image/svg+xml" || /\.svg$/iu.test(name)) return undefined;
  if (type.startsWith("image/") || /\.(?:png|jpe?g|gif|webp|avif|bmp|hei[cf])$/iu.test(name)) return "image";
  if (type.startsWith("video/") || /\.(?:mp4|m4v|mov|webm|mkv)$/iu.test(name)) return "video";
  if (type === "application/pdf" || /\.pdf$/iu.test(name)) return "pdf";
  return undefined;
}

/** What a maker answers: the JPEG, its pixels, and for a video its length in ms. */
export type MediaMade = { bytes: Uint8Array; w: number; h: number; ms?: number };

/** What a device holds a file as: its path in the app's cache (phones), a browser's blob, or its bytes (read from the Drive). */
export type MediaSource = { uri: string } | { blob: Blob } | { bytes: Uint8Array };

/** Each try, in order: the side and the JPEG quality. The first that fits in a thumbnail's bytes is the one kept. */
export const TRIES: readonly { side: number; quality: number }[] = [
  { side: MEDIA_SIDE, quality: 0.7 },
  { side: MEDIA_SIDE, quality: 0.5 },
  { side: 320, quality: 0.5 },
  { side: 256, quality: 0.4 },
  { side: 192, quality: 0.35 },
];

/** Draws with each try until the JPEG fits; undefined when none does or a draw fails. */
export async function fitJpeg(
  draw: (side: number, quality: number) => Promise<{ bytes: Uint8Array; w: number; h: number } | undefined>,
): Promise<Omit<MediaMade, "ms"> | undefined> {
  for (const { side, quality } of TRIES) {
    let made: { bytes: Uint8Array; w: number; h: number } | undefined;
    try {
      made = await draw(side, quality);
    } catch {
      return undefined;
    }
    if (made === undefined) return undefined;
    if (made.bytes.length >= 1 && made.bytes.length <= THUMB_MAX_BYTES && made.w >= 1 && made.h >= 1) return made;
  }
  return undefined;
}

/** A length the wire takes: whole milliseconds, 1 to a day; anything else (NaN, a stream with no end, 0) is no length. */
export function lengthMs(seconds: number): number | undefined {
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  const ms = Math.round(seconds * 1000);
  return ms >= 1 && ms <= MEDIA_MAX_MS ? ms : undefined;
}

/** The moment a video's picture is taken at: one second in, or a tenth of the way for a shorter clip. */
export const frameAt = (seconds: number): number => Math.min(1, seconds * 0.1);

/** The thumbnail a made JPEG is: a data address (kept in memory and put, like any other) and the length. */
export function thumbOfMade(made: MediaMade, toBase64: (bytes: Uint8Array) => string): Thumb {
  return { t: "image", uri: `data:image/jpeg;base64,${toBase64(made.bytes)}`, ...(made.ms === undefined ? {} : { ms: made.ms }) };
}
