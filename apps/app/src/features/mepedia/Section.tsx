/**
 * Section: a collapsible part of a page, Wikipedia's mobile way: a serif heading with a chevron
 * before it, a hairline under it, closed until you open it.
 *
 *   ⌄ What I know                         5
 *   ─────────────────────────────────────────
 *
 * The chevron turns on `snap`; what's below settles (the page's layout transition) and then the
 * content Appears (8 pt + fade, `fast`). Its heading is one button for VoiceOver, with its state.
 */
import { SymbolView } from "expo-symbols";
import type { ReactNode } from "react";
import { useEffect } from "react";
import { type LayoutChangeEvent, StyleSheet, View } from "react-native";
import Animated, { LayoutAnimationConfig, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";

import { spring, useTheme } from "@/design";
import { useListMotion } from "@/features/things/motion";
import { PressableScale, Text } from "@/ui";

import { SECTION_TITLE, TITLE_MAX } from "./article";

export type SectionProps = {
  title: string;
  /** A count beside the heading (lines, sources), tabular. */
  count?: number;
  /** One line under the heading, open or shut: what the section is, and what it is not (the Facts and the Sources are not the same list). */
  note?: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
  onLayout?: (e: LayoutChangeEvent) => void;
  /** Nothing to show in it: no heading and no body (a list that has no lines left). */
  empty?: boolean;
};

export function Section({ title, count, note, open, onToggle, children, onLayout, empty = false }: SectionProps) {
  const { colors } = useTheme();
  const motion = useListMotion();
  const turn = useSharedValue(open ? 1 : 0);
  useEffect(() => {
    turn.set(withSpring(open ? 1 : 0, spring("snap")));
  }, [open, turn]);
  const chevron = useAnimatedStyle(() => ({ transform: [{ rotate: `${-90 + 90 * turn.get()}deg` }] }));

  if (empty) return null;
  return (
    <View onLayout={onLayout}>
      <PressableScale
        onPress={onToggle}
        pressScale="pressLarge"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={count !== undefined ? `${title}, ${count}` : title}
        style={[styles.head, { borderBottomColor: colors.separator }]}
      >
        <Animated.View style={[styles.chevron, chevron]}>
          <SymbolView
            name={{ ios: "chevron.down", android: "expand_more", web: "expand_more" }}
            size={14}
            weight="semibold"
            tintColor={colors.text.secondary}
          />
        </Animated.View>
        <Text maxFontSizeMultiplier={TITLE_MAX.section} style={[SECTION_TITLE, styles.title, { color: colors.text.primary }]}>
          {title}
        </Text>
        {count !== undefined ? (
          <Text variant="footnote" color="tertiary" style={styles.count}>
            {String(count)}
          </Text>
        ) : null}
      </PressableScale>
      {/* under the heading whether the section is open or not: shut on a phone, it still says what the section is */}
      {note === undefined ? null : (
        <Text variant="footnote" color="tertiary" style={styles.note}>
          {note}
        </Text>
      )}
      {/* the body arrives once the page below has made room for it (Things' beat: the shell
          settles, then the content Appears), so it never fades in over the next section’s head */}
      {open ? (
        <Animated.View entering={motion.enter} style={styles.body}>
          {/* the body arrives as one; its own rows keep their entrance for rows added later (Undo) */}
          <LayoutAnimationConfig skipEntering>{children}</LayoutAnimationConfig>
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 56, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  chevron: { width: 16, alignItems: "center" },
  title: { flex: 1 },
  count: { fontVariant: ["tabular-nums"] },
  body: { paddingTop: 4, paddingBottom: 8 },
  note: { paddingTop: 8, paddingBottom: 4 },
});
