/**
 * Where your Sparks went: a card on Plan & Sparks, under the balance (and on its own at /settings/sparks-usage, for the links that name it). This week's total, one stacked bar with a slice for each kind of work that used
 * Sparks (Mepedia's breakdown bar, the same bar and the same hues), and under it a list of each kind with its Sparks and its share.
 *
 *   5.2M Sparks used this week
 *   ▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇
 *   ● Chat                          1.9M   37%
 *   ● Browser                       1.1M   21%
 *   ● Hub apps                      500K   10%   ›   (each app's Sparks: ./SparksUsageAppsScreen.tsx)
 *
 * - Numbers about the kind of work, never about what it was: no message, query, name or page is told here (client protocol rule 934).
 * - A person on a store build sees no prices anywhere on it (there are none): showing usage is not selling a plan.
 * - Dev: /settings/sparks-usage?state=empty|loading|unsupported|one|all (the sample-data build).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useLocalSearchParams } from "expo-router";
import { memo } from "react";
import { StyleSheet, View } from "react-native";
import { MOCK } from "@/api";
import { useTheme } from "@/design";
import { clockNow } from "@/features/things/time";
import { RollingNumber } from "@/fx";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import { Group, Row, SettingsPage } from "./parts";
import { amount, refillWhen, usePlan } from "./sparks";
import { useLiveSparks, useLiveUsage } from "./sparks-live";
import { categoryColor, categoryWords, sharesOf, type UsageReading, type UsageRow, useUsageStore } from "./sparks-usage";

/** The bar: a slice for each row, as wide as its share, in its category's colour (Mepedia's Breakdown bar: 10 high, 2 between, 5 round). */
export const UsageBar = memo(function UsageBar({ rows, words }: { rows: readonly UsageRow[]; words: string }) {
  const { colors, scheme } = useTheme();
  const empty = rows.length === 0;
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={words} style={[styles.stack, empty && { backgroundColor: colors.bg.sunken }]}>
      {empty ? <View style={styles.emptySlice} /> : null}
      {rows.map((row) => (
        <View
          key={row.category}
          style={{ flexGrow: row.sparks, flexBasis: 0, minWidth: 3, height: 10, backgroundColor: categoryColor(row.category, scheme) ?? colors.text.tertiary }}
        />
      ))}
    </View>
  );
});

function Dot({ row }: { row: UsageRow }) {
  const { colors, scheme } = useTheme();
  return <View style={[styles.dot, { backgroundColor: categoryColor(row.category, scheme) ?? colors.text.tertiary }]} />;
}

/** Dev: the screen's other states in the sample-data build, `?state=`. */
function devReading(state: string | undefined): UsageReading | undefined {
  switch (state) {
    case "empty":
      return { state: "ready", used: 0, rows: [], apps: [] };
    case "one":
      return { state: "ready", used: 3_400_000, rows: [{ category: "chat", sparks: 3_400_000 }], apps: [] };
    case "loading":
    case "unsupported":
      return { state };
    default:
      return undefined;
  }
}

/**
 * Where the week's Sparks went, as one card: what was used, the bar, and a row for each kind of work. Plan & Sparks shows it under the balance (`title`), and
 * /settings/sparks-usage, kept for the links that name it, shows the same card on its own (`refill`: the page has no balance above it to say when the week starts over).
 */
export function SparksUsageSection({ title, refill = false }: { title?: string; refill?: boolean }) {
  const params = useLocalSearchParams<{ state?: string }>();
  useLiveUsage();
  const plan = usePlan();
  const live = useUsageStore((s) => s.reading);
  const reading: UsageReading = (__DEV__ && MOCK ? devReading(params.state) : undefined) ?? live;
  const rows = reading.state === "ready" ? reading.rows : [];
  // the Hub apps row opens each app's Sparks; it is a row of the week like any other, so the page it opens adds up to it
  const appsOpen = reading.state === "ready" && reading.apps.length > 0;
  const used = reading.state === "ready" ? reading.used : 0;
  const shares = sharesOf(rows);
  const usedAmount = amount(used);
  const words = rows.map((row, i) => `${categoryWords(row.category).label} ${shares[i]?.spoken ?? ""}`).join(", ");

  return (
    <Group
      {...(title === undefined ? {} : { title })}
      note={t`This shows the kind of work that used your Sparks, and nothing of what it was about.`}
      inset={RULE_INSET}
    >
      <View style={styles.summary}>
        {reading.state === "ready" ? (
          <>
            <View style={styles.total}>
              <RollingNumber value={usedAmount} variant="title.3" accessibilityLabel={t`${usedAmount} Sparks used this week`} />
              <Text variant="subheadline" color="secondary" style={styles.totalWords}>
                {used === 0 ? t`Nothing used yet this week` : t`Sparks used this week`}
              </Text>
            </View>
            {/* the refill time is the plan's, read with the week: none is said before it is */}
            {refill && plan !== undefined ? (
              <Text variant="footnote" color="tertiary">
                {t`Your weekly Sparks refill ${refillWhen(plan, clockNow())}.`}
              </Text>
            ) : null}
            <View style={styles.bar}>
              <UsageBar rows={rows} words={used === 0 ? t`No Sparks used yet this week` : t`Sparks used this week by kind of work: ${words}`} />
            </View>
          </>
        ) : reading.state === "unsupported" ? (
          <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out">
            <Trans>Your Sylo can’t break the week down yet. It will once it is updated.</Trans>
          </Text>
        ) : (
          <Text variant="body" color="secondary" accessibilityLiveRegion="polite">
            <Trans>Counting this week’s Sparks…</Trans>
          </Text>
        )}
      </View>
      {rows.map((row, i) => {
        const { label, line } = categoryWords(row.category);
        const sparks = amount(row.sparks);
        const spoken = shares[i]?.spoken ?? "";
        return (
          <Row
            key={row.category}
            leading={<Dot row={row} />}
            title={label}
            line={line}
            detail={`${sparks} · ${shares[i]?.text ?? ""}`}
            {...(row.category === "apps" && appsOpen
              ? { href: "/settings/sparks-usage-apps", chevron: true, accessibilityHint: t`Shows each app’s Sparks` }
              : {})}
            accessibilityLabel={t`${label}, ${line}, ${sparks} Sparks, ${spoken} of this week’s Sparks`}
          />
        );
      })}
    </Group>
  );
}

/** /settings/sparks-usage: the links that name it (an older notification, the address bar) land on the same card Plan & Sparks shows. */
export function SparksUsageScreen() {
  useLanguageUpdates();
  useLiveSparks();
  return (
    // Plan & Sparks says the sample in its own footer; on its own, the card says it here
    <SettingsPage title={t`Where your Sparks went`} {...(MOCK ? { footer: t`A sample week, so you can see how this looks.` } : {})}>
      <SparksUsageSection refill />
    </SettingsPage>
  );
}

/** Where the list's hairlines start: under the words, past the dot. */
const RULE_INSET = 38;

const styles = StyleSheet.create({
  summary: { padding: 16, gap: 2 },
  total: { flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: 6 },
  totalWords: { flexShrink: 1 },
  bar: { marginTop: 12 },
  stack: { flexDirection: "row", borderRadius: 5, overflow: "hidden", gap: 2, minHeight: 10 },
  emptySlice: { flex: 1, height: 10 },
  dot: { width: 10, height: 10, borderRadius: 5 },
});
