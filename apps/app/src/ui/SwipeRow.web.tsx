/**
 * SwipeRow (web): there is no swipe on the web, so the same actions sit at the row's end and show
 * while the pointer is over the row or focus is inside it (mail on the web works this way). They're
 * real buttons in the tab order after the row, so the keyboard reaches them; screen readers get them
 * the same way. Same props as the native row (SwipeRow.tsx).
 *
 *   [ 12 PM  ○  Check aircanada.com              (↻ Check now) (⏭ Skip) ]   ← on hover or focus
 */
import { LinearGradient } from "expo-linear-gradient";
import { SymbolView } from "expo-symbols";
import { type ReactNode, useState } from "react";
import { StyleSheet, View, type ViewProps } from "react-native";

import { radius, useTheme, withAlpha } from "@/design";

import { PressableScale } from "./PressableScale";
import type { SwipeAction, SwipeRowProps } from "./SwipeRow";
import { Text } from "./Text";

export type { SwipeAction, SwipeRowProps, SwipeTone } from "./SwipeRow";
export const SWIPE_TILE = 84;

/** Web: no gestures, so the group is only its rows. */
export function SwipeGroup({ children }: { children: ReactNode }) {
  return <View>{children}</View>;
}

/** Focus moving inside the row (react-native-web passes these to the DOM; React's focus events bubble). */
type FocusWithin = { onFocus?: () => void; onBlur?: () => void };

export function SwipeRow({ leading, trailing, enabled = true, dev, children }: SwipeRowProps) {
  const { colors } = useTheme();
  // dev: `open`/`arm`/`perform` show the actions as a hover would (the web has no swipe to play)
  const [hover, setHover] = useState(__DEV__ && !!dev);
  const [focus, setFocus] = useState(false);
  const actions = [leading, trailing].filter((a): a is SwipeAction => !!a);
  if (!enabled || !actions.length) return <>{children}</>;
  const shown = hover || focus;
  const within: FocusWithin = { onFocus: () => setFocus(true), onBlur: () => setFocus(false) };

  return (
    <View onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)} {...(within as ViewProps)}>
      {children}
      <View pointerEvents={shown ? "box-none" : "none"} style={[styles.cluster, { opacity: shown ? 1 : 0 }]}>
        {/* a short fade so a long title running under the buttons doesn't end in a hard edge */}
        <LinearGradient
          pointerEvents="none"
          colors={[withAlpha(colors.bg.canvas, 0), colors.bg.canvas]}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={styles.fade}
        />
        <View style={[styles.buttons, { backgroundColor: colors.bg.canvas }]}>
          {actions.map((a) => (
            <PressableScale
              key={a.key}
              onPress={a.run}
              pressScale="pressSmall"
              accessibilityLabel={a.label}
              style={[styles.button, { backgroundColor: a.tone === "you" ? colors.accent.subtle : colors.bg.sunken }]}
            >
              <SymbolView name={a.icon} size={13} weight="semibold" tintColor={a.tone === "you" ? colors.accent.text : colors.text.secondary} />
              <Text variant="footnote" style={{ color: a.tone === "you" ? colors.accent.text : colors.text.primary, fontWeight: "600" }}>
                {a.label}
              </Text>
            </PressableScale>
          ))}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  cluster: { position: "absolute", top: 0, bottom: 0, end: 0, flexDirection: "row", alignItems: "center" },
  fade: { width: 24, alignSelf: "stretch" },
  buttons: { flexDirection: "row", alignItems: "center", gap: 6, paddingStart: 4, alignSelf: "stretch" },
  button: { flexDirection: "row", alignItems: "center", gap: 5, minHeight: 30, paddingHorizontal: 10, borderRadius: radius.full },
});
