/** The ideas' bones: a card as the list draws it, in its own numbers, so the cards land where the bones were. */
import { Fragment } from "react";
import { StyleSheet, View } from "react-native";

import { useTheme } from "@/design";
import { usePageFrame } from "@/nav/frame";

import { SkeletonCircle, SkeletonText } from "@/ui/Skeleton";

import { ROW_PAD } from "./IdeaCard";

const CARDS = [
  { title: "78%", body: ["100%", "96%", "62%"] },
  { title: "64%", body: ["100%", "92%", "84%"] },
  { title: "82%", body: ["100%", "94%", "52%"] },
  { title: "58%", body: ["100%", "90%", "70%"] },
  { title: "72%", body: ["100%", "96%", "58%"] },
] as const;

export function IdeasBones() {
  const { colors } = useTheme();
  const frame = usePageFrame();
  const bleed = frame.shared ? 0 : frame.gutter;
  return (
    <View>
      {CARDS.map((c, i) => (
        <Fragment key={i}>
          {i > 0 ? <View style={[styles.hairline, { backgroundColor: colors.separator, marginHorizontal: -bleed }]} /> : null}
          <View style={styles.card}>
            <SkeletonCircle size={40} />
            <View style={styles.col}>
              <SkeletonText variant="body" widths={[c.title]} />
              <SkeletonText variant="callout" lines={3} widths={[...c.body]} />
            </View>
          </View>
        </Fragment>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: "row", gap: 14, paddingVertical: ROW_PAD },
  col: { flex: 1, minWidth: 0, gap: 6 },
  hairline: { height: StyleSheet.hairlineWidth },
});
