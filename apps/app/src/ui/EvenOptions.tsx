/**
 * EvenOptions: a group of options laid out evenly, by the one rule in ./optionLayout.ts. All on one line when they fit; full rows of equal
 * cells when the group divides evenly; one line that scrolls sideways when it doesn't; one to a row at sizes where two don't fit.
 *
 *   <EvenOptions widths={labels.map((l) => labelWidth(l, { size: 15, chrome: 28 }))} accessibilityRole="list">
 *     {(fill) => options.map((o) => <Pill key={o.id} option={o} fill={fill} />)}
 *   </EvenOptions>
 *
 * - `children` is called with `fill`: true in a grid, where each option should fill its cell (equal widths, equal heights in a row), and with `cell`, that cell's width
 *   (the whole room outside a grid), for an option that lays its words out by whether any of them wrap.
 * - The room is measured from the group's own box; until then it is the window's width less `inset`, so a first frame is rarely wrong.
 * - `bleed`: how far a sideways scroll may run past the box on each side (the page's gutter), so its options slide out of view at the
 *   screen's edge rather than being cut inside the column. Its first and last options still line up with the column.
 * - `fillRow`: when every option fits in an equal share of one line, they take one row of equal cells filling the box (a setting's few
 *   choices); otherwise the one rule decides as usual.
 * - `reach`: how far each option's own box reaches above and below what it draws (a chip is padded by it, to be 48 pt to press). Rows overlap by
 *   twice that and the group's box takes it back at its top and bottom, so the options sit exactly where they would without it.
 * - Any other View props (a role, a label, a key handler) go on the group's own box.
 */
import { Children, type ReactNode, useState } from "react";
import { ScrollView, StyleSheet, useWindowDimensions, View, type ViewProps } from "react-native";

import { fitsEqualRow, gridRows, optionLayout } from "./optionLayout";

export type EvenOptionsProps = Omit<ViewProps, "children"> & {
  /** Each option's own width, in order (labelWidth, or measured). */
  widths: readonly number[];
  /** For options whose words wrap inside a cell: each one's narrowest width (narrowestWidth), so a grid may wrap a label before it scrolls. */
  narrowest?: readonly number[];
  /** The options, given whether each fills a grid cell and how wide a cell is (the whole room when it is not a grid). */
  children: (fill: boolean, cell: number) => ReactNode;
  /** Space between options, across and down. */
  gap?: number;
  /** Space between a grid's rows, where it differs from `gap` (options packed close side by side that need air between rows). */
  rowGap?: number;
  /** How far a sideways scroll runs past the box on each side. */
  bleed?: number;
  /** The window width outside the group's box, for the guess before it is measured (the page's gutters). */
  inset?: number;
  /** The most rows a grid takes before the group scrolls instead. */
  maxRows?: number;
  /** Where no line or even rows fit: one line that scrolls (the default), or one to a row for a group that must stay in view. */
  overflow?: "scroll" | "stack";
  /** One row of equal cells across the whole box, whenever the widest option fits its share. */
  fillRow?: boolean;
  /** How far each option's own box reaches past what it draws, above and below (the options pad themselves by it). */
  reach?: number;
  /**
   * A group on one line (the "row" shape) wraps onto more rows where its options turn out wider than the guess that chose the line, instead of running past
   * the box. The options clamp themselves to the box (maxWidth) so their words wrap inside them; a guess of a width is only a guess.
   */
  wrap?: boolean;
};

export function EvenOptions({
  widths,
  narrowest,
  children,
  gap = 8,
  rowGap = gap,
  bleed = 0,
  inset = 32,
  maxRows,
  overflow,
  fillRow = false,
  reach = 0,
  wrap = false,
  style,
  onLayout,
  ...rest
}: EvenOptionsProps) {
  const { width } = useWindowDimensions();
  const [measured, setMeasured] = useState(0);
  const room = measured > 0 ? measured : width - inset;
  const laid = optionLayout({
    widths,
    room,
    gap,
    ...(narrowest === undefined ? null : { narrowest }),
    ...(maxRows === undefined ? null : { maxRows }),
    ...(overflow === undefined ? null : { overflow }),
  });
  // a setting's few choices: one row of equal cells whenever the widest fits its share of the line
  const shape = fillRow && fitsEqualRow(widths, room, gap) ? { kind: "grid" as const, columns: widths.length } : laid;
  const cell = shape.kind === "grid" ? (room - gap * (shape.columns - 1)) / shape.columns : room;
  const items = Children.toArray(children(shape.kind === "grid", cell));

  return (
    <View
      {...rest}
      style={reach > 0 ? [style, { marginVertical: -reach }] : style}
      onLayout={(e) => {
        const w = e.nativeEvent.layout.width;
        if (Math.abs(w - measured) > 0.5) setMeasured(w);
        onLayout?.(e);
      }}
    >
      {shape.kind === "row" ? (
        <View style={[styles.line, wrap ? styles.wrap : null, { gap }]}>{items}</View>
      ) : shape.kind === "grid" ? (
        <View style={{ gap: rowGap }}>
          {gridRows(items, shape.columns).map((row, r) => (
            // a row is as full as the first, so every cell is the same width
            <View key={r} style={[styles.line, { gap }, r > 0 && reach > 0 ? { marginTop: -2 * reach } : null]}>
              {row.map((item, c) => (
                <View key={c} style={styles.cell}>
                  {item}
                </View>
              ))}
            </View>
          ))}
        </View>
      ) : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={bleed ? { marginHorizontal: -bleed } : null}
          contentContainerStyle={[styles.line, { gap, paddingHorizontal: bleed }]}
        >
          {items}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "stretch" },
  wrap: { flexWrap: "wrap" },
  // equal cells: each takes the same share of the row, however long its words
  cell: { flex: 1, flexBasis: 0, minWidth: 0 },
});
