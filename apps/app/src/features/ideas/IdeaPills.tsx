/**
 * The section pills: All, then the sections that have an idea, in a row that scrolls sideways to the screen's edge but starts on the gutter. A
 * pill swaps the list at once (no animation, as a tab does). Each is 32 pt tall with a 44 pt target.
 */
import { useRef } from "react";
import { ScrollView, StyleSheet, useWindowDimensions } from "react-native";

import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import type { ScrollViewInstance } from "@/ui/rn-refs";

import { WebHit } from "../feed/WebHit";
import type { Pill } from "./model";

const SLOP = { top: 6, bottom: 6, left: 2, right: 2 };

export function IdeaPills({
  pills,
  lit,
  gutter,
  onChoose,
}: {
  pills: readonly { key: Pill; label: string }[];
  lit: Pill;
  gutter: number;
  onChoose: (pill: Pill) => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const scroller = useRef<ScrollViewInstance>(null);
  // where each pill sits, so the chosen one is never left off the edge of a narrow phone
  const spots = useRef(new Map<Pill, { x: number; w: number }>());
  const reveal = (pill: Pill, animated: boolean) => {
    const at = spots.current.get(pill);
    if (!at) return;
    const view = width - gutter * 2;
    if (at.x + at.w > view) scroller.current?.scrollTo({ x: at.x + at.w - view + gutter, animated });
    else if (at.x < gutter) scroller.current?.scrollTo({ x: 0, animated });
  };
  return (
    <ScrollView
      ref={scroller}
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={[styles.row, { paddingHorizontal: gutter }]}
      style={[styles.scroller, { marginHorizontal: -gutter }]}
      accessibilityRole="tablist"
    >
      {pills.map((p) => {
        const on = p.key === lit;
        return (
          <PressableScale
            key={p.key}
            onLayout={(e) => {
              spots.current.set(p.key, { x: e.nativeEvent.layout.x, w: e.nativeEvent.layout.width });
              if (on) reveal(p.key, false);
            }}
            onPress={() => {
              onChoose(p.key);
              reveal(p.key, true);
            }}
            haptic="select"
            pressScale="pressSmall"
            hitSlop={SLOP}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={p.label}
            style={[
              styles.pill,
              { backgroundColor: on ? colors.accent.subtle : colors.bg.sunken, boxShadow: on ? `inset 0 0 0 1px ${colors.accent.border}` : undefined },
            ]}
          >
            <WebHit slop={SLOP} />
            <Text variant="subheadline.strong" style={{ color: on ? colors.accent.text : colors.text.primary }}>
              {p.label}
            </Text>
          </PressableScale>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroller: { flexGrow: 0 },
  row: { gap: 8, paddingVertical: 6 },
  pill: { minHeight: 32, paddingHorizontal: 14, borderRadius: radius.full, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
});
