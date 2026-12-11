/**
 * This device's copy of each account's yes to the AI consent, by the account's user id (features/onboarding/ai-consent.ts `AiConsentCache`): a store
 * of its own, which a sign-out never clears, and which the backend's record settles each time a signed-in session can read it. Only an id, a
 * version and a time are kept, never a word.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";

import {
  AI_CONSENT_ASKED,
  type AiConsentCache,
  type AiConsentRecord,
  type AiConsentSource,
  consentAccount,
  peopleAiConsent,
  settleAiConsent,
} from "@/features/onboarding/ai-consent";
import { useSession } from "@/session/session";

import { zustandStorage } from "./storage";

/** The most accounts kept: a phone signs in to a few at most, and the oldest yes goes first. */
const MOST = 16;

type Kept = { accepted: Readonly<Record<string, AiConsentRecord>> };

/** Only what this module wrote comes back: anything else is no yes at all. */
function readKept(held: unknown): Record<string, AiConsentRecord> {
  if (typeof held !== "object" || held === null) return {};
  const kept: [string, AiConsentRecord][] = [];
  for (const [account, value] of Object.entries(held).slice(-MOST)) {
    if (typeof value !== "object" || value === null) continue;
    const { version, at } = value as Record<string, unknown>;
    if (typeof version === "string" && typeof at === "number") kept.push([account, { version, at }]);
  }
  return Object.fromEntries(kept);
}

const useAiConsent = create<Kept>()(
  persist(() => ({ accepted: {} }), {
    name: "sylo.ai-consent",
    storage: zustandStorage,
    version: 1,
    merge: (held, current) => ({ ...current, accepted: readKept((held as { accepted?: unknown } | null)?.accepted) }),
  }),
);

// own keys only: an id is the backend's text, and no name may reach an object's prototype
const heldBy = (accepted: Readonly<Record<string, AiConsentRecord>>, account: string): AiConsentRecord | null =>
  Object.hasOwn(accepted, account) ? (accepted[account] ?? null) : null;

export const deviceAiConsent: AiConsentCache = {
  accepted: (account) => heldBy(useAiConsent.getState().accepted, account),
  keep: (account, record) => {
    const { [account]: _old, ...rest } = useAiConsent.getState().accepted;
    useAiConsent.setState({ accepted: Object.fromEntries([...Object.entries(rest), [account, { version: record.version, at: record.at }]].slice(-MOST)) });
  },
  forget: (account) => {
    const { accepted } = useAiConsent.getState();
    if (!Object.hasOwn(accepted, account)) return;
    const { [account]: _gone, ...rest } = accepted;
    useAiConsent.setState({ accepted: rest });
  },
  subscribe: (listener) => useAiConsent.subscribe(listener),
};

/**
 * A dev token's sign-in, which only a local edge takes, has no backend session to record a yes against: it is kept on this device alone. Production
 * refuses dev tokens, so no store build ever uses this.
 */
export const DEV_TOKEN_CONSENT: AiConsentSource = {
  read: async () => "unknown",
  record: async (version) => ({ version, at: Date.now() }),
  withdraw: async () => true,
};

/** Where the signed-in account's yes is kept: the backend's record through the session's people routes, or none yet (no session to reach it). */
export function consentSource(): AiConsentSource | undefined {
  const { credential, people } = useSession.getState();
  if (credential?.kind === "dev") return DEV_TOKEN_CONSENT;
  return people === undefined ? undefined : peopleAiConsent(people);
}

// the backend's record settles this device's copy as each signed-in session can first read it: at launch, and at each sign-in
if (AI_CONSENT_ASKED) {
  let read: unknown;
  useSession.subscribe((s) => {
    if (s.people === read) return;
    read = s.people;
    const account = consentAccount(s.credential);
    const source = consentSource();
    if (account !== undefined && s.people !== undefined && source !== undefined) void settleAiConsent(source, deviceAiConsent, account).catch(() => undefined);
  });
}
