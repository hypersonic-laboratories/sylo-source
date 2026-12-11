/**
 * What an item's page is built from, apart from its sections: a titled card, rows of a list (a clay picture or a glyph, a title, a line), the chips of the sites
 * it works with, and the "Show all" fold. Settings' grouped rows and the app's own tokens; no number here that a token has.
 */
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { PressableScale } from "@/ui";
import { GlobeIcon } from "./icons";
import { linkHit } from "./link-hit";
import { LinkHit } from "./link-hit-box";
import { T, TYPE } from "./look";
import { HUB_LINES } from "./words";

/** A surface the page puts a group on. */
export function Card({ children, pad = 0 }: { children: ReactNode; pad?: number }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.card, { backgroundColor: colors.bg.surface, padding: pad, boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` } as object]}>
      {children}
    </View>
  );
}

/** A heading, then a card. `pad` is the side margin of the card on a phone, 0 where the column has its own. */
export function Block({
  title,
  note,
  children,
  pad = 0,
  top = 24,
  flush = false,
  bare = false,
  testID,
}: {
  title?: string;
  note?: string;
  children: ReactNode;
  pad?: number;
  top?: number;
  flush?: boolean;
  /** The children bring their own surface (the Safety card), so no second card goes round them. */
  bare?: boolean;
  /** The card takes the height its column gives it (the wide page's shorter column, so the two end level). */
  testID?: string;
}) {
  return (
    <View style={{ marginTop: top, paddingHorizontal: pad }} testID={testID}>
      {title === undefined ? null : (
        <View style={styles.heading}>
          <T kind="heading" accessibilityRole="header">
            {title}
          </T>
          {note === undefined ? null : (
            <T kind="foot" tone="tertiary" style={{ marginTop: 2 }}>
              {note}
            </T>
          )}
        </View>
      )}
      {bare ? children : <Card pad={flush ? 0 : 16}>{children}</Card>}
    </View>
  );
}

export function Hair({ inset = 0 }: { inset?: number }) {
  const { colors } = useTheme();
  return <View style={{ height: StyleSheet.hairlineWidth, marginLeft: inset, backgroundColor: colors.separator }} />;
}

/** The sites it works with, as chips. */
export function Sites({ sites }: { sites: readonly string[] }) {
  const { colors } = useTheme();
  return (
    <View style={styles.chips}>
      {sites.map((site) => (
        <View key={site} style={[styles.chip, { backgroundColor: colors.bg.sunken }]}>
          <GlobeIcon size={13} color={colors.text.secondary} />
          <T kind="foot" tone="secondary">
            {site}
          </T>
        </View>
      ))}
    </View>
  );
}

/** A text link that folds a block: "Show all", "Show less". */
export function More({ open, onPress, label, less }: { open: boolean; onPress: () => void; label?: string; less?: string }) {
  useLanguageUpdates();
  return (
    // the room is at the call site, whose own parent is the column it sits in: a wrapper here would sit inside a line-tall box and be clipped by it
    <PressableScale onPress={onPress} accessibilityRole="button" accessibilityState={{ expanded: open }} hitSlop={linkHit(TYPE.sub.lineHeight)}>
      <T kind="sub" tone="link" style={{ fontWeight: "500" }}>
        {open ? (less ?? HUB_LINES.fewerLines) : (label ?? HUB_LINES.showAll)}
      </T>
      <LinkHit height={TYPE.sub.lineHeight} />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 24, borderCurve: "continuous", overflow: "hidden" },
  heading: { marginBottom: 10, marginHorizontal: 4 },
  plate: { alignItems: "center", justifyContent: "center" },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8 },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 28, paddingVertical: 4, paddingHorizontal: 11, borderRadius: 999 },
  itemRow: { flexDirection: "row", gap: 12, paddingVertical: 12, alignItems: "flex-start" },
  itemWords: { flex: 1, minWidth: 0 },
  fold: { paddingVertical: 13 },
});
