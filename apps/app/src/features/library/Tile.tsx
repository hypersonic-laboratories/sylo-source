/**
 * An item in the grid (Tile) or the list (Row): its face, its name, and one line of when and how big.
 *
 *   ┌──────────┐      Tile: the face (a square), then the title (two lines at most: the full title
 *   │   face   │      is one tap away on its page) and the meta line ("Yesterday · 48 KB").
 *   └──────────┘
 *   Letter to your
 *   landlord about…
 *   Yesterday · 48 KB
 *
 *   [face] Montreal receipts                      Row: the face as a 40/56 thumbnail, the title and
 *          PDF · 6 pages · 2.4 MB · Sat           the facts line beside it (the phone at accessibility
 *                                                 sizes, and the web's list view)
 *
 * - One element for assistive tech: "{title}, {kind}, {added}" (+ the total for a receipt), hint
 *   "Opens it". The face is a picture of the thing and stays out of it.
 * - `selected` (the wide web): the tile's ground takes your blue (accent.subtle) and the face a ring,
 *   the way a file browser marks a selection; `onPress` gets the click, so ⌘ and Shift reach it.
 * - Press feedback is PressableScale's; no haptic on a tap that only opens a page.
 */

import { t } from "@lingui/core/macro";
import { type GestureResponderEvent, StyleSheet, View } from "react-native";
import { layout, radius, useTheme, type ViewStyleProp } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { Face, faceCorner } from "./Face";
import { TILE_PAD } from "./pane";
import type { LibraryItem } from "./types";
import { added, factsLine, kindWord, metaLine, when } from "./words";

export type TileProps = {
  item: LibraryItem;
  /** The face's side (the tile's width). */
  size: number;
  now: number;
  onPress: (e: GestureResponderEvent) => void;
  onLongPress?: () => void;
  selected?: boolean;
  /** Web: roving tab index (only the grid's focused tile is in the tab order). */
  focusable?: boolean;
  style?: ViewStyleProp;
  /** Web: the element's id (the wide web finds it to move keyboard focus and to drag it out). */
  nativeID?: string;
  /** The wide web's dense grid: the words a step smaller under a smaller face. */
  dense?: boolean;
  /** The wide web: an option in a listbox (selectable, several at once), not a button that opens. */
  option?: boolean;
};

/** What a screen reader hears for an item. */
export function itemLabel(item: LibraryItem, now: number): string {
  const title = item.title;
  const kind = kindWord(item);
  const when = added(item.addedAt, now);
  if (item.kind === "receipt") {
    const total = item.receipt.total.display;
    return t`${title}, ${kind}, ${total}, added ${when}`;
  }
  return t`${title}, ${kind}, added ${when}`;
}

export function Tile({ item, size, now, onPress, onLongPress, selected = false, focusable, style, nativeID, dense = false, option = false }: TileProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const corner = faceCorner(size);
  return (
    <PressableScale
      nativeID={nativeID}
      onPress={onPress}
      onLongPress={onLongPress}
      pressScale="pressLarge"
      accessibilityRole="button"
      role={option ? "option" : undefined}
      accessibilityLabel={itemLabel(item, now)}
      accessibilityHint={option ? t`Selects it. Double click or Enter opens it` : t`Opens it`}
      accessibilityState={{ selected }}
      focusable={focusable}
      // the web: a roving tab stop (react-native-web's Pressable reads tabIndex, not focusable)
      tabIndex={focusable === false ? -1 : undefined}
      containerStyle={[{ width: size }, style]}
      style={[styles.tile, { borderRadius: corner + TILE_PAD }, selected && { backgroundColor: colors.accent.subtle }]}
    >
      <Face item={item} size={size - TILE_PAD * 2} now={now} style={selected ? { boxShadow: `0 0 0 2px ${colors.accent.solid}` } : undefined} />
      <View style={styles.words}>
        <Text
          variant={dense ? "footnote" : "subheadline.strong"}
          numberOfLines={2}
          style={[dense && styles.denseTitle, selected ? { color: colors.accent.text } : null]}
        >
          {item.title}
        </Text>
        <Text variant="caption" color="tertiary" numberOfLines={1} style={styles.tabular}>
          {metaLine(item, now)}
        </Text>
      </View>
    </PressableScale>
  );
}

/** Room around the face inside a tile, so a selection's ground shows round it. */
export { TILE_PAD };

/**
 * `wide`: the wide web's list, with its columns (each one only where there's room for it: a narrow
 * browser keeps the name readable).
 */
export function Row({
  item,
  now,
  onPress,
  onLongPress,
  selected = false,
  focusable,
  thumb = 40,
  style,
  nativeID,
  wide,
  option = false,
}: Omit<TileProps, "size"> & { thumb?: number; wide?: { from: boolean; when: boolean } }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const fontScale = useFontScale();
  const source = item.source.kind === "errand" ? item.source.errand : item.source.kind === "stored" ? item.source.line : t`Chat`;
  // from the larger accessibility sizes the face sits over the words, which take the whole width and
  // every line they need (a title cut mid-word, "Septemb…", at AX5 reads as broken)
  const stacked = !wide && fontScale >= 2;
  return (
    <PressableScale
      nativeID={nativeID}
      onPress={onPress}
      onLongPress={onLongPress}
      pressScale="pressLarge"
      accessibilityRole="button"
      role={option ? "option" : undefined}
      accessibilityLabel={itemLabel(item, now)}
      accessibilityHint={option ? t`Selects it. Double click or Enter opens it` : t`Opens it`}
      accessibilityState={{ selected }}
      focusable={focusable}
      // the web: a roving tab stop (react-native-web's Pressable reads tabIndex, not focusable)
      tabIndex={focusable === false ? -1 : undefined}
      containerStyle={style}
      style={[styles.row, stacked && styles.rowStacked, { borderRadius: radius.tile }, selected && { backgroundColor: colors.accent.subtle }]}
    >
      <Face item={item} size={thumb} now={now} />
      <View style={[styles.rowWords, stacked && styles.rowWordsStacked]}>
        <Text
          variant={wide ? "subheadline.strong" : "headline"}
          numberOfLines={stacked ? undefined : fontScale > 1.4 ? 3 : 2}
          style={selected ? { color: colors.accent.text } : null}
        >
          {item.title}
        </Text>
        <Text variant={wide ? "caption" : "footnote"} color="secondary" numberOfLines={wide ? 1 : stacked ? undefined : 2} style={styles.tabular}>
          {wide ? factsLine(item) : `${factsLine(item)} · ${when(item.addedAt, now)}`}
        </Text>
      </View>
      {wide?.from ? (
        <Text variant="caption" color="secondary" numberOfLines={1} style={styles.colFrom}>
          {source}
        </Text>
      ) : null}
      {wide?.when ? (
        <Text variant="caption" color="secondary" numberOfLines={1} style={[styles.colWhen, styles.tabular]}>
          {when(item.addedAt, now)}
        </Text>
      ) : null}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  tile: { padding: TILE_PAD, borderCurve: "continuous" },
  // the words start on the face's own edge (left edges align)
  words: { paddingTop: 8, gap: 2 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: layout.hit, paddingVertical: 6, paddingHorizontal: 6, borderCurve: "continuous" },
  rowWords: { flex: 1, minWidth: 0, gap: 2 },
  rowStacked: { flexDirection: "column", alignItems: "flex-start", gap: 10, paddingVertical: 12 },
  rowWordsStacked: { flex: 0, alignSelf: "stretch" },
  colFrom: { width: 168 },
  colWhen: { width: 76, textAlign: "right" },
  tabular: { fontVariant: ["tabular-nums"] },
  denseTitle: { fontWeight: "600" },
});
