/**
 * What became of a card's Not now (client protocol, rules 290 and 295): pure, so every turn of it is tested without a screen.
 *
 *   const next = tapped(answers, "email", "op-1");   // undefined when that step's card is already answering or spent: a tap sends once
 *   answered(next, { opId: "op-1", outcome: "done" }) // the card stays spent; any outcome but done or settled puts the taps back
 *
 * A tap sends `onboarding_answer` once and the step's card is spent until the result comes. `done` and `settled` leave it spent, as the
 * marker then says where the step stands; `unavailable`, `no_onboarding`, a connection that wasn't open and a Sylo too old to take it put the
 * taps back, so the person can try again, and the card says so (`failed`) until the next tap. A code this client doesn't know is a `settled` one
 * (rule 290).
 */
import type { OnboardingStep } from "@sylo/protocol/client/frames";

export type AnswerState = "answering" | "spent";

export type Answers = {
  readonly byStep: Readonly<Partial<Record<OnboardingStep, AnswerState>>>;
  /** The ops waiting for their result, by the step each skips. */
  readonly ops: ReadonlyMap<string, OnboardingStep>;
  /** The steps whose last Not now did not go through (the taps are back): their card says so until the next tap. */
  readonly failed: Readonly<Partial<Record<OnboardingStep, true>>>;
};

export const NO_ANSWERS: Answers = { byStep: {}, ops: new Map(), failed: {} };

/** The result of an `onboarding_answer`, as the chat tells it (`ChatStore.onOnboarding`). */
export type AnswerResult = { readonly opId: string; readonly outcome: "done" | "refused" | "offline" | "unsupported"; readonly code?: string };

/** Whether a tap on `step` may send now: once for each card tap, and never while that step's card is answering or spent. */
export function mayTap(answers: Answers, step: OnboardingStep): boolean {
  return answers.byStep[step] === undefined;
}

/** `step`'s card taps Not now as the op `opId`: the new answers, or undefined when it may not send. */
export function tapped(answers: Answers, step: OnboardingStep, opId: string): Answers | undefined {
  if (!mayTap(answers, step)) return undefined;
  const { [step]: _retried, ...failed } = answers.failed;
  return { byStep: { ...answers.byStep, [step]: "answering" }, ops: new Map(answers.ops).set(opId, step), failed };
}

/** Whether a result leaves the card spent (rule 295): `done`, `settled`, and a code this client doesn't know. */
export function keepsSpent(result: Pick<AnswerResult, "outcome" | "code">): boolean {
  if (result.outcome === "done") return true;
  if (result.outcome !== "refused") return false;
  return result.code !== "unavailable" && result.code !== "no_onboarding";
}

/** A result for an op this card sent: the card spent or its taps back. A result of an op that isn't waiting changes nothing. */
export function answered(answers: Answers, result: AnswerResult): Answers {
  const step = answers.ops.get(result.opId);
  if (step === undefined) return answers;
  const ops = new Map(answers.ops);
  ops.delete(result.opId);
  const byStep = { ...answers.byStep };
  if (keepsSpent(result)) return { byStep: { ...byStep, [step]: "spent" }, ops, failed: answers.failed };
  delete byStep[step];
  return { byStep, ops, failed: { ...answers.failed, [step]: true } };
}
