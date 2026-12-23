/**
 * A Settings page with nothing to list, and why: it's empty, offline, or couldn't be read. A mark, the words and one act on one centre line, set down
 * into the page (./page-air `messageTop`), as the Feed's and Ideas' empty pages are.
 *
 *                 (‹)      Personal Info
 *
 *
 *                             ( ▤ )
 *                 Tell Sylo your email, phone or address
 *                       in chat, or add them here.
 *
 *                         [ Add a detail ]
 *
 *                 Passwords stay in Logins, and cards in Wallet.
 */
import { SymbolView } from "expo-symbols";
import { StyleSheet, useWindowDimensions, View } from "react-native";

import { radius, useTheme } from "@/design";
import { Button, Text } from "@/ui";

import { messageTop } from "./page-air";

export type NoteIcon = { readonly ios: string; readonly android: string; readonly web: string };

/** The mark of a page that couldn't be read. */
export const PROBLEM_ICON: NoteIcon = { ios: "exclamationmark.circle", android: "error", web: "error" };

const DISC = 64;
const LIVE = { accessibilityLiveRegion: "polite" } as const;

export function PageNote({
  icon,
  title,
  line,
  action,
  foot,
  alert = false,
  live = true,
  testID,
}: {
  icon: NoteIcon;
  title?: string | undefined;
  line?: string | undefined;
  action?: { readonly label: string; readonly onPress: () => void } | undefined;
  /** Small print under it all. */
  foot?: string | undefined;
  /** What went wrong: heard as an alert. */
  alert?: boolean;
  /** False inside a live region the page keeps, which already speaks these words as they arrive. */
  live?: boolean;
  testID?: string;
}) {
  const { colors } = useTheme();
  const { height } = useWindowDimensions();
  const role = alert ? ({ accessibilityRole: "alert" } as const) : null;
  return (
    <View style={[styles.note, { marginTop: messageTop(height) }]} {...(live ? LIVE : null)} testID={testID}>
      <View
        style={[styles.disc, { backgroundColor: colors.bg.sunken }]}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        aria-hidden
      >
        <SymbolView name={icon as never} size={28} tintColor={colors.text.secondary} />
      </View>
      <View style={styles.words}>
        {title === undefined ? null : (
          <Text variant="headline" align="center" accessibilityRole="header">
            {title}
          </Text>
        )}
        {line === undefined ? null : (
          <Text variant="subheadline" color="secondary" align="center" {...role}>
            {line}
          </Text>
        )}
      </View>
      {action === undefined ? null : <Button variant="secondary" block={false} label={action.label} onPress={action.onPress} />}
      {foot === undefined ? null : (
        <Text variant="footnote" color="tertiary" align="center" style={styles.foot}>
          {foot}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  note: { alignItems: "center", gap: 24, marginHorizontal: 16 },
  disc: { width: DISC, height: DISC, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  words: { alignItems: "center", gap: 8, maxWidth: 340 },
  foot: { maxWidth: 340 },
});
