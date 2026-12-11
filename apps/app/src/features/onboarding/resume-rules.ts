// Which step a sign-in code still on its way reopens (features/onboarding/resume.ts reads where it is kept).
import { PENDING_MS } from "../../core/auth/pending-sign-in.ts";

export type Resume = "/sign-in" | "/phone-code";

/** Where a sample-data code step opened at `sentAt` leads on relaunch: its step while the code lives, else nowhere. */
export function mockResume(sentAt: number | null, now: number): Resume | null {
  return sentAt !== null && now >= sentAt && now - sentAt < PENDING_MS ? "/phone-code" : null;
}

/**
 * Where a launch opens: where the walk lands, except that a walk landing on its start (signing in) with a code still on its way opens on the
 * step that takes the code. Anywhere past the start (the intro after a kill there, the egg, Chat) the walk's own landing stands: a code
 * kept from before is never a reason to go back to signing in.
 */
export function launchRoute(entry: string, start: string, resume: Resume | null): string {
  return entry === start && resume !== null ? resume : entry;
}

/**
 * Whole seconds before a new code may be asked for, counted from when the last one went out: a code step reopened on a relaunch carries on
 * the same countdown (a fresh 30 would let someone wait out the first and still be told to wait), and a clock gone backwards starts it over.
 */
export function resendLeft(sentAt: number | null, now: number, total: number): number {
  if (sentAt === null || now < sentAt) return total;
  return Math.max(0, Math.min(total, Math.ceil(total - (now - sentAt) / 1000)));
}
