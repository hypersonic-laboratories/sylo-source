// Which devices offer what of pairing: Devices and Add a device where a device can add another, and the scanner on a phone.

/** What decides it: the platform as React Native names it, whether this is the desktop app's window, and whether it's the sample-data build. */
export interface ReachFacts {
  readonly platform: string;
  readonly isDesktop: boolean;
  readonly isSample: boolean;
}

const isPhone = (platform: string): boolean => platform === "ios" || platform === "android";

/**
 * A phone or the desktop app adds devices: each holds the account's keys to hand on. A browser never does, logged in through a phone or
 * not, as only a full device approves a new one. The sample-data build shows it everywhere, so a browser can look at the screens.
 */
export function addsDevices(facts: ReachFacts): boolean {
  return isPhone(facts.platform) || facts.isDesktop || facts.isSample;
}

/** The scanner is a phone's: the desktop app and browsers type codes. The sample-data build offers it everywhere, with a stand-in picture. */
export function scansCodes(facts: ReachFacts): boolean {
  return isPhone(facts.platform) || facts.isSample;
}

/**
 * How Use another device begins (and Add a device once its first page is passed, AddIntro), with no choice to make first: a phone opens its camera at once (`scan`), and anything else shows
 * its own code at once (`show`). A page opened from a join notice (`asked`) says a device asked first, and waits for the person to scan or type
 * the code that device shows (`ask`).
 */
export function pairingOpening(facts: ReachFacts, asked: boolean): "scan" | "show" | "ask" {
  if (asked) {
    return "ask";
  }
  return scansCodes(facts) ? "scan" : "show";
}

/** The steps at which the camera may stay up: the person is still choosing how to pair. Once a code is being checked or answered, the page moves on by itself. */
export function cameraStays(step: string): boolean {
  return step === "idle" || step === "showing" || step === "typing" || step === "ended";
}
