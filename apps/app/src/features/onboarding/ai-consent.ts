/**
 * The yes to what is sent to the AI services that work for the person (App Store 5.1.1(i) and 5.1.2(i)): where it is asked, which version of the
 * disclosure it answers, and where an account's answer is kept. The screen is ./Consent.tsx; the walk holds on it (./path.ts, "consent").
 */
import type { Credential } from "@/core/auth/credentials";
import type { PeopleBackend } from "@/core/people/backend";

/**
 * Asked in the iPhone app alone: an iPad runs that same app (the store build has no tablet layout), and Android, the web and the desktop app never
 * ask or wait on it. `EXPO_OS` is the bundle's platform, written in by Expo's Babel preset; Node's tests have none, so they read "not asked".
 */
export const AI_CONSENT_ASKED: boolean = asksAiConsent(process.env.EXPO_OS);

export function asksAiConsent(os: string | undefined): boolean {
  return os === "ios";
}

/** The day what the screen discloses last changed (what is sent, or who receives it): an account that said yes to an older one is asked again. */
export const AI_CONSENT_VERSION = "2026-12-09";

/** An account's yes: the version of the disclosure it read, and when the backend recorded it. */
export interface AiConsentRecord {
  readonly version: string;
  readonly at: number;
}

/** Where the account's yes is kept: the backend's record (rules 184, 220 and 221), the one truth every device of the account reads. */
export interface AiConsentSource {
  /** The account's record, null for none, or "unknown" when it couldn't be read. */
  read(): Promise<AiConsentRecord | null | "unknown">;
  /** Records a yes to `version`: the record as it stands after, or undefined when it didn't arrive. */
  record(version: string): Promise<AiConsentRecord | undefined>;
  /** Deletes the account's record: whether that arrived. */
  withdraw(): Promise<boolean>;
}

/**
 * This device's copy of each account's yes, by the account's user id: what the walk reads at once, so a known yes never waits on the network. A
 * sign-out keeps it (the yes is the account's), and another account on the same phone has its own, or none.
 */
export interface AiConsentCache {
  accepted(account: string): AiConsentRecord | null;
  keep(account: string, record: AiConsentRecord): void;
  forget(account: string): void;
  subscribe(listener: () => void): () => void;
}

/** Whether a yes answers the disclosure shown now. Versions are days written `YYYY-MM-DD`, which order as their text does. */
export function consentCurrent(record: AiConsentRecord | null | undefined, current: string = AI_CONSENT_VERSION): boolean {
  return record != null && record.version >= current;
}

/** The account a credential signs in to, as the cache knows it: the user id, or "dev" for a dev token (which names none); none when signed out. */
export function consentAccount(credential: Credential | undefined): string | undefined {
  if (credential === undefined) return undefined;
  return credential.kind === "session" ? credential.user : "dev";
}

/**
 * Takes the backend's answer into this device's copy: its record replaces the copy, and none read forgets it (withdrawn on another device, or the
 * review address, whose yes is never answered). An answer that couldn't be read leaves the copy, so no copy at all means the screen is shown.
 */
export async function settleAiConsent(source: AiConsentSource, cache: AiConsentCache, account: string): Promise<void> {
  const before = cache.accepted(account);
  const read = await source.read();
  // an Allow or a withdrawal made here while the read was on its way is newer than what it found
  if (read === "unknown" || cache.accepted(account) !== before) return;
  if (read === null) cache.forget(account);
  else cache.keep(account, read);
}

/** Allow: the yes goes to the backend first, and only once it is recorded there is it kept here. Whether it was. */
export async function acceptAiConsent(source: AiConsentSource, cache: AiConsentCache, account: string, version: string): Promise<boolean> {
  const record = await source.record(version);
  if (record === undefined) return false;
  cache.keep(account, record);
  return true;
}

/** Withdraw: the backend's record goes first, then this device's copy. Whether it did. */
export async function withdrawAiConsent(source: AiConsentSource, cache: AiConsentCache, account: string): Promise<boolean> {
  if (!(await source.withdraw())) return false;
  cache.forget(account);
  return true;
}

/** The backend's record, through the session's people routes. */
export function peopleAiConsent(people: Pick<PeopleBackend, "standing" | "recordAiConsent" | "withdrawAiConsent">): AiConsentSource {
  return {
    read: async () => {
      const standing = await people.standing();
      return standing.ok ? (standing.value.aiConsent ?? null) : "unknown";
    },
    record: async (version) => {
      const recorded = await people.recordAiConsent(version);
      return recorded.ok ? recorded.value : undefined;
    },
    withdraw: async () => (await people.withdrawAiConsent()).ok,
  };
}
