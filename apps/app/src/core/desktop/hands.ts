// The window's hands on iOS and Android: none. No command is ever sent from a phone; the web build takes hands.web.ts instead, which Metro
// picks for an import of "./hands" without an extension.
import { type Hands, handsOver, type Invoke } from "./hands-commands.ts";

/** `desktop` is whether the page is the desktop app's window, which no phone is; `standIn` is a host to try the page against, in development. */
export function windowHands(_desktop: boolean, _standIn?: Invoke): Hands {
  return handsOver(undefined);
}
