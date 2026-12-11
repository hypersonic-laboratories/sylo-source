/**
 * How a real sign-in card looks from what the person did, not from a generic "busy": the one mapping from the vault core's card to the phase the
 * card draws, so a word given and waiting is shown as what it is. A "Not now" given is a decision made: the card shows it as one at once (its
 * receipt), with no spinner anywhere. An answer given puts the spinner on the button that was pressed, and on no other.
 */
import type { SigninCard } from "@/core/vault/signin-core";

/** Where the card stands: waiting for you, busy (Face ID, or signing in), or asking whether to keep a login you typed (and keeping it). */
export type SignInPhase = "waiting" | "busy" | "keep" | "keeping";

/** The button an answer on its way was given with: a saved login or authenticator code (the primary), or what was typed (the form's Sign in). */
export type SignInPressed = "saved" | "seed" | "typed";

export interface SignInLook {
  readonly phase: SignInPhase;
  /** The answer that is on its way, when one is: which button the spinner belongs to. None while Face ID is up, which only the primary asks. */
  readonly pressed?: SignInPressed;
  /** A "Not now" given and not yet settled by the server: the card shows the decline's receipt, and nothing spins. */
  readonly declined?: true;
}

export function signInLook(card: Pick<SigninCard, "keep" | "phase" | "answered"> | undefined): SignInLook {
  if (card?.keep === "ask") return { phase: "keep" };
  if (card?.keep === "keeping") return { phase: "keeping" };
  if (card?.phase === "sent" && card.answered === "declined") return { phase: "waiting", declined: true };
  if (card?.phase === "checking" || card?.phase === "sent" || card?.phase === "filling") {
    return { phase: "busy", ...(card.answered === undefined || card.answered === "declined" ? {} : { pressed: card.answered }) };
  }
  return { phase: "waiting" };
}
