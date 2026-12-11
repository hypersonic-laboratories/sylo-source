// The home's commands on the web: in the desktop app's window they go to the native host through the `invoke` Tauri gives its own window,
// read by the hands' bridge (hands.web.ts), and in a browser tab nothing is sent at all. iOS and Android builds take home.ts instead.
import { tauriInvoke } from "./hands.web.ts";
import { type Home, type HomeInvoke, homeOver } from "./home-commands.ts";

/**
 * The page's home. `desktop` is whether the page is the desktop app's window: anywhere else no command is sent. `standIn` is a host to try the
 * page against where the window has none, in development only.
 */
export function windowHome(desktop: boolean, standIn?: HomeInvoke): Home {
  if (!desktop) {
    return homeOver(undefined);
  }
  return homeOver((command, args) => {
    const invoke = tauriInvoke() ?? standIn;
    return invoke === undefined ? Promise.resolve(undefined) : invoke(command, args);
  });
}
