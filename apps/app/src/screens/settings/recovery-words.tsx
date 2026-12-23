/**
 * Recovery words (General): src/core's own panel in a Settings page. New words replace the account's old ones,
 * which stop working once these are saved.
 */
import { t } from "@lingui/core/macro";
import { router, useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { View } from "react-native";

import { MOCK } from "@/api/config";
import { RecoveryWordsPanel } from "@/core/recovery/recovery-words-screen";
import { sampleRecovery } from "@/core/recovery/sample";
import { ThemeProvider as CoreTheme } from "@/core/theme/theme";
import { useTheme } from "@/design";
import { BLOCK_AIR } from "@/features/settings/page-air";
import { SettingsPage } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/updates";
import { useSession } from "@/session/session";

export default function RecoveryWordsRoute() {
  useLanguageUpdates();
  const { scheme } = useTheme();
  const real = useSession((s) => s.recovery);
  // dev: the sample-data build has no account behind it; ?recovery=none|made shows the words page for an account without or with words
  const { recovery: sample } = useLocalSearchParams<{ recovery?: string }>();
  const recovery = useMemo(() => (MOCK && __DEV__ ? sampleRecovery(sample) : real), [real, sample]);
  return (
    <SettingsPage title={t`Recovery words`}>
      <View style={{ marginTop: BLOCK_AIR }}>
        <CoreTheme scheme={scheme}>
          <RecoveryWordsPanel recovery={recovery} onDone={() => router.back()} />
        </CoreTheme>
      </View>
    </SettingsPage>
  );
}
