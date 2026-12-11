/**
 * Switch: the one on/off control of the app, drawn the same on every platform (the system's own switches are three different shapes, and
 * Android's is a focus stop and a tap target whatever props it is given). A 52 x 32 track in the accent when on and the ramp's disabled step
 * when off, a white knob that slides to the end it is set to.
 *
 *   <Switch value={on} onValueChange={setOn} accessibilityLabel="Reduce transparency" />   // a control of its own
 *   <Switch decorative value={on} pressed={held} />                                        // only the picture: its row is the control (Settings' ToggleRow)
 *
 * A control of its own is one button-sized stop (role `switch`, its state read out; on the web Tab reaches it and Space or Enter turns it). A
 * `decorative` one is hidden from assistive tech and from the keyboard, and takes no press: the row around it carries all of that, and says
 * when it is held down (`pressed`).
 *
 * The knob's motion (polish #16): while a finger or the pointer holds the switch down, the knob stretches toward the way it will go, to 1.14 of
 * itself in `pressIn` on `out` (its far edge leads, the near one stays), and on release it slides to the value's end and gathers back to itself,
 * both on `snap`. It is drawn from two values, where it is along its travel and how stretched it is (./switch-knob.ts `knobFrame`), as a place
 * and a width: the knob is an absolute view with nothing in it, so its width moves with its corners kept round (the one exception to "transform
 * and opacity only"). Purpose: feedback (the press is felt before the change). Reduce Motion: no stretch, and the knob goes to its end in `quick`
 * on `out`.
 */
import { useEffect, useState } from "react";
import { I18nManager, Platform, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";

import { duration, spring, tween } from "../design/motion";
import { useTheme } from "../design/theme";
import { layout } from "../design/tokens";
import { useReducedMotion } from "../design/useReducedMotion";

import { slopToReach } from "./hit-area";
import { PressableScale } from "./PressableScale";
import { HEIGHT, KNOB, knobFrame, PAD, WIDTH } from "./switch-knob";

/**
 * The web ignores `hitSlop`, so there the press box is the 32 pt track itself, under the app's floor: it is padded to the app's 44 above and
 * below, and a margin as deep takes the room back, so nothing is drawn or laid out differently (Button's `iconReach`). The phones keep the slop.
 */
const WEB_REACH = Platform.OS === "web" ? { paddingVertical: slopToReach(HEIGHT, layout.hit), marginVertical: -slopToReach(HEIGHT, layout.hit) } : undefined;

const HIDDEN = { accessible: false, accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants", "aria-hidden": true } as const;

export interface SwitchProps {
  value: boolean;
  onValueChange?: (value: boolean) => void;
  disabled?: boolean;
  /** Only the picture: no press, no focus, not read out. The row it sits in is the control. */
  decorative?: boolean;
  /** A decorative switch: whether its row is held down, so the knob stretches as a switch of its own does. */
  pressed?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  testID?: string;
}

/** The track and knob, as a picture. */
function Track({ value, dim, pressed }: { value: boolean; dim: boolean; pressed: boolean }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  // where the knob is along its travel (0 to 1) and how stretched (0 to 1): each moves only when its own target changes, so a release that
  // arrives as two renders (let go, then turned) never starts the same move twice
  const at = useSharedValue(value ? 1 : 0);
  const stretch = useSharedValue(0);
  const held = pressed && !reduced;
  useEffect(() => {
    at.set(reduced ? withTiming(value ? 1 : 0, tween(duration.quick)) : withSpring(value ? 1 : 0, spring("snap")));
  }, [value, reduced, at]);
  useEffect(() => {
    // held: the stretch is the press's own feedback, quick and on `out`; let go: it settles on `snap` as the knob moves
    stretch.set(held ? withTiming(1, tween(duration.pressIn)) : withSpring(0, spring("snap")));
  }, [held, stretch]);
  // the knob is measured from the track's start: right to left, it is laid out from the right and moves left
  const dir = I18nManager.isRTL ? -1 : 1;
  const knob = useAnimatedStyle(() => {
    const frame = knobFrame(at.get(), stretch.get());
    return { width: frame.width, transform: [{ translateX: dir * frame.start }] };
  });
  return (
    <View
      style={[
        styles.track,
        {
          backgroundColor: value ? colors.accent.solid : colors.text.disabled,
          opacity: dim ? 0.5 : 1,
        },
      ]}
    >
      {/* white on both tracks, like the thumb every switch draws */}
      <Animated.View style={[styles.knob, knob]} />
    </View>
  );
}

export function Switch({
  value,
  onValueChange,
  disabled = false,
  decorative = false,
  pressed = false,
  accessibilityLabel,
  accessibilityHint,
  testID,
}: SwitchProps) {
  const [down, setDown] = useState(false);
  if (decorative) {
    return (
      <View pointerEvents="none" {...HIDDEN}>
        <Track value={value} dim={disabled} pressed={pressed && !disabled} />
      </View>
    );
  }
  return (
    <PressableScale
      onPress={() => onValueChange?.(!value)}
      onPressIn={() => setDown(true)}
      onPressOut={() => setDown(false)}
      disabled={disabled}
      pressScale="pressSmall"
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ checked: value, disabled }}
      containerStyle={WEB_REACH}
      testID={testID}
      // web: Enter presses any pressable but Space only a button, so a switch turns on Space itself
      {...(Platform.OS === "web"
        ? ({
            onKeyDown: (event: { key: string; preventDefault(): void }) => {
              if (disabled || event.key !== " ") return;
              event.preventDefault();
              onValueChange?.(!value);
            },
          } as object)
        : null)}
    >
      <Track value={value} dim={disabled} pressed={down && !disabled} />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  track: { width: WIDTH, height: HEIGHT, borderRadius: HEIGHT / 2 },
  knob: { position: "absolute", top: PAD, start: PAD, height: KNOB, borderRadius: KNOB / 2, backgroundColor: "#FFFFFF" },
});
