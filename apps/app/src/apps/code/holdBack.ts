import { BackHandler, Platform } from "react-native";

/**
 * Android: answers the system's Back with `onBack` until `release` is called, and keeps it from the navigator (a Back nobody answers leaves Remote, a root, for the
 * launcher). A Modal on Android takes Back itself (BackHandler is not asked while one is up), so a hold only ever answers in the gaps between our windows: the menu's
 * window has closed and the next one is not yet up. Hold from the tap that starts such a hand-off, and release when the next window has taken over or nothing follows.
 * `release` may be called more than once. Off Android there is no Back key: nothing is held.
 */
export function holdBack(onBack: () => void): () => void {
  if (Platform.OS !== "android") return () => undefined;
  const sub = BackHandler.addEventListener("hardwareBackPress", () => {
    onBack();
    return true;
  });
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    sub.remove();
  };
}
