/**
 * sylo-keep: keeps the app's network for a short trip to the background while a live view is held, so a quick look at another app does not
 * close the view. core/app-presence-platform.ts reaches it, never directly.
 *
 * Android 15 blocks a backgrounded app's network about 5 s after its activity stops and destroys its sockets, and React Native's timers do not run
 * in the background, so JavaScript cannot keep the connection or time the grace. This module does both natively:
 * - Android: a started service with no notification (SyloKeepService) holds the process above the system's background bar until the grace ends.
 * - iOS: a background task (beginBackgroundTask) does, ended by the same timer or by the system's expiration.
 * It runs for as long as a view is held (`setHolding`): started while the app is in front, where a start is always allowed, so nothing has to start in the
 * background. The grace is a deadline armed when the app leaves the front; it never runs past `graceMs` plus 2 s, is not started again once its grace is over until
 * the app has been in front, and stops at once on `setHolding(false)`. When the grace is over it tells JavaScript (`onGraceOver`) a moment before the network goes,
 * so the views can be closed and the connection ended cleanly.
 *
 * Two more duties belong to what the person sees when the app comes back (live resume), both native so no JavaScript has to run first:
 * - `lastFrame`: the last frame of a live video (Android: react-native-webrtc's patched WebRTCView keeps one a second, in memory), for the screen to stand on.
 * - iOS: a plain cover over the key window while the app is inactive with a view held, so the app switcher's snapshot never holds the page.
 *
 * null on the web, and in a binary built before this module existed (the presence then relies on its own timer, as before).
 */
import type { NativeModule } from "expo";

type KeepEvents = { onGraceOver: () => void };

declare class SyloKeepModule extends NativeModule<KeepEvents> {
  /** How long a held view survives in the background, in ms: native's own constant, so JavaScript and the keeper read one number. */
  readonly graceMs: number;
  /** A live view is on screen (presence `keep` or `needs`). Cheap; called on every change. */
  setHolding(holding: boolean): void;
  /**
   * The newest frame the video view rendered for the stream (its URL), as a `data:image/jpeg` address, or null where there is none (iOS; a build from before the
   * patch; a frame older than ten minutes). Taken: it is let go of by the call. Memory only, never written anywhere.
   */
  lastFrame(streamUrl: string): Promise<string | null>;
}

// What `requireOptionalNativeModule` reads, read here directly: this module is loaded by core/app-presence-platform.ts, which the chat's wiring reaches, and
// `expo` itself needs the app's globals (`__DEV__`), which a test of that wiring does not have.
const modules = (globalThis as { readonly expo?: { readonly modules?: Readonly<Record<string, unknown>> } }).expo?.modules;
export const SyloKeep: SyloKeepModule | null = (modules?.SyloKeep as SyloKeepModule | undefined) ?? null;
