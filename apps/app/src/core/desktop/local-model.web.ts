// The model apps' commands on the web: in the desktop app's window they go to the native host through the `invoke` Tauri gives its own window, read by
// the hands' bridge (hands.web.ts), and in a browser tab nothing is sent at all. iOS and Android builds take local-model.ts instead.
import { tauriInvoke } from "./hands.web.ts";
import { type LocalModelBridge, type LocalModelInvoke, localModelOver } from "./local-model-commands.ts";

/**
 * The page's bridge to the model apps. `desktop` is whether the page is the desktop app's window: anywhere else no command is sent. `standIn` is a host
 * to try the page against where the window has none, in development only.
 */
export function windowLocalModel(desktop: boolean, standIn?: LocalModelInvoke): LocalModelBridge {
  if (!desktop) {
    return localModelOver(undefined);
  }
  return localModelOver((command, args) => {
    const invoke = tauriInvoke() ?? standIn;
    return invoke === undefined ? Promise.resolve(undefined) : invoke(command, args);
  });
}
