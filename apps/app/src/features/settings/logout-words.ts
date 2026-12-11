import { t } from "@lingui/core/macro";

/**
 * What Log out says it does, and only what it does (auth/endSession.ts): this device forgets the person and their chats and signs out, and
 * the Sylo and everything it holds stay where they are. Signing in again is the emailed code; there is no passkey to come back with. The keys
 * stay on a phone or a computer that holds its own; a browser logging in through a phone drops its key with the session, so it says nothing
 * of keys.
 */
export function logOutLine(here: string, keepsKeys: boolean): string {
  return keepsKeys
    ? t`Your Sylo stays as it is, and your keys stay on ${here}. To come back, you sign in with your email.`
    : t`Your Sylo stays as it is. To come back, you sign in with your email.`;
}
