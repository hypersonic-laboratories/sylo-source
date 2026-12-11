/**
 * The pictures of messages that left the composer while still uploading, by the key of the outbox entry that carries them. In memory only: a restart loses the uploads,
 * so an entry stored as `uploading` that finds no bundle here is a send whose picture did not finish (the thread refuses it, with Retry).
 */
import type { Uploading } from "@/features/chat/attachments/staging";

const held = new Map<string, Uploading>();

export function holdUploads(key: string, uploading: Uploading): void {
  held.set(key, uploading);
}

export const uploadsOf = (key: string): Uploading | undefined => held.get(key);

export function releaseUploads(key: string): void {
  held.delete(key);
}

/** The message's failed pictures put up again from their first part: the new bundle is held under the same key (undefined when nothing failed, or nothing is held, as after a restart). */
export function retryUploads(key: string): Uploading | undefined {
  const again = held.get(key)?.retryFailed();
  if (again !== undefined) held.set(key, again);
  return again;
}
