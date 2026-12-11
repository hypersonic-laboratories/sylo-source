import { t } from "@lingui/core/macro";
/**
 * The updated Terms, once (design 3.6; people spec, rule 15): who is shown "We've updated our terms", and the record of the version accepted,
 * on this device (state/onboarding.ts `termsVersion`) and at the backend (`put_terms`, a date and no word of the Terms). A legal step, not one
 * of your Sylo's gates: the same in lab and in the default mode.
 *
 * The sheet is shown to a person whose accepted version is older than `TERMS_VERSION`, on this device and at the backend alike; Continue is
 * the agreement and records it in both, so it never comes back. A version the backend holds and this device doesn't (accepted on another of
 * the person's devices) is taken here without asking again; one this device holds and the backend doesn't (a sign-in, which records the
 * current version on the device, or a record that didn't arrive) is sent quietly. Put away without Continue, it waits for the next launch.
 */
import type { PeopleBackend } from "@/core/people/backend";

/**
 * The line on abuse between people that the Terms gain with multiplayer, shown on the sheet. Drafted wording: the owner confirms it, and the
 * public Terms carry the same line from `TERMS_VERSION`'s date (features/privacy/terms.ts). One constant, so the sheet and any later screen
 * say the same words.
 */
export const ZERO_TOLERANCE_LINE = (): string => t`Sylo has zero tolerance for abusive or objectionable content and for people who post it.`;

export const TERMS_WORDS = {
  title: (): string => t`We’ve updated our terms`,
  agree: (): string => t`By continuing, you agree to the updated Terms and Privacy Policy.`,
  read: (): string => t`Read the Terms`,
  readHint: (): string => t`Opens the Terms on sylo.im`,
  continue: (): string => t`Continue`,
  continueHint: (): string => t`Agrees to the updated Terms and Privacy Policy`,
};

/**
 * What to do about the Terms, from the version accepted on this device and the one the backend holds (`unknown` when it couldn't be read):
 * nothing; send this device's to the backend; take the backend's here; or ask.
 */
export type TermsStep = "done" | "record" | "adopt" | "ask";

/** Versions are days written `YYYY-MM-DD`, which order as their text does. */
const atLeast = (version: string | null | undefined, current: string): boolean => version !== null && version !== undefined && version >= current;

export function termsStep(input: { readonly local: string | null; readonly backend: string | null | "unknown"; readonly current: string }): TermsStep {
  const { local, backend, current } = input;
  if (atLeast(local, current)) {
    return backend === "unknown" || atLeast(backend, current) ? "done" : "record";
  }
  return backend !== "unknown" && atLeast(backend, current) ? "adopt" : "ask";
}

/** The device's side of the record: what it accepted, and how to keep a newer one. */
export interface TermsLocal {
  readonly accepted: () => string | null;
  readonly keep: (version: string) => void;
}

// Asked at most once while the app runs: a sheet put away waits for the next launch, and a screen that mounts the host again doesn't bring it back.
// Set only when the sheet is actually shown (`claimTermsAsk`), so a check whose answer was dropped (its host gone, or the session's people
// source made again while it waited) doesn't use up the run's one ask.
let askedThisRun = false;

/** Forgets that the sheet was asked this run (tests, and a sign-out, after which another person may sign in). */
export function forgetTermsAsked(): void {
  askedThisRun = false;
}

/** Takes the run's one ask, just before the sheet is shown: true the first time, false after (the sheet is not shown again this run). */
export function claimTermsAsk(): boolean {
  if (askedThisRun) return false;
  askedThisRun = true;
  return true;
}

/**
 * Reads the backend's record once and settles what the step says: records or takes the version without a word, or answers true when the sheet
 * is to be shown and hasn't been this run. It doesn't take the ask itself: the caller does, with `claimTermsAsk`, once it shows the sheet.
 */
export async function checkTerms(people: Pick<PeopleBackend, "standing" | "recordTerms">, local: TermsLocal, current: string): Promise<boolean> {
  const standing = await people.standing();
  const backend = standing.ok ? (standing.value.terms?.version ?? null) : "unknown";
  const step = termsStep({ local: local.accepted(), backend, current });
  if (step === "record") {
    await people.recordTerms(current);
  } else if (step === "adopt") {
    local.keep(current);
  } else if (step === "ask") {
    return !askedThisRun;
  }
  return false;
}

/**
 * Continue on the sheet: the agreement, kept on this device at once (so the sheet never comes back here, whatever the network does) and sent to
 * the backend; one that doesn't arrive is sent again at the next launch (`record`). Answers whether the backend took it.
 */
export async function acceptTerms(people: Pick<PeopleBackend, "recordTerms"> | undefined, local: TermsLocal, current: string): Promise<boolean> {
  local.keep(current);
  if (people === undefined) return false;
  const recorded = await people.recordTerms(current);
  return recorded.ok;
}
