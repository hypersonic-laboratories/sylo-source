// The window's hands on the web: in the desktop app's window the page's commands go to the native host through the `invoke` Tauri gives its
// own window, and in a browser tab nothing is sent at all. iOS and Android builds take hands.ts instead.
import { type Hands, handsOver, type Invoke } from "./hands-commands.ts";

// Tauri's own, read at each call and never kept. It is there only in the desktop app's window: `withGlobalTauri` is off, so this is the one way
// in, and the window's capability decides which commands it carries. The home's commands (home.web.ts) go through it too.
export function tauriInvoke(): ((command: string, args: Readonly<Record<string, unknown>>) => Promise<unknown>) | undefined {
  const internals: unknown = Reflect.get(globalThis, "__TAURI_INTERNALS__");
  if (typeof internals !== "object" || internals === null) {
    return undefined;
  }
  const invoke: unknown = Reflect.get(internals, "invoke");
  return typeof invoke === "function" ? (command, args) => Promise.resolve(Reflect.apply(invoke, internals, [command, args])) : undefined;
}

/**
 * The page's hands. `desktop` is whether the page is the desktop app's window: anywhere else no command is sent, whatever the page holds.
 * `standIn` is a host to try the page against where the window has none, in development only.
 */
export function windowHands(desktop: boolean, standIn?: Invoke): Hands {
  if (!desktop) {
    return handsOver(undefined);
  }
  return handsOver((command, args) => {
    const invoke = tauriInvoke() ?? standIn;
    return invoke === undefined ? Promise.resolve(undefined) : invoke(command, args);
  });
}
