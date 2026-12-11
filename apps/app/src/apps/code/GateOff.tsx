import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLanguageUpdates } from "@/i18n/updates";
import { FRAME } from "@/nav/frame-geometry";
import { TITLE_TOP } from "@/nav/TabTitle";
import { useWideShell } from "@/nav/use-wide";
import { Text } from "@/ui";
import { icons, Notice } from "./Parts";

/** What Code shows while it is off: the offer to turn it on, or, in a browser's companion (which adds no app), where to turn it on. */
export function GateOff({ onTurnOn, declined = false, companion = false }: { onTurnOn: () => void; declined?: boolean; companion?: boolean }) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  // a phone: the notice starts under the header row that stays over it (PhoneTop)
  const rail = useWideShell();
  const top = rail ? 56 : TITLE_TOP + FRAME.titleRow + 12;
  return (
    <View style={[styles.fill, { paddingTop: insets.top + top }]}>
      <Notice
        icon={icons.computer}
        title={t`Code is off`}
        line={
          companion
            ? t`Code is turned on from your phone or computer. Turn it on there, and the Claude Code sessions on your computers show here.`
            : t`Turn it on to see the Claude Code sessions on your computers, send them more words, and answer when they ask before using a tool.`
        }
        {...(companion ? {} : { action: t`Turn on`, onAction: onTurnOn })}
      />
      <Text variant="footnote" color="tertiary" align="center" style={styles.gateFine}>
        {companion
          ? t`A browser can’t turn on an app by itself.`
          : declined
            ? t`Code stays off until you say yes on this Mac.`
            : t`You can turn it off again in Code’s settings.`}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  gateFine: { paddingHorizontal: 32 },
});
