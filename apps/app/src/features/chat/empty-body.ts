/**
 * What an empty chat draws in the list's place. Bones until that chat's newest page was read (or could not be asked for), so it never sits
 * blank while a read is busy, refused, offline or not yet begun; only then a side chat shows nothing, and the main chat its first-run page
 * (once it has synced and drew no row). Signed out, the history never arrives, so the page says so instead of waiting for ever.
 * While your Sylo's greeting is on its way to a person who has just set it up (`greeting`, features/chat/greeting-hold.ts), the main chat stays
 * blank instead: its first-run page ("What can I take off your plate?" and its starters) would show for a moment and then give way to the greeting.
 */
export type EmptyBody = "signed-out" | "first-run" | "blank" | "bones";

export function emptyBody(chat: {
  readonly signedOut: boolean;
  readonly side: boolean;
  /** The chat's newest page was read on this connection, or the connection cannot be asked (an older server, no link). */
  readonly read: boolean;
  readonly synced: boolean;
  readonly emptyDrawn: boolean;
  /** Your Sylo's greeting is coming, a moment after onboarding: the first-run page would only flash before it. */
  readonly greeting?: boolean;
}): EmptyBody {
  if (chat.signedOut) {
    return "signed-out";
  }
  if (chat.side) {
    return chat.read ? "blank" : "bones";
  }
  if (!(chat.synced && chat.emptyDrawn && chat.read)) return "bones";
  return chat.greeting === true ? "blank" : "first-run";
}
