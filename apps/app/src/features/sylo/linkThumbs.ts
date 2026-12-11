// The app's side of the stills (core/browser/thumbs.ts): the chat's, this device's keys and the store the screens read (taskThumbs.ts). Linked and
// let go with the chat, from session/SessionBridge.tsx.

import { MAX_THUMB_WIDTH } from "@sylo/protocol/client/thumbs";
import { forgetLastFrames } from "@/core/browser/last-frames";
import { forgetStills, linkStills, type StillChat } from "@/core/browser/stills";
import { linkThumbs, type ThumbChat, type ThumbOpener } from "@/core/browser/thumbs";
import { appFront } from "@/core/browser/thumbs-front";

import { useTaskStills } from "./taskStills";
import { useTaskThumbs } from "./taskThumbs";

/** Links the chat's stills to the screens; `device` is this device's keys, resolved when the first still needs them. Returns the way to stop. */
export function linkTaskThumbs(chat: ThumbChat, device: () => Promise<ThumbOpener | undefined>): () => void {
  return linkThumbs(chat, device, appFront, {
    heldAt: (runId) => useTaskThumbs.getState().meta[runId]?.at,
    set: (runId, uri, meta) => useTaskThumbs.getState().set(runId, uri, meta),
  });
}

/** Lets go of every page still and ask: with the chat they belonged to. */
export function forgetTaskStills(): void {
  forgetStills();
  forgetLastFrames();
  useTaskStills.getState().reset();
}

/** Links the chat's page stills to the closed live view (core/browser/stills.ts, taskStills.ts); `device` is this device's keys. Returns the way to stop. */
export function linkTaskStills(chat: StillChat, device: () => Promise<ThumbOpener | undefined>): () => void {
  return linkStills(chat, device, {
    has: (runId) => useTaskStills.getState().answers[runId] !== undefined,
    holdsFull: (runId) => {
      const held = useTaskStills.getState().answers[runId];
      return held !== undefined && held !== "none" && held.w > MAX_THUMB_WIDTH;
    },
    heldAt: (runId) => {
      const held = useTaskStills.getState().answers[runId];
      return held === undefined || held === "none" ? undefined : held.at;
    },
    set: (runId, still) => useTaskStills.getState().set(runId, still),
    setNone: (runId) => useTaskStills.getState().setNone(runId),
    asked: (runId) => useTaskStills.getState().markAsked(runId, Date.now()),
  });
}
