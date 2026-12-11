/**
 * The hatchling's handoff: where the creature stands on the egg's last frame, so the next page (Make it yours) opens with its pod already
 * there and carries it up into its place. The egg leaves it here (window coordinates, the creature's frame centre and side, and the
 * scene's colour) and the next page reads it as it mounts and clears it; a page opened any other way (a resumed walk, a dev route) finds nothing and simply
 * fades in. Plain module state: it is read in the first render of the next page, before anything could subscribe.
 */
/** How long the creature takes from where it stood to its place in the next page's pod (ms), from the moment Continue is pressed. */
export const HANDOFF_MS = 520;
/** The next page's pod (the ring included), which the egg aims at. */
export const HANDOFF_POD = 160;

/** What a filmed creature's still is drawn at inside a round window, over the window's side (FilmedCreature's ROUND zoom). */
export const ROUND_ZOOM = 1.25;
/** The pod's round window: its outer size less the ring and its gap (6 pt each side). */
export const podWindow = (podSize: number): number => podSize - 12;
/** The side the creature is drawn at inside a pod of this size (its window less the ring, at the round zoom): what a drawn rig's ghost is drawn at. */
export const ghostSize = (podSize: number): number => Math.round(podWindow(podSize) * ROUND_ZOOM);

/**
 * The pod's scale on the first frame of the next page, so it opens exactly as the egg left the creature. A filmed creature stood in a round
 * window of its own (framing="round", zoomed like the pod's), so window matches window: the pod opens at the egg's window size. Anything
 * else stood unframed at its frame's side, which matches the creature the pod draws at its zoom.
 */
export function podStartScale(size: number, podSize: number, round: boolean): number {
  return round ? size / podWindow(podSize) : size / ghostSize(podSize);
}

/** What the egg's creature (a frame of `creature` pt) grows to on its way up, so it ends where the pod has it: the same rule as `podStartScale`, from the other side. */
export function eggEndScale(creature: number, podSize: number, round: boolean): number {
  return round ? podWindow(podSize) / creature : ghostSize(podSize) / creature;
}

/** How far along its way the egg's creature is (linear 0..1), `now` ms since it set off at `at`: where the pod picks it up. */
export function flightAt(at: number, now: number): number {
  return Math.min(1, Math.max(0, (now - at) / HANDOFF_MS));
}

/** The curve both sides move the creature on (ease in and out), from linear progress 0..1: the egg's creature and the page's pod stay one. */
export function inOutCubic(p: number): number {
  "worklet";
  const t = Math.min(1, Math.max(0, p));
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

export type Handoff = {
  /** The creature's frame centre, in window coordinates (pt). */
  cx: number;
  cy: number;
  /** The creature's frame side (pt). */
  size: number;
  /** The scene's colour behind it (the theme's canvas). */
  canvas: string;
  /** The colour right around the creature: its round window's pill when filmed, else the canvas. */
  frame: string;
  /** It stood in a round window, zoomed (a filmed creature): the pod and its ghost open at that window, not at the creature's frame. */
  round: boolean;
  /** When Continue was pressed (ms since the epoch): the egg's creature is on its way from then, and the page picks it up wherever it has got to. */
  at: number;
};

/** The pod's window is the light plate: a creature that stood in any other colour needs the ghost to cover the first of the flight. */
export function carriesGhost(frame: string, podPlate: string): boolean {
  return frame !== podPlate;
}

/** A handoff is for the very next page; one left behind this long ago (ms) is never carried. */
const FRESH_MS = 4000;

let pending: Handoff | null = null;

export function leaveHandoff(h: Omit<Handoff, "at">): number {
  const at = Date.now();
  pending = { ...h, at };
  return at;
}

/** The handoff the egg left; null when there is none or it is stale. A read, not a take: a render may run twice (strict mode), so the page clears it after it mounted. */
export function peekHandoff(now = Date.now()): Handoff | null {
  return pending && now - pending.at <= FRESH_MS ? pending : null;
}

/** The page took it (it mounted): nothing carries over to a later one. */
export function clearHandoff(): void {
  pending = null;
}
