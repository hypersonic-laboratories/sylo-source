// The browser's host woke this running app (the Sylo extension asked it to: a sign-in waits on the Vault, `wake` in the host's messages). A running app is a page
// that asks the host for a code every few seconds, not a connection to your Sylo: the connection may be gone (a network that changed, a long backoff). The ask
// that brings the wake (core/desktop/join-poll.ts) tells it here, and the chat connects at once (core/chat/use-chat.ts) instead of waiting out its backoff.
const listeners = new Set<() => void>();

/** The host woke this app: tells everything that hears it. */
export function noteWake(): void {
  for (const listener of [...listeners]) {
    listener();
  }
}

/** Calls `listener` when the app is woken; returns how to stop. */
export function onWake(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
