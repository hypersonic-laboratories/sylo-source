/**
 * The parts a sheet is made of, so every panel that opens over a page (a fact, an edit, Memory, a dialog) reads the same way: a heading and
 * a card for each section, rows inside a card with a hairline between them, and acts as real buttons (./Button) below. Nothing here is a
 * sheet; it goes inside ./DetailSheet's body.
 *
 *   Came from                      SheetSection: a heading (subheadline, medium) over what the section holds
 *   ┌────────────────────────┐
 *   │ 💬 Your message       › │     SheetCard: a well (a step off the sheet, so it shows in dark too), radius.row, rows 44 pt or more
 *   └────────────────────────┘
 *   Yesterday                      the section's note, under the card (footnote, tertiary)
 *
 * The well is `bg.sheetWell`: the sheet is `bg.sheet` (near black in dark), so the well is a step lighter than it in both schemes.
 */
import { Children, isValidElement, type ReactNode } from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";

import { radius, useTheme } from "@/design";

import { Text } from "./Text";

/**
 * The fill of a card or a track that sits on a sheet: `bg.sheetWell`, 1.3:1 or more off the sheet in both schemes. (The dark `muted` is 1.24:1 on the near black sheet and
 * `sunken` 1.1:1, so a card in either all but disappeared.)
 */
export function useWell(): string {
  const { colors } = useTheme();
  return colors.bg.sheetWell;
}

/** The space between one section and the next: DetailSheet's own gap between its children. */
export const SECTION_GAP = 20;

export function SheetSection({ title, note, children, style }: { title?: string; note?: string; children: ReactNode; style?: ViewStyle }) {
  return (
    <View style={[styles.section, style]}>
      {title ? (
        <Text variant="subheadline.strong" accessibilityRole="header">
          {title}
        </Text>
      ) : null}
      {children}
      {note ? (
        <Text variant="footnote" color="tertiary">
          {note}
        </Text>
      ) : null}
    </View>
  );
}

/** A card in a sheet. `rows`: its children are rows, parted by a hairline each (a row brings its own 44 pt and its own padding). */
export function SheetCard({ children, rows = false, style }: { children: ReactNode; rows?: boolean; style?: ViewStyle }) {
  const { colors } = useTheme();
  const well = useWell();
  const items = Children.toArray(children);
  return (
    <View style={[styles.card, { backgroundColor: well }, rows ? null : styles.padded, style]}>
      {rows
        ? items.map((item, i) => (
            <View
              key={isValidElement(item) && item.key !== null ? item.key : `row-${i}`}
              style={i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator } : null}
            >
              {item}
            </View>
          ))
        : children}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 8 },
  card: { borderRadius: radius.row, borderCurve: "continuous" },
  padded: { paddingHorizontal: 14, paddingVertical: 12 },
});
