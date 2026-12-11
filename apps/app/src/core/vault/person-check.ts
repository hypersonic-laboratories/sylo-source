// The person's check before a secret is shown on this device's screen (rule 127's gate, for what is shown and not sealed): the phone's
// biometric key, or, where the device's keys ask nobody (the web and desktop builds' software keys), the page's own check with the browser's
// platform authenticator. A phone whose biometric key is absent or stopped opening asks the phone's own check through its passcode key; a
// device with no check that asks a person shows nothing.
import type { BiometricCheck, PageCheck, PresenceClass } from "./keys.ts";

/** What the check came to: passed, or why the secret is not shown. */
export type PersonCheck = { readonly ok: true } | { readonly ok: false; readonly code: "cancelled" | "failed" | "passcode" | "no_check" };

/** What a check needs of a device's keys: which kind of keys they are, the presence key that checks, and the phone's biometric check. */
export interface CheckKeys {
  family(): "platform" | "dev";
  presence(): PresenceClass;
  checkBiometric(prompt: string): Promise<BiometricCheck>;
  checkCredential?(prompt: string): Promise<BiometricCheck>;
}

/** The phone's own check through the passcode key, or why there is none. */
async function throughCredential(keys: CheckKeys, prompt: string): Promise<PersonCheck | undefined> {
  if (keys.checkCredential === undefined) {
    return undefined;
  }
  const checked = await keys.checkCredential(prompt);
  if (checked === "passed") {
    return { ok: true };
  }
  if (checked === "failed") {
    return { ok: false, code: "failed" };
  }
  return checked === "cancelled" ? { ok: false, code: "cancelled" } : undefined;
}

/**
 * The biometric key's check, or undefined when the key stopped opening with no sheet (a fingerprint was added since), which the passcode key's
 * check then replaces. A sheet that was shown and not passed ends the press: it never falls through to a second, weaker sheet.
 */
async function throughBiometric(keys: CheckKeys, prompt: string): Promise<PersonCheck | undefined> {
  const checked = await keys.checkBiometric(prompt);
  if (checked === "passed") {
    return { ok: true };
  }
  return checked === "cancelled" || checked === "failed" ? { ok: false, code: checked } : undefined;
}

export async function checkPerson(keys: CheckKeys, prompt: string, pageCheck: ((prompt: string) => Promise<PageCheck>) | undefined): Promise<PersonCheck> {
  const presence = keys.presence();
  if (presence === "biometric") {
    return (await throughBiometric(keys, prompt)) ?? (await throughCredential(keys, prompt)) ?? { ok: false, code: "no_check" };
  }
  // no biometric key (the phone had no fingerprint or face when this device was made, and has one now, or only its device credential): the
  // passcode key asks the phone's own check, which shows on the screen alone; a key that asks nobody is refused by the device
  if (presence === "passcode" || presence === "passkey") {
    return (await throughCredential(keys, prompt)) ?? { ok: false, code: "passcode" };
  }
  // software keys ask nobody, so the page asks: the browser's platform authenticator, when this browser has one
  if (presence === "none" && keys.family() === "dev" && pageCheck !== undefined) {
    const checked = await pageCheck(prompt);
    return checked === "passed" ? { ok: true } : { ok: false, code: checked === "unavailable" ? "no_check" : checked };
  }
  return { ok: false, code: "no_check" };
}
