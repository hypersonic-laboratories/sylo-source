/**
 * The name of the biometric (or fallback) the system will ask for, for copy that must branch on it
 * ("Unlock with Touch ID" / "Unlock with Face ID" / "Unlock with your passcode"), and whether one is set up now.
 *
 *   const bio = useBiometryName(); // 'Face ID' | 'Touch ID' | 'your fingerprint' | 'face unlock' | 'your fingerprint or face' | 'your passcode' | 'your passkey'
 *   const { name, enrolled } = useBiometry();
 *
 * The name comes from what is enrolled, not from the sensors the phone has: a phone with a face sensor and no face set up has no biometric, so it
 * names its passcode and is not `enrolled`. The words are the platform's own: Face ID and Touch ID on an iPhone, a fingerprint or face unlock on
 * Android (which has no Face ID).
 *
 * Starts neutral until the device answers, so callers can avoid naming the wrong one; `name` gives a neutral phrase meanwhile.
 */
import { t } from "@lingui/core/macro";
import * as LocalAuthentication from "expo-local-authentication";
import { useEffect, useState } from "react";
import { Platform } from "react-native";
import { desktopSystem } from "../core/desktop/system";
import type { Biometrics } from "../core/device/key-store";
import { platformKeys } from "../core/device/platform-keys";
import { inDesktopApp } from "../core/platform/web-passkey";

/** A biometry whose name is said when it is read, so a name held in the cache follows the language. */
const named = (say: () => string, enrolled: boolean): Biometry => ({
  get name() {
    return say();
  },
  enrolled,
});

export interface Biometry {
  /** What the system asks for: a biometric by its platform's name when one is enrolled, else the passcode. */
  readonly name: string;
  /** Whether a fingerprint or face is set up on this phone now. Unknown (false) until the device answers. */
  readonly enrolled: boolean;
}

/** The names a biometric goes by, for copy that wants the biometric and not a fallback. */
export const BIOMETRY_NAMES: ReadonlySet<string> = new Set(["Face ID", "Touch ID", "your fingerprint", "face unlock", "your fingerprint or face"]);

/** What `getEnrolledLevelAsync` and `supportedAuthenticationTypesAsync` say, as the biometry the person has. Pure: the platform is given. */
export function biometryOf(os: string, types: readonly number[], level: number): Biometry {
  const { FACIAL_RECOGNITION, FINGERPRINT } = LocalAuthentication.AuthenticationType;
  // Sylo's keys on Android ask for a strong biometric (SyloKeysModule): a face unlock that is only of the weak class is set up, but can never be used for them
  const biometric = level >= (os === "android" ? LocalAuthentication.SecurityLevel.BIOMETRIC_STRONG : LocalAuthentication.SecurityLevel.BIOMETRIC_WEAK);
  const face = types.includes(FACIAL_RECOGNITION);
  const finger = types.includes(FINGERPRINT);
  if (!biometric || (!face && !finger)) {
    return named(() => t`your passcode`, false);
  }
  if (os === "ios") {
    return named(() => (face ? t`Face ID` : t`Touch ID`), true);
  }
  // Android lists the sensors, not which is enrolled: with both, the phone asks for whichever is
  return named(() => (face && finger ? t`your fingerprint or face` : face ? t`face unlock` : t`your fingerprint`), true);
}

/** Reads the device once. */
export async function readBiometry(os: string = Platform.OS): Promise<Biometry> {
  const [types, level] = await Promise.all([LocalAuthentication.supportedAuthenticationTypesAsync(), LocalAuthentication.getEnrolledLevelAsync()]);
  return biometryOf(os, types, level);
}

/** What a biometric is called in "needs …" copy: the platform's own words. */
export const biometryAsk = (os: string = Platform.OS): string => (os === "ios" ? t`Face ID or Touch ID` : t`a fingerprint or face unlock`);

/**
 * The device the person holds right now: a phone, a browser tab, or the desktop app's window, on a Mac (which has Touch ID keys) or on another computer
 * (Windows and Linux keep no fingerprint or face key, so a saved login or a card is never used there whatever is set up).
 */
export type Here = "phone" | "mac" | "computer" | "browser";

/** Where this build runs. Pure: the platform, the desktop window and its system are given (the defaults read them). */
export const hereOf = (os: string = Platform.OS, desktop: boolean = inDesktopApp(), system: string | undefined = desktopSystem()): Here =>
  os !== "web" ? "phone" : !desktop ? "browser" : system === "macos" ? "mac" : "computer";

/** "this phone", "this browser" or "this computer": the device a card or note speaks of, never another one. */
export const thisHere = (here: Here = hereOf()): string =>
  here === "mac" || here === "computer" ? t`this computer` : here === "browser" ? t`this browser` : t`this phone`;

/** The same after a preposition: "on this phone", "in this browser", "on this computer". */
export const onHere = (here: Here = hereOf()): string =>
  here === "mac" || here === "computer" ? t`on this computer` : here === "browser" ? t`in this browser` : t`on this phone`;

/** Whether this device can check the person with something they can set up: a phone's biometric, a Mac's Touch ID. A browser tab, Windows and Linux cannot. */
export const setsUp = (here: Here = hereOf()): boolean => here === "phone" || here === "mac";

/** What to set up so this device can check the person, in its own words; only where `setsUp`. */
export const checkAsk = (here: Here = hereOf(), os?: string): string => (here === "mac" ? t`Touch ID` : biometryAsk(os));

/** The first letter up, for a name that begins a sentence ("your fingerprint" at its start). */
export const sentenceStart = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export type Withheld = "passcode" | "no_check" | "unavailable" | "offline";

/**
 * Why the Vault offers no saved login on this phone, in the platform's own words. A fingerprint or face that is set up now, though Sylo's keys
 * were made before it was, is said so; a phone with none set up (whatever sensors it has) is told what to set up. Never "Face ID" on Android.
 */
export function withheldText(withheld: Withheld, bio: Biometry, os?: string, here: Here = hereOf(os)): string {
  if (withheld === "unavailable") return t`Your Vault can’t be opened right now.`;
  // away from your Sylo the Vault can't be opened, and it opens by itself when the connection returns: the card is not a dead end
  if (withheld === "offline") return t`Your Vault opens when you’re back online. This card is ready then.`;
  // a browser tab, Windows and Linux keep no fingerprint or face key, so nothing set up there changes this: say so
  const where = onHere(here);
  if (!setsUp(here)) return t`Saved logins can’t be used ${where}. Sign in yourself here.`;
  // a check set up now, though Sylo's keys were made before it was: said so, on the device the person holds
  if (bio.enrolled) {
    const check = sentenceStart(bio.name);
    const device = thisHere(here);
    return t`${check} was set up after Sylo was on ${device}, so saved logins can’t use it yet. Sign in yourself for now.`;
  }
  if (here === "mac") {
    const check = checkAsk(here);
    return t`Saved logins need ${check} set up ${where}.`;
  }
  const check = biometryAsk(os);
  return t`Saved logins need ${check} set up on this phone.`;
}

/**
 * What a Mac's desktop window asks for, from what its keys say (`keys/biometrics`): Touch ID when the Mac's keys take it, else the password. Pure: the
 * keys' word is given. Only a Mac has Touch ID keys (`hereOf`); another computer keeps `your passkey`.
 */
export function macBiometryOf(said: Biometrics): Biometry {
  return said === "available" ? named(() => t`Touch ID`, true) : named(() => t`your Mac’s password`, false);
}

/** The Mac's desktop window reads its keys once they are there; any other web page (a browser tab, Windows, Linux) is the passkey it was. Null: not read yet. */
function webBiometry(): Biometry | null {
  if (hereOf() !== "mac") return named(() => t`your passkey`, false);
  try {
    const keys = platformKeys();
    return keys === undefined ? null : macBiometryOf(keys.biometrics());
  } catch {
    return null;
  }
}

let cached: Biometry | null = null;
const NEUTRAL: Biometry = named(() => t`your device`, false);

export function useBiometry(): Biometry {
  const [bio, setBio] = useState<Biometry | null>(() => {
    if (cached === null && Platform.OS === "web") cached = webBiometry();
    return cached;
  });
  useEffect(() => {
    if (cached) return;
    let alive = true;
    if (Platform.OS === "web") {
      // the Mac's window was not ready to say at the first draw: asked again as it settles
      const timer = setTimeout(() => {
        cached = webBiometry();
        if (alive && cached) setBio(cached);
      }, 500);
      return () => {
        alive = false;
        clearTimeout(timer);
      };
    }
    readBiometry()
      .then((next) => {
        cached = next;
        if (alive) setBio(next);
      })
      .catch(() => alive && setBio(named(() => t`your passcode`, false)));
    return () => {
      alive = false;
    };
  }, []);
  // why neutral until answered: never name Face ID on a passcode-only device, even for a frame
  return bio ?? NEUTRAL;
}

export function useBiometryName(): string {
  return useBiometry().name;
}
