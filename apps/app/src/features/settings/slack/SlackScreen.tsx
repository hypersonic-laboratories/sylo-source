/**
 * Slack (Settings → Slack): link your Slack identity, add Sylo to a workspace, and choose where Code may start from Slack.
 *
 * Dev: /settings/slack?state=none|confirm|linked|nocode
 */
import { t } from "@lingui/core/macro";
import { useLocalSearchParams } from "expo-router";
import { useLayoutEffect } from "react";
import { View } from "react-native";

import { useLanguageUpdates } from "@/i18n/Provider";
import { SettingsPage } from "../parts";
import { SEEDS, type SlackSeed, useSlack } from "./model";
import { styles } from "./parts";
import { SlackBody } from "./SlackBody";

export function SlackScreen() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ state?: string }>();
  useLayoutEffect(() => {
    if (__DEV__ && params.state && params.state in SEEDS) useSlack.getState().seed(params.state as SlackSeed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <View style={styles.fill}>
      <SettingsPage title={t`Slack`}>
        <SlackBody />
      </SettingsPage>
    </View>
  );
}
