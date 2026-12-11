/**
 * Settings → Appearance, on a computer, while a picture of the person's own is the background: how the app's panels sit on it.
 *
 *   Sidebar and panels
 *   Tint          ●━━━━━━━━━━━━━○──────────   the picture's colour in the rail, the sidebar, the cards, the buttons and Sylo's bubbles
 *   See-through   ●───────────────────────    the picture through the rail and the sidebar, blurred
 *   Words on them always stay readable.
 *
 * The rules are design/backdrop/panels.ts's: the tint takes the picture's hue and never the panels' lightness; the see-through is held as opaque as
 * the words on the rail and the sidebar need over the hardest part of any picture. Each change shows at once, across the app behind Settings.
 * While Reduce transparency is on, nothing is seen through: the slider says so and takes no move. A phone has none of this (its bars are glass).
 */
import { useLingui } from "@lingui/react/macro";
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import { useSharedValue } from "react-native-reanimated";

import { useReduceTransparency } from "@/design";
import { panelChoiceOf } from "@/design/backdrop/panels";
import { useLook } from "@/state/look";
import { Text } from "@/ui";
import { Slider } from "@/ui/Slider";

import { Group } from "../parts";

export function PanelsGroup() {
  const { t } = useLingui();
  // the two numbers, read one by one (an object made in a selector is new every read, and the store would never settle)
  const keptTint = useLook((s) => s.panelTint);
  const keptClear = useLook((s) => s.panelClear);
  const stored = panelChoiceOf(keptTint, keptClear);
  const set = useLook((s) => s.set);
  const reduced = useReduceTransparency();
  const tint = useSharedValue(stored.tint);
  const clear = useSharedValue(stored.clear);
  // kept in step with the store when it changes from elsewhere (another window's Settings, a reset)
  useEffect(() => {
    tint.set(stored.tint);
    clear.set(stored.clear);
  }, [stored.tint, stored.clear, tint, clear]);
  const round = (v: number) => Math.round(v * 100) / 100;
  return (
    <Group title={t`Sidebar and panels`} note={t`Words on them always stay readable.`}>
      <View style={styles.row}>
        <Text variant="subheadline">{t`Tint`}</Text>
        <Slider
          label={t`Tint`}
          value={tint}
          min={0}
          max={1}
          steps={20}
          onStep={(v) => set({ panelTint: round(v) })}
          onRelease={(v) => set({ panelTint: round(v) })}
          testID="panels-tint"
        />
      </View>
      <View style={styles.row}>
        <View style={styles.head}>
          <Text variant="subheadline">{t`See-through`}</Text>
          {reduced ? (
            <Text variant="footnote" color="tertiary" numberOfLines={1}>
              {t`Off while Reduce transparency is on`}
            </Text>
          ) : null}
        </View>
        <Slider
          label={t`See-through`}
          value={clear}
          min={0}
          max={1}
          steps={20}
          disabled={reduced}
          onStep={(v) => set({ panelClear: round(v) })}
          onRelease={(v) => set({ panelClear: round(v) })}
          testID="panels-clear"
        />
      </View>
    </Group>
  );
}

const styles = StyleSheet.create({
  row: { paddingHorizontal: 16, paddingVertical: 12, gap: 6 },
  head: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 12 },
});
