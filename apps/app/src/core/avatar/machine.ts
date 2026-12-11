// The hedgehog's state machine. Your Sylo's presence picks a clip; the avatar cross-fades from the clip it shows to the new one, holds each clip a
// moment so quick presence changes don't flicker, uncurls through the one-shot waking clip when it leaves sleep, and plays the wave over
// whatever it shows when the person first meets their Sylo.
import type { PresenceState } from "@sylo/protocol/client/frames";

export const CLIPS = ["idle", "working", "making", "needs-you", "sleeping", "waking"] as const;
export type Clip = (typeof CLIPS)[number];
export type Overlay = "wave";

/** What drives the avatar: your Sylo's presence, or offline, which shows as sleeping too (the protocol's rule 25). */
export type Mood = PresenceState | "offline";

/** How long a clip stays before the next may replace it, so a turn that ends at once doesn't flash. */
export const MIN_DWELL_MS = 1200;
/** How long the cross-fade between two clips takes. */
export const FADE_MS = 400;

export interface AvatarModel {
  /** The clip on top, fading in until `fadeUntil`. */
  readonly shown: Clip;
  /** When `shown` took the top. */
  readonly since: number;
  /** The clip fading out underneath, until `fadeUntil`. */
  readonly previous: Clip | undefined;
  readonly fadeUntil: number;
  /** The clip the mood asks for. */
  readonly target: Clip;
  readonly overlay: Overlay | undefined;
}

/** Thinking and working share a clip: a turn being answered and a run going look the same. */
export function clipFor(mood: Mood): Clip {
  switch (mood) {
    case "idle":
      return "idle";
    case "thinking":
    case "working":
      return "working";
    case "making":
      return "making";
    case "needs-you":
      return "needs-you";
    case "sleeping":
    case "offline":
      return "sleeping";
  }
}

/** Whether a clip plays once and then hands on, rather than looping. */
export function isOneShot(clip: Clip): boolean {
  return clip === "waking";
}

export function initialAvatar(clip: Clip, now: number): AvatarModel {
  return { shown: clip, since: now, previous: undefined, fadeUntil: now, target: clip, overlay: undefined };
}

export function setTarget(model: AvatarModel, clip: Clip, now: number): AvatarModel {
  return settle({ ...model, target: clip }, now);
}

/** Moves on as far as time allows: ends a finished fade, and starts the next clip once the shown one has had its moment. */
export function settle(model: AvatarModel, now: number): AvatarModel {
  const faded = model.previous !== undefined && now >= model.fadeUntil ? { ...model, previous: undefined } : model;
  if (faded.shown === faded.target || isOneShot(faded.shown) || now - faded.since < MIN_DWELL_MS) {
    return faded;
  }
  return switchTo(faded, faded.shown === "sleeping" ? "waking" : faded.target, now);
}

/** A clip played to its end: a one-shot hands on to the target at once, and an overlay goes. */
export function clipEnded(model: AvatarModel, clip: Clip | Overlay, now: number): AvatarModel {
  if (clip === model.overlay) {
    return { ...model, overlay: undefined };
  }
  if (clip === model.shown && isOneShot(clip)) {
    return switchTo(model, model.target, now);
  }
  return model;
}

/** The greeting, over whatever the avatar shows. */
export function wave(model: AvatarModel): AvatarModel {
  return { ...model, overlay: "wave" };
}

/** When `settle` should run next, if anything is waiting on time. */
export function nextChangeAt(model: AvatarModel): number | undefined {
  const times: number[] = [];
  if (model.previous !== undefined) {
    times.push(model.fadeUntil);
  }
  if (model.shown !== model.target && !isOneShot(model.shown)) {
    times.push(model.since + MIN_DWELL_MS);
  }
  return times.length === 0 ? undefined : Math.min(...times);
}

function switchTo(model: AvatarModel, clip: Clip, now: number): AvatarModel {
  return { ...model, previous: model.shown, shown: clip, since: now, fadeUntil: now + FADE_MS };
}
