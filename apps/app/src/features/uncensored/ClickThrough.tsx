/**
 * The click-through, the first time Uncensored mode is turned on (client protocol, rule 1137; spec words in the lab's terms notes): what it is, who it is for, the one
 * checkbox that states the person's age and accepts the Terms with the sections it names, and Continue, which stays off until the box is ticked. Both links open and
 * pressing one never continues. Continue sends `uncensored_accept` with the Terms version this sheet showed; nothing else turns Uncensored on.
 *
 *   Uncensored mode
 *   Uncensored answers without the usual limits. It can be explicit, wrong or harmful.
 *   · It is for adults only. · You are responsible for … · Sexual content involving minors is banned … · Our staff don’t read your chats …
 *   [ ] I’m 18 or older. I accept the Terms of Use, including the sections on Uncensored mode, limits of liability, claims others bring, and disputes.
 *   [ Continue ]   [ Not now ]
 */
import { SymbolView } from "expo-symbols";
import { useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { duration, useTheme } from "@/design";
import { CheckRow } from "@/features/settings/controls";
import { openSite, SITE } from "@/features/settings/links";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DetailSheet, Text } from "@/ui";
import { useEscape } from "@/ui/escape";
import { UNCENSORED_WORDS as W } from "./words";

export function ClickThrough({
  onContinue,
  onLater,
  busy = false,
  problem = false,
}: {
  onContinue: () => void;
  onLater: () => void;
  busy?: boolean;
  problem?: boolean;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [ticked, setTicked] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const later = () => {
    if (leaving) return;
    setLeaving(true);
    setTimeout(onLater, duration.quick);
  };
  useEscape(true, later);
  return (
    <DetailSheet label={W.sheetTitle} leaving={leaving} onDismiss={later} avoidKeyboard={false} maxWidth={440}>
      <View style={styles.top}>
        <View style={[styles.disc, { backgroundColor: colors.accent.subtle }]}>
          <SymbolView name={{ ios: "exclamationmark.bubble", android: "warning", web: "warning" }} size={26} weight="regular" tintColor={colors.accent.text} />
        </View>
        <Text variant="title.3" align="center" accessibilityRole="header">
          {W.sheetTitle}
        </Text>
        <Text variant="body" align="center">
          {W.intro}
        </Text>
      </View>
      <View style={styles.points}>
        {[W.adults, W.responsible, W.minors, W.staff].map((line) => (
          <View key={line} style={styles.point}>
            <Text variant="subheadline" color="secondary">
              •
            </Text>
            <Text variant="subheadline" color="secondary" style={styles.pointText}>
              {line}
            </Text>
          </View>
        ))}
      </View>
      <CheckRow
        title={W.agreeSpoken}
        words={
          <Text variant="body">
            {W.agreeLead}
            <DocWord label={W.terms} url={SITE.terms} />
            {W.agreeMiddle}
            <DocWord label={W.section} url={SITE.termsUncensored} />
            {W.agreeTail}
          </Text>
        }
        actions={[
          { name: "terms", label: W.terms, run: () => openSite(SITE.terms) },
          { name: "section", label: W.section, run: () => openSite(SITE.termsUncensored) },
        ]}
        checked={ticked}
        onChange={setTicked}
      />
      {problem ? (
        <Text variant="footnote" color="secondary" style={styles.problem}>
          {W.couldNot}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Button label={W.continue} onPress={onContinue} disabled={!ticked || busy} testID="uncensored-continue" />
        <Button variant="secondary" label={W.notNow} onPress={later} haptic={null} testID="uncensored-later" />
      </View>
    </DetailSheet>
  );
}

/** A document's name inside the checkbox's words: a link that opens the page and never ticks the box or continues. */
function DocWord({ label, url }: { label: string; url: string }) {
  const { colors } = useTheme();
  const open = Platform.OS === "web" ? { href: url, hrefAttrs: { target: "_blank", rel: "noopener noreferrer" } } : { onPress: () => openSite(url) };
  return (
    <Text
      variant="body"
      accessibilityRole="link"
      suppressHighlighting
      style={{ color: colors.text.link, textDecorationLine: "underline", fontWeight: "600" }}
      {...(open as object)}
    >
      {label}
    </Text>
  );
}

const styles = StyleSheet.create({
  top: { alignItems: "center", gap: 8, paddingTop: 4, marginBottom: 16 },
  disc: { width: 56, height: 56, borderRadius: 28, alignItems: "center", justifyContent: "center", marginBottom: 8 },
  points: { gap: 8, marginBottom: 16 },
  point: { flexDirection: "row", gap: 8 },
  pointText: { flex: 1 },
  problem: { marginTop: 8 },
  actions: { gap: 10, marginTop: 20 },
});
