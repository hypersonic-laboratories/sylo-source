// What deleting an account says, in one place, for the screens to show as they are: asking, the wait and how to cancel it, and why something
// didn't happen. Every sentence says only what the core knows: a date is one the backend answered and this device checked.
import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";

export const DELETION_WORDS = Object.freeze({
  /** On the phone's own check (Face ID, a fingerprint, the passcode), which signs the request. */
  get askPrompt(): string {
    return t`Confirm it's you to delete your account`;
  },
  get cancelPrompt(): string {
    return t`Confirm it's you to keep your account`;
  },
  get hold(): string {
    return t`Hold to delete your account`;
  },
  get holdAction(): string {
    return t`Delete your account`;
  },
  get holdHint(): string {
    return t`Hold until it fills, then confirm it's you.`;
  },
  get about(): string {
    return t`Permanently deletes everything, encrypted data included, after 7 days to change your mind.`;
  },
  get asking(): string {
    return t`Asking to delete your account`;
  },
  get cancelling(): string {
    return t`Keeping your account`;
  },
  get cancel(): string {
    return t`Keep my account`;
  },
  get cancelAction(): string {
    return t`Keep your account`;
  },
  get cancelHint(): string {
    return t`Cancels the deletion. You'll confirm it's you.`;
  },
  get noticeHint(): string {
    return t`Opens Data controls, where you can keep your account.`;
  },
  get cancelled(): string {
    return t`Your account stays. Nothing was deleted.`;
  },
  /** The person backed out of the phone's own check: said on the screen, though it is no error. */
  get checkCancelled(): string {
    return t`You cancelled the check, so nothing was deleted.`;
  },
  get started(): string {
    return t`Your account is being deleted now, so it can't be kept any more.`;
  },
  get deleted(): string {
    return t`Your account was deleted.`;
  },
  /** Above the hold, for a plan bought through Apple that renews: deleting the account goes ahead, and doesn't stop Apple's charges. */
  get appleKeepsCharging(): string {
    return t`Your plan was bought through Apple, and deleting your account doesn’t cancel it. Apple keeps charging until you cancel it in your Apple account.`;
  },
  get manageApple(): string {
    return t`Manage in your Apple account`;
  },
});

/** The day and time a deletion is due, as the language on screen writes dates. */
export function dueWords(due: number): string {
  const day = i18n.date(due, { weekday: "long", month: "long", day: "numeric" });
  const time = i18n.date(due, { hour: "numeric", minute: "2-digit" });
  return t`${day} at ${time}`;
}

/** What the person is told while a deletion waits: when it happens, that nothing goes until then, and how to stop it, on any of their devices. */
export function pendingWords(due: number): { readonly title: string; readonly body: string } {
  const when = dueWords(due);
  return {
    title: t`Your account will be deleted on ${when}`,
    body: t`Until then everything stays as it is. To keep your account, tap Keep my account here or on any of your devices.`,
  };
}

/** Why asking or cancelling didn't happen, as the person is told; undefined for a check they cancelled themselves, which says nothing. */
export function problemWords(problem: string): string | undefined {
  switch (problem) {
    case "cancelled":
    case "groups_unreached":
      // the screen names the groups itself
      return undefined;
    case "unavailable":
      return t`Set up Face ID, a fingerprint or a passcode on this phone to confirm it's you.`;
    case "keys_moving":
      return t`This device is still setting up its keys. Try again in a moment.`;
    case "no_device":
      return t`This device isn't on your account, so it can't ask for that.`;
    case "unverified":
      return t`This device couldn't check that request, so it isn't shown. Try again in a moment.`;
    case "deletion_started":
      return DELETION_WORDS.started;
    case "unavailable_here":
      return t`Deleting your account isn't available on this device. Open Sylo on your phone to do it there.`;
    case "unreachable":
      return t`Couldn't reach Sylo just now. Check your connection and try again.`;
    default:
      return t`That didn't work. Try again in a moment.`;
  }
}
