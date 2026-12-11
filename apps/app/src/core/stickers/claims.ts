/**
 * The stickers a device claims (client protocol, rule 244): the few only a device can witness, such as the recovery words being saved on it
 * (`hello-kept-words`). A screen says what it saw here; the live sticker book (features/stickers/live.ts) sends each claim over the chat's
 * connection, under one op id, again and again until your Sylo answers it, and then lets it go.
 *
 *   claimSticker("hello-kept-words");   // core/recovery/recovery-words-screen.tsx, once the words are saved
 *
 * In memory only: a claim waits for a connection that takes it for as long as the app runs. Nothing here says a word of the claim, and the
 * id is all a claim carries.
 */
import { isClaimable } from "@sylo/protocol/client/stickers";

const pending = new Set<string>();
const listeners = new Set<() => void>();

/** This device saw what earns sticker `id`: claimed until your Sylo answers. An id no device may claim is never sent. */
export function claimSticker(id: string): void {
  if (!isClaimable(id) || pending.has(id)) {
    return;
  }
  pending.add(id);
  for (const listener of listeners) {
    listener();
  }
}

/** The claims waiting for an answer, in the order made. */
export function pendingClaims(): readonly string[] {
  return [...pending];
}

/** Your Sylo answered the claim of `id` (carried out, or refused for good): it is let go. */
export function claimSettled(id: string): void {
  pending.delete(id);
}

/** Calls `listener` whenever a claim is made; returns the way to stop. */
export function watchClaims(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
