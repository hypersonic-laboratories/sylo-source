/**
 * "Watch it grow": the import detail's graph stage, drawn over the pages that existed at the timeline's cursor. A page that is born as the
 * cursor moves forward grows in; moving back lets the later ones go. A tap on a page opens it. The graph sits in a page that scrolls, so one
 * finger scrolls it and two move and zoom the graph. The caption says what the graph holds and when.
 */
import { t } from "@lingui/core/macro";
import { memo, useState } from "react";
import { StyleSheet, View } from "react-native";

import { radius, useReducedMotion, useScreenFocused, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";

import { GraphBoundary } from "../graph/GraphBoundary";
import { GrowGraph } from "../graph/GrowGraph";
import type { PageEntry } from "../pages/source";

export const stageHeight = (width: number) => Math.min(360, Math.max(260, Math.round(width * 0.86)));

/** Pages all told below which the stage is a short strip: a new person's one page does not float in a big empty box. */
export const FEW_PAGES = 8;
export const FEW_HEIGHT = 168;

export const GrowthGraph = memo(function GrowthGraph({
  pages,
  total,
  caption,
  onOpen,
  height: wanted,
  keep,
}: {
  pages: readonly PageEntry[];
  /** Every page there is (the graph's end), so the stage keeps its height while it grows. */
  total: number;
  caption: string;
  onOpen: (id: string) => void;
  /** A stage this tall, where the room allows more than the usual (the wide import view); else it is sized by its width. */
  height?: number;
  /** Pages the graph's node cap never drops (an import's own new pages). */
  keep?: ReadonlySet<string>;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const focused = useScreenFocused();
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const height = total < FEW_PAGES ? FEW_HEIGHT : (wanted ?? (stage.w > 0 ? stageHeight(stage.w) : 300));
  return (
    <View
      style={[styles.stage, { height, backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }]}
      onLayout={(e) => setStage({ w: Math.floor(e.nativeEvent.layout.width), h: Math.floor(e.nativeEvent.layout.height) })}
    >
      {stage.w > 0 && stage.h > 80 ? (
        <GraphBoundary width={stage.w} height={stage.h}>
          <GrowGraph
            pages={pages}
            mode="live"
            width={stage.w}
            height={stage.h}
            focused={focused}
            reduced={reduced}
            onPress={(id) => id !== null && onOpen(id)}
            sharesScroll
            {...(keep === undefined ? null : { keep })}
            accessibilityLabel={t`The graph of your pages as they stood then: ${caption}. The Pages list holds them.`}
          />
        </GraphBoundary>
      ) : null}
      <View style={styles.caption} pointerEvents="none">
        <Text variant="caption.strong" color="secondary" style={styles.tabular}>
          {caption}
        </Text>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  stage: { borderRadius: radius.card, borderCurve: "continuous", borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  caption: { position: "absolute", left: 14, bottom: 10, right: 14 },
  tabular: { fontVariant: ["tabular-nums"] },
});
