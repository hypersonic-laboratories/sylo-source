/**
 * PageTop: the top of a screen pushed inside a tab (or inside Settings), the same on iOS, Android and the web. The native stack shows no system
 * header on any screen (TabStack), so UIKit's bar, which blurs and dims what scrolls under it, never draws; the page draws its own way back, its
 * title and its actions, in its content, and the fade (ScrollEdge, ui/EdgeFade: the page's colour over sharp text) over what scrolls
 * under the status bar. The tab roots do the same with TabTitle.
 *
 *   <View style={{ flex: 1, backgroundColor: canvas }}>
 *     <ScrollView contentContainerStyle={{ paddingTop: pageTopInset(insets) }} onScroll={edge.onScroll} …>
 *       <PageTop label="Back to Drive" onBack={back} />            // the way back; `title` for a page whose title sits beside it
 *       …
 *     </ScrollView>
 *     <ScrollEdge progress={edge.progress} />                      // after the scroller: the fade (color={grouped} on the grouped ground)
 *   </View>
 *
 * The back button is the first thing in the page, so a screen reader meets it before the title, and its label says where it goes ("Back to Drive").
 * A title is a header for screen readers, one line that wraps rather than clips at any text size (Dynamic Type), beside the back button
 * (`inline`) or under it (`large`, a settings-like page's own large title). The swipe back is the stack's, and stays on with no header.
 */
import { t } from "@lingui/core/macro";
import { router } from "expo-router";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import type { EdgeInsets } from "react-native-safe-area-context";

import type { ViewStyleProp } from "@/design";
import { Text } from "@/ui";
import { BackButton } from "@/ui/BackButton";

/** Where the page's content starts below the window's top: under the status bar, with the breath the tab pages keep under it. */
export function pageTopInset(insets: Pick<EdgeInsets, "top">): number {
  return insets.top + 8;
}

/** The way back by the stack: a pop, or `fallback` when the screen was opened with nothing under it (a link straight to it). */
export function popOr(fallback: Parameters<typeof router.replace>[0]): () => void {
  return () => (router.canGoBack() ? router.back() : router.replace(fallback));
}

export type PageTopProps = {
  /** The back button's label, saying where it goes ("Back to Drive"). */
  label?: string;
  /** The way back; none on a page that has nothing behind it (Settings' first page, which has its Close in `actions`). */
  onBack?: () => void;
  /** The screen's title, drawn beside the button (`inline`, the default) or under it (`large`). */
  title?: string;
  large?: boolean;
  /** The back button hangs 4 pt into the page's gutter, so its glass circle's edge and the page's own text sit level (a page whose first words are a serif title below it). */
  hang?: boolean;
  /** The air between the button and a `large` title (default 8). */
  titleTop?: number;
  /** Buttons at the end of the row (after the title). */
  actions?: ReactNode;
  style?: ViewStyleProp;
};

export function PageTop({ label = t`Back`, onBack, title, large = false, hang = false, titleTop = 8, actions, style }: PageTopProps) {
  const back = hang ? styles.hang : undefined;
  if (large) {
    return (
      <View style={style}>
        <View style={styles.row}>
          {onBack ? <BackButton onPress={onBack} accessibilityLabel={label} style={back} /> : null}
          <View style={styles.fill} />
          {actions}
        </View>
        {title ? (
          <Text variant="title.large" accessibilityRole="header" style={[styles.large, { marginTop: titleTop }]}>
            {title}
          </Text>
        ) : null}
      </View>
    );
  }
  return (
    <View style={[styles.row, style]}>
      {onBack ? <BackButton onPress={onBack} accessibilityLabel={label} style={back} /> : null}
      {title ? (
        <Text variant="title.3" accessibilityRole="header" style={styles.inline}>
          {title}
        </Text>
      ) : (
        <View style={styles.fill} />
      )}
      {actions}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 44 },
  hang: { marginStart: -4 },
  fill: { flex: 1 },
  inline: { flexShrink: 1 },
  large: { marginBottom: 8 },
});
