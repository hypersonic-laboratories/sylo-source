import { t } from "@lingui/core/macro";
/**
 * Remote on this Mac, as the page shows it: one switch for the whole Mac in Computer use's This Mac, shown while the Mac is linked. Off applies at
 * once; on waits for the Mac's own confirmation (the host draws it and asks the person there), so while it decides the toggle shows what the person
 * chose and takes no second press. Nothing on the page can turn it on by itself: only this press, answered by the person on this Mac.
 */

export const REMOTE_SWITCH = {
  get title() {
    return t`Code on this Mac`;
  },
  get line() {
    return t`Your phone and your other devices can see and continue the Claude Code sessions on this Mac, and start new ones in your home folder.`;
  },
};

/** The toggle: the person's choice while the Mac decides, else what the Mac said. */
export function remoteToggle(remote: boolean, draft: boolean | null, busy: string | null): { value: boolean; busy: boolean } {
  const deciding = busy === "remote";
  return { value: deciding && draft !== null ? draft : remote, busy: deciding };
}

/** Whether a computer on the Devices list (by the id it keeps for the account) is this Mac, while it is linked: where its own page offers the switch. */
export function isThisMac(
  state: { readonly linked: boolean; readonly machine?: string | undefined } | null | undefined,
  entry: { readonly machine?: string | undefined },
): boolean {
  return state?.linked === true && state.machine !== undefined && state.machine === entry.machine;
}
