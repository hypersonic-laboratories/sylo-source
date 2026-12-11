// Whether "Remove and lock out" can be done from this device, and how (crypto objects spec, rules 340 and 343): who signs it here, and
// whether the recovery words are asked for. Where it can't, why, so the screen says what to do instead and never offers a button that fails.
import type { RotationSigners } from "./device.ts";

/**
 * `web`: a browser holds no full device's keys, and its core makes no rotation. `desktop`: the desktop app is signed out by a rotation
 * as a phone is, and starts none: the person does it from their phone. `desktop_home`: the same on an account whose Sylo lives on a
 * computer, which moves back to the cloud first. `home_elsewhere`: a phone on such an account: no computer signs a rotation yet, so the
 * Sylo moves back to the cloud first, and the phone then signs it. `no_signer`: the
 * account has no committed recovery words and this device no trusted `biometric` key, so nothing here may sign one (rule 343).
 * `keys_moving`, `unavailable`: this device signs nothing right now. `off`: this build doesn't offer it at all, and says nothing of it.
 */
export type LockOutBlock = "web" | "desktop" | "desktop_home" | "home_elsewhere" | "no_signer" | "keys_moving" | "unavailable" | "off";

/** This build doesn't offer it: nothing is shown, as if it weren't there. */
export const LOCK_OUT_OFF: LockOutStanding = Object.freeze({ can: false, why: "off" });

/**
 * `biometric`: this device's trusted key signs, after Face ID or a fingerprint; `words` says whether the recovery words are asked for too
 * (`ask`: typed, or new ones made when the person can't give them) or simply made new (`new`: the account has none that open anything).
 * `words`: the committed recovery words sign, typed here.
 */
export type LockOutStanding =
  | { readonly can: true; readonly way: "biometric"; readonly words: "ask" | "new" }
  | { readonly can: true; readonly way: "words" }
  | { readonly can: false; readonly why: LockOutBlock };

/** Where the app runs, as a rotation sees it: only a phone's native core makes one. */
export type RotationPlace = "phone" | "web" | "desktop";

/** The place for what this device registers as (backend API spec, rule 24). */
export function placeOf(platform: string): RotationPlace {
  if (platform === "ios" || platform === "android") {
    return "phone";
  }
  return platform === "web" ? "web" : "desktop";
}

/**
 * The standing from where the app runs, what the device says of its signers (undefined for a device whose core makes no rotation), and
 * whether the account has a recovery wrap (undefined when the backend didn't say, which asks for the words rather than guess).
 */
export function standingOf(
  place: RotationPlace,
  signers: RotationSigners | { readonly blocked: string } | undefined,
  hasWrap: boolean | undefined,
): LockOutStanding {
  if (place !== "phone") {
    return { can: false, why: place };
  }
  if (signers === undefined) {
    return { can: false, why: "unavailable" };
  }
  if ("blocked" in signers) {
    return { can: false, why: signers.blocked === "keys_moving" ? "keys_moving" : "unavailable" };
  }
  if (signers.homeElsewhere) {
    return { can: false, why: "home_elsewhere" };
  }
  if (signers.biometric) {
    return { can: true, way: "biometric", words: signers.committed || signers.wrapNamed || hasWrap !== false ? "ask" : "new" };
  }
  return signers.committed ? { can: true, way: "words" } : { can: false, why: "no_signer" };
}
