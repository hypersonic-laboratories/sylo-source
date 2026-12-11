/**
 * The connect sheet's first step where the person's email could be in more than one mailbox: which one (./ConnectSheet, ./view
 * `mailboxPickWords`). A press on a row goes on to that mailbox's own steps; nothing is connected by it.
 *
 *   ┌ [G]  Gmail                               › ┐
 *   │      Gmail and Google Workspace            │
 *   ├ [O]  Outlook                             › ┤
 *   └      Outlook.com and Microsoft 365         ┘
 *
 * - Consent surface: the rows are one component drawn the same way, in the order the person's Sylo offers the mailboxes. None comes
 *   chosen, marked or larger, and each ends in the same mark.
 * - Assistive tech: a row is one button, named by its mailbox and what it covers ("Outlook, Outlook.com and Microsoft 365"). Its plate
 *   and mark are decoration.
 * - A row is 64 pt at the default text size (the two lines beside a 40 plate, as ./ProviderRow) and grows with larger text.
 */
import { SymbolView } from "expo-symbols";
import { Fragment, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { PressableScale } from "@/ui/PressableScale";
import { FINE_POINTER } from "@/ui/pointer";
import { Text } from "@/ui/Text";
import { PROVIDER_TEXT_INSET, ProviderPlate } from "./ProviderRow";

export type MailboxPickRow = { id: string; name: string; covers: string; label: string };

/** Web: the keyboard ring sits inside the row (the card's rounded clip would cut it away), as Settings rows. */
const INSET_RING = Platform.OS === "web" ? ({ outlineOffset: -3 } as object) : null;

export function MailboxPick({ rows, hint, onPick }: { rows: readonly MailboxPickRow[]; hint: string; onPick: (id: string) => void }) {
  const { colors: c } = useTheme();
  return (
    <View style={[styles.rows, { backgroundColor: c.bg.sheetWell, borderColor: c.border.subtle }]}>
      {rows.map((row, i) => (
        <Fragment key={row.id}>
          {i > 0 ? <View style={[styles.hairline, { backgroundColor: c.separator }]} /> : null}
          <MailboxRow row={row} hint={hint} onPress={() => onPick(row.id)} />
        </Fragment>
      ))}
    </View>
  );
}

function MailboxRow({ row, hint, onPress }: { row: MailboxPickRow; hint: string; onPress: () => void }) {
  const { colors, isDark } = useTheme();
  const [hovered, setHovered] = useState(false);
  return (
    <PressableScale
      onPress={onPress}
      haptic="select"
      pressScale="pressLarge"
      accessibilityRole="button"
      accessibilityLabel={row.label}
      accessibilityHint={hint}
      onHoverIn={FINE_POINTER ? () => setHovered(true) : undefined}
      onHoverOut={FINE_POINTER ? () => setHovered(false) : undefined}
      style={[styles.row, INSET_RING]}
      containerStyle={hovered ? { backgroundColor: isDark ? colors.bg.surfaceRaised : colors.bg.muted } : undefined}
      testID={`connect-pick-${row.id}`}
    >
      <ProviderPlate provider={row.id} name={row.name} />
      <View style={styles.text}>
        <Text variant="body">{row.name}</Text>
        {row.covers === "" ? null : (
          <Text variant="footnote" color="secondary">
            {row.covers}
          </Text>
        )}
      </View>
      <View accessible={false} importantForAccessibility="no-hide-descendants" aria-hidden>
        <SymbolView
          name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }}
          size={13}
          weight="semibold"
          tintColor={colors.text.tertiary}
        />
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  rows: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.row, borderCurve: "continuous", overflow: "hidden" },
  // from the words' edge, past the plate, as the Connectors list's
  hairline: { height: StyleSheet.hairlineWidth, marginStart: PROVIDER_TEXT_INSET },
  row: { flexDirection: "row", alignItems: "center", minHeight: 64, paddingHorizontal: 16, paddingVertical: 12, gap: 12 },
  text: { flex: 1, minWidth: 0, gap: 2 },
});
