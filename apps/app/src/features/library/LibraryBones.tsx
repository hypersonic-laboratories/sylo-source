/**
 * The Library's bones: the grid (or the list) while its first read is on its way, drawn with
 * ui/Skeleton in the items' own geometry (Tile.tsx), so they land where their bones were. On the phone
 * and in the wide web's browser alike; the storage header and the filters are there before the read
 * (their counts wait for it), so they stay themselves.
 *
 *   ╭────────╮ ╭────────╮      a tile: its face (a square at the face's corner), the title (two lines
 *   │        │ │        │      every other tile, as the titles wrap) and the meta line
 *   ╰────────╯ ╰────────╯
 *   ▬▬▬▬▬▬▬▬   ▬▬▬▬▬▬
 *   ▬▬▬▬▬      ▬▬▬▬
 *   ▬▬▬▬▬▬
 *
 *   ▢  ▬▬▬▬▬▬▬▬▬▬▬▬            a row (the phone at accessibility sizes, the wide web's list): the
 *      ▬▬▬▬▬▬▬▬                face's thumbnail, the title and the facts line, and the wide list's
 *                              From and Added columns
 */
import { type DimensionValue, StyleSheet, View } from "react-native";

import { layout } from "@/design";
import { SkeletonBlock, SkeletonText } from "@/ui/Skeleton";
import { useFontScale } from "../../ui/useFontScale";
import { faceCorner } from "./Face";
import { TILE_PAD } from "./Tile";

/** Titles and meta lines at different lengths, so the bones don't read as a pattern. */
const TITLE: DimensionValue[] = ["64%", "82%", "48%", "74%", "58%", "90%", "52%"];
const META: DimensionValue[] = ["70%", "56%", "78%", "62%", "50%", "74%"];

/** The grid: `rows` rows of `cols` tiles of `tile`, `gap` apart (the grid's own numbers). `dense`: the wide web's smaller words. */
export function GridBones({ cols, tile, gap, rows = 3, dense = false }: { cols: number; tile: number; gap: number; rows?: number; dense?: boolean }) {
  return (
    <View style={[styles.grid, { gap }]}>
      {Array.from({ length: rows * cols }, (_, i) => (
        <TileBone key={i} size={tile} i={i} dense={dense} />
      ))}
    </View>
  );
}

function TileBone({ size, i, dense }: { size: number; i: number; dense: boolean }) {
  const face = size - TILE_PAD * 2;
  // every other title wraps to a second line, so each row is as tall as a row of real titles
  const two = i % 2 === 0;
  const title = TITLE[i % TITLE.length];
  return (
    <View style={{ width: size, padding: TILE_PAD }}>
      <SkeletonBlock width={face} height={face} radius={faceCorner(face)} />
      <View style={styles.words}>
        <SkeletonText variant={dense ? "footnote" : "subheadline.strong"} lines={two ? 2 : 1} widths={two ? ["100%", title] : [title]} />
        <SkeletonText variant="caption" widths={[META[i % META.length]]} />
      </View>
    </View>
  );
}

/**
 * The list: `rows` rows with a `thumb` face. `wide`: the wide web's list (its smaller words and the
 * From and Added columns where there's room, as Row draws them).
 */
export function ListBones({ rows = 6, thumb, wide }: { rows?: number; thumb: number; wide?: { from: boolean; when: boolean } }) {
  const fontScale = useFontScale();
  // Row's own switch: from the larger accessibility sizes the face sits over the words
  const stacked = !wide && fontScale >= 2;
  return (
    <View>
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={[styles.row, stacked && styles.rowStacked]}>
          <SkeletonBlock width={thumb} height={thumb} radius={faceCorner(thumb)} />
          <View style={[styles.rowWords, stacked && styles.rowWordsStacked]}>
            <SkeletonText variant={wide ? "subheadline.strong" : "headline"} widths={[TITLE[(i + 1) % TITLE.length]]} />
            <SkeletonText variant={wide ? "caption" : "footnote"} widths={[META[(i + 2) % META.length]]} />
          </View>
          {wide?.from ? <SkeletonText variant="caption" widths={[(["62%", "48%", "70%"] as const)[i % 3]]} style={styles.colFrom} /> : null}
          {wide?.when ? <SkeletonText variant="caption" widths={[[44, 52, 36][i % 3]]} style={styles.colWhen} /> : null}
        </View>
      ))}
    </View>
  );
}

// the items' own numbers (Tile, Row)
const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap" },
  words: { paddingTop: 8, gap: 2 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: layout.hit, paddingVertical: 6, paddingHorizontal: 6 },
  rowStacked: { flexDirection: "column", alignItems: "flex-start", gap: 10, paddingVertical: 12 },
  rowWords: { flex: 1, minWidth: 0, gap: 2 },
  rowWordsStacked: { flex: 0, alignSelf: "stretch" },
  colFrom: { width: 168 },
  colWhen: { width: 76, alignItems: "flex-end" },
});
