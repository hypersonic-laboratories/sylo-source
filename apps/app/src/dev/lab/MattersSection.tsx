/**
 * /lab?section=matters: the page's "How much this page matters" card in each of its steps, set by the person and guessed by the Sylo, on
 * the page's own sunken card. Dev only; the card is the real one (features/mepedia/sources/ImportanceBar).
 */
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { radius, space, useTheme } from "@/design";
import { ImportanceBar } from "@/features/mepedia/sources/ImportanceBar";

import { Section } from "./LabKit";

const STEPS = [
  { label: "a little, set by you", importance: 20, by: "you" },
  { label: "some, a guess", importance: 50, by: undefined },
  { label: "a lot, set by you", importance: 85, by: "you" },
  { label: "a lot, a guess", importance: 85, by: undefined },
] as const;

function Card({ start, by }: { start: number; by: "you" | undefined }) {
  const { colors } = useTheme();
  const [importance, setImportance] = useState(start);
  const [owner, setOwner] = useState(by);
  return (
    <View style={[styles.card, { backgroundColor: colors.bg.sunken }]}>
      <ImportanceBar
        title="How much this page matters"
        subject="page"
        importance={importance}
        by={owner}
        name="Max"
        track={colors.bg.canvas}
        onSet={(next) => {
          setImportance(next);
          setOwner("you");
        }}
      />
    </View>
  );
}

export function MattersSection() {
  return (
    <Section title="How much this page matters" note="Each step as a person's word and as a guess; tap a step to set it.">
      {STEPS.map((s) => (
        <Card key={s.label} start={s.importance} by={s.by} />
      ))}
    </Section>
  );
}

const styles = StyleSheet.create({
  card: { padding: space[16], borderRadius: radius.row, borderCurve: "continuous" },
});
