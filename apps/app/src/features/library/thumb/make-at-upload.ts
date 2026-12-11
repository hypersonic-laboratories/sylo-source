/**
 * The thumbnail of a file the person just added: the uploading device has the file in hand, so it makes the one small JPEG (and a video's length) once the Drive has
 * the file and puts it for the whole account (client protocol, rules 1002 to 1009; capability `drive_media` for the length). Every other device then draws it from
 * the list and none of them reads the file. A file this device can not decode (a PDF on the web, a type nothing here draws) is left to the back-fill (./service.ts)
 * or to its designed face. Never throws, never blocks the upload, and leaves nothing on disk: the JPEG is made in memory.
 *
 *   const thumbs = createUploadThumbs(deps);
 *   await thumbs.afterUpload(file, { id, sha256 });   // resolves when the put is done or given up
 */
import type { ThumbPutOutcome, ThumbWire } from "@/core/chat/thumb-wire";
import { THUMB_RENDERER } from "./host";
import { type MediaKind, type MediaMade, type MediaSource, mediaKind, thumbOfMade } from "./media-shared";
import { putOf } from "./stored-thumbs";

/** What a picker keeps of a file to make its thumbnail from: its path in the app's cache (a phone), or the browser's file. */
export type ThumbSource = (MediaSource & { mime: string }) | undefined;

/** Asked again after a passing refusal (busy, no keys yet): 5 s and 30 s, then dropped; the back-fill covers the rest. */
export const PUT_RETRY_MS: readonly number[] = [5_000, 30_000];

export type UploadThumbDeps = {
  wire: () => ThumbWire | undefined;
  make: (kind: MediaKind, source: MediaSource, mime: string) => Promise<MediaMade | undefined>;
  base64: (bytes: Uint8Array) => string;
  after: (ms: number) => Promise<void>;
};

const PASSING: ReadonlySet<ThumbPutOutcome | undefined> = new Set(["busy", "no_keys", undefined]);

export function createUploadThumbs(deps: UploadThumbDeps) {
  return {
    /** Makes and puts the thumbnail of the file `done.id` (its SHA-256 `done.sha256`). Resolves to what the put came to, or undefined when none was made or sent. */
    async afterUpload(file: { name: string; thumbFrom?: ThumbSource }, done: { id: string; sha256: string }): Promise<ThumbPutOutcome | undefined> {
      const from = file.thumbFrom;
      const kind = from === undefined ? undefined : mediaKind(from.mime, file.name);
      if (from === undefined || kind === undefined || deps.wire()?.canPut() !== true) return undefined;
      const made = await deps.make(kind, from, from.mime);
      if (made === undefined) return undefined;
      const body = putOf(thumbOfMade(made, deps.base64));
      if (body === undefined) return undefined;
      let outcome: ThumbPutOutcome | undefined;
      for (let tries = 0; ; tries += 1) {
        const wire = deps.wire();
        outcome =
          wire?.canPut() === true
            ? await wire.put({ item: { kind: "file", id: done.id }, of: done.sha256, r: THUMB_RENDERER, ...body }).catch(() => undefined)
            : undefined;
        if (!PASSING.has(outcome) || tries >= PUT_RETRY_MS.length) return outcome;
        await deps.after(PUT_RETRY_MS[tries] ?? 30_000);
      }
    },
  };
}
