/**
 * Timeline: the one rail every list of steps hangs on, so what a task did, what a to-do's record holds and what was said to it all look the same:
 * a thread down the leading edge, a mark on it for each row, the row's words beside the mark.
 *
 *   ◌  Comparing baggage fees            the mark is the step's own (fx/StepMark: working, done, didn't work, stopped)
 *   │
 *   ○  “Only after 10am”                 a quiet mark (QuietMark) for what is not a step: the person's words, "earlier" rows
 *   │  You said · 9:42 AM
 *   ✓  I dropped the 6 overnight flights
 *
 * The mark sits level with the first line of the row's words (`lineHeight` is that line's type token), at every text size.
 */
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { useTheme } from "@/design";

import { useFirstLine } from "./useFirstLine";

/** The mark's box: every mark of a timeline sits in a column this wide (StepMark's own 18 pt). */
export const TIMELINE_MARK = 18;
/** How far the thread stops short of the next row's mark (it starts a hair under the row's own mark). */
const THREAD_TO = 2;

export function TimelineRow({
  mark,
  lineHeight,
  last,
  gap = 18,
  markSize = TIMELINE_MARK,
  children,
}: {
  mark: ReactNode;
  /** The line height (pt, at 1×) of the row's first line of words: `typeScale.subheadline.lineHeight`. */
  lineHeight: number;
  last: boolean;
  /** Between this row and the next. */
  gap?: number;
  /** The mark's box, when it is bigger than the step mark (a row that carries a glyph for its kind). */
  markSize?: number;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const top = useFirstLine(lineHeight, markSize);
  return (
    <View style={styles.row}>
      <View style={[styles.rail, { width: markSize }]}>
        <View style={{ paddingTop: top }}>{mark}</View>
        {last ? null : <View style={[styles.thread, { top: markSize + 4, backgroundColor: colors.border.strong }]} />}
      </View>
      <View style={[styles.body, last ? null : { paddingBottom: gap }]}>{children}</View>
    </View>
  );
}

/** The mark of a row that is not a step: the same ring as a step's, with a quiet dot, or dotted where it stands for rows left out. */
export function QuietMark({ dotted = false }: { dotted?: boolean }) {
  const { colors } = useTheme();
  return (
    <View
      style={[styles.quiet, { borderColor: colors.border.strong }, dotted ? styles.dotted : null]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {dotted ? null : <View style={[styles.quietDot, { backgroundColor: colors.text.tertiary }]} />}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "stretch", gap: 12 },
  rail: { width: TIMELINE_MARK, alignItems: "center" },
  thread: { position: "absolute", bottom: THREAD_TO, width: 1.5, borderRadius: 1 },
  body: { flex: 1, minWidth: 0 },
  quiet: { width: TIMELINE_MARK, height: TIMELINE_MARK, borderRadius: TIMELINE_MARK / 2, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  dotted: { borderStyle: "dotted" },
  quietDot: { width: 6, height: 6, borderRadius: 3 },
});
