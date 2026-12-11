// The stills of the person's cloud browser tasks (the client protocol, rules 867 to 872), as the app takes them: a small picture of each task's
// page for the Computers tab, the task list, a task's detail. The server seals each under the person's keys; this
// device opens it, makes a data address, and holds it in memory for as long as the chat is linked. Never written to the device's storage, a log
// or anywhere else, and never sent on.
//
//   const release = holdThumbs();              // a screen that shows stills is on screen: the app asks for them
//   release();                                 // it is not
//   linkThumbs(chat, device, front, sink)      // session/SessionBridge: asks as the screens and the app's place need, opens what comes
//
// The screens hold through `useThumbsWatch` (features/sylo/useThumbsWatch.ts). Several screens at once ask once: the count is kept here, and the connection is
// told only when "someone shows stills and the app is in front" changes. The session sends it again after each connection it opens (rule 868),
// and nothing at all to a server below minor 90, so a screen then keeps its placeholders.

import { encodeBase64url } from "@sylo/protocol/base64url";
import { looksBlank, thumbContext } from "@sylo/protocol/client/thumbs";

import type { ThumbEvent } from "../chat/store.ts";

export { looksBlank };

/** The scope a still is sealed under (rule 869). */
export const THUMB_SCOPE = "conversation";
/** The most bytes of picture a still holds (rule 867). */
const MAX_JPEG = 12_288;
/** The widest and tallest a still may declare (rule 867: at most 256 px wide); a JPEG may declare up to 65535 each, which a small file can do and a decoder then pays for. */
const MAX_W = 256;
const MAX_H = 1024;

const JPEG_PREFIX = "data:image/jpeg;base64,";

/** What the stills need of the chat. */
export interface ThumbChat {
  watchThumbs(on: boolean): void;
  onThumb(listener: (event: ThumbEvent) => void): () => void;
}

/** What opens a sealed still: this device's keys. Absent where the device can't (a browser under the web switch, a phone with no core). */
export interface ThumbOpener {
  openRecord(scope: string, ctx: Readonly<Record<string, string | number>>, envelope: Uint8Array): Uint8Array | undefined;
}

/** Where an opened still goes (features/sylo/taskThumbs.ts). */
export interface ThumbSink {
  /** The time of the still held for a task, if one is. */
  heldAt(runId: string): number | undefined;
  set(runId: string, uri: string, meta: { readonly at: number; readonly w: number; readonly h: number }): void;
}

/** Whether the app is in front, and when that changes. */
export interface AppFront {
  isFront(): boolean;
  subscribe(listener: () => void): () => void;
}

// ---- who shows stills

let holds = 0;
const demand = new Set<() => void>();

/** Says a screen that shows stills is on screen; call the result when it is not. Calling it twice counts once. */
export function holdThumbs(): () => void {
  let live = true;
  holds += 1;
  for (const listener of [...demand]) {
    listener();
  }
  return () => {
    if (!live) {
      return;
    }
    live = false;
    holds -= 1;
    for (const listener of [...demand]) {
      listener();
    }
  };
}

/** How many screens show stills now. */
export function thumbHolds(): number {
  return holds;
}

/** Hears the count of screens that show stills change. */
export function onThumbDemand(listener: () => void): () => void {
  demand.add(listener);
  return () => demand.delete(listener);
}

// ---- opening one

/** What a JPEG may be: at most `bytes` long, and declare at most `w` x `h`. */
export type JpegLimit = { readonly bytes: number; readonly w: number; readonly h: number };
const THUMB_LIMIT: JpegLimit = { bytes: MAX_JPEG, w: MAX_W, h: MAX_H };

/** The size a JPEG declares in its first start-of-frame segment, or undefined when it has none before its scan. */
function declaredSize(bytes: Uint8Array): { readonly w: number; readonly h: number } | undefined {
  let at = 2;
  while (at + 3 < bytes.length) {
    if (bytes[at] !== 0xff) {
      return undefined;
    }
    const marker = bytes[at + 1] as number;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // start of frame (baseline, extended, progressive and the rest, but not DHT, JPG or DAC), then its height and width
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (at + 8 >= bytes.length) {
        return undefined;
      }
      return { h: ((bytes[at + 5] as number) << 8) | (bytes[at + 6] as number), w: ((bytes[at + 7] as number) << 8) | (bytes[at + 8] as number) };
    }
    // the scan or the end comes before any frame header: not one we draw
    if (marker === 0xda || marker === 0xd9) {
      return undefined;
    }
    at += 2 + (((bytes[at + 2] as number) << 8) | (bytes[at + 3] as number));
  }
  return undefined;
}

/**
 * A still's JPEG as a data address, or undefined when the bytes are not a JPEG within the limit: it starts with SOI and ends with EOI, is at most
 * 12288 bytes, and declares a size of at most 256 x 1024 that is the size the frame said (`size`, when given).
 */
export function jpegAddress(bytes: Uint8Array, size?: { readonly w: number; readonly h: number }, limit: JpegLimit = THUMB_LIMIT): string | undefined {
  if (bytes.length < 4 || bytes.length > limit.bytes || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return undefined;
  }
  if (bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) {
    return undefined;
  }
  const declared = declaredSize(bytes);
  if (declared === undefined || declared.w < 1 || declared.h < 1 || declared.w > limit.w || declared.h > limit.h) {
    return undefined;
  }
  if (size !== undefined && (declared.w !== size.w || declared.h !== size.h)) {
    return undefined;
  }
  const base64 = encodeBase64url(bytes).replace(/-/g, "+").replace(/_/g, "/");
  return `${JPEG_PREFIX}${base64}${"=".repeat((4 - (base64.length % 4)) % 4)}`;
}

/** The device's keys, asked for when first needed and kept once found; a device that has none yet is asked again at the next still. */
export function lazyOpener(device: () => Promise<ThumbOpener | undefined>): () => Promise<ThumbOpener | undefined> {
  let found: Promise<ThumbOpener | undefined> | undefined;
  return () => {
    found ??= device().then(
      (keys) => {
        if (keys === undefined) {
          found = undefined;
        }
        return keys;
      },
      () => {
        found = undefined;
        return undefined;
      },
    );
    return found;
  };
}

/** The JPEG address of a sealed still, or undefined when the core refuses it or it isn't a JPEG within the limit; `blank` when it is of a page with nothing on it. */
function opened(keys: ThumbOpener, event: ThumbEvent): { readonly uri: string; readonly blank: boolean } | undefined {
  try {
    const bytes = keys.openRecord(THUMB_SCOPE, thumbContext(event.runId, event.at), event.sealed);
    const uri = bytes === undefined ? undefined : jpegAddress(bytes, { w: event.w, h: event.h });
    return bytes === undefined || uri === undefined ? undefined : { uri, blank: looksBlank(bytes.length, event.w, event.h) };
  } catch {
    return undefined;
  }
}

/** Whether the sink already holds a still of the task as new as `event`'s. */
function superseded(sink: ThumbSink, event: ThumbEvent): boolean {
  const held = sink.heldAt(event.runId);
  return held !== undefined && held >= event.at;
}

/** How long a change of "someone shows stills and the app is in front" settles before the connection is told (the server rate-limits `thumbs`). */
export const THUMBS_SETTLE_MS = 300;

/** A timer the link can be tested with: runs `run` after `ms`, and returns the way to cancel it. */
export type Later = (run: () => void, ms: number) => () => void;

const realLater: Later = (run, ms) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

/**
 * Links the chat's stills: asks for them while a screen shows them and the app is in front (a change settles for THUMBS_SETTLE_MS, so a screen
 * that comes and goes sends one frame, never a flap), opens each that comes with `device`'s keys (`undefined` or one that refuses: the
 * placeholder stays), and sets it in `sink`. Only the greatest `at` it has opened of a task is kept (rule 869): one that fails to open (junk, or a failure that passes) blocks nothing after it. Content-free: nothing here logs a still,
 * a task or a site. Returns the way to stop.
 */
export function linkThumbs(
  chat: ThumbChat,
  device: () => Promise<ThumbOpener | undefined>,
  front: AppFront,
  sink: ThumbSink,
  later: Later = realLater,
): () => void {
  let live = true;
  const keys = lazyOpener(device);
  let asked = false;
  let settling: (() => void) | undefined;
  const settle = () => {
    settling = undefined;
    const want = live && holds > 0 && front.isFront();
    // a connection's state is the session's to keep (it sends again after each welcome): this only says when the want changes
    if (want !== asked) {
      asked = want;
      chat.watchThumbs(want);
    }
  };
  const sync = () => {
    if (!live) {
      return;
    }
    settling?.();
    settling = later(settle, THUMBS_SETTLE_MS);
  };
  const stopDemand = onThumbDemand(sync);
  const stopFront = front.subscribe(sync);
  const stopThumbs = chat.onThumb((event) => {
    if (superseded(sink, event)) {
      return;
    }
    void keys().then((found) => {
      // a newer still may have been set while the keys were found
      if (!live || found === undefined || superseded(sink, event)) {
        return;
      }
      const still = opened(found, event);
      // a page that had not painted is no picture of the task: the last one with something on it stays, and a task with none keeps its placeholder
      if (still !== undefined && !still.blank) {
        sink.set(event.runId, still.uri, { at: event.at, w: event.w, h: event.h });
      }
    });
  });
  sync();
  return () => {
    live = false;
    settling?.();
    // the connection still says "on" from the last time it was told: tell it we no longer ask, so the box stops taking stills for nobody
    if (asked) {
      asked = false;
      chat.watchThumbs(false);
    }
    stopDemand();
    stopFront();
    stopThumbs();
  };
}
