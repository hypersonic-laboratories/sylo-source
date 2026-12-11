// The page's own check of the person on the web and desktop builds: the browser's platform authenticator (core/platform/web-passkey.ts).
// Only a device whose keys ask nobody is checked this way (person-check.ts); a phone's keys check in hardware.
import { webPasskeyCheck } from "../platform/web-passkey.ts";
import type { PageCheck } from "./keys.ts";

export async function pageCheck(): Promise<PageCheck> {
  const checked = await webPasskeyCheck();
  if (checked === "ok") {
    return "passed";
  }
  return checked === "unable" ? "unavailable" : checked;
}
