/**
 * The one rule for a control that is not drawn for now (it sits at opacity 0, waiting to fade in): it takes no pointer, no Tab stop, no press, and has no place in a
 * screen reader's tree. A control hidden by opacity alone is still there: it ate the click over what was under it (the chat's "Jump to the latest" circle over the last
 * link of the last message, owner-ui-polish-3), and Tab still stopped on it. React-native-web hands a disabled Pressable `pointer-events: box-none`, which gives the
 * pointer to the Pressable's children, so `disabled` on the control was never enough: the region says it is hidden, and every PressableScale inside it hears that.
 *
 *   <Animated.View {...hiddenProps(!visible, "box-none")} style={{ opacity: visible ? 1 : 0 }}>
 *     <HiddenScope hidden={!visible}>…controls…</HiddenScope>
 *   </Animated.View>
 */
import { createContext, type ReactNode, useContext } from "react";

const HiddenContext = createContext(false);

/** Whether the controls here are hidden: PressableScale reads it, and takes no pointer, no Tab stop and no press while it is. */
export const useIsHidden = (): boolean => useContext(HiddenContext);

/** Everything inside is hidden while `hidden` (and while any scope outside it is). */
export function HiddenScope({ hidden, children }: { hidden: boolean; children: ReactNode }) {
  const outer = useContext(HiddenContext);
  return <HiddenContext value={outer || hidden}>{children}</HiddenContext>;
}

/**
 * The props of the box that hides its content: no pointer for it or anything in it (`shown` is what it takes when it is on show: "box-none" for a box that is
 * bigger than its controls), nothing for a screen reader. Spread them on the box beside its opacity.
 */
export function hiddenProps(hidden: boolean, shown: "auto" | "box-none" = "auto") {
  return {
    pointerEvents: hidden ? ("none" as const) : shown,
    accessibilityElementsHidden: hidden,
    importantForAccessibility: hidden ? ("no-hide-descendants" as const) : ("auto" as const),
    "aria-hidden": hidden,
  };
}
