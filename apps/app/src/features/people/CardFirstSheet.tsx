/**
 * "Make your card first": what Invite someone opens when the person has no card yet (design §7.3). The person they invite sees their name and
 * creature before joining, so the card comes first; Make your card goes to My card, Not now puts the sheet away. A sheet on the phone, a
 * dialog on the web, as the Terms sheet is.
 *
 *   (person)
 *   Make your card first
 *   The person you invite sees your name and creature before they join, so they know it's you.
 *   [ Make your card ]
 *     Not now
 */
import { Trans } from "@lingui/react/macro";
import { SymbolView } from "expo-symbols";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { duration, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DeclineButton, DetailSheet, Text } from "@/ui";
import { useEscape } from "@/ui/escape";
import { INVITE_WORDS } from "./invite-words";

export function CardFirstSheet({ onMake, onLater }: { onMake: () => void; onLater: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [leaving, setLeaving] = useState<"make" | "later" | undefined>(undefined);
  const leave = (how: "make" | "later") => {
    if (leaving !== undefined) return;
    setLeaving(how);
    setTimeout(how === "make" ? onMake : onLater, duration.quick);
  };
  useEscape(true, () => leave("later"));
  return (
    <DetailSheet label={INVITE_WORDS.cardFirstTitle()} leaving={leaving !== undefined} onDismiss={() => leave("later")} avoidKeyboard={false} maxWidth={440}>
      <View style={styles.top}>
        <View style={[styles.disc, { backgroundColor: colors.accent.subtle }]}>
          <SymbolView name={{ ios: "person.crop.circle", android: "account_circle", web: "account_circle" }} size={26} tintColor={colors.accent.text} />
        </View>
        <Text variant="title.3" align="center" accessibilityRole="header">
          <Trans>Make your card first</Trans>
        </Text>
        <Text variant="subheadline" color="secondary" align="center">
          {INVITE_WORDS.cardFirstLine()}
        </Text>
      </View>
      <View style={styles.actions}>
        <Button label={INVITE_WORDS.makeCard()} onPress={() => leave("make")} testID="card-first-make" />
        <DeclineButton label={INVITE_WORDS.notNow()} onPress={() => leave("later")} style={styles.later} testID="card-first-later" />
      </View>
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  top: { alignItems: "center", gap: 8, paddingTop: 4, marginBottom: 20 },
  disc: { width: 56, height: 56, borderRadius: 28, alignItems: "center", justifyContent: "center", marginBottom: 8 },
  actions: { gap: 8 },
  later: { alignSelf: "center" },
});
