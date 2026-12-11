/**
 * The pieces of a product page the way the App Store sets one: a heading that stands on the page (no box round a paragraph), a facts strip between hairlines, tiles
 * of one grey surface, Safety as the App Store's App Privacy cards, and Information as a grid of small label over value. Each is drawn from the Hub's own data
 * (./safety.ts) and the app's tokens; the page (./HubDetail.tsx) decides where each stands.
 */
import { type ReactNode, useState } from "react";
import { StyleSheet, View } from "react-native";

import { useAppsRecord } from "@/apps/record";
import { useTheme } from "@/design";
import { usePageFrame } from "@/nav/frame";
import { PressableScale } from "@/ui";
import type { HubEntry } from "./catalogue";
import { More } from "./detail-parts";
import { seeSource } from "./detail-sections";
import { OutIcon } from "./icons";
import { linkBlock, linkHit, linkRoom } from "./link-hit";
import { LinkHit } from "./link-hit-box";
import { T, TYPE } from "./look";
import { seeReport } from "./report";
import { infoOf, sourceHost } from "./safety";
import { reportLink, sourceLink } from "./source";
import { HUB_LINES } from "./words";

/** A section of the page: its heading, then what it holds, straight on the page. `note` is a quiet line under the heading. */
export function Section({
  title,
  note,
  top = 40,
  children,
  testID,
  trailing,
}: {
  title: string;
  note?: string;
  top?: number;
  children: ReactNode;
  testID?: string;
  trailing?: ReactNode;
}) {
  return (
    <View style={{ marginTop: top }} testID={testID}>
      <View style={styles.sectionHead}>
        <View style={styles.flex}>
          <T kind="heading" accessibilityRole="header">
            {title}
          </T>
          {note === undefined ? null : (
            <T kind="sub" tone="tertiary" style={{ marginTop: 2 }}>
              {note}
            </T>
          )}
        </View>
        {trailing}
      </View>
      {children}
    </View>
  );
}

/** The one grey surface of a store page: tiles, cards and the viewer all stand on it. */
export function Tile({ children, pad = 20, style }: { children: ReactNode; pad?: number; style?: object }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.tile, { backgroundColor: colors.bg.surface, padding: pad, boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` } as object, style]}>
      {children}
    </View>
  );
}

/** Where a description starts to fold behind "more", as the App Store folds a long one. */
const FOLD_AT = 900;
/** The source line is a link set on a body line and its 2 above; the cell it sits in holds the room under it (a slop never reaches past its parent), the grid's gap and end taking that back. */
const SOURCE_LINE = TYPE.body.lineHeight + 2;
const SOURCE_ROOM = linkRoom(SOURCE_LINE);

/** The description as plain words on the page: every paragraph as the author wrote it, and a long one folded to a few lines with "more" at the end. */
export function Description({ paragraphs, lines = 5 }: { paragraphs: readonly string[]; lines?: number }) {
  const [open, setOpen] = useState(false);
  // the text keeps the page frame's own measure: a line of reading is no wider than the frame's column
  const { columnMax } = usePageFrame();
  // a description is a few short paragraphs of prose (the spec allows 1200 characters): it is shown whole, and folds only when it runs past three quarters of that
  const long = paragraphs.join(" ").length > FOLD_AT;
  const shown = long && !open ? paragraphs.slice(0, 1) : paragraphs;
  return (
    <View style={{ maxWidth: columnMax }}>
      <View style={{ gap: 12 }}>
        {shown.map((text) => (
          <T key={text} kind="bodyLong" {...(long && !open ? { lines } : {})}>
            {text}
          </T>
        ))}
      </View>
      {long ? (
        <View style={[styles.more, linkBlock(6, TYPE.sub.lineHeight)]} pointerEvents="box-none">
          <More open={open} onPress={() => setOpen(!open)} label={HUB_LINES.more} less={HUB_LINES.less} />
        </View>
      ) : null}
    </View>
  );
}

// ───────────────────────────────────────────── Safety

// ───────────────────────────────────────────── Information

/** Information as the App Store sets it: a grid of small label over its value, three across, and the source as a link out. */
export function InfoGrid({ entry }: { entry: HubEntry }) {
  const { colors } = useTheme();
  const href = sourceLink(entry.source);
  const { hub } = useAppsRecord();
  const cells: ReactNode[] = infoOf(entry).map(([label, value]) => (
    <View key={label} style={styles.cell}>
      <T kind="foot" tone="tertiary">
        {label}
      </T>
      <T kind="body" style={{ marginTop: 2 }}>
        {value}
      </T>
    </View>
  ));
  if (reportLink(entry.report) !== undefined) {
    cells.push(
      <View key="report" style={styles.cell}>
        <T kind="foot" tone="tertiary">
          {HUB_LINES.reportRow}
        </T>
        <PressableScale
          onPress={() => seeReport(entry)}
          accessibilityRole="link"
          accessibilityLabel={HUB_LINES.seeReport}
          testID="hub-info-report"
          hitSlop={linkHit(SOURCE_LINE)}
        >
          <View style={styles.linkRow}>
            <T kind="body" tone="link" style={{ marginTop: 2 }}>
              {HUB_LINES.seeReport}
            </T>
            <OutIcon size={13} color={colors.accent.text} />
          </View>
          <LinkHit height={SOURCE_LINE} />
        </PressableScale>
      </View>,
    );
  }
  cells.push(
    <View key="source" style={styles.cell}>
      <T kind="foot" tone="tertiary">
        {HUB_LINES.sourceRow}
      </T>
      <PressableScale
        onPress={() => seeSource(entry, hub)}
        accessibilityRole="link"
        accessibilityLabel={HUB_LINES.viewFullSource}
        testID="hub-info-source"
        hitSlop={linkHit(SOURCE_LINE)}
      >
        <View style={styles.linkRow}>
          <T kind="body" tone="link" style={{ marginTop: 2 }}>
            {href === undefined ? HUB_LINES.sourceHub : sourceHost(entry.source)}
          </T>
          {href === undefined ? null : <OutIcon size={13} color={colors.accent.text} />}
        </View>
        <LinkHit height={SOURCE_LINE} />
      </PressableScale>
    </View>,
  );
  return (
    <View style={styles.grid} testID="hub-info">
      {cells}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  sectionHead: { flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", gap: 16, marginBottom: 14 },
  tile: { borderRadius: 20, borderCurve: "continuous", overflow: "hidden" },
  more: { marginTop: 6, alignSelf: "flex-start" },
  grid: { flexDirection: "row", flexWrap: "wrap", rowGap: 22 - SOURCE_ROOM, marginBottom: -SOURCE_ROOM },
  cell: { width: "33.33%", paddingRight: 24, paddingBottom: SOURCE_ROOM, minWidth: 180 },
  linkRow: { flexDirection: "row", alignItems: "center", gap: 5 },
});
