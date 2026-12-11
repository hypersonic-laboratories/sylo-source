/**
 * Where a filmed creature's video is drawn: a texture inside the app's window (the default, which any clip or round corner can wear) or,
 * on Android, a surface of its own (a SurfaceView).
 *
 * Why a surface for a header face: every frame of a texture invalidates the whole window, so the glass of the tab bar behind it blurs
 * the screen again at the video's rate (the perf lane measured ~10 ms of RenderThread a frame, three quarters of the face's cost). A surface's
 * frames go straight to the compositor and redraw nothing. A surface can't be clipped round (it draws black), so a face that asks for it
 * is drawn square here and a canvas-coloured corner mask over it (TabAvatar) makes the circle.
 *
 * The same face also rests: its idle loop plays one 6 s loop, then holds its first frame (eyes open, the same picture the loop ends on, so
 * nothing snaps) for REST_MS (a paused player draws nothing and decodes nothing), so the creature moves a sixth of the time without a decoder
 * running all day. Any other state (thinking, working, needs you) plays straight through. A header face rests on every platform: Android pauses
 * its own player; on an iPhone and the web its clip is unmounted between breaths and the still holds (FilmedCreature), since Skia's video asks for
 * a frame every display frame and the web's copies one every video frame for as long as either is mounted, paused or not.
 *
 * Chat's header face is a surface too, but one that stays clipped round (RoundSurfaceVideoProvider): it sits over the messages that scroll under
 * the header, which no canvas-coloured mask can match. An Android view clips a SurfaceView to a round rect when the clip is the canvas's (what
 * React Native's overflow hidden with a radius is): the hole the surface shows through is round, and the window shows what is around it. That
 * holds only while nothing above the face is composited as a layer of its own (a fractional opacity, a blend mode): there the hole is lost and the
 * face draws black, which is why the default stays a texture. As a texture each of its frames cost the main thread ~6 ms of draw and sync, the
 * render thread ~5 ms and a 358 px bitmap upload, at 24 frames a second while it played (phone, Perfetto: 6 s of every 36 s was 24 frames a
 * second, an idle Chat's only drawing); as a surface its frames go to the compositor and the app draws none.
 */
import { createContext, use } from "react";
import { Platform } from "react-native";

const SurfaceVideo = createContext(false);

/** Wrap a creature in this and its video plays on a surface (Android only; elsewhere it changes nothing). */
export const SurfaceVideoProvider = SurfaceVideo.Provider;

/** Whether the creature here plays on a surface, and so must not be clipped round. */
export function useSurfaceVideo(): boolean {
  const on = use(SurfaceVideo);
  return on && Platform.OS === "android";
}

/**
 * How long a header face's idle plays (one 6 s loop), and how long it then holds still before the next. It held still for as long as it played, and that
 * was still a face drawing 12 frames a second for half of every minute on Chat, at rest (a phone: 16 frames a second, 16% of them janky, each one a texture
 * update that recomposited the window): one breath every 36 seconds is the face alive, and the window quiet for five parts in six. `idleShare` is held under a
 * fifth by a test.
 */
export const BREATH_MS = 6000;
export const REST_MS = 30000;

/** The share of the time a resting face's idle loop plays. */
export const idleShare = (): number => BREATH_MS / (BREATH_MS + REST_MS);

const RoundSurfaceVideo = createContext(false);

/** Wrap a creature in this and its video plays on a surface of its own, clipped round like a texture (Android only; elsewhere it changes nothing). Nothing above it may be a layer. */
export const RoundSurfaceVideoProvider = RoundSurfaceVideo.Provider;

/** Whether the creature here plays on a surface that stays clipped round. */
export function useRoundSurfaceVideo(): boolean {
  const on = use(RoundSurfaceVideo);
  return on && Platform.OS === "android";
}

const RestingIdle = createContext(false);

/** Wrap a creature in this and its idle loop rests between plays, on every platform (a header face; see above). */
export const RestingIdleProvider = RestingIdle.Provider;

/** Whether the idle loop here rests between plays: a header face, on every platform, and any face on an Android surface of its own (see above). */
export function useRestingIdle(): boolean {
  const asked = use(RestingIdle);
  const surface = useSurfaceVideo();
  return asked || surface;
}
