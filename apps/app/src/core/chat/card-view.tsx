import { t } from "@lingui/core/macro";
import type { CardFrame } from "@sylo/protocol/client/frames";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useLanguageUpdates } from "../../i18n/updates.ts";
import { useTheme } from "../theme/theme.tsx";
import { CAPS, RADIUS, SPACE } from "../theme/tokens.ts";
import { Button } from "../ui/button.tsx";
import { Text } from "../ui/text.tsx";

export interface CardViewProps {
  readonly card: CardFrame;
  readonly onAnswer: (cardId: string, chosen: readonly string[]) => void;
}

/** A question your Sylo asks in the thread: one tap answers it, or with several allowed, pick and send. Answering approves nothing. */
export function CardView({ card, onAnswer }: CardViewProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [picked, setPicked] = useState<readonly string[]>([]);
  const toggle = (id: string): void => {
    if (!card.multiple) {
      onAnswer(card.cardId, [id]);
      return;
    }
    setPicked((current) => (current.includes(id) ? current.filter((value) => value !== id) : [...current, id]));
  };
  return (
    <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <Text variant="bodyMedium">{card.title}</Text>
      {card.note === undefined ? null : (
        <Text variant="subhead" color="muted">
          {card.note}
        </Text>
      )}
      <View style={styles.options}>
        {card.options.map((option) => {
          const isPicked = picked.includes(option.id);
          return (
            <Pressable
              key={option.id}
              accessibilityRole={card.multiple ? "checkbox" : "button"}
              accessibilityState={card.multiple ? { checked: isPicked } : {}}
              accessibilityLabel={option.label}
              onPress={() => toggle(option.id)}
              style={({ pressed }) => [
                styles.option,
                {
                  borderColor: isPicked ? colors.accent : colors.border,
                  backgroundColor: isPicked ? colors.inputBackground : "transparent",
                  opacity: pressed ? 0.7 : 1,
                },
              ]}
            >
              <Text variant="subheadMedium" color={isPicked ? "accent" : "text"}>
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {card.multiple ? <Button label={t`Send`} isDisabled={picked.length === 0} onPress={() => onAnswer(card.cardId, picked)} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    alignSelf: "flex-start",
    width: "100%",
    maxWidth: CAPS.bubble,
    borderWidth: 1,
    borderRadius: RADIUS.bubble,
    padding: SPACE.lg,
    gap: SPACE.sm,
    marginVertical: SPACE.xs,
  },
  options: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm, marginTop: SPACE.xs },
  option: { borderWidth: 1, borderRadius: RADIUS.pill, paddingHorizontal: 14, paddingVertical: 8 },
});
