/** Sylo in your Chrome, from Settings: the setup step's own steps in a dialog (`/settings/chrome`), closing back to where it was opened. */
import { type Href, Redirect, router } from "expo-router";
import { useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";

import { duration, ms } from "@/design";
import { DIALOG_PAD, SettingsDialog } from "@/features/settings/shell/dialog";
import { useAgentName } from "@/state/onboarding";
import { Button, lastWordsTogether, Text } from "@/ui";
import { ChromeBody, chromeHeading } from "./ChromeBody";
import { CHROME_HERE } from "./here";
import { type ChromeLink, useChromeLink } from "./use-chrome";
import { CHROME } from "./words";

export function ChromeDialog() {
  const name = useAgentName();
  const link = useChromeLink();
  const [leaving, setLeaving] = useState(false);
  const closed = useRef(false);
  if (!CHROME_HERE) return <Redirect href={"/settings" as Href} />;
  const close = () => {
    if (closed.current) return;
    closed.current = true;
    setLeaving(true);
    setTimeout(() => (router.canGoBack() ? router.back() : router.replace("/settings" as Href)), ms(duration.quick));
  };
  const { title, lede } = chromeHeading(link.stage, name, link.found, link.asks);
  // connected, or linked with Chrome closed: nothing more to do here; before that the person may leave it for later
  const done = link.stage === "connected" || link.stage === "away";
  return (
    <SettingsDialog
      label={CHROME.title}
      leaving={leaving}
      onDismiss={close}
      maxWidth={560}
      scroll={false}
      headerInBar
      header={
        <Text variant="title.1" accessibilityRole="header" numberOfLines={1} style={styles.barTitle}>
          {title}
        </Text>
      }
    >
      <ScrollView style={styles.shrink} contentContainerStyle={styles.body}>
        <View style={styles.stack}>
          {lede ? (
            <Text variant="body" color="secondary">
              {lastWordsTogether(lede)}
            </Text>
          ) : null}
          <ChromeBody link={link} />
        </View>
      </ScrollView>
      <View style={styles.foot}>
        {done ? null : (
          <Text variant="footnote" color="tertiary" style={styles.later}>
            {CHROME.later}
          </Text>
        )}
        <Button label={footLabel(link.stage)} variant="secondary" onPress={close} block={false} />
      </View>
    </SettingsDialog>
  );
}

/** The dialog's one button: Not now before the extension is added, Close while it waits (the approval's own Not now is the other one), Done once connected. */
function footLabel(stage: ChromeLink["stage"]): string {
  if (stage === "connected") return CHROME.connected.done;
  return stage === "no-chrome" || stage === "add" ? CHROME.notNow : CHROME.close;
}

const styles = StyleSheet.create({
  shrink: { flexShrink: 1 },
  body: { paddingHorizontal: DIALOG_PAD, paddingTop: 4, paddingBottom: DIALOG_PAD },
  barTitle: { paddingLeft: DIALOG_PAD - 24 },
  stack: { gap: 16 },
  foot: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 16,
    paddingHorizontal: DIALOG_PAD,
    paddingBottom: DIALOG_PAD,
    paddingTop: 12,
  },
  later: { flex: 1 },
});
