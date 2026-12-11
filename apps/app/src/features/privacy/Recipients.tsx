/**
 * The recipients, as a card of rows: a name and what it gets. The consent step shows the ones that get
 * what you write (`only="written"`), Settings → AI & your data shows everyone. One list (./disclosure).
 * The card sits sunken on the consent step's canvas; Settings passes `ground="grouped"` (a white card on
 * its grouped ground, like the cards under it). `mac`: with what each also gets from Computer use on a Mac (./macLine says when); `pc`: on a PC.
 * `accounts`: with what each also gets from a connected account (while the person has one connected). What a recipient gets of the
 * notes your Sylo keeps (`fromNotes`) shows wherever it is listed: it is true of every account. So does what it gets of the topics a
 * person leaves out of those notes (`fromKeeping`), which says "if you list topics".
 */
import { StyleSheet, View } from "react-native";

import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";

import { AI_RECIPIENTS, type Recipient, SHARED_FOR_REPLIES } from "./disclosure";

export function Recipients({
  only = "all",
  ground = "canvas",
  mac = false,
  pc = false,
  accounts = false,
}: {
  only?: "all" | "written";
  ground?: "canvas" | "grouped";
  mac?: boolean;
  pc?: boolean;
  accounts?: boolean;
}) {
  useLanguageUpdates();
  const { colors, isDark } = useTheme();
  const list = only === "written" ? SHARED_FOR_REPLIES : AI_RECIPIENTS;
  return (
    <View style={[styles.card, { backgroundColor: ground === "grouped" || isDark ? colors.bg.surface : colors.bg.sunken }]} accessibilityRole="list">
      {list.map((r, i) => (
        <View key={r.id}>
          {i ? <View style={[styles.rule, { backgroundColor: colors.separator }]} /> : null}
          <View
            style={styles.item}
            accessible
            accessibilityLabel={[`${r.name}.`, r.what, r.fromNotes, r.fromKeeping, ...onYours(r, mac, pc), accounts ? r.fromAccounts : undefined]
              .filter(Boolean)
              .join(" ")}
          >
            <Text variant="headline">{r.name}</Text>
            <Text variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out">
              {r.what}
            </Text>
            {r.fromNotes ? (
              <Text variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out" style={styles.more}>
                {r.fromNotes}
              </Text>
            ) : null}
            {r.fromKeeping ? (
              <Text variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out" style={styles.more}>
                {r.fromKeeping}
              </Text>
            ) : null}
            {mac && r.onYourMac ? (
              <Text variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out" style={styles.more}>
                {r.onYourMac}
              </Text>
            ) : null}
            {pc && r.onYourPc ? (
              <Text variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out" style={styles.more}>
                {r.onYourPc}
              </Text>
            ) : null}
            {accounts && r.fromAccounts ? (
              <Text variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out" style={styles.more}>
                {r.fromAccounts}
              </Text>
            ) : null}
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.card, borderCurve: "continuous", paddingHorizontal: 16 },
  item: { paddingVertical: 14, gap: 2 },
  more: { marginTop: 6 },
  rule: { height: StyleSheet.hairlineWidth },
});

/** What a recipient also gets from Computer use on each kind of computer shown: a Mac's window can show a PC's line too, while one is linked. */
function onYours(r: Recipient, mac: boolean, pc: boolean): (string | undefined)[] {
  return [mac ? r.onYourMac : undefined, pc ? r.onYourPc : undefined];
}
