// A tap on a chat's alert: the sender's account (base64url), held for the Chats page, which opens their chat from it. An account id is never part of a
// route's address (features/people-chats/chat-address.ts), so the tap's link (`notice?k=chat&p=<account>`, ./notice-link.ts) opens the Chats page, and the
// page takes the account from here. Held in memory alone, the newest tap only: nothing of it outlives the app's process.

let held: string | undefined;
const listeners = new Set<() => void>();

/** Holds the sender of the alert just tapped, for the Chats page. */
export function holdChatTap(account: string): void {
  held = account;
  for (const listener of [...listeners]) {
    listener();
  }
}

/** Takes the account a tap held, once; undefined when none waits. */
export function takeChatTap(): string | undefined {
  const account = held;
  held = undefined;
  return account;
}

/** Hears each tap held; gives the stop. */
export function onChatTap(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
