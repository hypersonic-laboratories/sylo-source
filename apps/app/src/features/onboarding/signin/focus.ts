// Pure, no imports: node tests load it by relative path.
/**
 * Which of sign-in's two steps has the keyboard (features/onboarding/signin/SignIn.tsx): the companion tucks while one does, and covers its
 * eyes while the code's does.
 *
 * - A field says when it takes or loses the keyboard (`heardFocus`). A loss said late by a step that has gone never untucks the one come in.
 * - The address gives way to the code with the keyboard up, and the code's field takes it as it mounts: the keyboard is handed over, never
 *   down (`carriedFocus`). Read as "no field has it" until the code's field said so a few frames later, the companion began to grow back to
 *   full size and was tucked again at once: a twitch of its head in the middle of the hand-over.
 *
 *   const now = carriedFocus(focus, view.step, view.step === "code");
 *   const tucked = hasKeyboard(now, view.step);
 */
export type StepFocus<Step extends string> = { readonly step: Step; readonly on: boolean };

/** A step's field took the keyboard (`on`) or lost it: a loss counts only from the step that had it. */
export function heardFocus<Step extends string>(prev: StepFocus<Step>, step: Step, on: boolean): StepFocus<Step> {
  if (on) return { step, on: true };
  return prev.step === step ? { step, on: false } : prev;
}

/**
 * The step on screen is `step` now. Where it takes the keyboard as it mounts (`takesKeyboard`: the code) and the step before it had it, the
 * keyboard is its own from this render on; any other change of step leaves the record as it is, and the new step has no keyboard until its
 * field says so.
 */
export function carriedFocus<Step extends string>(prev: StepFocus<Step>, step: Step, takesKeyboard: boolean): StepFocus<Step> {
  if (prev.step === step || !prev.on || !takesKeyboard) return prev;
  return { step, on: true };
}

/** Whether the field of the step on screen has the keyboard. */
export function hasKeyboard<Step extends string>(focus: StepFocus<Step>, step: Step): boolean {
  return focus.step === step && focus.on;
}
