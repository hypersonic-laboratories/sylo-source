/**
 * A shelf of rows: in columns of three that scroll sideways on a phone, as the App Store's shelves do; on a wide window, a grid of up to six whose columns
 * are no more than the page's own room holds, and whose rows are always full (`evenGrid`). The room is what the grid measures of itself (`onLayout`), never
 * the window: beside an open sidebar a wide window leaves the page a third less. Until the grid has been measured its rows are laid out but not shown (and
 * take no press), so the first frame never draws the wrong number of columns and then drops to the right one.
 */
import { type ReactNode, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";

import { useTheme } from "@/design/theme";
import { HiddenScope, hiddenProps } from "@/ui/hidden";
import type { HubEntry } from "./catalogue";
import { CELL_GAP, columnsIn, evenGrid, WIDE_PAD } from "./columns";
import { gutterFor } from "./gutter";
import { EntryRow } from "./parts";
import type { HubActions } from "./use-actions";

const COLUMN = 318;

export function Columns({
  entries,
  actions,
  open,
  wide,
  lead,
}: {
  entries: readonly HubEntry[];
  actions: HubActions;
  open: (id: string) => void;
  wide: boolean;
  lead?: ReactNode;
}) {
  const { colors } = useTheme();
  const [room, setRoom] = useState(0);
  const items: ReactNode[] = [
    ...(lead === undefined ? [] : [lead]),
    ...entries.map((entry) => <EntryRow key={entry.id} entry={entry} actions={actions} size={wide ? 52 : 62} onOpen={() => open(entry.id)} />),
  ];
  if (wide) {
    // up to six, in rows of no more than the room holds (the window being wide says nothing of the room the page has beside the sidebar), and every row full
    const { columns: per, shown } = evenGrid(items.length, columnsIn(room));
    const unmeasured = room <= 0;
    const rows: ReactNode[][] = [];
    for (let i = 0; i < shown; i += per) rows.push(items.slice(i, Math.min(i + per, shown)));
    return (
      <View
        style={[styles.grid, unmeasured ? styles.unmeasured : null]}
        {...hiddenProps(unmeasured)}
        onLayout={(event) => setRoom(event.nativeEvent.layout.width - 2 * WIDE_PAD)}
      >
        <HiddenScope hidden={unmeasured}>
          {rows.map((row, r) => (
            // the shelf's first six in the order they were given
            <View key={r} style={styles.gridRow}>
              {Array.from({ length: per }, (_, c) => (
                <View key={c} style={[styles.cell, { borderBottomColor: row[c] === undefined ? "transparent" : colors.separator }]}>
                  {row[c]}
                </View>
              ))}
            </View>
          ))}
        </HiddenScope>
      </View>
    );
  }
  const columns: ReactNode[][] = [];
  for (let i = 0; i < items.length; i += 3) columns.push(items.slice(i, i + 3));
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.shelf}>
      {columns.map((column, c) => (
        // columns are positions in one ordered list
        <View key={c} style={{ width: COLUMN }}>
          {column.map((item, at) => (
            <View key={at}>
              {at > 0 ? <View style={{ height: 1, marginLeft: 74, backgroundColor: colors.separator }} /> : null}
              {item}
            </View>
          ))}
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  shelf: { flexDirection: "row", gap: 18, paddingHorizontal: gutterFor(false) },
  grid: { paddingHorizontal: WIDE_PAD },
  unmeasured: { opacity: 0 },
  gridRow: { flexDirection: "row", columnGap: CELL_GAP },
  cell: { flex: 1, minWidth: 0, borderBottomWidth: 1 },
});
