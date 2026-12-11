/**
 * PressableScale: the press beat every tappable thing in Sylo uses.
 * Touch-down compresses to `scale.press` (.97) over `pressIn` 110 ms on `out`; release snaps back on
 * the `snap` spring, so a quick tap never shows a still frame. Feedback on touch-down,
 * commit on touch-up. Press feedback stays under Reduce Motion.
 *
 *   <PressableScale onPress={go} haptic="commit" accessibilityLabel="Continue">…</PressableScale>
 *
 * Web: a keyboard focus ring on the face (`:focus-visible`), never on the hit area: the
 * face carries the shape (a pill, a card), so the ring follows its radius, where the browser's own
 * ring traced the square hit box. 3 pt of `border.focus`, 2 pt off the edge; keyboard
 * only (a click never shows it); Highlight under forced colours. Enter and Space activate
 * (react-native-web, buttons and links). Its `accessibilityState` reaches the DOM as aria-* (checked,
 * selected, busy, expanded; see ariaState), which react-native-web leaves out.
 *
 * Composition: Pressable (hit area, a11y, `containerStyle`) > Animated.View (visual, `style`, scale).
 */
import type { ReactNode } from "react";
import { type GestureResponderEvent, Platform, Pressable, type PressableProps } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";

import { haptic as fireHaptic, type HapticToken } from "../design/haptics";
import { duration, scale as scales, spring, tween } from "../design/motion";
import type { Style, ViewStyleProp } from "../design/styles";
import { useTheme } from "../design/theme";
import { colors } from "../design/tokens";

import { ariaState } from "./ariaState";
import { useIsHidden } from "./hidden";
import { keepKeyFromEnclosing, withLinkKeys } from "./linkKeys";
import { longPressAfter, usePressDelay } from "./pressDelay";

const WEB = Platform.OS === "web";
// the hit area loses the browser's square ring; the face (its only child) draws ours, in its own shape
const FOCUS_CSS = `
[data-sylo-press]:focus-visible { outline: none; }
[data-sylo-press]:focus-visible > [data-sylo-face="light"] { outline: 3px solid ${colors.light.border.focus}; outline-offset: 2px; }
[data-sylo-press]:focus-visible > [data-sylo-face="dark"] { outline: 3px solid ${colors.dark.border.focus}; outline-offset: 2px; }
@media (forced-colors: active) { [data-sylo-press]:focus-visible > [data-sylo-face] { outline-color: Highlight; } }
`;
if (WEB && typeof document !== "undefined" && !document.getElementById("sylo-press-focus")) {
  const el = document.createElement("style");
  el.id = "sylo-press-focus";
  el.textContent = FOCUS_CSS;
  document.head.appendChild(el);
}
/** react-native-web turns `dataSet` into data-* attributes (the hooks the stylesheet above keys on). */
const PRESS_WEB = WEB ? ({ dataSet: { syloPress: "" } } as object) : null;
// a control's label is not text to select (as SyloNav's items): a double-click or a drag from it never highlights it
const WEB_NO_SELECT = WEB ? ({ userSelect: "none", WebkitUserSelect: "none" } as unknown as Style) : null;
// a control that is not drawn takes no pointer (./hidden): react-native-web gives a disabled Pressable `pointer-events: box-none`, which hands every pointer to the
// Pressable's CHILDREN (the face), so a disabled circle at opacity 0 still ate the clicks over what is under it. This style comes after it, and `none` reaches the children too
const HIDDEN_STYLE = { pointerEvents: "none" } as unknown as Style;

export type PressScale = keyof typeof scales | number;

export type PressableScaleProps = Omit<PressableProps, "style" | "children"> & {
  /** The hit area's view, to move a screen reader's focus to it (a prop in React 19, it reaches the Pressable with the rest). */
  ref?: React.Ref<React.ComponentRef<typeof Pressable>>;
  children?: ReactNode;
  /** Visual style (background, radius, padding…). Scales with the press. */
  style?: ViewStyleProp;
  /** Layout style for the hit area (flex, alignSelf, margins). */
  containerStyle?: ViewStyleProp;
  /** 'press' .97 (default) · 'pressSmall' .96 (<= 44 pt icons) · 'pressLarge' .98 (cards > 200 pt). */
  pressScale?: PressScale;
  /** Haptic token fired on commit (touch-up), on the same frame as the action. Only with an `onPress`: no action, no haptic. */
  haptic?: HapticToken;
  /**
   * Web: draw our focus ring on the face (default). False when the host draws its own ring in the
   * shape the person sees, and the face is only the content inside it (the presence accessory in
   * SyloNav's glass pill): two rings, one of them square, would show.
   */
  focusRing?: boolean;
};

export function PressableScale({
  children,
  style,
  containerStyle,
  pressScale = "press",
  haptic,
  focusRing = true,
  onPress,
  onPressIn,
  onPressOut,
  disabled: disabledProp,
  hitSlop = 8,
  pressRetentionOffset = 16,
  accessibilityRole = "button",
  ...rest
}: PressableScaleProps) {
  const { scheme } = useTheme();
  // inside a region that is hidden for now (./hidden): no press, no Tab stop, no pointer, nothing for a screen reader
  const hidden = useIsHidden();
  const disabled = hidden ? true : disabledProp;
  const target = typeof pressScale === "number" ? pressScale : scales[pressScale];
  const s = useSharedValue(1);
  const animated = useAnimatedStyle(() => ({ transform: [{ scale: s.get() }] }));
  const state = { disabled: !!disabled, ...rest.accessibilityState };
  // a touch that starts a scroll never shrinks the row under it: in a scroll view the press-in waits (a tap still plays the beat)
  const pressDelay = usePressDelay(duration.pressDelay);
  const press = (e: GestureResponderEvent) => {
    // a press with nothing to do (the chosen segment, a busy button) gives no haptic: a tick that changes nothing reads as a glitch
    if (!onPress) return;
    // the press first: the motion it starts is queued before the haptic's native call, never behind it
    onPress(e);
    if (haptic) fireHaptic(haptic);
  };
  // a link opens on Enter on the web (./linkKeys): react-native-web leaves that to a native `<a>`, which a Pressable is not
  const keyed = withLinkKeys(
    { onPress: disabled ? undefined : press, onKeyDown: (rest as { onKeyDown?: (e: never) => void }).onKeyDown, role: rest.role, accessibilityRole },
    WEB,
    ["link"],
  ) as { onKeyDown?: (e: never) => void };
  // and a control inside a row that is a native button (a chip in a fact row) keeps its Enter and Space from that button, whatever its role (./linkKeys)
  const onKeyDown = WEB
    ? (e: Parameters<typeof keepKeyFromEnclosing>[0]) => {
        (keyed.onKeyDown as ((e: never) => void) | undefined)?.(e as never);
        keepKeyFromEnclosing(e);
      }
    : keyed.onKeyDown;

  return (
    <Pressable
      {...rest}
      {...(focusRing ? PRESS_WEB : null)}
      // react-native-web reads tabIndex, not focusable: a control that is not drawn must leave the Tab order too
      {...(WEB && (rest.focusable === false || hidden) ? ({ tabIndex: -1 } as object) : null)}
      {...(hidden ? ({ "aria-hidden": true, accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" } as object) : null)}
      disabled={disabled}
      hitSlop={hitSlop}
      pressRetentionOffset={pressRetentionOffset}
      accessibilityRole={accessibilityRole}
      accessibilityState={state}
      {...ariaState(rest.role ?? accessibilityRole, state)}
      unstable_pressDelay={pressDelay || undefined}
      delayLongPress={longPressAfter(rest.delayLongPress, pressDelay)}
      style={[WEB_NO_SELECT, containerStyle, hidden ? HIDDEN_STYLE : null] as PressableProps["style"]}
      onPressIn={(e) => {
        // why: a press is a real beat; compress fast on `out` so it reads on the first frame
        // (ReduceMotion.Never via tween/spring: press feedback stays under Reduce Motion)
        s.set(withTiming(target, tween(duration.pressIn, "out")));
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        // why: the release is a spring so an interrupted press retargets without a seam
        s.set(withSpring(1, spring("snap")));
        onPressOut?.(e);
      }}
      {...(onKeyDown ? ({ onKeyDown } as object) : null)}
      onPress={press}
    >
      <Animated.View style={[style, animated]} {...(WEB && focusRing ? ({ dataSet: { syloFace: scheme } } as object) : null)}>
        {children}
      </Animated.View>
    </Pressable>
  );
}
