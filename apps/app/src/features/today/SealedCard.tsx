/**
 * SealedCard: Today while the pod is sealed. Nothing of the day shows (it's the pod's to show); the
 * hedgehog is curled in its window with the ring closed and the lock on (curled means
 * sealed, and only that), PodPulse keeps its heartbeat, and one button unlocks.
 *
 *   ( curled hedgehog, lock )
 *        Sylo is sealed.
 *        ⁙ Sealed
 *   Unlock to see your day.
 *   [ Unlock ]
 *
 * Unlock is the quick unseal at once, with no check of the person (presence/pod.ts: ≤ 400 ms, `wake`):
 * the lock fades, the hedgehog uncurls, the card leaves and the day rises in behind it (TodayScreen).
 * The accessory's "Sylo is sealed · Unlock" does the same from any tab. The title follows the pod:
 * "Sealing…", "Sylo is sealed.", "Opening your pod…".
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { PodPulse } from "@/fx";
import { useLanguageUpdates } from "@/i18n/Provider";
import { SyloPresence, unlockPod, usePresence } from "@/presence";
import { Button, Text } from "@/ui";

export function SealedCard({ name }: { name: string }) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const pod = usePresence((s) => s.snapshot.podState);
  // the words follow the pod: closing, closed, opening (the unseal's words)
  const title = pod === "sealing" ? t`Sealing…` : pod === "unsealing" ? t`Opening your pod…` : t`${name} is sealed.`;

  return (
    // the Needs card's surface (a brand card: the panel radius, the card's rim and shadow, so it reads in light too)
    <View style={[styles.card, { backgroundColor: colors.bg.surface, boxShadow: elevation.card }]}>
      {/* the mood comes from the store: sealed is the curled still, ring closed, lock on, no glow */}
      <SyloPresence size={112} live={false} />
      <Text variant="title.3" align="center" accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      {/* the glyph alone: the title above says the state in words */}
      <View style={styles.pod}>
        <PodPulse size={16} color={colors.text.secondary} />
      </View>
      <Text variant="body" color="secondary" align="center" style={styles.line}>
        <Trans>Unlock to see your day.</Trans>
      </Text>
      <View style={styles.button}>
        {/* holds its place (loading) while the pod opens, so nothing shifts before the card leaves */}
        <Button label={t`Unlock`} onPress={() => void unlockPod()} loading={pod === "unsealing"} disabled={pod === "sealing"} />
      </View>
    </View>
  );
}

/** The card's inner padding (the Needs card's). */
const PAD = 20;

const styles = StyleSheet.create({
  // the button sits PAD from the card's sides and foot alike; the round window needs less above it
  card: { marginTop: 24, padding: PAD, paddingTop: 24, borderRadius: radius.panel, borderCurve: "continuous", alignItems: "center" },
  title: { marginTop: 16 },
  pod: { marginTop: 8 },
  line: { marginTop: 12 },
  button: { alignSelf: "stretch", marginTop: 20 },
});
