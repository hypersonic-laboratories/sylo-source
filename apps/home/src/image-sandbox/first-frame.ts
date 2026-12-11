// The first frame of an animated WebP, as a still WebP of its own. The library's WebP reader makes every frame before it looks at which were asked for, so a file
// with many large frames could buy gigabytes for a picture of which only one is kept; only the frame's bytes reach the decoder this way.
import { webpChunks } from "@sylo/loop/feed-image-check";

export interface FirstFrame {
  /** A still WebP holding only the frame. */
  readonly still: Uint8Array;
  /** Where the frame sits on the animation's canvas, which may be larger. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const le24 = (bytes: Uint8Array, at: number): number => (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8) | ((bytes[at + 2] ?? 0) << 16);
const le32 = (bytes: Uint8Array, at: number): number => le24(bytes, at) + (bytes[at + 3] ?? 0) * 2 ** 24;
const label = (bytes: Uint8Array, at: number): string => String.fromCharCode(bytes[at] ?? 0, bytes[at + 1] ?? 0, bytes[at + 2] ?? 0, bytes[at + 3] ?? 0);

function riff(body: Uint8Array): Uint8Array {
  const size = 4 + body.length;
  const file = new Uint8Array(8 + size);
  file.set([0x52, 0x49, 0x46, 0x46, size & 0xff, (size >>> 8) & 0xff, (size >>> 16) & 0xff, size >>> 24, 0x57, 0x45, 0x42, 0x50]);
  file.set(body, 12);
  return file;
}

export function isAnimatedWebp(bytes: Uint8Array): boolean {
  const chunks = webpChunks(bytes) ?? [];
  return chunks.includes("ANIM") || chunks.includes("ANMF");
}

/** The animation's first frame, or undefined for a file that holds none whole. */
export function firstFrameOfWebp(bytes: Uint8Array): FirstFrame | undefined {
  const end = Math.min(bytes.length, 8 + le32(bytes, 4));
  let at = 12;
  while (at + 8 <= end) {
    const size = le32(bytes, at + 4);
    if (at + 8 + size > end) {
      return undefined;
    }
    if (label(bytes, at) === "ANMF") {
      if (size < 16) {
        return undefined;
      }
      const frame = bytes.subarray(at + 8, at + 8 + size);
      const [width, height] = [le24(frame, 6) + 1, le24(frame, 9) + 1];
      const inner = frame.subarray(16);
      let body = inner;
      // A frame's alpha chunk is only legal under a VP8X header, which a frame inside an animation doesn't carry of its own.
      if (label(inner, 0) === "ALPH") {
        const [w, h] = [width - 1, height - 1];
        body = new Uint8Array(18 + inner.length);
        body.set([0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0, 0x10, 0, 0, 0, w & 0xff, (w >>> 8) & 0xff, w >>> 16, h & 0xff, (h >>> 8) & 0xff, h >>> 16]);
        body.set(inner, 18);
      }
      return { still: riff(body), x: le24(frame, 0) * 2, y: le24(frame, 3) * 2, width, height };
    }
    at += 8 + size + (size & 1);
  }
  return undefined;
}
