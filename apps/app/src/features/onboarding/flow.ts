/**
 * Onboarding flow helpers for the step screens.
 *
 *   const next = useNextStep('phone');   // marks 'phone' done, pushes /code
 *   <Button label="Continue" onPress={next} />
 *
 * Entering the app (after 'autonomy') replaces the stack, so there's no swipe back into onboarding.
 */
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef } from "react";

import { type OnboardingStep, START_ROUTE, STEP_ROUTE, useOnboarding } from "@/state/onboarding";

import { useConnectors } from "./connect/connectors";

export function useNextStep(from: OnboardingStep) {
  const { autoplay } = useLocalSearchParams<{ autoplay?: string }>();
  const carry = __DEV__ && autoplay === "1";
  const leaving = useRef(false);
  const next = useCallback(() => {
    // why: one press, one push (a double tap must not stack the next step twice)
    if (leaving.current) return;
    leaving.current = true;
    setTimeout(() => (leaving.current = false), 800);
    const step = useOnboarding.getState().advance(from);
    const href = `${STEP_ROUTE[step]}${carry ? "?autoplay=1" : ""}` as Href;
    if (step === "done") router.replace(href);
    else router.push(href);
  }, [from, carry]);

  // Dev: `?autoplay=1` walks the whole flow headlessly (each step waits, then continues).
  // Builders replacing a step should keep calling useNextStep, or run their own autoplay script
  // and call `next()` at its end.
  useEffect(() => {
    if (!carry || from === "done") return;
    const t = setTimeout(next, 2400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [carry]);
  return next;
}

/** Dev: wipe onboarding (and the email it connected) and go back to the start (signing in). */
export function restartOnboarding() {
  useOnboarding.getState().reset();
  useConnectors.getState().seed("none");
  router.replace(START_ROUTE as Href);
}
