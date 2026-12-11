import { useCallback } from "react";
import { type SharedValue, useSharedValue } from "react-native-reanimated";

import { composerFadeOpacity } from "./composer-fade";

/**
 * How much of the composer's fade is drawn (./composer-fade.ts): `progress` goes to the EdgeFade, `follow(gap)` is called from the list's scroll with how far the end
 * is below what shows. Its own hook, so the transcript's components hold no shared value for the React Compiler to read as a mutation.
 */
export function useComposerFade(): { progress: SharedValue<number>; follow: (gap: number) => void } {
  const progress = useSharedValue(0);
  const follow = useCallback(
    (gap: number) => {
      progress.value = composerFadeOpacity(gap);
    },
    [progress],
  );
  return { progress, follow };
}
