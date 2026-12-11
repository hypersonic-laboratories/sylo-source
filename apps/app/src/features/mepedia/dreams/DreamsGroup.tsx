/**
 * The nightly tidy's cards on What Sylo keeps: what your Sylo proposes after a night, each with Keep and Drop. Drawn only while at least one
 * card is open; nothing is filed until the person keeps it (./view has every word).
 */
import { t } from "@lingui/core/macro";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";

import { announce } from "@/design";
import { Group } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { Button, lastWordsTogether, Text } from "@/ui";

import { useMepediaSource } from "../noted/use-noted";
import type { DreamsSource } from "./source";
import { type DreamCardView, dreamsSaid, dreamsView } from "./view";

export function DreamsGroup({ name }: { name?: string }) {
  const { dreams } = useMepediaSource();
  return dreams ? <Cards source={dreams} name={name} /> : null;
}

function Cards({ source, name }: { source: DreamsSource; name?: string | undefined }) {
  useLanguageUpdates();
  const agent = useAgentName();
  const state = useSyncExternalStore(source.subscribe, source.getState, source.getState);
  // not memoised: its words follow the language, which is no dependency here
  const view = dreamsView(state, name ?? agent);
  // spoken once, as it lands
  const spoken = useRef(state.last);
  useEffect(() => {
    if (state.last !== undefined && state.last !== spoken.current) announce(dreamsSaid(state.last.outcome), { shownIn: "live-region" });
    spoken.current = state.last;
  }, [state.last]);
  if (view.cards.length === 0) return null;
  return (
    <Group title={view.title} note={view.footer}>
      {view.cards.map((card) => (
        <Card key={card.id} card={card} onAnswer={(keep) => source.answer(card.id, keep)} />
      ))}
    </Group>
  );
}

function Card({ card, onAnswer }: { card: DreamCardView; onAnswer: (keep: boolean) => void }) {
  const { title, detail } = card;
  return (
    <View style={styles.card} accessible={false}>
      <View accessible accessibilityLabel={t`${title}. ${detail}`} style={styles.words}>
        <Text variant="body">{lastWordsTogether(card.title)}</Text>
        <Text variant="footnote" color="secondary">
          {lastWordsTogether(card.detail)}
        </Text>
      </View>
      {card.line ? (
        <Text variant="footnote" color="danger" accessibilityLiveRegion="polite" aria-live="polite" lineBreakStrategyIOS="push-out">
          {lastWordsTogether(card.line)}
        </Text>
      ) : null}
      <View style={styles.buttons}>
        <Button
          label={card.keep.label}
          accessibilityLabel={card.keep.accessibilityLabel}
          accessibilityHint={card.keep.hint}
          loading={card.busy}
          disabled={!card.canAnswer}
          block={false}
          haptic="select"
          onPress={() => onAnswer(true)}
          style={styles.button}
        />
        <Button
          label={card.drop.label}
          accessibilityLabel={card.drop.accessibilityLabel}
          accessibilityHint={card.drop.hint}
          variant="secondary"
          disabled={!card.canAnswer || card.busy}
          block={false}
          haptic="select"
          onPress={() => onAnswer(false)}
          style={styles.button}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: 16, gap: 12 },
  words: { gap: 4 },
  buttons: { flexDirection: "row", gap: 10 },
  button: { flex: 1 },
});
