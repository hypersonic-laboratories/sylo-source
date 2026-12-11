/**
 * Where a fact came from, drawn small under it: the first source it cites, with its emoji and the name it has everywhere. A source the list of
 * sources hasn't paged in draws nothing here, and the opened receipt names it (./FactReceipt). Until the list is known (its status is `ready`) the chip's
 * place is kept empty at its height, so the rows don't jump down when it arrives (the list takes a second or two on a new connection, longer when the
 * connection is still coming up). A list that hasn't answered after a few seconds loses its places for good; a place already kept stays when the list
 * answers it can't come now (offline, locked, unavailable), so the rows don't jump up either (./use-chip-room, `chipRoom`).
 *
 *   ( 💬 Main chat )  ( 📥 Imported from ChatGPT )  ( 📄 Sylo guide )
 */
import { StyleSheet, View } from "react-native";

import { radius, useTheme } from "@/design";
import { Text } from "@/ui";

import type { NotedLine } from "../noted/source";
import { useMepediaSource } from "../noted/use-noted";
import { useChipRoom } from "./use-chip-room";
import { useSourcesState, useThreadTitle } from "./use-sources";
import { sourceEmojiOf, sourceLabel } from "./view";

export function SourceChip({ line }: { line: NotedLine }) {
  const { colors } = useTheme();
  const { sources } = useMepediaSource();
  const state = useSourcesState(sources);
  const threadTitle = useThreadTitle();
  const first = line.sources?.[0];
  const source = first === undefined ? undefined : state.sources.find((each) => each.source === first.source);
  const room = useChipRoom(state.status, first !== undefined && source === undefined);
  if (source === undefined) {
    return room ? <View style={styles.room} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden /> : null;
  }
  return (
    // heard in the opened receipt, not on every row
    <View style={styles.row} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <View style={[styles.chip, { backgroundColor: colors.bg.sunken }]}>
        <Text variant="caption" accessible={false}>
          {sourceEmojiOf(source)}
        </Text>
        <Text variant="caption" color="secondary" numberOfLines={1} ellipsizeMode="tail" style={styles.name}>
          {sourceLabel(source, threadTitle)}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  /** The chip's place, drawn as nothing: its row and its height. */
  room: { marginTop: 2, minHeight: 22 },
  row: { flexDirection: "row", marginTop: 2 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 22,
    maxWidth: 240,
    paddingHorizontal: 8,
    borderRadius: radius.full,
    borderCurve: "continuous",
  },
  name: { flexShrink: 1 },
});
