// What this device kept of its session, read once at launch (SessionBridge.tsx). Each value is read on its own: a profile, a phone check or
// a standing that can't be read leaves the rest as kept, and never the sign-in. Before Oct 19 the four went together through one
// Promise.all and any one refusal opened the app signed out, on Android where a secure-store read can fail early in a launch (expo-secure-
// store can throw when the Keystore refuses a read) as much as anywhere. The sign-in is read again a few times before it counts as gone, so a
// store slow to come up after an update doesn't sign the person out; the read deletes nothing, so a later launch still finds it.
import { type Credential, loadCredential } from "../core/auth/credentials.ts";
import { forgetPendingSignIn } from "../core/auth/pending-sign-in.ts";
import { loadPhoneChecked } from "../core/auth/phone-step.ts";
import { type KnownProfile, loadProfile } from "../core/onboarding/profile.ts";
import type { DeviceStore } from "../core/platform/device-store.ts";
import { hasKeptStanding } from "../core/recovery/standing.ts";

export type Loaded = {
  credential: Credential | undefined;
  profile: KnownProfile | undefined;
  phoneCheckedFor: string | undefined;
  /** This device kept that it was on an account (src/core/recovery/standing.ts): it has signed in before. */
  hasStood: boolean;
  /**
   * The person signed out in this run. A launch that finds no sign-in doesn't say that: a store may refuse the read or answer as an empty one, and the app
   * itself sends a person back to sign in. What can't be had again is wiped only for this (core/cache/cache.ts `CacheWipe`).
   */
  hasLeft?: boolean;
};

/** How many times the sign-in is read before a store that keeps refusing counts as holding none, and the pause between reads. */
export const CREDENTIAL_READS = 3;
export const CREDENTIAL_PAUSE_MS = 250;

export type KeptOptions = {
  /** A browser under the switch logs in through a phone and keeps no sign-in or phone check of its own (core/companion/web-login.ts). */
  readonly isCompanion: boolean;
  readonly pause?: (ms: number) => Promise<void>;
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function readKept(store: DeviceStore, options: KeptOptions): Promise<Loaded> {
  const pause = options.pause ?? wait;
  const [credential, profile, phoneCheckedFor, hasStood] = await Promise.all([
    options.isCompanion ? undefined : credentialOf(store, pause),
    loadProfile(store).catch(() => undefined),
    options.isCompanion ? undefined : loadPhoneChecked(store).catch(() => undefined),
    hasKeptStanding(store).catch(() => false),
  ]);
  return { credential, profile, phoneCheckedFor, hasStood };
}

async function credentialOf(store: DeviceStore, pause: (ms: number) => Promise<void>): Promise<Credential | undefined> {
  for (let read = 1; ; read += 1) {
    try {
      return await loadCredential(store);
    } catch {
      if (read >= CREDENTIAL_READS) return undefined;
      await pause(CREDENTIAL_PAUSE_MS * read);
    }
  }
}

/**
 * What a launch that found a session tidies: the code on its way from that sign-in. The sign-in page forgets it once the session is kept, but
 * an app that ended in between, or a keep that took too long (signin/flow.ts, KEEP_MS), leaves it; it would otherwise open the next sign-in,
 * after a sign-out, on a code step for a code already used. Its own write, apart from the read above, which deletes nothing.
 */
export async function settleKept(store: DeviceStore, kept: Loaded): Promise<void> {
  if (kept.credential?.kind === "session") await forgetPendingSignIn(store).catch(() => undefined);
}
