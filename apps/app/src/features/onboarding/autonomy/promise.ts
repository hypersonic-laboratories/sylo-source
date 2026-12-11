/**
 * What Sylo promises about asking, per autonomy level. Every line that says "I'll ask first" reads
 * from here, so chat never promises more than the level you chose enforces (every claim
 * literally true). The levels' own lines are in ./copy.ts. Transcendence acts first and tells you after,
 * signing in with a saved login included, so it promises only what still waits for a yes: payments and changes to the Vault (a store build
 * promises what Proactive does).
 */

import { t } from "@lingui/core/macro";
import { useLanguageUpdates } from "@/i18n/Provider";
import { type Autonomy, useOnboarding } from "@/state/onboarding";

// why getters: words read at import would stay English; each read asks the language again
export const AUTONOMY_PROMISE: Record<Autonomy, { short: string; first: string; cardHint: string }> = {
  conservative: {
    get short() {
      return t`I ask before I start anything.`;
    },
    get first() {
      return t`I’ll ask before I start anything, and always before I pay or send something in your name.`;
    },
    get cardHint() {
      return t`Asks to book it. I’ll check with you before anything else.`;
    },
  },
  proactive: {
    get short() {
      return t`Nothing is paid for or sent without your yes.`;
    },
    get first() {
      return t`I’ll always ask before I pay for anything or send anything in your name.`;
    },
    get cardHint() {
      return t`Asks to book it. Nothing is paid without your yes.`;
    },
  },
  transcendence: {
    get short() {
      return t`Payments and Vault changes still need your yes.`;
    },
    get first() {
      return t`I’ll act first and tell you after, signing in included. I’ll always ask before I pay for anything or change your Vault.`;
    },
    get cardHint() {
      return t`Asks to book it. Nothing is paid without your yes.`;
    },
  },
};

/** The chosen level and its promise lines. */
export function useAutonomy() {
  useLanguageUpdates();
  const level = useOnboarding((s) => s.autonomy);
  return { level, ...AUTONOMY_PROMISE[level] };
}

/** The same, outside React (mock scenarios). */
export function autonomyPromise() {
  return AUTONOMY_PROMISE[useOnboarding.getState().autonomy];
}
