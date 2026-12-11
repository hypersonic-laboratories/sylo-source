/**
 * The app under a celebration (./cover says what and in which order): wraps the app's screens, the call dock and the deletion notice in
 * app/_layout.tsx, beside the host (./CelebrationHost) that draws the card over them.
 *
 *   <CelebrationCover>{the screens}</CelebrationCover>
 *   <CelebrationHost />
 *
 * While a card shows (the dialog; a sticker over finished work is a note that covers nothing, ./moment): Android's TalkBack and iOS's VoiceOver skip everything here (`no-hide-descendants`, `accessibilityElementsHidden`;
 * the card's own `accessibilityViewIsModal` already does it on iOS), and on the web it is `inert` (no Tab, no screen reader, no click),
 * with the focus it had remembered and given back as the card goes. Nothing changes while no card shows.
 */
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { Platform, StyleSheet, View } from "react-native";

import { backdropBlur, useReduceTransparency } from "@/design";

import { coverer, type Focusable } from "./cover";
import { coversApp } from "./moment";
import { useCelebration } from "./store";

const WEB = Platform.OS === "web";

/**
 * While a card is up the app under it is blurred (the same blur as every modal's backdrop, `backdropBlur`): the card is drawn in the tree over
 * the app, not in a window of its own, so a blur laid over the page would see nothing to blur (a web backdrop filter only sees what its own
 * stacking context holds). Blurring the app itself works on every platform that can (Android 12 and later; older ones show the dim alone).
 */
const BLURRED = (WEB ? { filter: `blur(${backdropBlur}px)` } : { filter: [{ blur: backdropBlur }] }) as object;

export function CelebrationCover({ children }: { children: ReactNode }) {
  const covered = useCelebration((s) => coversApp(s.showing));
  const solid = useReduceTransparency();
  const ref = useRef<View>(null);
  const cover = useRef<ReturnType<typeof coverer> | null>(null);
  // before paint: the app is inert by the time the card's first frame is drawn, and the focus is back before the next one
  useLayoutEffect(() => {
    if (!WEB || typeof document === "undefined") return;
    cover.current ??= coverer({
      active: () => {
        const el = document.activeElement;
        return el && el !== document.body ? (el as unknown as Focusable) : null;
      },
      hide: (on) => {
        const node = ref.current as unknown as HTMLElement | null;
        if (node) node.inert = on;
      },
    });
    if (covered) cover.current.cover();
    else cover.current.uncover();
  }, [covered]);
  return (
    <View
      ref={ref}
      style={[styles.fill, covered && !solid ? BLURRED : null]}
      collapsable={false}
      // the web hides it by `inert` above (aria-hidden over the focus it still holds for a frame would be refused)
      {...(WEB ? null : { importantForAccessibility: covered ? "no-hide-descendants" : "auto", accessibilityElementsHidden: covered })}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
