/**
 * The empty screens' art (assets/art/empty): soft clay scenes, transparent so they sit on either theme. Filmed only: drawn, every empty
 * state keeps the picture it had (a Clay, the presence), so a caller draws its own in place when `useEmptyArt()` says no.
 *
 *   {useEmptyArt() ? <EmptyArt name="things-empty" /> : <Clay name="memory" size={96} />}
 */
import { Image } from "expo-image";
import type { StyleProp, ViewStyle } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";

import { duration } from "../../design/motion";
import { useReducedMotion } from "../../design/useReducedMotion";
import { useCreatureArt } from "./art";

export const EMPTY_ART = {
  "chat-first": require("@/assets/art/empty/chat-first.webp"),
  "things-empty": require("@/assets/art/empty/things-empty.webp"),
  "mepedia-empty": require("@/assets/art/empty/mepedia-empty.webp"),
  "library-empty": require("@/assets/art/empty/library-empty.webp"),
  "approvals-empty": require("@/assets/art/empty/approvals-empty.webp"),
  "routines-empty": require("@/assets/art/empty/routines-empty.webp"),
  "search-empty": require("@/assets/art/empty/search-empty.webp"),
  offline: require("@/assets/art/empty/offline.webp"),
  error: require("@/assets/art/empty/error.webp"),
} as const;
export type EmptyArtName = keyof typeof EMPTY_ART;

/** The art's side by default (pt): big enough to read as a scene, small enough to leave the words the screen. */
const SIZE = 140;

/** True when the empty screens show their art (the creatures are filmed). */
export function useEmptyArt(): boolean {
  return useCreatureArt() === "filmed";
}

/**
 * One scene, centred, fading in (200 ms; at once under Reduce Motion). Decorative: the words beside it say it all. The fade is
 * Reanimated's: expo-image's own transition left some scenes at no opacity on the web.
 */
export function EmptyArt({ name, size = SIZE, style }: { name: EmptyArtName; size?: number; style?: StyleProp<ViewStyle> }) {
  const reduced = useReducedMotion();
  return (
    <Animated.View
      entering={reduced ? undefined : FadeIn.duration(duration.crossfade)}
      style={[{ width: size, height: size, alignSelf: "center" }, style]}
      pointerEvents="none"
      aria-hidden
    >
      <Image source={EMPTY_ART[name]} style={{ width: size, height: size }} contentFit="contain" transition={0} accessible={false} />
    </Animated.View>
  );
}
