import { t } from "@lingui/core/macro";

import { PC_HERE } from "./here";
/**
 * Open at login, as the page shows it: a toggle in Computer use and on setup's last page, there only when the Mac says the app can open at
 * login (Sylo.app; not a build run from its folder). Either way applies at once, as the person's own press (the Mac asks nothing more); while it
 * answers, the toggle shows what the person chose and takes no second press.
 */

export const LOGIN = {
  get title() {
    return t`Open at login`;
  },
  get line() {
    // a PC's app starts as its icon in the system tray (`--login`), as a Mac's starts in the menu bar
    return PC_HERE
      ? t`Sylo starts in the system tray when you log in, with its window closed.`
      : t`Sylo starts in the menu bar when you log in, with its window closed.`;
  },
};

/** The toggle: the person's choice while the Mac decides, else what the Mac said; null where there is no login item (or none read yet). */
export function loginToggle(login: boolean | null | undefined, draft: boolean | null, busy: string | null): { value: boolean; busy: boolean } | null {
  if (login === null || login === undefined) return null;
  const deciding = busy === "login";
  return { value: deciding && draft !== null ? draft : login, busy: deciding };
}
