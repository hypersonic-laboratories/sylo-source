/**
 * One-shots on demand: your Sylo's reaction on a message plays its clip once on the filmed creatures on screen, which then go back to
 * their loop. Filmed only: the drawn rig has no one-shots, and a reaction there shows as it always has.
 *
 *   playCreatureOneShot(reactionShot("❤️"));   // features/chat/link.ts, when your Sylo's own reaction lands
 */
import { creatureArt } from "./art";
import type { OneShot } from "./names";

type Listener = (shot: OneShot) => void;
const listeners = new Set<Listener>();

export function playCreatureOneShot(shot: OneShot) {
  if (creatureArt() !== "filmed") return;
  for (const l of listeners) l(shot);
}

/** A filmed creature listens while it's on screen and moving. */
export function onCreatureOneShot(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
