/** The range Settings offers for tasks at once, and what its row says (client protocol, rule 1000). Plain values, so a test reads them with no app around. */
import { t } from "@lingui/core/macro";
import { TASKS_AT_ONCE_MAX, TASKS_AT_ONCE_MIN } from "@sylo/protocol/client/prefs";

export { TASKS_AT_ONCE_MAX, TASKS_AT_ONCE_MIN };

/** What the section says: the one short line under the setting. Getters, so each reads the language when a screen draws it. */
export const TASKS_AT_ONCE_WORDS = {
  get title() {
    return t`Tasks at once`;
  },
  get line() {
    return t`More tasks at once uses Sparks or your model usage faster.`;
  },
  /** The value as read out: "10". */
  value: (count: number): string => String(count),
};
