/**
 * StepTop: the shared top of every onboarding step after Arrival, so the eyebrow and title land on
 * the same line on every screen as you push through the flow (phone, code, keys, kit, name, autonomy
 * are built by different hands; the heading must not hop between pushes).
 *
 *   <Screen …>
 *     <StepTop onBack={() => router.back()} />      // glass back + the gap to the heading
 *     <BrandHeading … />
 *   </Screen>
 *
 *   <StepTop />                                      // no way back (e.g. the Kit): same space, no button
 *
 * Geometry: 4 pt under the safe area, the 44 pt back button (pulled 4 pt into the gutter so the glyph
 * aligns with the text edge), then 28 pt to the eyebrow. Callers start their column at insets.top.
 * On a wide web window it takes no room: the composition is centred and the button is the window's
 * (StepBack, below). In the Mac desktop window at any width the traffic lights stand where the button
 * would: it keeps its room and leaves the button to StepBack, in the title row past the lights.
 */
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import { cssEase, duration, layout } from "@/design";
import { TITLE_ROW_H, useMacLights, useStepsLeft } from "@/nav/title-row";
import { BackButton } from "@/ui/BackButton";
import { HiddenScope, hiddenProps } from "@/ui/hidden";

import { useWideStep } from "./wide";

/** Space from the top safe area to the eyebrow. */
export const STEP_TOP_HEIGHT = 4 + layout.hit + 28;

/**
 * `hidden`: the way back exists but is unavailable for now (e.g. mid-forge). The button stays
 * mounted and fades out over `quick` 150 instead of popping out of existence mid-choreography.
 */
export function StepTop({ onBack, hidden = false }: { onBack?: () => void; hidden?: boolean }) {
  // a wide web window: the way back is the window's (StepBack, top left), not part of the composition
  const wide = useWideStep();
  // the Mac window narrower than wide (it goes down to 400): the lights stand on this corner, and the walk's drag strip over them would take
  // the click, so the button is StepBack's, in its slot past the lights; the room stays, so the heading lands where it always does
  const lights = useMacLights();
  if (wide) return null;
  return (
    <View style={styles.top}>
      {onBack && !lights ? (
        <Animated.View
          {...hiddenProps(hidden)}
          style={[
            styles.spacer,
            { opacity: hidden ? 0 : 1, transitionProperty: "opacity", transitionDuration: duration.quick, transitionTimingFunction: cssEase.out },
          ]}
        >
          <HiddenScope hidden={hidden}>
            <BackButton onPress={onBack} style={styles.back} />
          </HiddenScope>
        </Animated.View>
      ) : (
        <View style={styles.spacer} />
      )}
    </View>
  );
}

/**
 * The way back on a wide web window (the founder: the composition dead centre, the back button top
 * left): the same glass button, pinned to the window's top-left corner, and in the Mac window's title
 * row at any width. Render it at the step's root (outside its scroll), next to the centred
 * composition; it renders nothing on phones.
 *
 *   {onBack ? <StepBack onBack={back} hidden={busy} /> : null}
 */
export function StepBack({ onBack, hidden = false }: { onBack: () => void; hidden?: boolean }) {
  const wide = useWideStep();
  // the Mac window's traffic lights stand in the top-left corner (the desktop app's overlay title bar): Back goes where the app's title row puts
  // its own, just past them, centred in that row (features/onboarding/WindowDrag leaves the slot clear of its drag strip)
  const lights = useMacLights();
  const stepsLeft = useStepsLeft();
  // a phone, and the web at phone widths: the button is StepTop's, in the column (the Mac window keeps it here at every width)
  if (!wide && !lights) return null;
  return (
    <Animated.View
      {...hiddenProps(hidden, "box-none")}
      style={[
        styles.corner,
        lights ? { top: (TITLE_ROW_H - BACK_SIZE) / 2, left: stepsLeft } : null,
        { opacity: hidden ? 0 : 1, transitionProperty: "opacity", transitionDuration: duration.quick, transitionTimingFunction: cssEase.out },
      ]}
    >
      <HiddenScope hidden={hidden}>
        <BackButton onPress={onBack} />
      </HiddenScope>
    </Animated.View>
  );
}

/** The glass back button's side (BackButton: the 44 pt reach). */
export const BACK_SIZE = layout.hit;

const styles = StyleSheet.create({
  // the window's corner, on the web's gutter (24 at medium widths)
  corner: { position: "absolute", top: layout.gutter.medium, left: layout.gutter.medium },
  top: { paddingTop: 4, paddingBottom: 28 },
  back: { marginStart: -4 },
  spacer: { height: layout.hit },
});
