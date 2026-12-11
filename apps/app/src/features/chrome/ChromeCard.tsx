/**
 * Sylo in your Chrome, as a card in Computers (Settings, Computer use has it as the Browser access row). It says where the Chrome stands on THIS computer
 * (another computer's Chrome is only named in its line, never taken for this one's) and has one button, which opens
 * the same steps the setup page has, as a dialog (`/settings/chrome`). Only in the desktop app's window, in a build that has the extension.
 */
import { router, useGlobalSearchParams } from "expo-router";
import { StyleSheet, View } from "react-native";

import { StatusCard } from "@/features/hands/parts";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { useLanguageUpdates } from "@/i18n/updates";
import { CHROME_DIALOG, CHROME_HERE } from "./here";
import type { ChromeStage } from "./model";
import { useChromeLink } from "./use-chrome";
import { CHROME } from "./words";

const lineOf = (stage: ChromeStage): string =>
  ({ "no-chrome": CHROME.card.noChrome, add: CHROME.card.add, waiting: CHROME.card.waiting, away: CHROME.card.away, connected: CHROME.card.connected })[stage];

export function ChromeCard({ hideWhenConnected = false }: { hideWhenConnected?: boolean }) {
  useLanguageUpdates();
  const link = useChromeLink();
  // dev: a stage pinned with ?chrome= goes on to the dialog, so each stage can be looked at from its card
  const { chrome: dev } = useGlobalSearchParams<{ chrome?: string }>();
  if (!CHROME_HERE) return null;
  const { stage } = link;
  if (hideWhenConnected && stage === "connected") return null;
  return (
    <View style={styles.gap}>
      <StatusCard
        tone={stage === "connected" ? "on" : stage === "waiting" || stage === "away" ? "waiting" : "off"}
        title={stage === "connected" ? link.name : CHROME.settingsTitle}
        line={link.elsewhere === undefined ? lineOf(stage) : `${lineOf(stage)}. ${CHROME.elsewhere(link.elsewhere.name)}`}
        {...(stage === "away"
          ? {}
          : {
              action: {
                label:
                  stage === "connected"
                    ? CHROME.action.manage
                    : stage === "waiting"
                      ? CHROME.action.connect
                      : stage === "no-chrome"
                        ? CHROME.action.get
                        : CHROME.action.add,
                onPress: () => (__DEV__ && dev ? openSettingsPage("chrome", { chrome: dev }) : router.push(CHROME_DIALOG)),
                // Computer use has its own first action on this page: this one is quiet beside it
                quiet: true,
              },
            })}
      />
    </View>
  );
}

const styles = StyleSheet.create({ gap: { marginTop: 16 } });
