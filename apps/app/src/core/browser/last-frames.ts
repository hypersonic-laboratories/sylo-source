/**
 * The phone's last picture of a cloud browser's live video, for the screen that comes back to a view that was lost while the app was away. Held in this
 * window's memory only: never written to disk, never sent anywhere, dropped after `KEPT_FRAME_MS`, at sign-out and when the task ends.
 *
 *   keepFrameFrom(read, now, skip, mark, address)(runId, source)   // asked by views.ts (`ViewParts.keepFrame`) when a drawn view leaves (a stream's URL, or a picture's JPEG); `read` is the platform's
 *   lastFrameOf(runId, now)                 // the frame to stand on, or undefined
 *
 * `read` is native (modules/sylo-keep: the registry the patched WebRTCView fills with a frame a second, and a read takes the entry out). Reads can come back
 * empty (the entry was already taken, or the view never drew), so the newest non-empty one wins and an empty one leaves what is held. Nothing here names a
 * site or a task in a log: a read's outcome is a mark (`kept:picture`, `kept:asked`, `kept:frame`, `kept:none`, `kept:skip`) on the live trace.
 */
import { liveTrace } from "./live-trace.ts";
import type { KeepSource } from "./views.ts";

/** How long a kept frame is stood on. */
export const KEPT_FRAME_MS = 10 * 60_000;

/** One kept frame: a data address and when it was kept. */
export type KeptFrame = { readonly uri: string; readonly at: number };

const frames = new Map<string, KeptFrame>();
/** How many times each run's frame (and every run's) was let go of: a read that began before a let-go and comes back after it is the page of a task that is over. */
const lettingGo = new Map<string, number>();
let lettingGoAll = 0;
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of [...listeners]) {
    listener();
  }
}

/** Says when a kept frame was set or let go of. */
export function subscribeKeptFrames(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The frame kept for the task, when it is not older than `KEPT_FRAME_MS`. */
export function lastFrameOf(runId: string, now: number): KeptFrame | undefined {
  const kept = frames.get(runId);
  if (kept === undefined) {
    return undefined;
  }
  if (now - kept.at > KEPT_FRAME_MS) {
    frames.delete(runId);
    return undefined;
  }
  return kept;
}

/** Keeps the task's frame (the newest one wins). */
export function keepLastFrame(runId: string, uri: string, at: number): void {
  frames.set(runId, { uri, at });
  changed();
}

/** Lets go of a task's frame: its task ended, so the page of its last moment is nobody's to stand on. */
export function forgetLastFrame(runId: string): void {
  lettingGo.set(runId, (lettingGo.get(runId) ?? 0) + 1);
  if (frames.delete(runId)) {
    changed();
  }
}

/** Lets go of every frame: with the chat they belonged to. */
export function forgetLastFrames(): void {
  lettingGoAll += 1;
  lettingGo.clear();
  if (frames.size > 0) {
    frames.clear();
    changed();
  }
}

/**
 * `ViewParts.keepFrame` over a platform's way of reading a stream's last frame (a promise of a `data:image/jpeg` address, or null where there is none):
 * the frame is kept for the task when it comes, unless `skip` says the task's page is not to be kept (a payment request's page may show what was typed), or
 * the task's frame was let go of while the read was out (its task ended). An empty read keeps nothing and leaves the frame already held.
 */
export function keepFrameFrom(
  read: (streamUrl: string) => Promise<string | null>,
  now: () => number,
  skip: (runId: string) => boolean = () => false,
  mark: (name: string, runId: string) => void = liveTrace,
  address?: (jpeg: Uint8Array) => string,
): (runId: string, source: KeepSource, why?: "leave" | "hidden") => void {
  return (runId, source) => {
    if (skip(runId)) {
      mark("kept:skip", runId);
      return;
    }
    // a view of pictures has its page in memory already: kept at once, with nothing to read
    if ("jpeg" in source) {
      if (address === undefined) {
        mark("kept:nosource", runId);
        return;
      }
      keepLastFrame(runId, address(source.jpeg), now());
      mark("kept:picture", runId);
      return;
    }
    mark("kept:asked", runId);
    const before = `${lettingGoAll}:${lettingGo.get(runId) ?? 0}`;
    read(source.stream).then(
      (uri) => {
        if (skip(runId) || before !== `${lettingGoAll}:${lettingGo.get(runId) ?? 0}`) {
          mark("kept:skip", runId);
        } else if (uri === null) {
          mark("kept:none", runId);
        } else {
          keepLastFrame(runId, uri, now());
          mark("kept:frame", runId);
        }
      },
      () => mark("kept:none", runId),
    );
  };
}
