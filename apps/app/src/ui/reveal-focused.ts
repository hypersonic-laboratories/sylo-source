/**
 * Keeping the field being typed in in view, for a sheet that scrolls (./DetailSheet.tsx). The keyboard takes room from the sheet after the field was focused
 * (the frame above it shrinks as the keyboard rises), so a field the native scroll had just put at the bottom edge is under the keyboard a moment later, and a
 * sheet that has no scroll of its own for it stays put: the person types blind. The sheet asks again whenever a field takes focus and whenever its room changes.
 */
import { createContext } from "react";
import { type ScrollView, TextInput } from "react-native";

import { offsetToReveal } from "./reveal-offset";

/** Called by a field when it takes focus: the sheet it is in shows it, once the keyboard has taken its room. */
export const RevealFocused = createContext<(() => void) | undefined>(undefined);

/** Scrolls `scroller` so the field that has the focus is in view (`scroll` is where it is now). Nothing happens when no field has it. */
export function revealFocused(scroller: ScrollView | null, scroll: { readonly top: number; readonly viewport: number }): void {
  const input = TextInput.State.currentlyFocusedInput?.();
  // the scroll view's content box: the instance has it (RN's own ScrollView), though its types stop short of the method
  const inner = (scroller as unknown as { getInnerViewRef?: () => unknown } | null)?.getInnerViewRef?.();
  if (!(input && inner && scroller)) return;
  input.measureLayout(
    inner as Parameters<typeof input.measureLayout>[0],
    (_x, y, _width, height) => {
      const to = offsetToReveal({ y, height }, scroll);
      if (to !== undefined) scroller.scrollTo({ y: to, animated: true });
    },
    () => undefined,
  );
}
