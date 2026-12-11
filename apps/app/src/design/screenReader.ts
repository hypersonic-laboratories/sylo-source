import { AccessibilityInfo, Platform } from "react-native";

/**
 * Whether a screen reader (VoiceOver, TalkBack) is running. react-native-web always answers yes, because a browser can't tell, so there it
 * reads as off: a timer sized for a screen reader (the Undo window's 30 s) would otherwise apply to every web visitor.
 */
export function screenReaderEnabled(): Promise<boolean> {
  if (Platform.OS === "web") return Promise.resolve(false);
  return AccessibilityInfo.isScreenReaderEnabled().catch(() => false);
}

/** Calls `listener` when a screen reader starts or stops; never on the web, which can't tell. Returns how to stop. */
export function watchScreenReader(listener: (on: boolean) => void): () => void {
  if (Platform.OS === "web") return () => undefined;
  const subscription = AccessibilityInfo.addEventListener("screenReaderChanged", listener);
  return () => subscription.remove();
}
