/**
 * Help & support (the founder's tab): answers, feedback, and reporting what's broken.
 *
 *   ┌ ? Questions and answers   On sylo.im          ↗ ┐   the site's FAQ, in the browser
 *   │ ✎ Submit feedback                             › │   a page pushed here (Contact info, a topic, words)
 *   └──────────────────────────────────────────────────┘
 *   Need support? Contact us                              opens a mail to hello@sylo.im (its own row, not the form)
 *   ┌ 🐞 Report an issue                             › ┐   a dialog on the web (over Settings), a page
 *   └──────────────────────────────────────────────────┘   on the phone
 *   Prototype: nothing is sent anywhere yet.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { Href } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { MOCK } from "@/api/config";
import { copyLabel, copyName, copyRoom } from "@/core/platform/copy-feedback";
import { useCopy } from "@/core/platform/use-copy";
import { announce, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, SwapWords, Text } from "@/ui";
import { openSite, SITE } from "./links";
import { Group, Row, SettingsPage } from "./parts";

export function HelpScreen() {
  useLanguageUpdates();
  const { colors } = useTheme();
  // no Mail account: the tap cannot open a mail, so the address is shown, with a way to copy it
  const [noMail, setNoMail] = useState(false);
  // quiet: this screen says the address it copied ("Copied hello@…"), so useCopy's plain "Copied" would be said twice
  const { phase, copy: write } = useCopy(undefined, { quiet: true });
  const address = SITE.contact.slice("mailto:".length);
  const mailbox = SITE.contact.slice(7);
  const copy = () => {
    // a refused write is said by useCopy itself; the contact block is a live region, which the phones' readers and the web read on their own
    void write(address).then((landed) => landed && announce(t`Copied ${address}`, { shownIn: "live-region" }));
  };
  return (
    <SettingsPage title={t`Help & support`} footer={MOCK ? t`Prototype: nothing is sent anywhere yet.` : undefined}>
      <Group>
        <Row
          icon={{ ios: "questionmark.circle", android: "help", web: "help" }}
          title={t`Questions and answers`}
          line={t`On sylo.im`}
          external
          onPress={() => openSite(SITE.answers)}
        />
        <Row icon={{ ios: "square.and.pencil", android: "rate_review", web: "rate_review" }} title={t`Submit feedback`} href={"/settings/feedback" as Href} />
      </Group>
      <View style={styles.contact}>
        <Text variant="subheadline" color="secondary">
          <Trans>Need support?</Trans>
        </Text>
        <PressableScale
          onPress={() => openSite(SITE.contact, () => setNoMail(true))}
          pressScale="pressSmall"
          accessibilityRole="link"
          accessibilityHint={t`Emails ${mailbox}`}
          hitSlop={12}
          style={styles.link}
        >
          <Text variant="subheadline.strong" style={{ color: colors.accent.text }}>
            <Trans>Contact us</Trans>
          </Text>
        </PressableScale>
      </View>
      {noMail ? (
        <View style={styles.contact} accessibilityLiveRegion="polite">
          <Text variant="subheadline" color="secondary">
            <Trans>No mail app is set up here. Email us at {address}</Trans>
          </Text>
          <PressableScale
            onPress={copy}
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={copyName(phase, address)}
            hitSlop={12}
            style={styles.link}
          >
            <SwapWords
              words={copyLabel(phase, t`Copy`)}
              room={copyRoom(t`Copy`)}
              align="start"
              render={(words) => (
                <Text variant="subheadline.strong" style={{ color: colors.accent.text }}>
                  {words}
                </Text>
              )}
            />
          </PressableScale>
        </View>
      ) : null}
      <Group>
        <Row
          icon={{ ios: "ladybug", android: "bug_report", web: "bug_report" }}
          title={t`Report an issue`}
          line={t`Something broken? Show us what happened.`}
          href={"/settings/report?from=settings" as Href}
        />
      </Group>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  // on the groups' 16 pt inset, a group's distance from the cards around it
  contact: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 4, marginTop: 16, marginHorizontal: 16 },
  link: { paddingVertical: 2 },
});
