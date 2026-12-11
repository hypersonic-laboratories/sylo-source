/**
 * Inside a scroll view a press shows only after a short wait (`duration.pressDelay`), so a touch that starts a scroll never shrinks
 * the row under it: UIKit's and Android's lists hold their pressed state back the same way.
 */
import { type Context, createContext, useContext } from "react";
import { Platform, ScrollView } from "react-native";

// React Native publishes its scroll view's context here (non-null inside one); react-native-web has none, so the web never waits
const SCROLL_CTX = (ScrollView as unknown as { Context?: Context<unknown> }).Context ?? createContext<unknown>(null);

/** The wait before a press shows here: `delay` inside a scroll view on iOS and Android, none anywhere else. */
export function usePressDelay(delay: number): number {
  const inScroll = useContext(SCROLL_CTX) != null;
  return Platform.OS !== "web" && inScroll ? delay : 0;
}

/**
 * The delayLongPress to hand Pressability, which starts the long press's clock only after the press delay: the delay is taken back
 * off, so a 250 ms hold menu still opens at 250 ms. Pressability never waits under 10 ms, so neither does this.
 */
export function longPressAfter(delayLongPress: number | null | undefined, pressDelay: number): number | null | undefined {
  return pressDelay > 0 && delayLongPress != null ? Math.max(10, delayLongPress - pressDelay) : delayLongPress;
}
