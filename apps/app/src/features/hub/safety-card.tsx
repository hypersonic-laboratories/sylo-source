/**
 * The Safety card of an item's page, one component for every kind (skill, app, soul): what each kind says is its own (./safety.ts), and only the drawing is shared.
 */
import { type ReactNode, useState } from "react";
import { StyleSheet, View } from "react-native";

import { useTheme } from "@/design";
import { Card, Sites } from "./detail-parts";
import { useWide } from "./frame";
import { CloseIcon, GlobeIcon, LockIcon, PlugIcon, SparkIcon } from "./icons";
import { T } from "./look";
import { type Item, type Safe, type SafeLine, type SafeSection, sectionsOf, sideOf } from "./safety";

/** The glyph of a Safety line; `size` is the glyph's own size (the text card's 14-15, a card's larger). */
export function iconOf(key: SafeLine["key"], color: string, size?: number): ReactNode {
  switch (key) {
    case "need":
      return <PlugIcon size={size ?? 15} color={color} />;
    case "works":
      return <GlobeIcon size={size ?? 15} color={color} />;
    case "change":
      return <SparkIcon size={size ?? 15} color={color} />;
    default:
      return <LockIcon size={size ?? 14} color={color} />;
  }
}

/** What a Safety line lists, each with why: a plain title over a quiet line of words, the same for every kind of item. */
function SafeItems({ items }: { items: readonly Item[] }) {
  return (
    <View style={styles.items}>
      {items.map((item) => (
        <View key={item.title}>
          <T kind="body" style={{ lineHeight: 21 }}>
            {item.title}
          </T>
          {item.note === undefined ? null : (
            <T kind="foot" tone="tertiary">
              {item.note}
            </T>
          )}
        </View>
      ))}
    </View>
  );
}

/** What one Safety line holds, said in full: a red cross for each thing it never does, each thing it can reach or use with why, the sites it works with, or its words. */
export function SafeBody({ section }: { section: SafeSection }) {
  const { colors } = useTheme();
  const { line, detail } = section;
  if (line.never !== undefined) {
    return (
      <View style={styles.never}>
        {line.never.map((never) => (
          <View key={never} style={styles.neverRow}>
            <View style={styles.neverMark}>
              <CloseIcon size={10} color={colors.status.dangerText} />
            </View>
            <T kind="body" style={styles.neverText}>
              {never}
            </T>
          </View>
        ))}
      </View>
    );
  }
  if (detail?.items !== undefined) return <SafeItems items={detail.items} />;
  if (detail?.chips !== undefined) {
    return (
      <View style={styles.sites}>
        {detail.note === undefined ? null : (
          <T kind="foot" tone="tertiary">
            {detail.note}
          </T>
        )}
        <Sites sites={detail.chips} />
      </View>
    );
  }
  return (
    <T kind="body" style={{ lineHeight: 21 }}>
      {line.text}
    </T>
  );
}

/** Below this width the two columns stack, a hairline between. */
const SIDE_BY_SIDE = 560;

/**
 * Safety as one card for every kind of item (skill, app or soul): two columns split by a hairline, what it can do on the left (a lock and its header, plain rows
 * with a quiet note) and what holds back on the right (a red cross and "It never", a cross for each row; a soul's "Stays yours" keeps its lock). On a narrow
 * width it is one column. Each kind says its own lines (./safety.ts); only the drawing is shared, so a kind can't have a Safety of its own.
 */
export function SafetyCard({ safe }: { safe: Safe }) {
  const { colors } = useTheme();
  // a wide page starts side by side, so the card is not stacked for the frame before its width is read
  const [width, setWidth] = useState(useWide() ? SIDE_BY_SIDE : 0);
  const sections = sectionsOf(safe);
  const left = sections.filter((section) => sideOf(section.line.key) === "left");
  const right = sections.filter((section) => sideOf(section.line.key) === "right");
  const across = width >= SIDE_BY_SIDE && left.length > 0 && right.length > 0;
  const pad = width >= SIDE_BY_SIDE ? 22 : 16;
  const column = (group: SafeSection[]) =>
    group.map((section) => {
      const red = section.line.never !== undefined;
      return (
        <View key={section.line.key} style={styles.safeGroup}>
          <View style={styles.safeHead}>
            {red ? <CloseIcon size={14} color={colors.status.dangerText} /> : iconOf(section.line.key, colors.accent.text, 20)}
            <T kind="rowTitle">{section.line.label}</T>
          </View>
          <SafeBody section={section} />
        </View>
      );
    });
  return (
    <Card>
      <View
        testID="hub-safety"
        onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}
        style={{ flexDirection: across ? "row" : "column", alignItems: "stretch" }}
      >
        {left.length === 0 ? null : <View style={[styles.safeCol, across ? styles.safeColAcross : null, { padding: pad }]}>{column(left)}</View>}
        {left.length > 0 && right.length > 0 ? (
          <View style={across ? { width: 1, backgroundColor: colors.separator } : { height: StyleSheet.hairlineWidth, backgroundColor: colors.separator }} />
        ) : null}
        {right.length === 0 ? null : <View style={[styles.safeCol, across ? styles.safeColAcross : null, { padding: pad }]}>{column(right)}</View>}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  safeCol: { minWidth: 0, gap: 22 },
  safeColAcross: { flex: 1 },
  safeGroup: { gap: 10 },
  safeHead: { flexDirection: "row", alignItems: "center", gap: 10 },
  never: { gap: 6 },
  neverRow: { flexDirection: "row", gap: 10, alignItems: "flex-start" },
  neverMark: { width: 14, height: 21, alignItems: "center", justifyContent: "center" },
  neverText: { flex: 1, minWidth: 0, lineHeight: 21 },
  sites: { gap: 4 },
  items: { gap: 12 },
});
