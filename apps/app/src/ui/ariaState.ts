/**
 * ariaState: a pressable's `accessibilityState` as the aria-* props the web reads.
 *
 *   <Pressable accessibilityRole="radio" accessibilityState={{ checked }} {...ariaState('radio', { checked })} />
 *
 * react-native-web never writes `accessibilityState` into the DOM (0.21: it reads only `disabled`), so
 * on the web a chosen radio, a selected tab, an open disclosure and a busy button all read as plain.
 * Native: nothing (the platforms read `accessibilityState` themselves).
 *
 * By role, because each aria state is valid on some roles only, and a screen reader skips one on the
 * wrong role: checked or selected is `aria-checked` on a radio, checkbox or switch, `aria-selected` on
 * a tab or option, `aria-pressed` on a button (a chip you turn on and off), and `aria-current` on
 * anything else (a menu item, a link: "the current one"). Disabled stays with react-native-web, which
 * writes `aria-disabled` from the `disabled` prop and would overwrite ours.
 */
import { type AccessibilityRole, type AccessibilityState, Platform, type Role } from "react-native";

const CHECKS = new Set<string>(["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"]);
const SELECTS = new Set<string>(["tab", "option", "row", "gridcell", "treeitem", "columnheader", "rowheader"]);

export function ariaState(role: AccessibilityRole | Role | undefined, state: AccessibilityState | undefined): object | null {
  if (Platform.OS !== "web" || !state) return null;
  const aria: Record<string, boolean | "mixed" | "true"> = {};
  if (state.busy != null) aria["aria-busy"] = state.busy;
  if (state.expanded != null) aria["aria-expanded"] = state.expanded;
  const on = state.checked ?? state.selected;
  if (on != null) {
    if (role && CHECKS.has(role)) aria["aria-checked"] = on;
    else if (role && SELECTS.has(role)) aria["aria-selected"] = on === true;
    else if (!role || role === "button") aria["aria-pressed"] = on;
    else if (on === true) aria["aria-current"] = "true";
  }
  return aria;
}
