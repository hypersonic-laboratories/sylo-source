// The person's own Chrome has no still from the server: the edge reads no page of it (the view is sealed end to end between this device and the extension).
// What a task's card, tile and detail show of it while its view is not playing is the last picture this device itself received, kept in this window's memory
// like every still (features/sylo/taskThumbs.ts): never written to storage, a log or anywhere else, and gone with the chat.

import { encodeBase64url } from "@sylo/protocol/base64url";

import type { Picture } from "@/core/browser/sealed";
import { useTaskThumbs } from "../../../sylo/taskThumbs";

/** The least time between two pictures kept for a task: a picture is an address of some tens of kilobytes, and a list needs one every few seconds, not every frame. */
export const KEEP_EVERY_MS = 2000;

/** A data address for the picture's JPEG. */
export function pictureAddress(jpeg: Uint8Array): string {
  const base64 = encodeBase64url(jpeg).replace(/-/g, "+").replace(/_/g, "/");
  return `data:image/jpeg;base64,${base64}${"=".repeat((4 - (base64.length % 4)) % 4)}`;
}

/** What keeping a task's picture needs: the clock and where a still is held. */
export interface Keep {
  now(): number;
  set(runId: string, uri: string, meta: { readonly at: number; readonly w: number; readonly h: number }): void;
}

/** Keeps the pictures that come on sealed views as their tasks' stills, at most one each `KEEP_EVERY_MS`. */
export function pictureThumbs(
  keep: Keep = { now: Date.now, set: (runId, uri, meta) => useTaskThumbs.getState().set(runId, uri, meta) },
): (runId: string, picture: Picture) => void {
  const last = new Map<string, number>();
  return (runId, picture) => {
    const now = keep.now();
    const before = last.get(runId);
    if (before !== undefined && now - before < KEEP_EVERY_MS) {
      return;
    }
    last.set(runId, now);
    keep.set(runId, pictureAddress(picture.jpeg), { at: now, w: picture.width, h: picture.height });
  };
}
