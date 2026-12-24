/**
 * The app's thumbnails: the service (./service.ts) wired to this app's reads, pacer and sealed cache, and the hook a tile asks with.
 *
 *   useThumb(item)               // the thumbnail made of the item's own contents, or undefined (loading, or an item that keeps its designed face)
 *   setPageRenderer(render)      // the hidden thumbnailer (./ThumbHost) says it can draw a page; returns how to say it can not
 *   forgetThumbs()               // the session ended
 *
 * Reads: a page or file is read ONCE (a document's words or a file's bytes, both already under the connection's 30 reads a minute) and a thumbnail takes at
 * most PER_MINUTE of them (./service.ts), so opening the Library never makes a storm of reads and a document opened meanwhile still gets through.
 */
import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { dropCached, readCached, writeCached } from "@/core/cache/cache";
import { createPacer } from "@/core/chat/pictures";
import { base64 } from "@/ui/pageDocument";
import { pageFrameAvailable } from "@/ui/WebPageFrame";

import { librarySource } from "../source";
import type { LibraryItem } from "../types";
import { THUMB_RENDERER } from "./host";
import { type FaceChoice, faceChoice } from "./loading";
import { createUploadThumbs } from "./make-at-upload";
import { makeMedia } from "./media";
import { createThumbs, PER_MINUTE, READ_AHEAD, type RenderPage, type Thumb } from "./service";
import { askKey, thumbSpec } from "./spec";
import { createStoredThumbs, type StoredThumbs } from "./stored-thumbs";

export type { Thumb } from "./service";

const itemOf = (item: LibraryItem) => ({ kind: item.remote?.kind ?? "file", id: item.remote?.id ?? "" }) as const;

let renderer: RenderPage | undefined;

const stored = createStoredThumbs({
  get: async (items) => librarySource.thumbWire()?.get(items),
  keep: { read: (slot) => readCached(slot, (value): value is unknown => true), write: (slot, value) => writeCached(slot, value), drop: dropCached },
  now: () => Date.now(),
  after: (run, ms) => setTimeout(run, ms),
  clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
});

const make = () =>
  createThumbs({
    stored,
    canPut: () => librarySource.thumbWire()?.canPut() === true,
    put: async (item, thumb) => {
      const wire = librarySource.thumbWire();
      if (wire === undefined || !wire.canPut() || item.contentOf === undefined) return undefined;
      return wire.put({ item: itemOf(item), of: item.contentOf, r: THUMB_RENDERER, ...thumb });
    },
    foreground: () => AppState.currentState === "active",
    read: async (spec) => {
      if (spec.from.kind === "document") {
        const answer = await librarySource.documentBody(spec.from.id);
        return answer.kind === "text"
          ? { kind: "text", text: answer.text }
          : { kind: "refused", code: answer.kind === "refused" ? answer.code : "unavailable" };
      }
      const answer = await librarySource.bytes(spec.from.id, { expect: { size: spec.bytes, ...(spec.sha256 === undefined ? {} : { sha256: spec.sha256 }) } });
      return answer.kind === "bytes" ? { kind: "bytes", bytes: answer.bytes } : { kind: "refused", code: answer.code };
    },
    renderer: () => renderer,
    rendering: () => pageFrameAvailable,
    media: makeMedia,
    readAhead: READ_AHEAD,
    pace: createPacer({ limit: PER_MINUTE, windowMs: 60_000, now: () => Date.now(), sleep: (ms) => new Promise((done) => setTimeout(done, ms)) }),
    now: () => Date.now(),
    after: (run, ms) => setTimeout(run, ms),
    clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    base64,
  });

const thumbs = make();

/** The thumbnail of a file this device just uploaded, made from the file in hand (./make-at-upload.ts). */
export const uploadThumbs = createUploadThumbs({
  wire: () => librarySource.thumbWire(),
  make: makeMedia,
  base64,
  after: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
});

// back to the front: the back-fill that waited for it goes on
AppState.addEventListener("change", (state) => {
  if (state === "active") thumbs.renderersChanged();
});

/** The contents of an item are in hand (a page shown in a chat card): its thumbnail is made of them, with no read, if it has no current one. */
export function offerThumb(item: LibraryItem, contents: string): void {
  thumbs.offer(item, contents);
}

export function setPageRenderer(render: RenderPage | undefined): () => void {
  renderer = render;
  thumbs.renderersChanged();
  return () => {
    if (renderer === render) renderer = undefined;
  };
}

export function forgetThumbs(): void {
  thumbs.forget();
}

/** An item is gone: its thumbnail goes too, from memory and from the sealed cache. */
export function dropThumb(id: string): void {
  thumbs.drop(id);
}

/** The stored thumbnails, for a surface that holds a file's reference and no Library item (a song's cover): the same batches, memory and sealed cache. */
export const fileThumbs: Pick<StoredThumbs, "peek" | "want" | "subscribe" | "note"> = stored;

/** Whether an item has a thumbnail to be made of its contents (a tile that does not keeps its designed face and asks for nothing). */
export const hasThumb = (item: LibraryItem): boolean => thumbSpec(item) !== undefined;

/** What a tile is drawn from, and whether it waits for one (./loading.ts): `wanted` false asks for none (a tile far off screen). */
export function useThumbFace(item: LibraryItem, wanted = true): { thumb: Thumb | undefined; face: FaceChoice } {
  const thumb = useThumb(item, wanted);
  const pending = useSyncExternalStore(
    thumbs.subscribe,
    () => thumbs.pending(item),
    () => false,
  );
  return { thumb, face: faceChoice({ hasThumb: thumb !== undefined, drawable: hasThumb(item), pending }) };
}

/** The thumbnail of an item's own contents. `wanted` false asks for none (a tile far off screen). */
export function useThumb(item: LibraryItem, wanted = true): Thumb | undefined {
  const key = askKey(item);
  const thumb = useSyncExternalStore(
    thumbs.subscribe,
    () => thumbs.peek(item),
    () => undefined,
  );
  const needed = wanted && thumb === undefined;
  useEffect(() => {
    if (!needed) return;
    return thumbs.want(item);
    // the item as it is now: a changed file (its key) is asked for again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needed, item.id, key]);
  return thumb;
}
