/**
 * Tasks' bones: the list while its first read is on its way, drawn with ui/Skeleton in the list's own geometry, so the tasks land where
 * their bones were. On the phone and in the wide web's list alike.
 *
 *   ●  ▬▬▬▬▬▬▬▬                                   a section's dot and name: unknown before the read, so a bone too
 *   ●  ▬▬▬▬▬▬▬▬▬▬▬▬▬▬               ▭▭▭▭         rows (TaskRow): mark, title, time, two lines, small print
 *      ▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
 *      ▬▬▬▬▬▬▬▬▬▬
 *
 * A section's name stays a bone: before the read nothing says what Sylo is working on.
 */
import { type DimensionValue, StyleSheet, View } from "react-native";

import { layout, useTheme } from "@/design";
import { SkeletonBlock, SkeletonCircle, SkeletonText } from "@/ui/Skeleton";

import { MARK_COL, MARK_GAP } from "./row-layout";

/** Rows' widths, so the bones don't read as a pattern. */
const ROWS: { title: DimensionValue; line: DimensionValue; meta: DimensionValue }[] = [
  { title: "46%", line: "74%", meta: "52%" },
  { title: "58%", line: "62%", meta: "40%" },
  { title: "40%", line: "80%", meta: "46%" },
  { title: "52%", line: "56%", meta: "58%" },
];

/**
 * A typical list (the sample's): one that needs you, two on it, four watching, three done. Sylo's
 * lines wrap to three on a phone and fit one beside the wide web's pane (`wide`), as the real ones do.
 */
export function ThingsBones() {
  return (
    <View>
      <SectionBones title={112} rows={2} from={0} />
      <SectionBones title={68} rows={3} from={2} rule />
      <SectionBones title={52} rows={1} from={1} rule />
    </View>
  );
}

/** A section: its dot and name, then its rows (ThingsGroups' heading and TaskRow's own numbers). */
function SectionBones({ title, rows, from, rule = false }: { title: number; rows: number; from: number; rule?: boolean }) {
  return (
    <View>
      {rule ? <Separator flush /> : null}
      <View style={styles.section}>
        <View style={styles.sectionHead}>
          <SkeletonCircle size={MARK_COL} />
          <SkeletonText variant="headline" widths={[title]} />
        </View>
        <Rows from={from} count={rows} lines={2} />
      </View>
    </View>
  );
}

function Rows({ from, count, lines }: { from: number; count: number; lines: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, i) => (
        <RowBone key={i} {...ROWS[(from + i) % ROWS.length]} lines={lines} />
      ))}
    </>
  );
}

/** A row: TaskRow's own numbers. */
function RowBone({ title, line, meta, lines }: { title: DimensionValue; line: DimensionValue; meta: DimensionValue; lines: number }) {
  return (
    <View style={styles.row}>
      <SkeletonCircle size={MARK_COL} style={styles.mark} />
      <View style={styles.body}>
        <View style={styles.head}>
          <SkeletonText variant="headline" widths={[title]} style={styles.flex} />
          <SkeletonText variant="footnote" widths={[48]} />
        </View>
        <SkeletonText variant="subheadline" lines={lines} widths={lines > 1 ? ["100%", "100%", line] : [line]} />
        <SkeletonText variant="footnote" widths={[meta]} style={styles.meta} />
      </View>
    </View>
  );
}

/**
 * A thing's page while the list's first read is on its way (a link straight to /things/<id>, or the
 * wide web's pick from the URL): its state line, title, Sylo's line, the two acts, Next, Where it
 * stands and What Sylo did, in ThingPage's own numbers. Never "This thing isn't here" before the read.
 */
export function ThingPageBones() {
  return (
    <View>
      <View style={styles.pageState}>
        <SkeletonCircle size={16} />
        <SkeletonText variant="footnote" widths={[150]} />
      </View>
      <SkeletonText variant="title.1" widths={["72%"]} style={styles.pageTitle} />
      <SkeletonText variant="body.long" lines={3} widths={["100%", "100%", "54%"]} style={styles.pageLine} />
      <SkeletonText variant="caption" widths={[88]} />
      <View style={styles.pageActions}>
        <SkeletonBlock width={168} height={50} radius={25} />
        <SkeletonBlock width={136} height={50} radius={25} />
      </View>
      <View style={styles.pageSection}>
        <SkeletonText variant="headline" widths={[48]} style={styles.pageHeading} />
        <SkeletonText variant="body" lines={2} widths={["100%", "62%"]} />
      </View>
      <View style={styles.pageSection}>
        <SkeletonText variant="headline" widths={[132]} style={styles.pageHeading} />
        {[0, 1, 2, 3].map((i) => (
          <View key={i}>
            <Separator flush />
            <View style={styles.fact}>
              <SkeletonText variant="footnote" widths={[52]} style={styles.factLabel} />
              <SkeletonText variant="subheadline" widths={[(["64%", "48%", "56%", "40%"] as const)[i]]} style={styles.flex} />
            </View>
          </View>
        ))}
        <Separator flush />
      </View>
      <View style={styles.pageSection}>
        <SkeletonText variant="headline" widths={[124]} style={styles.pageHeading} />
        <SkeletonText variant="footnote" widths={[112]} />
      </View>
    </View>
  );
}

function Separator({ flush = false }: { flush?: boolean }) {
  const { colors } = useTheme();
  return <View style={[styles.separator, flush && styles.flush, { backgroundColor: colors.separator }]} />;
}

// the list's own numbers (ThingsGroups, TaskRow)
const styles = StyleSheet.create({
  section: { paddingTop: 20, paddingBottom: 8 },
  sectionHead: { flexDirection: "row", alignItems: "center", gap: MARK_GAP, minHeight: layout.hit },
  row: { flexDirection: "row", gap: MARK_GAP, paddingVertical: 14 },
  mark: { marginTop: 1 },
  body: { flex: 1, minWidth: 0, gap: 4 },
  head: { flexDirection: "row", alignItems: "center", gap: 6 },
  meta: { marginTop: 2 },
  flex: { flex: 1, minWidth: 0 },
  separator: { height: StyleSheet.hairlineWidth, marginStart: MARK_COL + MARK_GAP },
  flush: { marginStart: 0 },
  // ThingPage's numbers
  pageState: { flexDirection: "row", alignItems: "center", gap: 8 },
  pageTitle: { marginTop: 8 },
  pageLine: { marginTop: 10, marginBottom: 6 },
  pageActions: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 20 },
  pageSection: { marginTop: 32 },
  pageHeading: { marginBottom: 10 },
  fact: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10 },
  factLabel: { width: 76 },
});
