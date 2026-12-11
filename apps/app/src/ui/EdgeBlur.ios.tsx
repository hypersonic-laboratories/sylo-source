/**
 * EdgeBlur on the iPhone: what scrolls up under the header is blurred more and more toward the window's top, so a message is still there under the
 * clock, out of focus, rather than covered by the page's colour (as other chat apps' headers do; ./edgeFadeCurve.ts `BLUR_STEPS`).
 *
 * A blur that grows has no one view on iOS, so it is a few light blurs laid over each other, each reaching less far down than the one before: where
 * two end the blur changes by a little, which no eye finds. Still views: nothing here follows the scroll (a blur over an empty top shows nothing), and
 * no opacity is ever animated over them (a blur view under a fading parent draws wrong).
 */
import { BlurView } from "expo-blur";
import { StyleSheet, View } from "react-native";

import { useTheme } from "../design/theme";
import { BLUR_STEPS } from "./edgeFadeCurve";

export function EdgeBlur({ height }: { height: number }) {
  const { scheme } = useTheme();
  return (
    <View pointerEvents="none" style={[styles.box, { height }]}>
      {BLUR_STEPS.map((step) => (
        <BlurView
          key={step.reach}
          intensity={step.intensity}
          tint={scheme === "dark" ? "dark" : "light"}
          style={[styles.box, { height: Math.round(height * step.reach) }]}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { position: "absolute", top: 0, start: 0, end: 0 },
});
