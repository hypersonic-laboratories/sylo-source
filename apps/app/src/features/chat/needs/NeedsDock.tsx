/**
 * NeedsDock: what waits on the person in another chat, docked above the composer beside the Vault request dock (lab only). A task started in a side
 * chat (or the main chat, seen from a side chat) that asks for a sign-in, a code, a take-over or a check for people shows its card here, under one
 * line naming the task. The card is the task row's own (./select.ts builds the very row): answering here sends the frame the row sends, and
 * ends the card in both places.
 *
 *   ✈️ Lisbon flights
 *   ╭ Sign in to united.com … ╮   the sign-in card, or the "Your turn" hand-over card
 */
import { t } from "@lingui/core/macro";
import { memo } from "react";
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useSideChats } from "@/features/sidechats/store";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import { cardHold } from "../card-hold";
import { TurnCards } from "../cards/TurnCards";
import type { Need } from "./select";
import { useNeeds } from "./use-needs";

// the room the dock never takes: the header under the status bar, and the composer
const HEADER_ROOM = 96;
const COMPOSER_ROOM = 76;
const LEAST = 180;
const SHADOW_ROOM = 12;

export function NeedsDock({ name, onGrow }: { name: string; onGrow?: () => void }) {
  const needs = useNeeds();
  const { height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  if (needs.length === 0) return null;
  const room = Math.max(LEAST, height - insets.top - HEADER_ROOM - COMPOSER_ROOM - insets.bottom);
  return (
    <View style={styles.dock} testID="needs-dock" onLayout={() => onGrow?.()}>
      <ScrollView
        style={{ maxHeight: room }}
        contentContainerStyle={styles.cards}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled
        showsVerticalScrollIndicator={false}
      >
        {needs.map((need) => (
          <NeedEntry key={need.runId} need={need} name={name} />
        ))}
      </ScrollView>
    </View>
  );
}

const NeedEntry = memo(function NeedEntry({ need, name }: { need: Need; name: string }) {
  useLanguageUpdates();
  if (need.pointer) {
    // the card shows only in its own chat: here is one line that opens it
    const title = need.title;
    const go = () => useSideChats.getState().open(need.thread);
    return (
      <Pressable
        style={styles.entry}
        testID={`need-pointer-${need.runId}`}
        accessibilityRole="button"
        accessibilityLabel={t`${name} needs you: ${title}`}
        onPress={go}
      >
        <Text variant="footnote" color="secondary" numberOfLines={1} style={styles.line}>
          {need.emoji}
          {"  "}
          {t`${name} needs you: ${title}`}
        </Text>
      </Pressable>
    );
  }
  return (
    <View style={styles.entry} testID={`need-${need.runId}`}>
      <TaskLine emoji={need.emoji} title={need.title} />
      <View style={cardHold}>
        <TurnCards turn={need.row} name={name} />
      </View>
    </View>
  );
});

/** The one line that names a task: its emoji and title, quiet, as plain text (a task's name is no link or style). */
export function TaskLine({ emoji, title }: { emoji: string; title: string }) {
  return (
    <Text variant="footnote" color="secondary" numberOfLines={1} style={styles.line} accessibilityLabel={title}>
      {emoji}
      {"  "}
      {title}
    </Text>
  );
}

const styles = StyleSheet.create({
  // the cards cast a shadow past their box: the scroll area holds it, and the negative margin gives the room back
  dock: { marginHorizontal: -SHADOW_ROOM, marginTop: -SHADOW_ROOM, marginBottom: 8 - SHADOW_ROOM },
  cards: { padding: SHADOW_ROOM, gap: 12 },
  entry: { gap: 6 },
  line: { paddingHorizontal: 4 },
});
