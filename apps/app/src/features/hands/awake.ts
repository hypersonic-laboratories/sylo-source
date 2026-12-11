import { t } from "@lingui/core/macro";
/**
 * Keep this Mac awake while it's plugged in, as the page shows it: a toggle in Computer use, there only while the Mac is linked, since
 * unlinking ends it. The Mac holds it only while it is linked, plugged in and not paused. Off applies at once; on waits for the Mac's own
 * confirmation, so while it decides the toggle shows what the person chose and takes no second press.
 */

export const AWAKE = {
  get title() {
    return t`Keep awake while plugged in`;
  },
  get line() {
    return t`It won’t sleep by itself while it’s charging, so your other devices can reach it. The screen still locks.`;
  },
};

/** The toggle: the person's choice while the Mac decides, else what the Mac said. */
export function awakeToggle(keepAwake: boolean, draft: boolean | null, busy: string | null): { value: boolean; busy: boolean } {
  const deciding = busy === "awake";
  return { value: deciding && draft !== null ? draft : keepAwake, busy: deciding };
}
