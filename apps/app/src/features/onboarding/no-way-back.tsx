/**
 * Android's Back on a step there is no way back from. A step's route turns its swipe back off (`gestureEnabled: false` in
 * screens/(onboarding)/_layout.tsx), but the system's Back still popped the stack, onto a step already gone on from: Back from Make it yours
 * landed on the egg in its handed-off state, its words and Next faded out and Next still pressable under the finger. So the layout wraps
 * every step (`screenLayout`) in `NoWayBack`, held where the route's swipe is off: while the step is in front, Back does the step's own Back
 * where it has one (Make it yours back to your name, `useStepBack`), and otherwise nothing. With nothing under the step, Back leaves the app
 * as it always does. The phones only: the web has no hardware Back (its Back is the browser's, which the layout answers for the egg).
 *
 *   <Stack screenLayout={({ options, children }) => <NoWayBack held={options.gestureEnabled === false}>{children}</NoWayBack>} />
 *   useStepBack(half === "page" ? () => setHalf("you") : undefined);   // in a step with a Back of its own
 */
import { useFocusEffect, useNavigation } from "expo-router";
import { createContext, type ReactNode, type RefObject, use, useCallback, useEffect, useRef } from "react";
import { BackHandler, Platform } from "react-native";

type OwnBack = RefObject<(() => void) | undefined>;
const StepBack = createContext<OwnBack | null>(null);

/** What a hardware Back does on a step: its own Back, nothing (`held`), or what it always does (`pass`: a step behind, or out of the app). */
export function backPress(step: { own: boolean; held: boolean; canGoBack: boolean }): "own" | "held" | "pass" {
  if (step.own) return "own";
  // nothing under the step: Back leaves the app as on any first screen, never a dead key
  return step.held && step.canGoBack ? "held" : "pass";
}

/** One step's Back on Android, while it is in front (see above). */
export function NoWayBack({ held, children }: { held: boolean; children: ReactNode }) {
  const navigation = useNavigation();
  const own: OwnBack = useRef(undefined);
  useFocusEffect(
    useCallback(() => {
      // the hardware Back is Android's (the web has none: the listener is not supported there)
      if (Platform.OS !== "android") return;
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        const answer = backPress({ own: own.current !== undefined, held, canGoBack: navigation.canGoBack() });
        if (answer === "own") own.current?.();
        return answer !== "pass";
      });
      return () => sub.remove();
    }, [held, navigation]),
  );
  return <StepBack value={own}>{children}</StepBack>;
}

/** The step's own Back (what its Back arrow does), for Android's Back on it; undefined while it has none. Outside `NoWayBack`, nothing. */
export function useStepBack(back: (() => void) | undefined): void {
  const own = use(StepBack);
  useEffect(() => {
    if (own === null) return;
    own.current = back;
    return () => {
      own.current = undefined;
    };
  });
}
