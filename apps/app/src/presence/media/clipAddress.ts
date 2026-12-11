/**
 * The address a web <video> plays a clip from: the clip's bytes as a blob (pure, no React: WebClip.web.tsx and its test read it).
 *
 * Safari and WKWebView, the desktop app's engine on a Mac, play a video only when its server answers byte-range requests, and the desktop
 * app serves its pages from Tauri's embedded asset protocol, which does not (the element failed with MEDIA_ERR_SRC_NOT_SUPPORTED and the
 * avatar stayed a still). A blob address is range-capable in every engine, and the app's CSP already allows `media-src blob:`.
 */

import { TWINS } from "./twins";

const H264 = 'video/mp4; codecs="avc1.4D401E"';
let h264: boolean | null = null;

/**
 * True when this engine can play the mp4 clips. The Linux desktop app's web view (WebKitGTK) plays through the GStreamer plugins the AppImage carries,
 * and an H.264 decoder is not among them (gst-libav is FFmpeg: GPL, tens of MB); it answers "" here, or it answers "maybe" and fails when it plays
 * (`h264Failed`). Every other engine keeps the mp4, which is also what the phones play.
 */
export function playsH264(): boolean {
  if (h264 === null) h264 = typeof document === "undefined" || document.createElement("video").canPlayType(H264) !== "";
  return h264;
}

/** An mp4 failed on an engine that said it could play it: from here on every clip is its WebM twin. */
export function h264Failed(): void {
  h264 = false;
}

/** Forget what was learnt about the engine (tests). */
export function forgetEngine(): void {
  h264 = null;
}

let twins: Map<number, number> | null = null;

/** `source` (an mp4's asset id) as its WebM twin's id, or null when it has none. The table is read on the first call, and only an engine without H.264 asks. */
export function twinOf(source: number): number | null {
  twins ??= new Map(TWINS());
  return twins.get(source) ?? null;
}

/** The blob address of each clip fetched so far, by the clip's own address. Clips are 100 to 300 KB and a session meets a few dozen. */
const BLOBS = new Map<string, Promise<string>>();

/** `uri`'s bytes (of media type `type`) as a blob address, or `uri` itself when they cannot be had. Fetched once per clip and shared by every <video> of it. */
export function clipAddress(uri: string, type = "video/mp4"): Promise<string> {
  let held = BLOBS.get(uri);
  if (held === undefined) {
    held = fetch(uri)
      .then((response) => {
        if (!response.ok) throw new Error(`clip ${response.status}`);
        return response.blob();
      })
      .then((blob) => URL.createObjectURL(new Blob([blob], { type })))
      .catch(() => {
        // not held: the next view tries again
        BLOBS.delete(uri);
        return uri;
      });
    BLOBS.set(uri, held);
  }
  return held;
}

/** Forget what was fetched (tests). */
export function forgetClipAddresses(): void {
  BLOBS.clear();
}
