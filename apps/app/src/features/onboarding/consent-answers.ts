/** The consent screen's two answers (./Consent.tsx) and Settings' withdrawal, apart from the screens so a test can press them. */
import { MOCK } from "@/api/config";
import { endSession } from "@/auth/endSession";
import { useSession } from "@/session/session";
import { consentSource, deviceAiConsent } from "@/state/ai-consent";
import { leftAiConsent, STEP_ROUTE } from "@/state/onboarding";

import { AI_CONSENT_VERSION, acceptAiConsent, consentAccount, withdrawAiConsent } from "./ai-consent";

/**
 * Allow: the account's yes is recorded at the backend, then kept here, and only then does the walk go on. Answers where to, or undefined when the
 * yes didn't arrive (the screen stays, says so, and Allow can be pressed again). The sample-data build has no backend: there it only goes on.
 */
export async function allowAiConsent(): Promise<string | undefined> {
  if (!MOCK) {
    const account = consentAccount(useSession.getState().credential);
    const source = consentSource();
    if (account === undefined || source === undefined) return undefined;
    if (!(await acceptAiConsent(source, deviceAiConsent, account, AI_CONSENT_VERSION))) return undefined;
  }
  return STEP_ROUTE[leftAiConsent()];
}

/** Don't allow: nothing is recorded or kept for the account, so it is asked again at its next sign-in, and the session ends as Log out ends it. */
export function denyAiConsent(): Promise<void> {
  return endSession();
}

/**
 * Withdraw (Settings): the backend's record goes, then this device's copy, and the session ends, since without a yes nothing may be sent. False when
 * the withdrawal didn't arrive: the person stays signed in, with the yes as it was, and is told so.
 */
export async function withdrawAndSignOut(): Promise<boolean> {
  const account = consentAccount(useSession.getState().credential);
  const source = consentSource();
  if (account === undefined || source === undefined) return false;
  if (!(await withdrawAiConsent(source, deviceAiConsent, account))) return false;
  await endSession();
  return true;
}
