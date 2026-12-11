/**
 * The version of the Terms and Privacy Policy the sign-in's line points at, as the date they were last changed. Signing in records it with the
 * agreement (state/onboarding.ts `recordConsent`), and the backend keeps it too (`put_terms`, backend API spec rule 185; features/people/terms.ts
 * sends it); a person whose record is older than this is the one to show "We've updated our terms" to once, after signing in (features/people/
 * TermsSheet.tsx). Bump it only with a change to either document.
 *
 * 2026-11-19: the Terms gain the line on abuse between people (features/people/terms.ts `ZERO_TOLERANCE_LINE`), which multiplayer needs before
 * anyone can reach anyone else (the backend's MULTIPLAYER_TERMS_VERSION names the same date or an earlier one). The owner confirms the date
 * and the line in the public Terms.
 */
export const TERMS_VERSION = "2026-11-19";
