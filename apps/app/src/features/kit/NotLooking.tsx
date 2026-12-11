/**
 * NotLooking: the pod window on the Kit card. While any word is visible, Sylo covers its eyes with its paws (presence/cover.ts), with
 * "I'm not looking." beside it. Truthful, because it tracks the real visibility of the words, frame for frame via the fog: the cover is
 * held exactly while a word can be read, and every other Sylo on screen covers its eyes with it. The window used to shutter instead, a
 * lid sliding down inside the porthole, while the rig had no covered-eyes pose; the words' own fog is the Kit card's and is unchanged.
 * Before the Name step the caption speaks as "Your Sylo".
 *
 * The creature goes idle to covering and back through its filmed clips (or the drawn rig's pose); Reduce Motion shows the covering still,
 * no transition. The caption swaps in place. The window itself is decorative; the caption is the accessible part.
 *
 * Composition: Row > caption (swap) · SyloPresence (covering while the words show)
 */
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { announce, distance } from "@/design";
import { swapEnter, swapExit } from "@/features/onboarding/swap";
import { SyloPresence, useCoverEyes } from "@/presence";
import { Text } from "@/ui";

const SIZE = 44;

const notLooking = (name: string): string => t`${name}: I’m not looking.`;

export function NotLooking({ looking, reduced, name }: { looking: boolean; reduced: boolean; name: string }) {
  // the paws go up while any word can be read, and come down when the fog is back
  useCoverEyes(!looking);

  useEffect(() => {
    if (!looking) announce(notLooking(name), { shownIn: "live-region" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [looking]);

  return (
    <View style={styles.row}>
      <View style={styles.caption}>
        {!looking ? (
          <Animated.View entering={swapEnter(reduced ? 0 : distance.micro)} exiting={swapExit(reduced ? 0 : distance.micro)}>
            <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite" accessibilityLabel={notLooking(name)}>
              <Trans>I’m not looking.</Trans>
            </Text>
          </Animated.View>
        ) : null}
      </View>
      <View style={{ width: SIZE, height: SIZE }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {/* live, so the paws go up and come down (Reduce Motion: the covering still) */}
        <SyloPresence size={SIZE} mood="idle" glow={false} accessibilityLabel="" />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  caption: { minWidth: 104, alignItems: "flex-end" },
});
