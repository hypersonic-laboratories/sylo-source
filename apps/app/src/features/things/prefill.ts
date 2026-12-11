/**
 * A starter's chat message, waiting to be sent. Pressing the button puts the words in Chat's composer (./starter-press.ts) and arms the
 * to-do here; the next message the person sends, as it was or changed, completes it, but only once your Sylo has acknowledged it, so a
 * message that never reached the server completes nothing. Emptying the composer lets go of it.
 *
 * Armed at most one at a time, and in memory only.
 */
let armed: string | null = null;

/** The to-do `todoId` is waiting for the next message sent from the composer. */
export function armPrefill(todoId: string) {
  armed = todoId;
}

/** The composer was emptied without sending: the person is not sending those words. */
export function dropPrefill() {
  armed = null;
}

/** Whether a to-do is armed: its words are in the composer, and their send completes it. */
export function prefillArmed(): boolean {
  return armed !== null;
}

/** The armed to-do, handed over once for the message being sent now. */
export function takePrefill(): string | null {
  const id = armed;
  armed = null;
  return id;
}

/** What watches a chat for one sent message's acknowledgement: its items, and when they change. */
export type AckSource = {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => { readonly items: readonly { readonly kind: string; readonly text?: string; readonly status?: string; readonly key: string }[] };
};

/**
 * Calls `acked` once a message the person just sent, with these words, is acknowledged by your Sylo; never when it is refused. Looks only at
 * messages that were not there when it was called.
 */
export function whenAcked(chat: AckSource, text: string, acked: () => void): () => void {
  const before = new Set(chat.getSnapshot().items.map((item) => item.key));
  let off = () => {};
  const look = () => {
    const sent = chat.getSnapshot().items.find((item) => item.kind === "person" && !before.has(item.key) && item.text === text);
    if (!sent || sent.status === "sending") return;
    off();
    if (sent.status === "sent") acked();
  };
  off = chat.subscribe(look);
  look();
  return off;
}
