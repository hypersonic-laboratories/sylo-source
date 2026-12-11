import { t } from "@lingui/core/macro";
// What the web app says about the key page on this computer: the Devices row and the words for why a join or an unlock did not happen. The
// key page's own sheet has its own words (apps/keys/src/page/sheet.ts); these are the app's.

export const WEB_KEY_WORDS = {
  /** The row when this computer can be set up. */
  get offerTitle() {
    return t`Let this computer sign in for you`;
  },
  get offerLine() {
    return t`Sign in to sites with your saved logins here, without your phone. You approve it once on your phone.`;
  },
  get offerAction() {
    return t`Set up`;
  },
  /** The row while the set-up runs in the key page's panel. */
  get joiningTitle() {
    return t`Setting up this computer`;
  },
  get joiningLine() {
    return t`Finish in the window that opened.`;
  },
  /** The row once set up. */
  get readyTitle() {
    return t`This computer can sign in for you`;
  },
  get lockedLine() {
    return t`Locked`;
  },
  get unlockedLine() {
    return t`Unlocked`;
  },
  get unlock() {
    return t`Unlock`;
  },
  get lock() {
    return t`Lock now`;
  },
  /** Outside the frame while a join or an unlock is pending. */
  get cancel() {
    return t`Cancel`;
  },
  /** The panel's name for assistive technology. */
  get frameTitle() {
    return t`Sylo keys`;
  },
  /** What an unlock that did not happen says. */
  get unlockFailed() {
    return t`Couldn't unlock this computer. Try again.`;
  },
};

/** The words for a join or unlock that ended without a device or an unlock; `undefined` where nothing is said (the person closed it). */
export function webJoinRefusal(code: string): string | undefined {
  switch (code) {
    case "cancelled":
      return undefined;
    case "no_prf":
    case "unsupported":
      return t`This computer can't keep your logins. Sylo still works here as before.`;
    case "declined":
      return t`Not approved on your phone.`;
    case "expired":
      return t`The code ran out. Try again.`;
    case "refused":
      return t`Your phone couldn't add this computer. You may have four already: remove one in Devices on your phone.`;
    case "unsigned":
      return t`Not available on this computer yet.`;
    case "offline":
    case "unreachable":
      return t`No connection. Try again.`;
    default:
      return t`Couldn't set up this computer. Try again.`;
  }
}

/** The words for an unlock that did not happen; `undefined` where nothing is said (the person closed it). */
export function webUnlockRefusal(code: string): string | undefined {
  switch (code) {
    case "cancelled":
      return undefined;
    case "offline":
    case "unreachable":
      return t`No connection. Try again.`;
    default:
      return WEB_KEY_WORDS.unlockFailed;
  }
}
