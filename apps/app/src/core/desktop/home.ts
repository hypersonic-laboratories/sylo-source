// The home's commands on iOS and Android: none. No command is ever sent from a phone; the web build takes home.web.ts instead, which Metro
// picks for an import of "./home" without an extension.
import { type Home, type HomeInvoke, homeOver } from "./home-commands.ts";

/** `desktop` is whether the page is the desktop app's window, which no phone is; `standIn` is a host to try the page against, in development. */
export function windowHome(_desktop: boolean, _standIn?: HomeInvoke): Home {
  return homeOver(undefined);
}
