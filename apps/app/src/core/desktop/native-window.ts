// The desktop window's native side, where the page is that window: the app's scheme through synchronous requests, and Tauri's `invoke` for
// the device's commands. Anywhere else (a browser tab, a phone) there is none, and the page keeps its own WebAssembly core and no platform
// keys, as before.
import { type DeviceInvoke, type Door, requestDoor, type SyncRequest, schemeBase } from "./native-door.ts";

export interface WindowNative {
  readonly door: Door;
  readonly invoke: DeviceInvoke;
}

/** The window's native side, read at each call and never kept; undefined outside the desktop app's window. */
export function windowNative(): WindowNative | undefined {
  // Tauri's own: `withGlobalTauri` is off, so this is the one way in, there only in the app's window, and its capabilities decide the commands.
  const internals: unknown = Reflect.get(globalThis, "__TAURI_INTERNALS__");
  if (typeof internals !== "object" || internals === null) {
    return undefined;
  }
  const invoke: unknown = Reflect.get(internals, "invoke");
  const request: unknown = Reflect.get(globalThis, "XMLHttpRequest");
  const place: unknown = Reflect.get(globalThis, "location");
  if (typeof invoke !== "function" || typeof request !== "function" || typeof place !== "object" || place === null) {
    return undefined;
  }
  const protocol = String(Reflect.get(place, "protocol"));
  return {
    door: requestDoor(() => Reflect.construct(request, []) as SyncRequest, schemeBase(protocol)),
    invoke: (command, args) => Promise.resolve(Reflect.apply(invoke, internals, [command, args])),
  };
}
