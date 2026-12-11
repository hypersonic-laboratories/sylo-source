/**
 * The designed phone steps (screens/(onboarding)/phone.tsx, phone-code.tsx), kept for the prototype: a build with a backend
 * signs in with src/core's screens (screens/(onboarding)/sign-in.tsx, verify.tsx), and the prototype answers on
 * sample data without calling these, so the driver here stays the stub that says sign-in moved.
 *
 *   await sendCode(country, digits)            // throws AuthError
 *   const { returning } = await verifyCode(c)  // throws AuthError
 */
import type { Country } from "@/features/onboarding/phone/countries";
import { toE164 } from "@/features/onboarding/phone/format";

import { phoneDriver } from "./driver";
import { toAuthError } from "./errors";

export async function sendCode(country: Country, digits: string): Promise<void> {
  try {
    await phoneDriver.sendCode(toE164(country, digits));
  } catch (e) {
    throw toAuthError(e);
  }
}

export async function verifyCode(code: string): Promise<{ returning: boolean }> {
  try {
    await phoneDriver.confirmCode(code);
    return { returning: false };
  } catch (e) {
    throw toAuthError(e);
  }
}
