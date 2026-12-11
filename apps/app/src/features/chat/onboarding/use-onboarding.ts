/** The hooks a card reads the guided start with (./live). */
import type { OnboardingFrame } from "@sylo/protocol/client/frames";
import { useSyncExternalStore } from "react";

import { liveOnboarding, type OnboardingState } from "./live";

export function useOnboarding(): OnboardingState {
  return useSyncExternalStore(liveOnboarding.subscribe, () => liveOnboarding.state);
}

/** Where the guided start stands as your Sylo last said it, or undefined: it was never offered, or the connection can't say. */
export function useOnboardingMarker(): OnboardingFrame | undefined {
  return useOnboarding().marker;
}
