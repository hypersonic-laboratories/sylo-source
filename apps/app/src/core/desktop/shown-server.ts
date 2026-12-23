// The server of the person's own the desktop window is on, told to the window's native side, which shows it where the page doesn't paint: the
// window's title and the tray (apps/desktop/src-tauri/src/shown_server.rs). The window's one pin state tells it (core/platform/storage.ts, whose
// `onPin` hears every read and adoption of the pin): once the pin is known and at each change, choose, change, the gate's two updates and leave.
// The native side starts with none and goes back to none whenever the page loads, so a window that was never pinned sends nothing at all.
import type { Pin } from "../server/pin.ts";
import type { DeviceInvoke } from "./native-door.ts";

/** What the native side is told of a server: the origin the person confirmed, and its code's first group, which the sign-in screen shows too. */
export interface ToldServer {
  readonly origin: string;
  readonly group: string;
}

export function toldServerOf(pin: Pin | undefined): ToldServer | undefined {
  return pin === undefined ? undefined : { origin: pin.origin, group: pin.fingerprint.split("-")[0] ?? "" };
}

/**
 * A teller for the window's pin: each pin it is handed goes to the native side only when it differs from what the native side last answered for,
 * so the first pin known is told, a newer release at the same address is not, and none is told only after a server was. One word is on its way at
 * a time, and the native side hears them in order: what the page held meanwhile goes once it answers. A word that found no native side, or that it
 * refused, counts as not told, so the next pin the page is handed sends it again; nothing is sent again by itself. `invoke` is read at each call
 * (the window's, undefined anywhere else), and nothing the native side answers, or throws, reaches the page.
 */
export function serverTeller(invoke: () => DeviceInvoke | undefined): (pin: Pin | undefined) => void {
  let told: string | undefined;
  let wanted: ToldServer | undefined;
  let busy = false;
  const send = (): void => {
    const key = keyOf(wanted);
    if (busy || key === told) {
      return;
    }
    const call = start(invoke, wanted);
    if (call === undefined) {
      return;
    }
    busy = true;
    call.then(
      () => {
        told = key;
        busy = false;
        send();
      },
      () => {
        busy = false;
        if (keyOf(wanted) !== key) {
          send();
        }
      },
    );
  };
  return (pin) => {
    wanted = toldServerOf(pin);
    send();
  };
}

function keyOf(server: ToldServer | undefined): string | undefined {
  return server === undefined ? undefined : `${server.origin} ${server.group}`;
}

/** The call telling `server`, or undefined where there is no native side or it threw at once. */
function start(invoke: () => DeviceInvoke | undefined, server: ToldServer | undefined): Promise<unknown> | undefined {
  try {
    return invoke()?.("window_server", { server: server ?? null });
  } catch {
    return undefined;
  }
}
