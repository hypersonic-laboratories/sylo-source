// The person's chat that is open in front now, by the other person's account (base64url): a chat's alert for it is never drawn, on either phone, since the
// person is reading that chat (the chats spec's alerts). The chat's screen says so while it is the screen in front of an app that is too, and stops
// saying so as it goes or the app goes to the back. In memory alone: a process the phone started for a push has none.

let open: string | undefined;

/** The chat with `account` is open in front, until the stop this gives; the newest screen to say so wins. */
export function holdChatInFront(account: string): () => void {
  open = account;
  return () => {
    if (open === account) {
      open = undefined;
    }
  };
}

/** The account whose chat is open in front, or undefined. */
export function chatInFront(): string | undefined {
  return open;
}
