/**
 * The first page of Import memories: two ways in, as the onboarding page where your Sylo lives has two (a clay picture, a title and a line each).
 *
 *   The easiest way for Sylo to get to know you. Bring in what other apps know about you…
 *   ┌──────────────┐  ┌──────────────┐
 *   │ (hedgehog,   │  │ (hedgehog,   │
 *   │  sealed      │  │  locked      │
 *   │  envelope)   │  │  box)        │
 *   │ Quick import │  │ Deep import  │
 *   │  a prompt…   │  │ your history │
 *   └──────────────┘  └──────────────┘
 *   Kept sealed: only you and your Sylo can read it.
 *
 * The safety line says only what holds: what is brought in is sealed like everything else of the person's, so only they and their Sylo can read
 * it (a model reading it for their Sylo keeps nothing: Settings › AI and your data). It never says "only you", which the reading would make untrue.
 * A press opens the way (no radio and no Continue: there is nothing to confirm yet), side by side where the column is wide.
 */
import { t } from "@lingui/core/macro";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";

import { ChoiceCard } from "../../onboarding/where/parts";

/** The page's words, worked out when it is drawn so they follow the language. */
export const importWays = (name: string) =>
  ({
    lede: t`The easiest way for ${name} to get to know you. Bring in what other apps know about you; it all goes into your Mepedia.`,
    safety: t`Kept sealed: only you and your Sylo can read it.`,
    quick: { title: t`Quick import`, line: t`We give you a prompt for your AI. Paste its answer. Takes a minute.` },
    deep: {
      title: t`Deep import`,
      line: t`Bring your full chat history export. Most complete and accurate; takes longer and uses more of your daily allowance.`,
    },
  }) as const;

/** Wide enough for the two cards side by side. */
const SIDE_BY_SIDE = 560;

export function ImportChoice({ name, onQuick, onDeep }: { name: string; onQuick: () => void; onDeep: () => void }) {
  useLanguageUpdates();
  const ways = importWays(name);
  const [width, setWidth] = useState(0);
  const wide = width >= SIDE_BY_SIDE;
  return (
    <View style={styles.page} onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}>
      <Text variant="body" color="secondary">
        {ways.lede}
      </Text>
      <View style={[styles.cards, wide && styles.row]} accessibilityRole="menu">
        <ChoiceCard art="import-quick" {...ways.quick} selected={false} go wide={wide} onPress={onQuick} />
        <ChoiceCard art="import-deep" {...ways.deep} selected={false} go wide={wide} onPress={onDeep} />
      </View>
      <Text variant="footnote" color="tertiary" align="center">
        {ways.safety}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { gap: 20, marginTop: 4 },
  cards: { gap: 12 },
  row: { flexDirection: "row", gap: 16 },
});
