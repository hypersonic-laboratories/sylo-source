/**
 * Today's bones: what the page looks like while the day's first read is on its way ("not
 * read yet shows a skeleton"), drawn with ui/Skeleton in the real rows' geometry, so the day lands
 * where its bones were and nothing below them moves.
 *
 *   ▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬               the hero: two title.3 lines (hero.ts says one or two short sentences)
 *   ▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
 *   (▭▭▭▭▭▭▭▭▭▭▭)                            Your day: a day-long chip, two receipts, the Now line,
 *   ▭▭▭▭   ●  ▬▬▬▬▬▬▬▬▬▬▬▬▬▬                 then what's left; each row a time, a mark on the rail,
 *               ▬▬▬▬▬▬▬▬                     a subheadline title and a footnote line (DayTimeline)
 *   (▭▭▭▭) ───────────────────────
 *   ▭▭▭▭   ●  ▬▬▬▬▬▬▬▬▬▬▬▬▬▬
 *
 *   ▬▬▬▬▬▬▬▬▬                                Coming up: a day, then its lines (ComingUp)
 *   ▭▭▭▭   ▍  ▬▬▬▬▬▬▬▬▬▬
 *
 * The section titles stay words ("Your day", "Coming up"): they're there before the read.
 */
import { type DimensionValue, StyleSheet, View } from "react-native";

import { radius } from "@/design";
import { SkeletonBlock, SkeletonCircle, SkeletonText } from "@/ui/Skeleton";

import { MARK_GAP, MARK_W, ROW_PAD, useTimeColumn } from "./columns";

/** The hero's lines: its two short sentences, as they usually wrap. */
export function SummaryBones() {
  return <SkeletonText variant="title.3" lines={2} widths={["88%", "52%"]} />;
}

/** Each row's title and sub line widths, so the rows don't read as a pattern. */
const ROWS: { title: DimensionValue; sub: DimensionValue }[] = [
  { title: "58%", sub: "40%" },
  { title: "72%", sub: "52%" },
  { title: "64%", sub: "34%" },
  { title: "48%", sub: "42%" },
  { title: "68%", sub: "30%" },
];

/**
 * A typical day's shape (the sample's): a day-long chip, the earlier rows' line, two receipts, Now, five rows. `allDay: false`: no chip
 * (a signed-in day has no calendar, so no day-long items).
 */
export function DayBones({ allDay = true }: { allDay?: boolean }) {
  const { width: timeW } = useTimeColumn();
  return (
    <View>
      {/* a day-long item's chip (the refund's due date) */}
      {allDay ? (
        <View style={styles.allDay}>
          <SkeletonBlock width={196} height={32} radius={radius.full} />
        </View>
      ) : null}
      {/* "N more earlier today", in the title column */}
      <View style={[styles.more, { paddingStart: timeW + MARK_W + MARK_GAP }]}>
        <SkeletonText variant="footnote" widths={[132]} />
      </View>
      <Row {...ROWS[0]} />
      <Row {...ROWS[1]} />
      <NowBone />
      {ROWS.map((r, i) => (
        <Row key={i} {...ROWS[(i + 2) % ROWS.length]} />
      ))}
    </View>
  );
}

/** One timeline row: the time, a mark on the rail, a title and a sub line (DayTimeline's row). */
function Row({ title, sub }: { title: DimensionValue; sub: DimensionValue }) {
  const { width: timeW, stacked } = useTimeColumn();
  return (
    <View style={styles.row}>
      {stacked ? null : (
        <View style={{ width: timeW }}>
          <SkeletonText variant="footnote" widths={[44]} />
        </View>
      )}
      <View style={styles.markCol}>
        <SkeletonCircle size={16} style={styles.mark} />
      </View>
      <View style={styles.body}>
        <SkeletonText variant="subheadline" widths={[title]} />
        <SkeletonText variant="footnote" widths={[sub]} />
      </View>
    </View>
  );
}

/** The Now line's place: its pill and its rule. */
function NowBone() {
  const { width: timeW } = useTimeColumn();
  return (
    <View style={styles.now}>
      <SkeletonBlock width={Math.max(timeW, 66) - 6} height={22} radius={radius.full} />
      <SkeletonBlock height={2} radius={1} style={styles.nowRule} />
    </View>
  );
}

/** Coming up's shape (the sample's week): four days, one or two lines each; a long note wraps on a phone. */
const WEEK: { day: number; lines: { note: boolean }[] }[] = [
  { day: 132, lines: [{ note: false }, { note: false }] },
  { day: 72, lines: [{ note: false }] },
  { day: 64, lines: [{ note: true }] },
  { day: 76, lines: [{ note: false }, { note: false }] },
];

/** Coming up: a day, then its lines (ComingUp's line: time, bar, title, sub line). */
export function ComingUpBones() {
  return (
    <View style={styles.days}>
      {WEEK.map((d, k) => (
        <View key={k}>
          <SkeletonText variant="subheadline.strong" widths={[d.day]} style={styles.day} />
          {d.lines.map((l, i) => (
            <Line key={i} title={ROWS[(k + i) % ROWS.length].title} sub={ROWS[(k + i + 1) % ROWS.length].sub} note={l.note} />
          ))}
        </View>
      ))}
    </View>
  );
}

function Line({ title, sub, note }: { title: DimensionValue; sub: DimensionValue; note: boolean }) {
  const { width: timeW, stacked } = useTimeColumn();
  return (
    <View style={styles.line}>
      {stacked ? null : (
        <View style={{ width: timeW }}>
          <SkeletonText variant="footnote" widths={[36]} />
        </View>
      )}
      <View style={styles.markCol}>
        <SkeletonBlock width={4} height={18} radius={2} style={styles.bar} />
      </View>
      <View style={styles.body}>
        <SkeletonText variant="subheadline" widths={[title]} />
        <SkeletonText variant="footnote" lines={note ? 2 : 1} widths={[sub, "76%"]} />
      </View>
    </View>
  );
}

// DayTimeline's and ComingUp's own numbers: rows 20 apart (ROW_PAD 10 over and under), lines 16
// apart, days 24, the Now line 8 over and under its 22 pill
const styles = StyleSheet.create({
  allDay: { flexDirection: "row", marginBottom: 12 },
  more: { paddingVertical: ROW_PAD + 1 },
  row: { flexDirection: "row", alignItems: "flex-start", paddingVertical: ROW_PAD },
  markCol: { width: MARK_W, alignItems: "center", marginEnd: MARK_GAP },
  mark: { marginTop: 2 },
  body: { flex: 1, minWidth: 0, gap: 2 },
  now: { flexDirection: "row", alignItems: "center", marginVertical: 8 },
  nowRule: { flex: 1, marginStart: 6 },
  days: { gap: 24 },
  day: { marginBottom: 2 },
  line: { flexDirection: "row", alignItems: "flex-start", paddingVertical: 8 },
  bar: { marginTop: 1 },
});
