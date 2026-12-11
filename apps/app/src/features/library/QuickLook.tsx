/**
 * QuickLook (the wide web, Space): the selected item, larger, over the Library, the way a desktop's
 * Quick Look shows a file without opening it. Space or Escape puts it away; the arrows step through
 * the items in the grid's order while it's open; Enter opens the item's page.
 *
 *   ╭──────────────────────────────────────────────╮
 *   │ Montreal receipts              ‹  ›   Open  ✕ │
 *   │ PDF · 6 pages · 2.4 MB                         │
 *   │ ┌ the viewer, at reading width ┐               │
 *   ╰──────────────────────────────────────────────╯
 *
 * - A dialog: named by the item, focus moves into it on open and back to the tile on close
 *   (Escape closes the last layer). The page under it dims (the theme's scrim) and takes no clicks; a
 *   click on the scrim closes it.
 * - Motion: it rises from 98% and fades in on `fast` (250, `out`); it fades out in `quick` (150).
 *   Reduce Motion: the fades alone. Stepping between items swaps the content at once.
 */

import { t } from "@lingui/core/macro";
import { type ComponentRef, useEffect, useRef } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";
import { cssEase, duration, ms, radius, useReducedMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, GlassIconButton, ModalBackdrop, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import type { LibraryItem } from "./types";
import { Viewer } from "./Viewer";
import { addedFacts } from "./words";

const MAX_W = 820;
/** It rises from 98% as it fades in (never from nothing: no scale(0)). */
const RISE = { from: { transform: [{ scale: 0.98 }] }, to: { transform: [{ scale: 1 }] } };

export function QuickLook({
  item,
  now,
  index,
  count,
  onClose,
  onStep,
  onOpen,
  area,
}: {
  item: LibraryItem;
  now: number;
  index: number;
  count: number;
  onClose: () => void;
  onStep: (by: -1 | 1) => void;
  onOpen: () => void;
  /** The page's size (the overlay covers the page, never the sidebar). */
  area: { w: number; h: number };
}) {
  useLanguageUpdates();
  const title = item.title;
  const facts = addedFacts(item, now);
  const position = index + 1;
  const { colors, elevation } = useTheme();
  const reduced = useReducedMotion();
  const fontScale = useFontScale();
  const card = useRef<ComponentRef<typeof Animated.View>>(null);
  const w = Math.min(MAX_W, area.w - 96);
  const inner = w - 48;
  const viewerW = item.kind === "receipt" ? Math.min(inner, 420) : item.kind === "photo" ? Math.min(inner, area.h - 260) : Math.min(inner, 680);

  // focus moves in when it opens (the card is the dialog); the Library puts it back on the item the
  // preview ended on when it goes (the arrows may have moved on from the one that opened it)
  useEffect(() => {
    const el = card.current as unknown as HTMLElement | null;
    // a dialog takes focus itself (out of the tab order: -1), so Tab then moves through its controls
    if (el) el.tabIndex = -1;
    el?.focus({ preventScroll: true });
  }, []);

  const fadeIn = FadeIn.duration(ms(duration.fast)).reduceMotion(ReduceMotion.Never);
  const fadeOut = FadeOut.duration(ms(duration.quick)).reduceMotion(ReduceMotion.Never);
  return (
    <View style={[StyleSheet.absoluteFill, styles.layer]}>
      <Animated.View entering={fadeIn} exiting={fadeOut} style={StyleSheet.absoluteFill}>
        <ModalBackdrop />
        <Pressable onPress={onClose} style={StyleSheet.absoluteFill} accessibilityLabel={t`Close the preview`} focusable={false} />
      </Animated.View>
      <Animated.View entering={fadeIn} exiting={fadeOut} style={[styles.center, { width: w }]} pointerEvents="box-none">
        <Animated.View
          ref={card}
          role="dialog"
          aria-modal
          aria-label={t`${title}, preview`}
          style={[
            styles.card,
            { width: w, maxHeight: area.h - 64, backgroundColor: colors.bg.surface, boxShadow: elevation.lift },
            !reduced && { animationName: RISE, animationDuration: ms(duration.fast), animationTimingFunction: cssEase.out },
          ]}
        >
          <View style={styles.bar}>
            <View style={styles.titles}>
              <Text variant="title.3" numberOfLines={fontScale > 1.3 ? 3 : 1}>
                {item.title}
              </Text>
              <Text variant="footnote" color="secondary" numberOfLines={1} style={styles.tabular}>
                {t`${facts} · ${position} of ${count}`}
              </Text>
            </View>
            <GlassIconButton symbol="chevron.left" fallback="chevron_left" label={t`Previous`} onPress={() => onStep(-1)} size={40} />
            <GlassIconButton symbol="chevron.right" fallback="chevron_right" label={t`Next`} onPress={() => onStep(1)} size={40} />
            <Button label={t`Open`} block={false} haptic={null} onPress={onOpen} accessibilityHint={t`Opens its page (Enter)`} />
            <GlassIconButton symbol="xmark" fallback="close" label={t`Close the preview`} hint={t`Space or Escape`} onPress={onClose} size={40} />
          </View>
          <ScrollView style={styles.scroller} contentContainerStyle={styles.scroll}>
            <View style={{ width: viewerW, alignSelf: "center" }}>
              {/* keyed by the file: the next one opens fresh (not zoomed, its own picture and size), never the last one's state */}
              <Viewer key={item.id} item={item} width={viewerW} now={now} />
            </View>
          </ScrollView>
        </Animated.View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  layer: { zIndex: 20, alignItems: "center", justifyContent: "center" },
  center: { alignItems: "center" },
  card: { borderRadius: radius.panel, borderCurve: "continuous", overflow: "hidden", outlineStyle: "none" } as object,
  bar: { flexDirection: "row", alignItems: "center", gap: 8, paddingStart: 24, paddingEnd: 14, paddingVertical: 14 },
  titles: { flex: 1, minWidth: 0, gap: 2 },
  scroller: { flexGrow: 0 },
  scroll: { paddingHorizontal: 24, paddingBottom: 28, paddingTop: 4 },
  tabular: { fontVariant: ["tabular-nums"] },
});
