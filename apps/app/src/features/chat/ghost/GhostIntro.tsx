/**
 * What a temporary chat is, in the empty chat's place until the first message: its title, the one line that your Sylo won't keep it, and the one choice, Personalized or
 * Unpersonalized, which opens a sheet of the two. The header above it is the chat's own, with its Sylo covering its eyes; the first message starts the chat and fixes the
 * choice. It reads and writes only `useGhost`'s `memory` (Personalized is memory on).
 */
import { SymbolView } from "expo-symbols";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useGhost } from "@/core/chat/ghost-store";
import { radius, useTheme } from "@/design";
import { Button } from "@/ui/Button";
import { DetailSheet } from "@/ui/DetailSheet";
import { PressableScale } from "@/ui/PressableScale";
import { Text } from "@/ui/Text";
import { GHOST_WORDS } from "./ghost-words";

function Radio({ on, color }: { on: boolean; color: string }) {
  return <View style={[styles.radio, { borderColor: color }]}>{on ? <View style={[styles.dot, { backgroundColor: color }]} /> : null}</View>;
}

function Option({ on, title, hint, onPress, testID }: { on: boolean; title: string; hint: string; onPress: () => void; testID: string }) {
  const { colors } = useTheme();
  return (
    <PressableScale onPress={onPress} accessibilityRole="radio" accessibilityState={{ selected: on }} accessibilityLabel={`${title}. ${hint}`} testID={testID}>
      <View style={styles.option}>
        <View style={styles.optionWords}>
          <Text variant="headline">{title}</Text>
          <Text variant="subheadline" color="secondary">
            {hint}
          </Text>
        </View>
        <Radio on={on} color={on ? colors.text.primary : colors.text.secondary} />
      </View>
    </PressableScale>
  );
}

export function GhostIntro() {
  const { colors } = useTheme();
  const memory = useGhost((state) => state.memory);
  const [open, setOpen] = useState(false);
  const choose = (on: boolean) => useGhost.getState().setMemory(on);
  return (
    <View style={styles.body} testID="ghost-intro">
      <Text variant="title.2" align="center" accessibilityRole="header" testID="ghost-title">
        {GHOST_WORDS.title()}
      </Text>
      <Text variant="body" color="secondary" align="center" testID="ghost-intro-line">
        {GHOST_WORDS.introLine()}
      </Text>
      <PressableScale
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={memory ? GHOST_WORDS.personalized() : GHOST_WORDS.unpersonalized()}
        accessibilityHint={GHOST_WORDS.change()}
        testID="ghost-personal"
      >
        <View style={styles.pill}>
          <Text variant="subheadline" color="secondary">
            {memory ? GHOST_WORDS.personalized() : GHOST_WORDS.unpersonalized()}
          </Text>
          <SymbolView
            name={{ ios: "chevron.down", android: "expand_more", web: "expand_more" }}
            size={12}
            weight="semibold"
            tintColor={colors.text.secondary}
          />
        </View>
      </PressableScale>
      {open ? (
        <DetailSheet label={GHOST_WORDS.settings()} onDismiss={() => setOpen(false)} avoidKeyboard={false} full maxWidth={440}>
          <Text variant="title.3" align="center" accessibilityRole="header" style={styles.sheetTitle}>
            {GHOST_WORDS.settings()}
          </Text>
          <View accessibilityRole="radiogroup" style={styles.options}>
            <Option
              on={memory}
              title={GHOST_WORDS.personalized()}
              hint={GHOST_WORDS.personalizedHint()}
              onPress={() => choose(true)}
              testID="ghost-personalized"
            />
            <Option
              on={!memory}
              title={GHOST_WORDS.unpersonalized()}
              hint={GHOST_WORDS.unpersonalizedHint()}
              onPress={() => choose(false)}
              testID="ghost-unpersonalized"
            />
          </View>
          <Button label={GHOST_WORDS.done()} onPress={() => setOpen(false)} testID="ghost-done" />
        </DetailSheet>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { width: "100%", maxWidth: 420, alignSelf: "center", alignItems: "center", gap: 8, paddingHorizontal: 24 },
  pill: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 12, paddingVertical: 8, borderRadius: radius.full },
  sheetTitle: { marginBottom: 12 },
  options: { gap: 4, marginBottom: 16 },
  option: { flexDirection: "row", alignItems: "center", gap: 16, paddingVertical: 12 },
  optionWords: { flex: 1, gap: 2 },
  radio: { width: 24, height: 24, borderRadius: 12, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  dot: { width: 12, height: 12, borderRadius: 6 },
});
