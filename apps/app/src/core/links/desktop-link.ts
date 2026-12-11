// The desktop app's way to hand a link to the system, on iOS and Android: none, since no phone is the desktop app's window. The web build takes
// desktop-link.web.ts instead, which Metro picks for an import of "./desktop-link" without an extension.
import type { LinkInvoke } from "./desktop-open.ts";

export function desktopLinkInvoke(): LinkInvoke | undefined {
  return undefined;
}
