/** Remote's switches are kept on this device, apart from ./settings.ts so the store and its tests need no native storage. */
import { kv } from "@/state/storage";

import { readMoved } from "./kv-moved";
import { readSwitches, SWITCHES, type Switches, useCodeSettings } from "./settings";

const KEY = "sylo.code.settings";

/** Reads what was kept into the store and keeps each change after it. Once is enough (the app's lifetime); the unsubscribe is for tests and hot reloads. */
export function keepSettings(): () => void {
  let stored: unknown;
  try {
    const raw = readMoved(KEY, "sylo.remote.settings");
    stored = raw === undefined ? undefined : JSON.parse(raw);
  } catch {
    stored = undefined;
  }
  useCodeSettings.setState(readSwitches(stored));
  return useCodeSettings.subscribe((state) => {
    const only = Object.fromEntries(SWITCHES.map((k) => [k, state[k]])) as Switches;
    kv.set(KEY, JSON.stringify(only));
  });
}
