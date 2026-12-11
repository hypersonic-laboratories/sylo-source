/**
 * Featured: a row of cards above the grouped list on Connectors' Available tab. A card is a connector with no account yet: its logo on a big
 * plate, its name, and one line of what it covers. Pressing it is the row's own Connect (the sheet that asks what your Sylo may do).
 *
 *   Featured
 *   ┌────────────┐ ┌────────────┐ ┌────────────┐
 *   │ [logo]     │ │ [logo]     │ │ [logo]     │
 *   │ Google     │ │ Notion     │ │ GitHub     │
 *   │ Drive      │ │ The pages  │ │ Your repos │
 *   │ Files in … │ │ you choose │ │ and issues │
 *   └────────────┘ └────────────┘ └────────────┘
 *
 * - Which connectors, and every word on a card, come from ./view (`connectorsView().featured`): the rows of providers this build offers, not
 *   copy of its own. Nothing here knows which.
 * - A wide page lays the three side by side, equal. A phone, or large text, stacks them, one to a line (the logo beside its words), each as wide
 *   as the column. Nothing scrolls sideways and no card is ever cut at an edge: a strip with the next card peeking drew Slack's as "Slac…" at 390.
 *   Every card's words wrap to as many lines as they need.
 * - A card is one button named as the row is ("Connect Google Drive, Files in your Google Drive"). While a connection is under way its line says
 *   the phase, and no card can be pressed (one connection at a time).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { ProviderPlate } from "@/features/onboarding/connect/ProviderRow";
import type { ConnectRowView } from "@/features/onboarding/connect/view";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { FEATURED_PLATE, featuredLayout, lieAcross } from "./featured-layout";
import { STACK_AT, TextAction } from "./parts";

export function FeaturedConnectors({
  rows,
  hint,
  onPress,
  onCancel,
  onAgain,
}: {
  rows: readonly ConnectRowView[];
  /** What a screen reader hears after a card's name. */
  hint: string;
  onPress: (provider: string) => void;
  /** Ends the connection waiting on the provider's page: a card of that connection offers it. */
  onCancel: () => void;
  /** Ends a wait that has been quiet for about a minute and asks again: a card of that connection offers it beside Cancel. */
  onAgain: (provider: string) => void;
}) {
  const fontScale = useFontScale();
  const [width, setWidth] = useState(0);
  if (rows.length === 0) return null;
  const large = fontScale >= STACK_AT;
  const together = lieAcross(width, large);
  return (
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} testID="featured-connectors">
      {width === 0 ? null : (
        <View style={together ? styles.together : styles.stacked}>
          {rows.map((row) => (
            <Card key={row.key} row={row} hint={hint} across={together} onPress={onPress} onCancel={onCancel} onAgain={onAgain} />
          ))}
        </View>
      )}
    </View>
  );
}

function Card({
  row,
  hint,
  across,
  onPress,
  onCancel,
  onAgain,
}: {
  row: ConnectRowView;
  hint: string;
  across: boolean;
  onPress: (provider: string) => void;
  onCancel: () => void;
  onAgain: (provider: string) => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const rowLabel = row.label;
  const rowName = row.name;
  if (row.state === "busy" && row.cancel && row.again) {
    // the page may be closed: two commands (Cancel, Connect again), so the card is not one press but holds both, under its words
    return (
      <View style={across ? styles.equal : undefined}>
        <View style={[styles.card, across ? styles.cardAcross : styles.cardLine, { backgroundColor: colors.bg.surface }]} accessible={false}>
          <ProviderPlate provider={row.provider} name={row.name} size={FEATURED_PLATE} />
          <View style={styles.words}>
            <Text variant="subheadline.strong">{row.title}</Text>
            <Text variant="footnote" color={row.tone}>
              {row.line}
            </Text>
            <View style={styles.commands}>
              <TextAction label={t`Cancel`} name={t`${rowLabel}. Cancel`} hint={t`Stops waiting. Nothing is connected.`} onPress={onCancel} under />
              <TextAction
                label={t`Connect again`}
                name={t`Connect ${rowName} again`}
                hint={t`Ends the wait, asks what it may do, then opens the sign-in`}
                onPress={() => onAgain(row.provider)}
                under
              />
            </View>
          </View>
        </View>
      </View>
    );
  }
  const cancellable = row.state === "busy" && row.cancel;
  const off = row.state !== "idle" && !cancellable;
  return (
    <PressableScale
      onPress={() => (cancellable ? onCancel() : onPress(row.provider))}
      disabled={off}
      haptic="commit"
      pressScale="pressLarge"
      accessibilityRole="button"
      accessibilityLabel={cancellable ? t`${rowLabel}. Cancel` : row.label}
      accessibilityHint={cancellable ? t`Stops waiting. Nothing is connected.` : hint}
      accessibilityState={{ busy: row.state === "busy" && !cancellable, disabled: off }}
      containerStyle={across ? styles.equal : undefined}
      style={[styles.card, across ? styles.cardAcross : styles.cardLine, { backgroundColor: colors.bg.surface }]}
    >
      <ProviderPlate provider={row.provider} name={row.name} size={FEATURED_PLATE} />
      <View style={styles.words}>
        <Text variant="subheadline.strong">{row.title}</Text>
        {row.line ? (
          <Text variant="footnote" color={row.tone}>
            {row.line}
          </Text>
        ) : null}
        {cancellable ? (
          <Text variant="footnote" style={{ color: colors.accent.text }}>
            <Trans>Cancel</Trans>
          </Text>
        ) : null}
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  together: featuredLayout.together,
  stacked: featuredLayout.stacked,
  equal: featuredLayout.equal,
  card: { ...featuredLayout.card, borderRadius: radius.card, borderCurve: "continuous" },
  cardAcross: featuredLayout.cardAcross,
  cardLine: featuredLayout.cardLine,
  words: featuredLayout.words,
  commands: { flexDirection: "row", flexWrap: "wrap", columnGap: 16, marginTop: -4 },
});
