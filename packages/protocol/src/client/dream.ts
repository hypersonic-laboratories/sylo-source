// What the nightly tidy proposes, and the person's answer (client protocol, rules 1019 to 1021, minor 204): a proposal reaches a device as a `receipt` of the
// kind `dream` that stands open until the person keeps or drops it, and the device answers with `dream_answer`. The card holds the words of the proposal and
// counts, sealed in the person's own storage as any receipt is; nothing is filed before the person keeps it.

/** The minor that added the dream cards (rules 1019 to 1021): `dream_answer` and `dream_answer_result`. */
export const DREAM_MINOR = 204;

export const DREAM_CLIENT_TYPES = ["dream_answer"] as const;
export const DREAM_SERVER_TYPES = ["dream_answer_result"] as const;

/** The kinds of card (rule 1019): a page to make, a link between two subjects, a pattern worth keeping as a fact. */
export const dreamKinds = ["page", "link", "habit"] as const;
export type DreamKind = (typeof dreamKinds)[number];

/** The states of a card, as the receipt's `change` says (rule 1019). */
export const dreamStates = ["proposed", "kept", "dropped"] as const;
export type DreamState = (typeof dreamStates)[number];

/** How an answer went (rule 1020): the card was kept, was dropped, or was no longer open (answered already, or expired). */
export const dreamOutcomes = ["kept", "dropped", "gone"] as const;
export type DreamOutcome = (typeof dreamOutcomes)[number];
