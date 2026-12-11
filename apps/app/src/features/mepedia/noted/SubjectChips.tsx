/**
 * Who or what a line is about, drawn small under it: each subject a chip in its kind's colour and glyph (the designed palette, ../palette),
 * the main one first and ringed in its hue where there are others to tell it from.
 *
 *   ( 👤 Ana ) ( 📍 Lisbon ) ( 📅 Lisbon trip )
 *
 * - The kind's hue is a tint behind the glyph and the glyph itself (never the name, which stays in the text colour), so a chip reads in
 *   both schemes at every text size, and the kind's word goes with it to a screen reader.
 * - A long name ends in an ellipsis inside its chip; the chips wrap to a second line before any is cut to nothing.
 * - A line about nothing draws nothing here.
 */
import { SYLO_SUBJECT } from "@sylo/mepedia/seed";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { radius, useTheme } from "@/design";
import { clockNow } from "@/features/things/time";
import { Text } from "@/ui";

import { KindSymbol } from "../KindSymbol";
import { kindColor, kindInk, kindTint } from "../palette";
import type { Kind } from "../types";
import { useSyloWords } from "../use-sylo-words";
import { factWords } from "../words";

import type { SubjectChipView } from "./view";

/** The kind's glyph, at a chip's size (SF's needle of a pin drawn larger, as the pages draw it). */
export function KindGlyph({ kind, size = 11, color }: { kind: Kind; size?: number; color?: string }) {
  const { scheme } = useTheme();
  return <KindSymbol kind={kind} size={size} color={color ?? kindInk(kind, scheme)} />;
}

/** One subject as a chip: its kind's tint and glyph, its name. `main` rings it in the hue; `end` is drawn after the name (a remove mark). */
export function SubjectChip({
  name,
  kind,
  main = false,
  end,
  maxWidth = 200,
}: {
  name: string;
  kind: Kind;
  main?: boolean;
  end?: ReactNode;
  maxWidth?: number;
}) {
  const { colors, scheme } = useTheme();
  const syloWords = useSyloWords();
  return (
    <View style={[styles.chip, { backgroundColor: kindTint(kind, scheme), maxWidth }, main && { boxShadow: `inset 0 0 0 1.5px ${kindColor(kind, scheme)}` }]}>
      <KindGlyph kind={kind} />
      <Text variant={main ? "caption.strong" : "caption"} numberOfLines={1} ellipsizeMode="tail" style={[styles.name, { color: colors.text.primary }]}>
        {kind === SYLO_SUBJECT.kind ? syloWords(name) : factWords(name, clockNow())}
      </Text>
      {end}
    </View>
  );
}

/** A line's subjects, the main one first. Heard with the line itself (its row's label), so the chips are hidden from a screen reader here. */
export function SubjectChips({ chips }: { chips: readonly SubjectChipView[] }) {
  if (chips.length === 0) return null;
  return (
    <View style={styles.row} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      {chips.map((chip) => (
        <SubjectChip key={chip.key} name={chip.name} kind={chip.kind} main={chip.main} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 2 },
  chip: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 22, paddingHorizontal: 8, borderRadius: radius.full, borderCurve: "continuous" },
  name: { flexShrink: 1 },
});
