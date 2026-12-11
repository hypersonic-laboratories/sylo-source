import { t } from "@lingui/core/macro";
// Chat when this device is signed out at your Sylo's end: its connection can't open (the sign-in token is refused), so nothing loads and nothing
// sends. The words say so and name the way back in; they live here, apart from the screens, so the tests hold them.
import type { ChatSnapshot } from "@/core/chat/store";

/** Whether the connection is closed because this device is signed out (not for any other setup reason, which has its own words). */
export function isSignedOut(snapshot: Pick<ChatSnapshot, "isOpen" | "status">): boolean {
  return !snapshot.isOpen && snapshot.status.kind === "no_credentials" && snapshot.status.reason === "signed_out";
}

export const SIGNED_OUT_TITLE = (): string => t`You're signed out`;
export const SIGNED_OUT_LEDE = (): string => t`Sign in again to read your chat and send messages.`;
export const SIGN_IN_AGAIN = (): string => t`Sign in again`;
/** Over the composer when there are messages to read above it. */
export const SIGNED_OUT_STRIP = (): string => t`You're signed out, so messages can't go.`;
/** Under a message written while signed out: it can't reach your Sylo, and signing in starts the chat fresh on this device, so it is written again. */
export const SIGNED_OUT_NOT_SENT = (): string => t`Not sent. You're signed out.`;
