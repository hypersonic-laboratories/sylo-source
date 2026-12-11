/**
 * Mepedia's bones while the pages' first read is on its way, drawn with ui/Skeleton in the screen's own geometry, so everything lands
 * where its bones were. The front itself draws none of them: there the globe is its own quiet state (you alone) and the head's and
 * status line's bones only keep their room, unseen (MepediaScreen). The wide web's panel draws the index's, and a page its own.
 *
 *   ▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬               the lede (body: two lines in a phone's column, one beside
 *   ▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬                          the wide web's globe)
 *   (▭▭) (▭▭▭▭▭▭) (▭▭▭▭▭) (▭▭▭▭▭) (▭▭▭…         the kind chips
 *
 *         ▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬                  the globe's status line
 *
 *   ▬▬▬▬▬▬▬▬▬                                   the index: Recently learned (a disc, the line, where it
 *   ●  ▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬                      came from), then a group's pages (a disc, the name,
 *      ▬▬▬▬▬▬▬▬                                 what it is to you)
 *
 * The section titles are bones too: before the read nothing says which groups there are. Memory's
 * tools need no read, so they stay themselves beside the bones.
 */
import { type DimensionValue, StyleSheet, View } from "react-native";

import { layout, radius, useTheme } from "@/design";
import { SkeletonBlock, SkeletonCircle, SkeletonText } from "@/ui/Skeleton";
import { lineMetrics } from "@/ui/Skeleton.types";
import { useFontScale } from "../../ui/useFontScale";
import { ROW_AVATAR, ROW_GAP } from "./PageRow";

/** The chips' widths at 1× (All, then the sample's five groups with their counts). */
const CHIPS = [44, 110, 102, 100, 99, 118];

/** The lede and the kind chips (MepediaScreen's lede, KindChips). `wide`: beside the wide web's globe. */
export function HeadBones({ wide = false }: { wide?: boolean }) {
  const fontScale = useFontScale();
  // a chip is its words' line and 13 either side, at least 34 tall: it grows with the text, as they do
  const { box, scale } = lineMetrics("subheadline.strong", fontScale);
  return (
    <View>
      <SkeletonText variant="body" lines={wide ? 1 : 2} widths={wide ? ["86%"] : ["100%", "80%"]} style={wide ? styles.ledeWide : styles.lede} />
      <View style={styles.chips}>
        {CHIPS.map((w, i) => (
          <SkeletonBlock key={i} width={Math.round(w * scale)} height={Math.max(34, box)} radius={radius.full} />
        ))}
      </View>
    </View>
  );
}

/** The globe's status line ("21 pages · 30 links · drag to turn …"): centred under the phone's stage, or on its own at the wide web's foot. */
export function StatusBone({ centred = false }: { centred?: boolean }) {
  return <SkeletonText variant="footnote" widths={[centred ? 264 : 290]} style={centred ? styles.centred : undefined} />;
}

/** Recently learned's rows: the line (wrapping in the index's column), and where it came from under it. */
const LEARNED: { line: DimensionValue[]; from: DimensionValue[] }[] = [
  { line: ["84%"], from: ["100%", "26%"] },
  { line: ["100%", "34%"], from: ["100%", "24%"] },
  { line: ["100%", "40%"], from: ["82%"] },
  { line: ["100%", "22%"], from: ["74%"] },
];

/** A group's title and its rows' name and role widths (the sample's People, then Places). */
const GROUPS: { title: number; rows: { name: DimensionValue; role: DimensionValue }[] }[] = [
  {
    title: 74,
    rows: [
      { name: "18%", role: "76%" },
      { name: "24%", role: "58%" },
      { name: "30%", role: "64%" },
      { name: "20%", role: "52%" },
    ],
  },
  {
    title: 66,
    rows: [
      { name: "42%", role: "60%" },
      { name: "34%", role: "70%" },
      { name: "28%", role: "48%" },
    ],
  },
];

/** The index in words: Recently learned, then two groups of pages (IndexParts, PageRow), as the phone's page and the web's panel draw them. */
export function IndexBones() {
  const { colors } = useTheme();
  return (
    <View>
      <SkeletonText variant="title.3" widths={[156]} style={styles.title} />
      {LEARNED.map((l, i) => (
        <View key={i} style={styles.learned}>
          <View style={styles.disc}>
            <SkeletonCircle size={32} />
          </View>
          <View style={styles.learnedBody}>
            <SkeletonText variant="body" lines={l.line.length} widths={l.line} />
            <SkeletonText variant="footnote" lines={l.from.length} widths={l.from} />
          </View>
        </View>
      ))}
      {GROUPS.map((g, gi) => (
        <View key={gi} style={styles.section}>
          <SkeletonText variant="title.3" widths={[g.title]} style={styles.title} />
          {g.rows.map((r, i) => (
            <View key={i}>
              {i > 0 ? <View style={[styles.separator, { backgroundColor: colors.separator }]} /> : null}
              <View style={styles.row}>
                <SkeletonCircle size={ROW_AVATAR} />
                <View style={styles.body}>
                  <SkeletonText variant="headline" widths={[r.name]} />
                  <SkeletonText variant="subheadline" widths={[r.role]} />
                </View>
              </View>
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

// the screen's own numbers (MepediaScreen's lede, KindChips, IndexParts, PageRow)
/**
 * A page while the pages' first read is on its way and it isn't among the notes read yet (a subject opened from Chat before Mepedia has
 * read anything): its serif title, its kind, then a few notes. The page route draws it in its own column (PageScreen, ArticleScreen).
 */
export function PageBones() {
  return (
    <View style={styles.page}>
      <SkeletonText variant="title.1" widths={["46%"]} />
      <SkeletonText variant="footnote" widths={[96]} style={styles.pageKind} />
      {[["100%", "62%"], ["88%"], ["100%", "40%"]].map((widths, i) => (
        <SkeletonText key={i} variant="body" lines={widths.length} widths={widths as DimensionValue[]} style={styles.pageNote} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { gap: 4 },
  pageKind: { marginTop: 6, marginBottom: 18 },
  pageNote: { marginTop: 14 },
  lede: { marginTop: 2, marginBottom: 16, maxWidth: 520 },
  ledeWide: { marginTop: 2, marginBottom: 16, maxWidth: 760 },
  // the chips run to the screen's edge, as KindChips' row does, and start on the gutter
  chips: { flexDirection: "row", gap: 8, overflow: "hidden", marginHorizontal: -layout.gutter.compact, paddingHorizontal: layout.gutter.compact },
  centred: { alignItems: "center" },
  title: { marginBottom: 6 },
  learned: { flexDirection: "row", alignItems: "center", gap: ROW_GAP, paddingVertical: 10 },
  disc: { width: ROW_AVATAR, alignItems: "center" },
  learnedBody: { flex: 1, minWidth: 0, gap: 2 },
  section: { marginTop: 28 },
  row: { flexDirection: "row", alignItems: "center", gap: ROW_GAP, paddingVertical: 10 },
  body: { flex: 1, minWidth: 0, gap: 1 },
  separator: { height: StyleSheet.hairlineWidth, marginStart: ROW_AVATAR + ROW_GAP },
});
