/**
 * The strip over the composer for a paste that looks like facts from another AI app but isn't sure to be (./memory-paste `ask`): the words
 * are held here, out of the chat, until the person chooses. "Add to Mepedia" brings them in; "Send as a message" sends them as they would
 * have gone; × gives them back to the composer. It also says why an import could not start, when it could not.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView } from "expo-symbols";
import { useEffect, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { announce, cssEase, duration, ms, useReducedMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { setDraft } from "../draft";
import { pasteDesk } from "./paste-link";

function askWords(ask: NonNullable<ReturnType<typeof pasteDesk.getState>["ask"]>): string {
  const from = ask.from === "Another app" ? t`another app` : ask.from;
  const count = ask.count;
  return t`This looks like facts from ${from}. Add ${count} to your Mepedia?`;
}

export function PasteStrip() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const { ask, note } = useSyncExternalStore(pasteDesk.subscribe, pasteDesk.getState);
  const words = ask === null ? note : askWords(ask);
  useEffect(() => {
    if (words !== null) announce(words, { shownIn: "live-region" });
  }, [words]);
  if (words === null) return null;
  const close = () => {
    const back = pasteDesk.dismissAsk();
    if (back !== undefined) setDraft(back);
  };
  return (
    <Animated.View
      style={[
        styles.strip,
        { backgroundColor: colors.bg.sunken },
        {
          animationName: reduced ? FADE : IN,
          animationDuration: ms(duration.quick),
          animationTimingFunction: cssEase.out,
          animationFillMode: "both",
        } as object,
      ]}
    >
      <View style={styles.head}>
        <Text variant="footnote" style={[styles.words, { color: colors.text.primary }]} accessibilityLiveRegion="polite">
          {words}
        </Text>
        <PressableScale
          onPress={close}
          haptic="select"
          pressScale="pressSmall"
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={ask === null ? t`Dismiss` : t`Keep editing`}
          style={styles.close}
        >
          <SymbolView name={{ ios: "xmark", android: "close", web: "close" }} size={15} weight="semibold" tintColor={colors.text.secondary} />
        </PressableScale>
      </View>
      {ask === null ? null : (
        <View style={styles.buttons}>
          <PressableScale
            onPress={() => pasteDesk.addToMepedia()}
            haptic="commit"
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={t`Add to Mepedia`}
            style={[styles.pill, { backgroundColor: colors.bubble.meBg }]}
          >
            <Text variant="footnote" style={{ color: colors.bubble.meText, fontWeight: "600" }}>
              <Trans>Add to Mepedia</Trans>
            </Text>
          </PressableScale>
          <PressableScale
            onPress={() => pasteDesk.sendAsMessage()}
            haptic="select"
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={t`Send as a message`}
            style={[styles.pill, { backgroundColor: colors.bg.muted }]}
          >
            <Text variant="footnote" style={{ color: colors.text.primary, fontWeight: "600" }}>
              <Trans>Send as a message</Trans>
            </Text>
          </PressableScale>
        </View>
      )}
    </Animated.View>
  );
}

const IN = { from: { opacity: 0, transform: [{ translateY: 6 }] }, to: { opacity: 1, transform: [{ translateY: 0 }] } };
const FADE = { from: { opacity: 0 }, to: { opacity: 1 } };

const styles = StyleSheet.create({
  strip: { margin: 6, marginBottom: 0, paddingStart: 14, paddingEnd: 8, paddingVertical: 8, borderRadius: 16, borderCurve: "continuous", gap: 8 },
  head: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  words: { flex: 1, paddingTop: 5 },
  close: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingEnd: 6, paddingBottom: 2 },
  pill: { minHeight: 36, paddingHorizontal: 14, borderRadius: 18, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
});
