/**
 * Where should your Sylo live? Two cards, the computer first (the most private) and the cloud picked to start with (the easiest), each a
 * large clay picture, a title, one line and a small detail. Continue goes on the way picked: the cloud straight to the egg, a computer into
 * its setup. While the computer is Coming soon (release.ts), its card carries the badge and opens a sheet that says so, and the cloud stays
 * picked: the computer's setup can't be reached from here.
 */

import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useWideStep } from "@/features/onboarding/wide";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useOnboarding, WHERE_MODE } from "@/state/onboarding";
import { Button } from "@/ui";

import { computerRecord, goOn, toCloud } from "./go";
import { ChoiceCard, WherePage } from "./parts";
import { SoonSheet } from "./SoonSheet";
import { SOON, WHERE } from "./words";

type Pick = "computer" | "cloud";

export function Choice() {
  useLanguageUpdates();
  const wide = useWideStep();
  const soon = WHERE_MODE !== "on";
  const kept = useOnboarding((s) => s.where);
  // a dev build opens the sheet by its dev state (`?state=sheet`), to look at it
  const { state } = useLocalSearchParams<{ state?: string }>();
  const [sheet, setSheet] = useState(__DEV__ && state === "sheet");
  const [chosen, setPick] = useState<Pick>(kept?.where ?? "cloud");
  // a computer kept from a build that had its setup is not a choice here
  const pick: Pick = soon ? "cloud" : chosen;
  const go = () => (pick === "cloud" ? toCloud() : goOn(computerRecord()));
  return (
    <WherePage title={WHERE.title} lede={WHERE.lede} column={wide ? 800 : undefined} footer={<Button label={WHERE.go} onPress={go} />}>
      <View style={[styles.cards, wide && styles.row]} accessibilityRole="radiogroup" accessibilityLabel={WHERE.title}>
        <ChoiceCard
          art="home-computer"
          {...WHERE.computer}
          detailGlyph="bolt"
          badge={soon ? SOON.badge : undefined}
          selected={pick === "computer"}
          wide={wide}
          onPress={() => (soon ? setSheet(true) : setPick("computer"))}
        />
        <ChoiceCard art="home-cloud" {...WHERE.cloud} detailGlyph="lock" selected={pick === "cloud"} wide={wide} onPress={() => setPick("cloud")} />
      </View>
      {sheet ? <SoonSheet onClose={() => setSheet(false)} onCloud={toCloud} /> : null}
    </WherePage>
  );
}

const styles = StyleSheet.create({
  cards: { gap: 12 },
  row: { flexDirection: "row", gap: 16 },
});
