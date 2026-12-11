/**
 * Turning Remote on. In the desktop app that is this Mac, and Remote is one switch for the whole Mac: it is turned on first, with the Mac's own
 * confirmation, and only then does Remote add itself (and set up Claude Code on the Mac, as it does once added). Declined, nothing changes. Elsewhere
 * (a phone, the web) the computers say whether Remote is on over there, so this only adds Remote here.
 */

import { setup } from "./setup";

/** This window's Mac: whether it has one that is linked, whether its switch is on, and the way to turn it on (the Mac asks the person). */
export interface MacSwitch {
  readonly here: boolean;
  readonly on: boolean;
  readonly set: (on: boolean) => Promise<{ readonly ok: boolean; readonly saved?: boolean } | null>;
}

/** True once Remote is added here; false when the Mac's confirmation was declined (or could not be asked), and then nothing changed. */
export async function turnOn(add: () => void, mac: MacSwitch): Promise<boolean> {
  if (mac.here && !mac.on) {
    const answer = await mac.set(true);
    if (answer === null || !answer.ok || answer.saved !== true) return false;
  }
  add();
  // the person's own press: the Macs that come up under it are set up, not only looked at
  setup.turnedOn();
  return true;
}
