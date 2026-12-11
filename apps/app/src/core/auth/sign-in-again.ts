// A sign-in that named no device identity, or another device's, starts no account (backend API spec, rule 22): a phone that signed in before
// it could make its device, then made it, must sign in once more naming it. Its enrollment, refused so, sends the person back to sign-in, once
// per device identity, so a phone whose device keeps changing never loops; a phone with no device at all never gets here.
import type { DeviceStore } from "../platform/device-store.ts";
import type { Enroll } from "./session-tokens.ts";

/** The device identity this phone last sent the person back to sign in for, kept so the next launch doesn't send them again for it. */
const ASKED_KEY = "sylo.sign-in-again";

export interface SignInAgainInput {
  readonly store: DeviceStore;
  /** This device's identity public key, base64url, as a sign-in names it; undefined where it has no device. */
  readonly identity: () => Promise<string | undefined>;
  /** Sends the person back to sign in, which names this device's identity. */
  readonly signInAgain: () => void;
}

/** `enroll`, sending the person back to sign-in when the backend refuses it for the identity the sign-in named. */
export function enrollOrSignInAgain(enroll: Enroll, input: SignInAgainInput): Enroll {
  let askedFor: string | undefined;
  return async (backendToken) => {
    const result = await enroll(backendToken);
    if (result?.ok !== false || result.problem !== "identity_mismatch") {
      return result;
    }
    const identity = await input.identity();
    // Checked and set with no await between, so connections enrolling at once send the person back once.
    if (identity === undefined || askedFor === identity) {
      return result;
    }
    askedFor = identity;
    const asked = await input.store.get(ASKED_KEY).catch(() => undefined);
    if (asked !== identity) {
      await input.store.set(ASKED_KEY, identity).catch(() => undefined);
      input.signInAgain();
    }
    return result;
  };
}
