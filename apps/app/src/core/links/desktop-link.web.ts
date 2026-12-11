// The desktop app's way to hand a link to the system, on the web build: in the app's window it is the `invoke` Tauri gives its own window (it is
// there in that window alone, and the window's capability grants `link_open`), and in a browser tab there is none, so a link opens the browser's way.
import { tauriInvoke } from "../desktop/hands.web.ts";
import type { LinkInvoke } from "./desktop-open.ts";

export function desktopLinkInvoke(): LinkInvoke | undefined {
  const invoke = tauriInvoke();
  return invoke === undefined ? undefined : (url) => invoke("link_open", { url });
}
