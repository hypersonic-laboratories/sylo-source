/**
 * The shell's last known state on this device (core/cache/shell-snapshot.ts), made once with the app's synchronous storage and its registry: read here, at
 * import, before the first render, so the first frame of the bar is the one the person left. Imported by the record (apps/record.ts), the bar
 * (nav/sylonav/shell-facts.ts), the session's load (session/SessionBridge.tsx) and sign-out (auth/endSession.ts).
 *
 *   shell.adopt(shellOwnerOf(credential))   // whose launch this is: another account's snapshot goes
 *   shell.forget()                          // sign-out; also every cache wipe, below
 */
import { appById } from "@/apps/registry";
import { onCacheWipe } from "@/core/cache/cache";
import { SHELL_KEY, ShellSnapshot } from "@/core/cache/shell-snapshot";

import { kv } from "./storage";

export const shell = new ShellSnapshot({
  store: {
    get: () => kv.getString(SHELL_KEY),
    set: (text) => kv.set(SHELL_KEY, text),
    remove: () => {
      kv.remove(SHELL_KEY);
    },
  },
  isApp: (id) => appById(id) !== undefined,
});

// a wiped cache (sign-out, another account, a removed device) takes it too: it is the same person's data, and the one that is not sealed
onCacheWipe(() => shell.forget());

export { shellOwnerOf } from "@/core/cache/shell-snapshot";
