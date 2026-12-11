/**
 * Consent: the one screen between signing in and the first message on the iPhone app (App Store 5.1.1(i) and 5.1.2(i); ./ai-consent.ts says where it
 * is asked). It says what is sent to the AI services and names the main service (the full list is in the Privacy Policy and Settings › Legal info, features/privacy/disclosure),
 * with two answers of equal weight. Allow is recorded at the backend before the walk goes on; Don't allow signs the person out.
 */
import { type Href, router } from "expo-router";
import { useEffect, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { openSite, SITE } from "@/features/settings/links";
import { useLanguageUpdates } from "@/i18n/Provider";
import { onwardRoute, useAiConsented } from "@/state/onboarding";
import { Button, Text } from "@/ui";

import { allowAiConsent, denyAiConsent } from "./consent-answers";
import { CONSENT, CONSENT_SHORT } from "./consent-words";
import { WherePage } from "./where/parts";

export function Consent() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null);
  const [failed, setFailed] = useState(false);
  const link = { color: colors.text.link, textDecorationLine: "underline", fontWeight: "600" } as const;
  const allow = () => {
    if (busy) return;
    setBusy("allow");
    setFailed(false);
    const stayed = () => {
      setBusy(null);
      setFailed(true);
    };
    void allowAiConsent().then((to) => (to === undefined ? stayed() : router.replace(to as Href)), stayed);
  };
  const deny = () => {
    if (busy) return;
    setBusy("deny");
    void denyAiConsent();
  };
  // the account's yes, read from the backend after the screen came up (given on another device): on to where the walk is, as Allow would
  const consented = useAiConsented();
  useEffect(() => {
    if (!consented || busy) return;
    const to = onwardRoute();
    if (to !== null && to !== "/consent") router.replace(to as Href);
  }, [consented, busy]);
  return (
    <WherePage
      art="context"
      align="center"
      eyebrow={CONSENT.eyebrow}
      title={CONSENT_SHORT.title}
      lede={CONSENT_SHORT.lede}
      // nothing between the heading and the answers: the lede says it all, and the Privacy Policy below has who receives what
      footer={
        <View style={styles.footer}>
          {/* the two answers as equals: the same size and width, one above the other, neither a link or a footnote */}
          <Button
            label={CONSENT.allow}
            onPress={allow}
            loading={busy === "allow"}
            disabled={busy === "deny"}
            accessibilityHint={CONSENT.allowHint}
            testID="consent-allow"
          />
          <Button
            variant="secondary"
            label={CONSENT.deny}
            onPress={deny}
            loading={busy === "deny"}
            disabled={busy === "allow"}
            accessibilityHint={CONSENT.denyHint}
            testID="consent-deny"
          />
          {failed ? (
            <Text variant="footnote" color="danger" style={styles.centred} accessibilityLiveRegion="polite" testID="consent-failed">
              {CONSENT.failed}
            </Text>
          ) : null}
          <Text variant="footnote" color="tertiary" style={styles.centred}>
            {CONSENT_SHORT.later}
            {"\n"}
            <Text
              variant="footnote"
              accessibilityRole="link"
              suppressHighlighting
              style={link}
              // the web's anchor opens its tab itself: a press as well would open it twice (as AgreeLine's links do)
              {...(Platform.OS === "web"
                ? ({ href: SITE.privacy, hrefAttrs: { target: "_blank", rel: "noopener noreferrer" } } as object)
                : { onPress: () => openSite(SITE.privacy) })}
            >
              {CONSENT.policy}
            </Text>
          </Text>
        </View>
      }
    ></WherePage>
  );
}

const styles = StyleSheet.create({
  footer: { gap: 8, alignItems: "stretch" },
  centred: { textAlign: "center", paddingHorizontal: 8 },
});
