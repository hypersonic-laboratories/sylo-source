/**
 * What a filmed creature plays to get from what is on top to a state's clip: pure, so the paths are tested. FilmedCreature plays them.
 *
 *   plan("fox", top, "working", "working", undefined)   // [idle-to-working (once), working (loop)]
 *   plan("fox", top, "idle", "idle", "greeting")        // [greeting (once), idle (loop)]
 */
import type { Species } from "../store";
import { hasVideo } from "./media";
import { fromIdle, LOOPS, type LoopClip, toIdle } from "./names";

/** The loops a change into crossfades to at once: what needs the person doesn't wait for a transition. */
export const URGENT: ReadonlySet<string> = new Set(["needsYou", "guard"]);

export type Mode = "loop" | "once" | "still";
/** One thing to show: a clip looping or playing once, or a still (guard) laid over the clips. `fade`: crossfade in, else cut. */
export type Seg = { clip: string; mode: Mode; fade: boolean; fromStart?: boolean };
/**
 * A layer on screen. `ended`: its clip has played to its end, where Android clears the video's texture to black. `resting`: a resting face's idle
 * between breaths, its clip unmounted (`breathes`). `woke`: that idle's clip back, fading in over the still, which stays under it until it has.
 */
export type Layer = Seg & { id: number; ready: boolean; ended?: boolean; resting?: boolean; woke?: boolean };

/** The idle loop a one-shot ends on: the creature's rest pose, which the one-shot's last frame already is. */
const isIdleLoop = (clip: string): boolean => clip === "idle";

const plain = (clip: string): LoopClip | null => ((LOOPS as readonly string[]).includes(clip) ? (clip as LoopClip) : null);

/**
 * What to show to get from the clip on top to the state's: through the idle hub when every transition exists and the change isn't
 * urgent, else a crossfade straight to it. `direct` always takes the crossfade.
 */
export function plan(
  species: Species,
  top: Pick<Seg, "clip" | "mode"> | undefined,
  loop: string | null,
  stillClip: string,
  once: string | undefined,
  direct = false,
): Seg[] {
  const rest: Seg = loop && hasVideo(species, loop) ? { clip: loop, mode: "loop", fade: true } : { clip: stillClip, mode: "still", fade: true };
  if (once && hasVideo(species, once)) {
    const seamless = top?.mode === "loop" && top.clip === "idle";
    return [
      { clip: once, mode: "once", fade: !seamless },
      { ...rest, fade: !isIdleLoop(rest.clip), fromStart: true },
    ];
  }
  if (!top) return [rest];
  // direct: the pose follows what is said beside it (the chat header's pill), so there is no 2 s walk through the hub: the loop is cut or
  // crossfaded to, and starts on its first frame, which is the pose the walk would have ended on
  if (direct) return [{ ...rest, fromStart: true }];
  const from = top.mode === "loop" ? plain(top.clip) : null;
  const to = rest.mode === "loop" ? plain(rest.clip) : null;
  if (!from || !to || URGENT.has(to) || URGENT.has(stillClip)) return [rest];
  const path = [from === "idle" ? null : toIdle(from), to === "idle" ? null : fromIdle(to)].filter((c) => c !== null);
  if (!path.every((c) => hasVideo(species, c))) return [rest];
  return [...path.map((clip): Seg => ({ clip, mode: "once", fade: false })), { ...rest, fade: false, fromStart: true }];
}

/**
 * The way to a state's clip from the end of a one-shot (a greeting, a reaction): it ends on the idle pose, so the way goes on from idle, through the
 * hub when it can. What a state change in the middle of one queues, so the one-shot is not cut.
 */
export function afterOneShot(species: Species, loop: string | null, stillClip: string, direct = false): Seg[] {
  return plan(species, { clip: "idle", mode: "loop" }, loop, stillClip, undefined, direct);
}

/** The layer's clip is over: it stops drawing at once (see `Layer`), and the still under it, the pose the clip ended on, shows until the next layer is ready. */
export function endLayer(layers: Layer[], id: number): Layer[] {
  return changed(
    layers,
    layers.map((l) => (l.id === id && l.ended !== true ? { ...l, ended: true } : l)),
  );
}

/** The layer's first frame is out. The same list when it already was (or there is no such layer): the sequence draws again only for a layer that changed. */
export function readyLayer(layers: Layer[], id: number): Layer[] {
  return changed(
    layers,
    layers.map((l) => (l.id === id && !l.ready ? { ...l, ready: true } : l)),
  );
}

/** The layers from `id` up: the ones under it go once it covers them. The same list when none is under it. */
export function layersFrom(layers: Layer[], id: number): Layer[] {
  return layers.every((l) => l.id >= id) ? layers : layers.filter((l) => l.id >= id);
}

/**
 * Whether a layer is a resting face's breath (./surface.ts): its idle plays once, then its clip is unmounted for REST_MS while the still (the loop's first
 * frame, which its last frame is too) holds, so nothing decodes or asks for frames. Android pauses its own player instead (FilmedCreature's pill layer).
 */
export function breathes(layer: Pick<Seg, "clip" | "mode">, rests: boolean, android: boolean): boolean {
  return rests && !android && layer.mode === "loop" && layer.clip === "idle";
}

/** The breath is over: the layer's clip goes and the still under it shows. The same list when it rests already (or there is no such layer). */
export function restLayer(layers: Layer[], id: number): Layer[] {
  return changed(
    layers,
    layers.map((l) => (l.id === id && !l.resting ? { ...l, resting: true, ready: false, woke: false } : l)),
  );
}

/** The rest is over: the clip comes back and, once its first frame is out, fades in over the still (which stays until it has: `covers`). */
export function wakeLayer(layers: Layer[], id: number): Layer[] {
  return changed(
    layers,
    layers.map((l) => (l.id === id && l.resting ? { ...l, resting: false, ready: false, fade: true, woke: true } : l)),
  );
}

/** The layer `id` has faded in: the ones under it go, and a woken breath now covers the still. The same list when nothing changed. */
export function landed(layers: Layer[], id: number): Layer[] {
  const from = layersFrom(layers, id);
  return changed(
    from,
    from.map((l) => (l.id === id && l.woke ? { ...l, woke: false } : l)),
  );
}

/** Whether a layer hides a clear creature's still: a clip drawn, and not a breath still fading back in over it. */
export function covers(layer: Layer): boolean {
  return layer.mode !== "still" && drawn(layer) && layer.woke !== true;
}

/** `now` unless it holds the same layers as `was`, then `was` itself. */
function changed(was: Layer[], now: Layer[]): Layer[] {
  return now.every((l, at) => l === was[at]) ? was : now;
}

/**
 * The layers that stay on screen when the state changes. `direct` (the chat header, whose words change in the same frame): none. The clip
 * that was playing goes at once, so the new pose's still shows in the frame the words do, and its clip fades in over it once it has decoded; left
 * on screen, the old clip would sit fully opaque over the new still until then (150 ms behind the words). Otherwise they stay, to be covered.
 */
export function keptOnChange(layers: Layer[], direct: boolean): Layer[] {
  return direct && layers.length > 0 ? [] : layers;
}

/** Whether a layer draws: its first frame is out and its clip has not ended. */
export function drawn(layer: Layer): boolean {
  return layer.ready && !layer.ended;
}

/**
 * How long a layer's opacity takes to change. A video layer on Android never fades: a crossfade over a video's texture view draws it near black
 * for its first frame and fades up from there (a dip of about 100 ms), where a cut shows the first frame at once over the still under it.
 */
export function fadeMs(layer: Pick<Layer, "fade" | "ended" | "mode">, android: boolean, ms: number): number {
  if (!layer.fade || layer.ended) return 0;
  return android && layer.mode !== "still" ? 0 : ms;
}

/**
 * Whether a clip's video can be shown at all here. An Android emulator draws every video texture and surface black from its first frame on (its
 * software GPU can't sample the decoder's output: the picture was a hedgehog for one frame, then a solid black disc for as long as the app stayed
 * open, in the header of Chat and of every tab, while the player reported playing), so there the still shows and the clips don't. A phone, or any
 * other platform, plays them; `isDevice` is null when the platform can't tell, which counts as a phone.
 */
export function videoDraws(android: boolean, isDevice: boolean | null): boolean {
  return !(android && isDevice === false);
}

/** The media a platform draws: Android stays on the pill clips, as Skia's video player, which draws the clear ones, fails there. */
export function mediaOn<M extends "clear" | "pill">(platform: string, media: M): M | "pill" {
  return platform === "android" ? "pill" : media;
}
