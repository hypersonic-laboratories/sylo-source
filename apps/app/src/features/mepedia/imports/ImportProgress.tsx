/**
 * A paste your Sylo turned away, on the Import screen (client protocol, rule 466): the logo of where it came from, why (./progress-view), and the ways
 * on. It draws what it is given: the screen owns the buttons' doings. One that went through is the Importing view, not this.
 */

import type { SourceOrigin } from "@sylo/protocol/client/frames";
import { SymbolView } from "expo-symbols";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { useTheme } from "@/design";
import { fromOrigin } from "@/features/chat/paste/import-words";
import { Button, lastWordsTogether, Text } from "@/ui";

import { AssistantLogo } from "../AssistantLogo";
import { sym } from "./parts";
import type { ProgressButton, ProgressView } from "./progress-view";

export function ImportProgress({ view, logo, onPress }: { view: ProgressView; logo: ReactNode; onPress: (button: ProgressButton["id"]) => void }) {
  const { colors } = useTheme();
  const mark = { symbol: { ios: "exclamationmark", android: "priority_high", web: "priority_high" } as const, ground: colors.text.secondary };
  return (
    <View style={styles.wrap}>
      <View style={styles.logo}>
        {logo}
        <View style={[styles.badge, { backgroundColor: mark.ground, borderColor: colors.bg.grouped }]}>
          <SymbolView name={mark.symbol} size={13} weight="bold" tintColor="#FFFFFF" />
        </View>
      </View>
      <View style={styles.words}>
        <Text variant="title.2" align="center" accessibilityRole="header" accessibilityLiveRegion="polite" aria-live="polite" style={styles.tabular}>
          {lastWordsTogether(view.title)}
        </Text>
        {view.body.map((line) => (
          <Text
            key={line}
            variant="subheadline"
            color="secondary"
            align="center"
            lineBreakStrategyIOS="push-out"
            accessibilityLiveRegion="polite"
            style={styles.tabular}
          >
            {lastWordsTogether(line)}
          </Text>
        ))}
      </View>
      <View style={styles.buttons}>
        {view.buttons.map((button) => (
          <Button
            key={button.id}
            label={button.label}
            {...(button.primary ? null : { variant: "secondary" as const, haptic: "select" as const })}
            onPress={() => onPress(button.id)}
          />
        ))}
      </View>
    </View>
  );
}

/** A file's own tile, where the lines came from one: quiet, as the "Other" tile is. */
export function FileTile({ size }: { size: number }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.tile, { width: size, height: size, borderRadius: Math.round(size * 0.27), backgroundColor: colors.bg.sunken }]} accessible={false}>
      <SymbolView name={sym("doc.text", "description")} size={size * 0.38} weight="semibold" tintColor={colors.text.secondary} />
    </View>
  );
}

/** The logo of where a pasted source came from: the app's, or a file's tile. */
export function SourceLogo({ origin }: { origin: SourceOrigin }) {
  const app = fromOrigin(origin);
  return app === undefined ? <FileTile size={72} /> : <AssistantLogo from={app} size={72} />;
}

const styles = StyleSheet.create({
  tile: { alignItems: "center", justifyContent: "center", borderCurve: "continuous" },
  wrap: { alignItems: "center", gap: 20, marginTop: 40 },
  logo: { width: 72, height: 72 },
  badge: { position: "absolute", end: -8, bottom: -8, width: 28, height: 28, borderRadius: 14, borderWidth: 3, alignItems: "center", justifyContent: "center" },
  words: { gap: 6, paddingHorizontal: 12 },
  buttons: { alignSelf: "stretch", gap: 6, marginTop: 8 },
  tabular: { fontVariant: ["tabular-nums"] },
});
