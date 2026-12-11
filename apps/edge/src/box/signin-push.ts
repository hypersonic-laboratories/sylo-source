// Whether a sign-in request is asked of the person's phones when its window ends (client protocol rule 591, change `signin-asks-here`), and the fixed word lab's record
// gives for it. One pure function, so the rule reads in one place: a request is pushed only while it is open and the person is in front of no device; at
// Transcendence acting first nothing asks the person, unless a code the site texted waits on them, or a device said it asks first (`signin_hold` `level`: the level,
// a login's own `ask`, or a login kept for another page of the site, which is asked once at every level, change `signin-site-asks-once`).

/** What the window's end weighs. */
export interface SigninPushInput {
  /** The request is still open. */
  readonly open: boolean;
  /** The attempt waits for a code the site texted the person, which only they have. */
  readonly texted: boolean;
  /** The level was Transcendence acting first, on builds that may, when the request opened. */
  readonly actsFirst: boolean;
  /** Lab: no device could answer for the Vault and the attempt waits on the person, so the card is the only way it is answered. */
  readonly unanswered?: boolean;
  /** A full device said `signin_hold` `needs_you` with `level` for it: the card is the only way it is answered. */
  readonly level: boolean;
  /** A device of the person's is in front (an app open, synced and not hidden, or an unlocked vault connection). */
  readonly front: boolean;
}

/** Whether to push, and why, as one fixed word: `acts_first`, `in_front`, `texted`, `no_device`, `level` (at Transcendence, for a device's `level`) or `asked`. */
export function signinPush(input: SigninPushInput): { readonly sent: boolean; readonly why: string } {
  const waits = input.texted || input.level || input.unanswered === true;
  const sent = input.open && (!input.actsFirst || waits) && !input.front;
  if (input.actsFirst && !waits) {
    return { sent, why: "acts_first" };
  }
  if (input.front) {
    return { sent, why: "in_front" };
  }
  if (input.texted) {
    return { sent, why: "texted" };
  }
  if (input.unanswered === true) {
    return { sent, why: "no_device" };
  }
  return { sent, why: input.actsFirst ? "level" : "asked" };
}
