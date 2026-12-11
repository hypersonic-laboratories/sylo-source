/**
 * More apps, under Settings → Connectors' own connectors: every other app Composio has (about 1,900), so the list is as long as the apps there are
 * and is never in the way.
 *
 *   More apps
 *   ( Everything )( Email and calendar )( Chat and calls )…     filters: Composio's own categories folded into a few groups
 *   ┌ [icon] Supabase                          Soon ┐   the first few of the chosen group
 *   │ …                                           │
 *   └ Show all 341 apps ──────────────────────────┘   the whole group, 40 at a time ("Show more")
 *
 * - A search (the page's own field) looks through all of them by name, and replaces the filters with its matches.
 * - A row is the page's one app row (./ConnectorRow) from the view's one builder (`catalogueRowView`): the app's own icon (ProviderPlate asks its
 *   site), its accounts and View once connected, the phase while connecting; before that "Soon" until a connection to it can be made here.
 */
import { plural, t } from "@lingui/core/macro";
import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import {
  CATALOGUE_TITLES,
  type CatalogueApp,
  type CatalogueGroup,
  catalogue,
  groupCounts,
  PAGE,
  PREVIEW,
  searchCatalogue,
} from "@/features/onboarding/connect/catalogue/catalogue";
import { useConnectorsSource, useConnectorsState } from "@/features/onboarding/connect/use-connectors";
import { catalogueRowView } from "@/features/onboarding/connect/view";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { ConnectorRow } from "./ConnectorRow";
import { TextAction } from "./parts";

/** The rows of a list of apps, in their card: the same row, from the same view, as every connector of the page. */
function AppRows({ apps }: { apps: readonly CatalogueApp[] }) {
  const { colors } = useTheme();
  const state = useConnectorsState(useConnectorsSource());
  return (
    <View style={[styles.card, { backgroundColor: colors.bg.surface }]}>
      {apps.map((app, i) => (
        <View key={app.id}>
          {i > 0 ? <View style={[styles.hairline, { backgroundColor: colors.separator }]} /> : null}
          <ConnectorRow row={catalogueRowView(app, state)} />
        </View>
      ))}
    </View>
  );
}

/** The filter: Everything, then each group that has an app, with how many. */
function Filters({ group, onGroup }: { group: CatalogueGroup | undefined; onGroup: (group: CatalogueGroup | undefined) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const counts = groupCounts();
  const all = counts.reduce((n, c) => n + c.count, 0);
  const chips: { key: string; value: CatalogueGroup | undefined; label: string; count: number }[] = [
    { key: "all", value: undefined, label: t`Everything`, count: all },
    ...counts.map((c) => ({ key: c.group, value: c.group, label: CATALOGUE_TITLES[c.group], count: c.count })),
  ];
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.chips}
      style={styles.chipScroller}
      accessibilityRole="tablist"
      accessibilityLabel={t`App categories`}
    >
      {chips.map((c) => {
        const on = group === c.value;
        const label = c.label;
        const count = c.count;
        return (
          <PressableScale
            key={c.key}
            onPress={() => onGroup(c.value)}
            haptic="select"
            pressScale="pressSmall"
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={t`${label}, ${count}`}
            hitSlop={6}
            style={[
              styles.chip,
              { backgroundColor: on ? colors.accent.subtle : "transparent", boxShadow: `inset 0 0 0 1px ${on ? colors.accent.border : colors.separator}` },
            ]}
          >
            <Text variant="footnote" style={{ color: on ? colors.accent.text : colors.text.secondary }}>
              {c.label}
            </Text>
            <Text variant="footnote" style={{ color: on ? colors.accent.text : colors.text.tertiary }}>
              {String(c.count)}
            </Text>
          </PressableScale>
        );
      })}
    </ScrollView>
  );
}

/** The catalogue on the Available tab: filters and a few rows, Show all for the rest; with a search, its matches alone. */
export function MoreApps({ query }: { query: string }) {
  useLanguageUpdates();
  const [group, setGroup] = useState<CatalogueGroup | undefined>(undefined);
  const [shown, setShown] = useState(PREVIEW);
  const searching = query.trim() !== "";
  const apps = searching ? searchCatalogue(catalogue(), query) : catalogue().filter((app) => group === undefined || app.group === group);
  if (searching && apps.length === 0) return null;
  const previewing = shown <= PREVIEW && !searching;
  const rows = apps.slice(0, searching ? Math.max(shown, PAGE) : shown);
  const total = apps.length;
  const pick = (next: CatalogueGroup | undefined) => {
    setGroup(next);
    setShown(PREVIEW);
  };
  return (
    <View style={styles.group}>
      <Text variant="footnote" color="secondary" accessibilityRole="header" style={styles.title}>
        {t`More apps`}
      </Text>
      {searching ? null : <Filters group={group} onGroup={pick} />}
      <AppRows apps={rows} />
      {total > rows.length ? (
        <View style={styles.more}>
          <TextAction
            label={previewing ? plural(total, { one: "Show all # app", other: "Show all # apps" }) : t`Show more`}
            name={previewing ? t`Show every app in this list` : t`Show more apps`}
            onPress={() => setShown(previewing ? PAGE : shown + PAGE)}
            under
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { marginTop: 24 },
  title: { marginHorizontal: 16, marginBottom: 6 },
  card: { borderRadius: 16, borderCurve: "continuous", overflow: "hidden" },
  hairline: { height: StyleSheet.hairlineWidth, marginStart: 16 + 40 + 12 },
  chipScroller: { flexGrow: 0, marginBottom: 12 },
  chips: { gap: 8 },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, minHeight: 32, borderRadius: 16 },
  more: { marginTop: 4, marginStart: 8 },
});
